const {randomBytes} = require('node:crypto');
const {field, fail, audit} = require('./store.cjs');
const {rowId, strapiUser} = require('./auth.cjs');

const targets = {
  marketplace: {type:'announcement', table:'announcements', title:'r.title', state:"r.etat='disponible' AND (r.expiration_date IS NULL OR r.expiration_date>=now())", withdraw:"etat='supprimée'"},
  carpools: {type:'carpool', table:'carpools', title:"concat_ws(' → ',r.departure_location,r.arrival_location)", state:"r.etat_covoiturage='active' AND (r.is_recurring OR r.departure_time>=now())", withdraw:"etat_covoiturage='cancelled'"}
};

async function report(db,site,user,kind,body) {
  if (!Object.hasOwn(targets,kind)) fail(404,'Rubrique inconnue.');
  const target=targets[kind], reason=field(body.reason,500);
  const {rows:[item]}=await db.query(`SELECT r.document_id FROM public.${target.table} r
    JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2
    JOIN mbc_sites.site s ON s.code=c.site AND s.active
    WHERE c.site=$1 AND r.id=$3 AND r.published_at IS NOT NULL AND ${target.state}
      AND coalesce(r.report_status,'none') IN ('none','approved') FOR UPDATE OF r FOR SHARE OF c,s`,[site,kind,rowId(body.id)]);
  if (!item) fail(404,'Cette fiche est indisponible sur cette base.');
  const account=await strapiUser(db,user);
  const {rows:[existing]}=await db.query(`SELECT m.id FROM public.moderation_reports m
    WHERE m.target_type=$1 AND m.target_id=$2 AND m.status='pending' AND
    (EXISTS (SELECT 1 FROM mbc_sites.report_author a WHERE a.document_id=m.document_id AND a.subject=$3)
     OR EXISTS (SELECT 1 FROM public.moderation_reports_reporter_lnk l WHERE l.moderation_report_id=m.id AND l.user_id=$4)) LIMIT 1`,
    [target.type,item.document_id,user.subject,account]);
  if (existing) return existing;
  const documentId=randomBytes(12).toString('hex');
  const {rows:[submitted]}=await db.query(`INSERT INTO public.moderation_reports
    (document_id,target_type,target_id,reason,status,created_at,updated_at,published_at)
    VALUES ($1,$2,$3,$4,'pending',now(),now(),now()) RETURNING id`,[documentId,target.type,item.document_id,reason]);
  await db.query('INSERT INTO mbc_sites.report_author(document_id,subject) VALUES ($1,$2)',[documentId,user.subject]);
  if(account) await db.query('INSERT INTO public.moderation_reports_reporter_lnk(moderation_report_id,user_id) VALUES ($1,$2)',[submitted.id,account]);
  await audit(db,site,user.subject,'report-content',{kind,id:submitted.id});
  return submitted;
}

async function queue(db,site) {
  const sources=Object.entries(targets).map(([kind,t])=>`SELECT m.id,m.reason,'${kind}' AS kind,${t.title} AS title,
    left(r.description,1500) AS description,r.updated_at::text AS revision FROM public.moderation_reports m
    JOIN public.${t.table} r ON r.document_id=m.target_id JOIN mbc_sites.content_site c ON c.document_id=m.target_id AND c.kind='${kind}'
    WHERE m.status='pending' AND m.target_type='${t.type}' AND c.site=$1 AND r.published_at IS NOT NULL`);
  return (await db.query('SELECT * FROM ('+sources.join(' UNION ALL ')+') items ORDER BY id LIMIT 30',[site])).rows;
}

async function resolve(db,site,user,id,body) {
  if (!Object.hasOwn(targets,body.kind) || !['keep','remove'].includes(body.action)) fail(400,'Décision invalide.');
  const t=targets[body.kind];
  const {rows:[item]}=await db.query(`SELECT r.id,r.document_id,r.updated_at::text AS revision FROM public.${t.table} r
    JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2
    JOIN public.moderation_reports m ON m.target_id=r.document_id AND m.target_type=$3
    WHERE c.site=$1 AND m.id=$4 AND m.status='pending' AND r.published_at IS NOT NULL FOR UPDATE OF r,m FOR SHARE OF c`,
    [site,body.kind,t.type,rowId(id)]);
  if (!item || item.revision!==body.revision) fail(409,'La fiche ou le signalement a changé. Rechargez la liste.');
  if(body.action==='remove') await db.query(`UPDATE public.${t.table} SET ${t.withdraw},report_status='rejected',updated_at=now() WHERE id=$1`,[item.id]);
  else await db.query(`UPDATE public.${t.table} SET report_status='approved',updated_at=now() WHERE id=$1 AND report_status='reported'`,[item.id]);
  // One decision resolves the reports on the reviewed version together.
  await db.query(`UPDATE public.moderation_reports SET status=$1,resolved_at=now(),updated_at=now()
    WHERE target_id=$2 AND target_type=$3 AND status='pending'`,[body.action==='remove'?'removed':'kept',item.document_id,t.type]);
  await audit(db,site,user.subject,'moderation-'+body.action,{report:id,kind:body.kind,documentId:item.document_id});
  return {ok:true};
}
module.exports={report,queue,resolve};
