const {randomUUID} = require('node:crypto');
const {audit, fail, field, strong, account, emails} = require('./store.cjs');
const {announce} = require('./roles.cjs');

function isCentral(cfg, user) {
  return user.kind === 'portal' && cfg.centralSubjects?.includes(user.subject) === true;
}

async function directory(db, cfg, user, method, body) {
  strong(user);
  if (!isCentral(cfg, user)) fail(403, 'Administration centrale requise.');
  if (method === 'GET') {
    const {rows: sites} = await db.query('SELECT code,name,active FROM mbc_sites.site ORDER BY name,code');
    const {rows: managers}=await db.query(`SELECT m.site,m.subject,coalesce(r.email,a.email) AS email FROM mbc_sites.membership m
      LEFT JOIN mbc_sites.management_request r USING(site,subject) LEFT JOIN mbc_sites.access_request a USING(site,subject)
      WHERE m.role='manager' ORDER BY m.site,email,m.subject`);
    const {rows: candidates} = await db.query(`SELECT r.site,r.subject,r.email FROM mbc_sites.management_request r
      WHERE r.status='pending' AND r.requested_role='manager' AND r.subject<>$1 ORDER BY r.site,r.email`, [user.subject]);
    const {rows: messageReports} = await db.query(`SELECT id,site,author_label AS author,function_label AS function,body,reason
      FROM mbc_sites.message_report WHERE central AND status='pending' ORDER BY created_at,id`);
    const known = await emails(db, managers.map(m => m.subject));
    for (const m of managers) m.email = known[m.subject] || m.email || null;
    return {sites, candidates, managers, messageReports, services: require('./services.cjs').serviceList};
  }
  if (method !== 'POST' || typeof body.code !== 'string' || !/^[a-z0-9-]{1,48}$/.test(body.code))
    fail(400, 'Code de base invalide.');
  const site = body.code;
  if (body.action === 'create') {
    const {rowCount} = await db.query(`INSERT INTO mbc_sites.site(code,name,active)
      VALUES ($1,$2,false) ON CONFLICT DO NOTHING`, [site, field(body.name,120)]);
    if (!rowCount) fail(409, 'Ce code de base existe déjà.');
    await seedFunctions(db, site);
  } else if (body.action === 'open' || body.action === 'suspend') {
    const {rowCount} = await db.query('UPDATE mbc_sites.site SET active=$2 WHERE code=$1', [site, body.action==='open']);
    if (!rowCount) fail(404, 'Base inconnue.');
  } else if (body.action==='remove-manager') {
    const subject=field(body.subject,1024);
    const {rowCount}=await db.query("UPDATE mbc_sites.membership SET role='member' WHERE site=$1 AND subject=$2 AND role='manager'",[site,subject]);
    if(!rowCount)fail(409,'Cette personne ne gère plus la base.');
    await announce(db,cfg,user,{site,subject,change:'manager-removed'});
    await db.query("UPDATE mbc_sites.management_request SET status='refused' WHERE site=$1 AND subject=$2",[site,subject]);
  } else if (body.action === 'appoint-email') {
    // Appoints the owner of an app account directly, without waiting for their request.
    const email = field(body.email,254).trim().toLowerCase();
    const {rows:[base]} = await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 FOR UPDATE',[site]);
    if (!base) fail(404,'Base inconnue.');
    const {rows:[found]} = (await db.query("SELECT to_regclass('public.up_users') IS NOT NULL AS ok")).rows[0].ok
      ? await db.query('SELECT document_id FROM public.up_users WHERE lower(email)=$1 AND confirmed AND NOT coalesce(blocked,false) ORDER BY id LIMIT 1',[email])
      : {rows:[]};
    if (!found) fail(404,'Aucun compte avec cette adresse. La personne doit d’abord se connecter une fois à l’application.');
    const subject = 'strapi:' + found.document_id;
    const {rows:[before]} = await db.query('SELECT role FROM mbc_sites.membership WHERE site=$1 AND subject=$2',[site,subject]);
    await db.query(`INSERT INTO mbc_sites.membership VALUES ($1,$2,'manager') ON CONFLICT(site,subject) DO UPDATE SET role='manager'`,[site,subject]);
    if (before?.role !== 'manager') await announce(db,cfg,user,{site,subject,change:'manager-appointed'});
    await db.query(`UPDATE mbc_sites.management_request SET status='accepted' WHERE site=$1 AND subject=$2 AND status='pending'`,[site,subject]);
    await audit(db,site,user.subject,'directory-appoint',{subject});
    return {ok:true};
  } else if (body.action === 'appoint' || body.action==='decline-manager') {
    const subject = field(body.subject,1024);
    if (!await account(db, subject)) fail(400, 'Compte indisponible.');
    if (subject === user.subject) fail(403, 'Désignez une autre personne.');
    const {rowCount} = await db.query(`UPDATE mbc_sites.management_request SET status=$3
      WHERE site=$1 AND subject=$2 AND status='pending' AND requested_role='manager'`, [site,subject,body.action==='appoint'?'accepted':'refused']);
    if (!rowCount) fail(409, 'Demande indisponible.');
    if(body.action==='appoint') await announce(db,cfg,user,{site,subject,change:'manager-appointed'});
    if(body.action==='appoint') await db.query(`INSERT INTO mbc_sites.membership VALUES ($1,$2,'manager')
      ON CONFLICT(site,subject) DO UPDATE SET role='manager'`, [site,subject]);
  } else {
    fail(400, 'Action inconnue.');
  }
  await audit(db,site,user.subject,'directory-'+body.action,{subject:body.subject || null});
  return {ok:true};
}

