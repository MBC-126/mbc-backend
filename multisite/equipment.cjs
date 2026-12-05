const {randomBytes} = require('node:crypto');
const {rowId,strapiUser} = require('./auth.cjs');
const {audit,fail,field,hash} = require('./store.cjs');

const source = `FROM public.equipments e JOIN mbc_sites.content_site c ON c.document_id=e.document_id AND c.kind='equipment'
  JOIN mbc_sites.site s ON s.code=c.site AND s.active`;
const requests = `${source} JOIN public.materiel_requests_equipment_lnk l ON l.equipment_id=e.id
  JOIN public.materiel_requests r ON r.id=l.materiel_request_id`;
const own = `(EXISTS (SELECT 1 FROM mbc_sites.equipment_owner o WHERE o.document_id=r.document_id AND o.subject=$2)
  OR EXISTS (SELECT 1 FROM public.materiel_requests_requester_lnk u WHERE u.materiel_request_id=r.id AND u.user_id=$3))`;
function date(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0,10)!==value) fail(400,'Choisissez des dates valides.');
  return value;
}
async function peak(db,equipmentId,starts,ends) {
  // Compute peak occupancy. Two successive loans consume one copy, including across a date boundary.
  const {rows:[result]}=await db.query(`WITH occupied AS (
      SELECT CASE WHEN r.type='don' THEN '-infinity'::timestamptz ELSE r.start_date END AS begins,
        CASE WHEN r.type='don' THEN 'infinity'::timestamptz ELSE r.end_date END AS ends
      FROM public.materiel_requests r JOIN public.materiel_requests_equipment_lnk l ON l.materiel_request_id=r.id
      WHERE l.equipment_id=$1 AND r.status IN ('accepte','remis')
    ), boundaries AS (
      SELECT greatest(begins,$2::timestamptz) AS t,1 AS delta FROM occupied WHERE begins<$3 AND ends>$2
      UNION ALL SELECT least(ends,$3::timestamptz),-1 FROM occupied WHERE begins<$3 AND ends>$2
    ), concurrent AS (
      SELECT sum(sum(delta)) OVER (ORDER BY t) AS used FROM boundaries GROUP BY t
    ) SELECT coalesce(max(used),0)::int AS peak FROM concurrent`,[equipmentId,starts || new Date(),ends || 'infinity']);
  return result.peak;
}
async function stock(db,equipmentId,quantity,starts,ends) {
  if(await peak(db,equipmentId,starts,ends)>=quantity) fail(409,'Le matériel est indisponible sur cette période.');
}
// Loan periods already granted, and whether one more copy is free over the requested days (inclusive).
async function availability(db,site,id,query) {
  const {rows:[eq]}=await db.query(`SELECT e.id,coalesce(e.quantity,1) AS quantity,s.timezone
    ${source} WHERE c.site=$1 AND e.id=$2 AND e.status='disponible' AND e.published_at IS NOT NULL`,[site,rowId(id)]);
  if(!eq) fail(404,'Matériel indisponible sur cette base.');
  const {rows:booked}=await db.query(`SELECT (r.start_date::timestamptz AT TIME ZONE $2)::date::text AS first_day,
      ((r.end_date::timestamptz-interval '1 millisecond') AT TIME ZONE $2)::date::text AS last_day
    FROM public.materiel_requests r JOIN public.materiel_requests_equipment_lnk l ON l.materiel_request_id=r.id
    WHERE l.equipment_id=$1 AND r.type='pret' AND r.status IN ('accepte','remis') AND r.end_date>now() ORDER BY r.start_date`,[eq.id,eq.timezone]);
  const result={quantity:eq.quantity,booked};
  if(query.from===undefined && query.through===undefined) return result;
  const from=date(query.from),through=date(query.through);
  if(from>through) fail(400,'La restitution doit suivre le début du prêt.');
  const {rows:[range]}=await db.query(`SELECT ($1::date)::timestamp AT TIME ZONE $3 AS starts,
    ($2::date+1)::timestamp AT TIME ZONE $3 AS ends`,[from,through,eq.timezone]);
  const used=await peak(db,eq.id,range.starts,range.ends);
  return {...result,used,available:used<eq.quantity};
}
async function create(db,site,user,id,body) {
  const {rows:[eq]}=await db.query(`SELECT e.id,e.mode,coalesce(e.quantity,1) AS quantity,s.timezone
    ${source} WHERE c.site=$1 AND e.id=$2 AND e.status='disponible' AND e.published_at IS NOT NULL FOR UPDATE OF e FOR SHARE OF c,s`,[site,rowId(id)]);
  if(!eq) fail(404,'Matériel indisponible sur cette base.');
  const type=body.type, key=field(body.requestId,64);
  if(!['pret','don'].includes(type) || (eq.mode!==type && eq.mode!=='both')) fail(400,'Ce matériel ne propose pas cette modalité.');
  let start=null,end=null;
  if(type==='pret'){
    start=date(body.from);end=date(body.through);
    if(start>end) fail(400,'La restitution doit suivre le début du prêt.');
  }
  const message=body.message ? field(body.message,1000) : null;
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[user.subject]);
  const {rows:[existing]}=await db.query(`SELECT r.id,r.status,o.equipment_id,o.signature FROM mbc_sites.equipment_owner o
    JOIN public.materiel_requests r ON r.document_id=o.document_id WHERE o.subject=$1 AND o.request_key=$2`,[user.subject,key]);
  const signature=hash(JSON.stringify([type,start,end,message]));
  if(existing) {
    if(existing.equipment_id!==eq.id || existing.signature!==signature) fail(409,'Cette demande correspond à un autre choix.');
    return {id:existing.id,status:existing.status};
  }
  const {rows:[range]}=await db.query(`SELECT ($1::date)::timestamp AT TIME ZONE $3 AS starts,
    ($2::date+1)::timestamp AT TIME ZONE $3 AS ends,(now() AT TIME ZONE $3)::date::text AS today`,[start,end,eq.timezone]);
  if(start && start<range.today) fail(400,'Choisissez une date à venir.');
  await stock(db,eq.id,eq.quantity,range.starts,range.ends);
  const doc=randomBytes(12).toString('hex');
  const {rows:[r]}=await db.query(`INSERT INTO public.materiel_requests(document_id,type,status,start_date,end_date,message,created_at,updated_at,published_at)
    VALUES ($1,$2,'demande',$3,$4,$5,now(),now(),now()) RETURNING id`,[doc,type,range.starts,range.ends,message]);
  await db.query('INSERT INTO public.materiel_requests_equipment_lnk(materiel_request_id,equipment_id) VALUES ($1,$2)',[r.id,eq.id]);
  const uid=await strapiUser(db,user);
  if(uid) await db.query('INSERT INTO public.materiel_requests_requester_lnk(materiel_request_id,user_id) VALUES ($1,$2)',[r.id,uid]);
  await db.query('INSERT INTO mbc_sites.equipment_owner VALUES ($1,$2,$3,$4,$5)',[doc,user.subject,key,eq.id,signature]);
  await audit(db,site,user.subject,'request-equipment',{id:r.id,type});
  return {id:r.id,status:'demande'};
}
async function list(db,site,user,manager,before) {
  const args=manager?[site]:[site,user.subject,await strapiUser(db,user)];
  const filter=manager?"r.status IN ('demande','accepte','remis') AND (r.status<>'remis' OR r.type='pret')":own;
  let page='';
  if(before!==undefined){args.push(rowId(before));page=' AND r.id<$'+args.length;}
  const {rows}=await db.query(`SELECT r.id,e.id AS equipment_id,e.name,r.type,r.status,r.message,r.decision_reason AS reason,r.created_at,
      ${manager ? `(SELECT nullif(trim(concat_ws(' ',u.rank,u.first_name,u.last_name)),'') FROM public.materiel_requests_requester_lnk ql
        JOIN public.up_users u ON u.id=ql.user_id WHERE ql.materiel_request_id=r.id LIMIT 1) AS requester,` : ''}
      (SELECT u.name FROM public.equipments_owner_unit_lnk ou JOIN public.units u ON u.id=ou.unit_id WHERE ou.equipment_id=e.id LIMIT 1) AS owner_unit,
      (r.start_date::timestamptz AT TIME ZONE s.timezone)::date::text AS first_day,
      ((r.end_date::timestamptz-interval '1 millisecond') AT TIME ZONE s.timezone)::date::text AS last_day
    ${requests} WHERE c.site=$1 AND ${filter}${page} ORDER BY r.id DESC LIMIT 31`,args);
  return {items:rows.slice(0,30),next:rows.length>30?rows[29].id:null};
}
async function change(db,site,user,id,body,manager) {
  const next=manager?{accept:'accepte',reject:'refuse',handover:'remis',return:'rendu'}:{cancel:'annule'};
  if(!Object.hasOwn(next,body.action)) fail(403,'Action indisponible.');
  const args=manager?[site]:[site,user.subject,await strapiUser(db,user)];
  args.push(rowId(id));
  const {rows:[r]}=await db.query(`SELECT r.id,r.document_id,e.name,r.status,r.type,r.start_date,r.end_date,e.id AS equipment_id,
      e.status AS equipment_status,coalesce(e.quantity,1) AS quantity
    ${requests} WHERE c.site=$1 AND r.id=$${args.length} AND ${manager?'true':own} FOR UPDATE OF e,r FOR SHARE OF c,s`,args);
  if(!r) fail(404,'Demande indisponible.');
  const status=next[body.action];
  if(r.status===status) return {status};
  const allowed={accept:['demande'],reject:['demande'],cancel:['demande','accepte'],handover:['accepte'],return:['remis']};
  if(!allowed[body.action].includes(r.status) || (body.action==='return' && r.type!=='pret')) fail(409,'Cette demande a déjà changé de statut.');
  if(body.action==='accept') {
    if(r.equipment_status!=='disponible' || (r.end_date && +new Date(r.end_date)<=Date.now())) fail(409,'Demande expirée ou matériel indisponible.');
    await stock(db,r.equipment_id,r.quantity,r.start_date,r.end_date);
  }
  const reason=body.action==='reject'?field(body.reason,500):null;
  await db.query('UPDATE public.materiel_requests SET status=$2,decision_reason=$3,updated_at=now() WHERE id=$1',[r.id,status,reason]);
  if(manager) await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail)
    SELECT $1,owners.subject,'equipment',$2,$3,$4,$5 FROM (
      SELECT subject FROM mbc_sites.equipment_owner WHERE document_id=$2
      UNION SELECT 'strapi:' || u.document_id FROM public.materiel_requests_requester_lnk l JOIN public.up_users u ON u.id=l.user_id
      WHERE l.materiel_request_id=$6 AND u.confirmed AND NOT u.blocked) owners ON CONFLICT DO NOTHING`,
    [site,r.document_id,status,r.name,reason,r.id]);
  await audit(db,site,user.subject,body.action+'-equipment',{id:r.id});
  return {status};
}
module.exports={create,list,change,availability};
