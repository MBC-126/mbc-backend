const {randomUUID, randomBytes} = require('node:crypto');
const {audit, fail, field, hash} = require('./store.cjs');
const {strapiUser, rowId} = require('./auth.cjs');

const categories=['Véhicule','Immobilier','Mobilier','Électronique','Autre'];
const kinds=['marketplace','carpools'];
function normalize(kind, input) {
  if(!kinds.includes(kind)) fail(404,'Rubrique inconnue.');
  const description=input.description ? field(input.description,2000) : '';
  if(kind==='marketplace') {
    if(!categories.includes(input.category)) fail(400,'Choisissez une catégorie.');
    return {title:field(input.title,100),category:input.category,price:field(input.price,60),
      description:field(description,2000),location:input.location?field(input.location,160):'',contact:input.contact?field(input.contact,160):''};
  }
  if(!['offre','demande'].includes(input.tripType) || !Number.isInteger(input.seats) || input.seats<1 || input.seats>8)
    fail(400,'Précisez le type de trajet et le nombre de places.');
  if(typeof input.departure!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(input.departure) ||
     !Number.isFinite(Date.parse(input.departure))) fail(400,'Date de départ invalide.');
  return {from:field(input.from,160),to:field(input.to,160),departure:new Date(input.departure).toISOString(),
    tripType:input.tripType,seats:input.seats,meeting:input.meeting?field(input.meeting,200):'',description};
}

async function materialize(db,post) {
  const d=post.payload, doc=randomBytes(12).toString('hex');
  const account=await strapiUser(db,{subject:post.subject});
  let item;
  if(post.kind==='marketplace') {
    ({rows:[item]}=await db.query(`INSERT INTO public.announcements
      (document_id,title,description,price,category,location,contact_info,etat,report_status,created_at,updated_at,published_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'disponible','none',now(),now(),now()) RETURNING id`,
      [doc,d.title,d.description,d.price,d.category,d.location,d.contact]));
    if(account)await db.query('INSERT INTO public.announcements_seller_lnk(announcement_id,user_id) VALUES ($1,$2)',[item.id,account]);
  }else{
    if(Date.parse(d.departure)<=Date.now())fail(409,'L’heure de départ est passée.');
    ({rows:[item]}=await db.query(`INSERT INTO public.carpools
      (document_id,departure_location,arrival_location,departure_time,trip_type,available_seats,meeting_point,description,is_recurring,etat_covoiturage,report_status,created_at,updated_at,published_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,'active','none',now(),now(),now()) RETURNING id`,
      [doc,d.from,d.to,d.departure,d.tripType,d.seats,d.meeting,d.description]));
    if(account)await db.query('INSERT INTO public.carpools_driver_lnk(carpool_id,user_id) VALUES ($1,$2)',[item.id,account]);
  }
  await db.query('INSERT INTO mbc_sites.content_site(site,kind,document_id) VALUES ($1,$2,$3)',[post.site,post.kind,doc]);
  await db.query("UPDATE mbc_sites.community_post SET state='published',document_id=$2 WHERE id=$1",[post.id,doc]);
}
async function submit(db,site,user,kind,body) {
  const payload=normalize(kind,body), signature=hash(JSON.stringify([site,kind,payload]));
  const key=field(body.requestId,80);
  const {rows:[base]}=await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE',[site]);
  if(!base)fail(404,'Base indisponible.');
  const id=randomUUID();
  const {rows}=await db.query(`INSERT INTO mbc_sites.community_post(id,site,subject,kind,request_key,signature,payload)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(subject,request_key) DO NOTHING RETURNING id`,[id,site,user.subject,kind,key,signature,payload]);
  if(!rows.length) {
    const {rows:[prior]}=await db.query('SELECT id,state,signature FROM mbc_sites.community_post WHERE subject=$1 AND request_key=$2',[user.subject,key]);
    if(prior.signature!==signature)fail(409,'Cet envoi correspond déjà à une autre proposition.');
    return {id:prior.id,state:prior.state};
  }
  if(kind==='carpools' && Date.parse(payload.departure)<=Date.now())fail(400,'Choisissez un départ à venir.');
  // Trips are published at once, also by people passing through (decision of the user); small ads come only from assigned people.
  const {rows:members}=await db.query('SELECT 1 FROM mbc_sites.membership WHERE site=$1 AND subject=$2 FOR SHARE',[site,user.subject]);
  const direct=members.length>0 || kind==='carpools';
  if(direct)await materialize(db,{id,payload,site,kind,subject:user.subject});
  const state=direct?'published':'pending';
  await audit(db,site,user.subject,'submit-community',{id,kind,state});
  return {id,state};
}

async function list(db,site,user,kind,manager,before) {
  if(!kinds.includes(kind))fail(404,'Rubrique inconnue.');
  const cursor=before==null ? null : rowId(before);
  const {rows}=await db.query(`SELECT p.id,p.seq,p.state,p.payload,p.reason,p.created_at,s.timezone FROM mbc_sites.community_post p
    JOIN mbc_sites.site s ON s.code=p.site AND s.active WHERE p.site=$1 AND p.kind=$2
    AND (${manager?"p.state='pending'":"p.subject=$3"}) AND ($${manager?3:4}::int IS NULL OR p.seq<$${manager?3:4})
    ORDER BY p.seq DESC LIMIT 31`,manager?[site,kind,cursor]:[site,kind,user.subject,cursor]);
  return {items:rows.slice(0,30),next:rows.length>30?rows[29].seq:null};
}
async function decide(db,site,user,id,body,manager) {
  const {rows:[post]}=await db.query(`SELECT p.* FROM mbc_sites.community_post p JOIN mbc_sites.site s ON s.code=p.site AND s.active
    WHERE p.site=$1 AND p.id=$2 ${manager?'':'AND p.subject=$3'} FOR UPDATE OF p FOR SHARE OF s`,manager?[site,id]:[site,id,user.subject]);
  if(!post)fail(404,'Proposition indisponible.');
  if(manager && post.subject===user.subject)fail(403,'Une autre personne doit valider cette proposition.');
  const state=body.action==='accept'?'published':body.action==='reject'?'rejected':body.action==='withdraw'?'withdrawn':null;
  if(!state || manager===(state==='withdrawn'))fail(400,'Décision invalide.');
  if(post.state===state)return {state};
  if(post.state!=='pending' && !(state==='withdrawn' && post.state==='published'))fail(409,'La proposition a déjà été traitée.');
  if(state==='published')await materialize(db,post);
  else {
    if(post.state==='published') {
      const [table,assign]=post.kind==='marketplace'?['announcements',"etat='supprimée'"]:['carpools',"etat_covoiturage='cancelled'"];
      await db.query(`UPDATE public.${table} r SET ${assign},updated_at=now() FROM mbc_sites.content_site c
        WHERE c.site=$1 AND c.kind=$2 AND c.document_id=$3 AND r.document_id=c.document_id`,[site,post.kind,post.document_id]);
    }
    await db.query('UPDATE mbc_sites.community_post SET state=$2,reason=$3 WHERE id=$1',
      [id,state,state==='rejected'?field(body.reason,500):null]);
  }
  if(manager) await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [site,post.subject,post.kind,id,state,post.payload.title || post.payload.from+' → '+post.payload.to,state==='rejected'?body.reason.trim():null]);
  await audit(db,site,user.subject,body.action+'-community',{id,kind:post.kind});
  return {state};
}
module.exports={submit,list,decide};