const defaultFunctions = ['Président des Officiers','Président des Sous-Officiers','Président des Militaires du Rang','Référent Mixité'];

async function seedFunctions(db, site) {
  for (const [i,label] of defaultFunctions.entries())
    await db.query(`INSERT INTO mbc_sites.referent_function(id,site,label,position) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [randomUUID(),site,label,i+1]);
  await db.query('UPDATE mbc_sites.site SET referent_functions_seeded=true WHERE code=$1',[site]);
}

// Functions in the base's order, each with its holders. Agents only see functions that have someone to contact.
async function referents(db, site, subject = null, all = false) {
  const {rows:[base]}=await db.query('SELECT code,referent_functions_seeded AS seeded FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE',[site]);
  if (!base) fail(404,'Base indisponible.');
  if (!base.seeded) await seedFunctions(db,site);
  const {rows:functions}=await db.query(`SELECT id,label FROM mbc_sites.referent_function WHERE site=$1 ORDER BY position,lower(label),id`,[site]);
  const {rows:people}=await db.query(`SELECT id,lower(function_label) AS key,display_name AS name,coalesce(subject=$2::text,false) AS mine
    FROM mbc_sites.referent WHERE site=$1 ORDER BY lower(display_name),id`,[site,subject]);
  return {functions:functions.map(f=>({id:f.id,label:f.label,people:people.filter(p=>p.key===f.label.toLowerCase()).map(({key,...p})=>p)}))
    .filter(f=>all || f.people.length)};
}

async function changeReferent(db, site, user, body) {
  await referents(db, site, null, true);
  if (body.action==='remove') {
    const {rowCount}=await db.query('DELETE FROM mbc_sites.referent WHERE site=$1 AND id::text=$2',[site,field(body.id,36)]);
    if (!rowCount) fail(404,'Référent introuvable sur cette base.');
    await audit(db,site,user.subject,'remove-referent',{id:body.id});
  } else if (body.action==='appoint') {
    const subject=field(body.subject,1024), name=field(body.name,90);
    const {rows:[duty]}=await db.query('SELECT label FROM mbc_sites.referent_function WHERE site=$1 AND id::text=$2 FOR SHARE',[site,field(body.functionId,36)]);
    if (!duty) fail(409,'Cette fonction n’existe plus sur la base.');
    const {rows:[member]}=await db.query('SELECT subject FROM mbc_sites.membership WHERE site=$1 AND subject=$2 FOR KEY SHARE',[site,subject]);
    if (!member) fail(409,'Choisissez une personne affectée à cette base.');
    const {rows:[entry]}=await db.query(`INSERT INTO mbc_sites.referent(id,site,subject,function_label,display_name)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (site,subject,lower(function_label)) DO UPDATE SET display_name=excluded.display_name RETURNING id`,
      [randomUUID(),site,subject,duty.label,name]);
    await audit(db,site,user.subject,'appoint-referent',{id:entry.id,subject});
  } else if (body.action==='add-function') {
    const label=field(body.label,90);
    const {rowCount}=await db.query(`INSERT INTO mbc_sites.referent_function(id,site,label,position)
      SELECT $1,$2,$3,coalesce(max(position),0)+1 FROM mbc_sites.referent_function WHERE site=$2 ON CONFLICT DO NOTHING`,[randomUUID(),site,label]);
    if (!rowCount) fail(409,'Cette fonction existe déjà sur la base.');
    await audit(db,site,user.subject,'add-referent-function',{label});
  } else if (body.action==='remove-function') {
    const {rows:[duty]}=await db.query('SELECT label FROM mbc_sites.referent_function WHERE site=$1 AND id::text=$2 FOR UPDATE',[site,field(body.id,36)]);
    if (!duty) fail(404,'Fonction introuvable.');
    const {rows:held}=await db.query('SELECT 1 FROM mbc_sites.referent WHERE site=$1 AND lower(function_label)=lower($2) LIMIT 1',[site,duty.label]);
    if (held.length) fail(409,'Retirez d’abord les personnes désignées pour cette fonction.');
    await db.query('DELETE FROM mbc_sites.referent_function WHERE site=$1 AND id::text=$2',[site,body.id]);
    await audit(db,site,user.subject,'remove-referent-function',{label:duty.label});
  } else fail(400,'Modification inconnue.');
  return {ok:true};
}

module.exports = {directory, isCentral, referents, changeReferent, seedFunctions};
