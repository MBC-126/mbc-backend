// Run against a staging copy of the historic single-site database, before importing another site's data.
const {createHash}=require('node:crypto');
const {sourceTables}=require('./services.cjs');
const {audit}=require('./store.cjs');

async function legacyCatalog(db,site,cutoff,approval) {
  if(typeof cutoff!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(cutoff) || !Number.isFinite(Date.parse(cutoff)) ||
      new Date(cutoff).toISOString()!==cutoff.replace('Z','.000Z') || Date.parse(cutoff)>Date.now()) throw new Error('Choisir la date UTC de la copie historique.');
  const {rows:[target]}=await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 FOR SHARE',[site]);
  if(!target)throw new Error('Base inconnue.');
  const digest=createHash('sha256');
  digest.update(JSON.stringify([site,cutoff]));
  const counts={};
  // Keep the candidate set fixed while a batch is applied. New or previously assigned documents are excluded.
  await db.query('CREATE TEMP TABLE mbc_legacy_candidates(kind text,doc text,revision text,PRIMARY KEY(kind,doc)) ON COMMIT DROP');
  for(const [kind,table] of Object.entries(sourceTables)){
    const {rowCount}=await db.query(`INSERT INTO mbc_legacy_candidates
      SELECT $1,r.document_id,max(r.updated_at)::text FROM public.${table} r WHERE r.document_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM mbc_sites.content_site c WHERE c.kind=$1 AND c.document_id=r.document_id)
      AND NOT EXISTS (SELECT 1 FROM mbc_sites.content_proposal p WHERE p.kind=$1 AND p.document_id=r.document_id)
      GROUP BY r.document_id HAVING bool_and(r.created_at IS NOT NULL AND r.created_at<=$2 AND r.updated_at IS NOT NULL AND r.updated_at<=$2)`,
      [kind,cutoff]);
    counts[kind]=rowCount;
  }
  let kind='',doc='';
  for(;;) {
    const {rows}=await db.query('SELECT kind,doc,revision FROM mbc_legacy_candidates WHERE (kind,doc)>($1,$2) ORDER BY kind,doc LIMIT 500',[kind,doc]);
    if(!rows.length)break;
    for(const entry of rows)digest.update(JSON.stringify([entry.kind,entry.doc,entry.revision]));
    ({kind,doc}=rows.at(-1));
  }
  const fingerprint=digest.digest('hex');
  if(approval){
    if(approval!==fingerprint)throw new Error('La copie ou le périmètre a changé. Refaire la prévisualisation.');
    await db.query('INSERT INTO mbc_sites.content_site(site,kind,document_id) SELECT $1,kind,doc FROM mbc_legacy_candidates',[site]);
    await audit(db,site,'staging-import','import-historic-catalog',{cutoff,counts,fingerprint});
  }
  return {site,cutoff,counts,fingerprint,applied:!!approval};
}

async function run(){
  const [mode,site,cutoff,approval]=process.argv.slice(2);
  if(!['preview','apply'].includes(mode) || (mode==='apply'?!/^[a-f0-9]{64}$/.test(approval||''):approval!==undefined)) throw new Error('Utiliser preview <base> <date UTC> ou apply <base> <date UTC> <empreinte>.');
  if(!process.env.MBC_STAGING_COPY_DATABASE_URL) throw new Error('Indiquer la connexion à la copie de recette dans MBC_STAGING_COPY_DATABASE_URL.');
  const db=new (require('pg').Client)({connectionString:process.env.MBC_STAGING_COPY_DATABASE_URL});
  await db.connect();
  try{
    await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const result=await legacyCatalog(db,site,cutoff,approval);
    await db.query('COMMIT');
    console.log(JSON.stringify(result,null,2));
  }catch(e){await db.query('ROLLBACK');throw e;}
  finally{await db.end();}
}
if(require.main===module)run().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={legacyCatalog};
