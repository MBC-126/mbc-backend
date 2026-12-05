const {createPublicKey,verify,randomUUID} = require('node:crypto');
const {audit,fail,field,hash} = require('./store.cjs');

async function receive(db,auth,body) {
  if (!/^Bearer [A-Za-z0-9_-]{43,128}$/.test(auth)) fail(401,'Identifiant de dépôt requis.');
  const {rows:[source]} = await db.query(`SELECT m.* FROM mbc_sites.mail_source m JOIN mbc_sites.site s ON s.code=m.site
    WHERE m.token_hash=$1 AND m.enabled AND m.publications_enabled AND s.active AND s.notices_enabled FOR SHARE`,[hash(auth.slice(7))]);
  if (!source || source.sender!==field(body.sender,254).toLowerCase()) fail(403,'Source non autorisée.');
  const message = field(body.messageId,320), title = field(body.title,160), content = field(body.body,4000);
  const ts=body.receipt?.timestamp;
  if (!Number.isSafeInteger(ts) || Math.abs(Date.now()/1000-ts)>900 || !/^[\w-]{86}$/.test(body.receipt?.signature)) fail(403,'Attestation invalide ou expirée.');
  const payload=JSON.stringify(['mbc-publication-v1',source.site,source.sender,message,ts,title,content]);
  const key=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:source.worker_public_key},format:'jwk'});
  if (!verify(null,Buffer.from(payload),key,Buffer.from(body.receipt.signature,'base64url'))) fail(403,'Attestation invalide.');
  const id=randomUUID();
  const {rows} = await db.query(`INSERT INTO mbc_sites.notice(id,site,author,title,body,mail_sender,mail_message,prepared,send_push)
    VALUES ($1,$2,$3,$4,$5,$6,$7,false,false) ON CONFLICT(site,mail_sender,mail_message) DO NOTHING RETURNING id`,
    [id,source.site,'mail:'+source.sender,title,content,source.sender,message]);
  if (rows.length) {
    await audit(db,source.site,source.sender,'receive-publication',{id});
    return {id};
  }
  return (await db.query('SELECT id FROM mbc_sites.notice WHERE site=$1 AND mail_sender=$2 AND mail_message=$3',[source.site,source.sender,message])).rows[0];
}

function destinations(body) {
  const day=body.eventDate || null;
  if (day && (typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day)) fail(400,'Date de l’événement invalide.');
  if (typeof body.showNotice!=='boolean' || typeof body.sendPush!=='boolean' || (!body.showNotice && (!day || body.sendPush))) fail(400,'Choisissez une destination. Une notification nécessite une annonce.');
  return [body.showNotice,body.sendPush,day];
}

async function prepare(db,site,user,note,body) {
  const [notice,push,day]=destinations(body);
  await db.query(`UPDATE mbc_sites.notice SET author=$1,title=$2,body=$3,prepared=true,show_notice=$4,
    send_push=$5,event_date=$6,version=version+1,updated_at=now() WHERE id=$7`,
    [user.subject,field(body.title,160),field(body.body,4000),notice,push,day,note.id]);
  await audit(db,site,user.subject,'prepare-publication',{id:note.id,notice,push,day});
  return {ok:true};
}
// Publishing a notice: visible at once, on the agenda if dated, announced to assigned people if asked.
async function release(db,cfg,site,user,note) {
  await db.query("UPDATE mbc_sites.notice SET reviewer=$1,status='published',updated_at=now() WHERE id=$2",[user.subject,note.id]);
  if (note.event_date) await publishEvent(db,site,note);
  if (note.send_push && note.show_notice) {
    await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title) SELECT site,subject,'notice',$2,'published',$3
      FROM mbc_sites.membership WHERE site=$1 ON CONFLICT DO NOTHING`,[site,note.id,note.title]);
    if (cfg.pushEnabled) await db.query(`INSERT INTO mbc_sites.delivery(notice,device,session_hash)
      SELECT $1,d.token,s.token_hash FROM mbc_sites.device d
      JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND s.expires>now()
      JOIN mbc_sites.membership m ON m.subject=s.subject AND m.site=$2
      WHERE NOT s.revoked ON CONFLICT DO NOTHING`,[note.id,site]);
  }
}
async function publishEvent(db,site,note) {
  const documentId=note.id.replaceAll('-','').slice(0,24);
  await db.query(`INSERT INTO public.events(document_id,name,description,date,is_active,is_recurring,created_at,updated_at,published_at)
    VALUES ($1,$2,$3,$4,true,false,now(),now(),now())`,[documentId,note.title,note.body,note.event_date]);
  await db.query("INSERT INTO mbc_sites.content_site(site,kind,document_id) VALUES ($1,'events',$2)",[site,documentId]);
}

module.exports={release,receive,prepare,publishEvent,destinations};
