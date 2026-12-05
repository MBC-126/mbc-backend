const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {sourceTables}=require('../services.cjs');
const {legacyCatalog}=require('../import-catalog.cjs');

test('Reprise du site historique sur une copie avec vérification du lot exact',async t=>{
  const pg=new PGlite(); t.after(()=>pg.close());
  await pg.exec(fs.readFileSync(join(__dirname,'../schema.sql'),'utf8'));
  await pg.exec("INSERT INTO mbc_sites.site(code,name) VALUES ('ba126','BA 126'),('ba113','BA 113')");
  for(const table of Object.values(sourceTables)){
    await pg.exec(`CREATE TABLE ${table}(document_id text, created_at timestamptz,updated_at timestamptz);
      INSERT INTO ${table} VALUES ('historique','2000-01-01','2000-01-02'),('autre','2000-01-01','2000-01-01'),('recent',now(),now())`);
  }
  for(const kind of Object.keys(sourceTables))await pg.query("INSERT INTO mbc_sites.content_site VALUES ('ba113',$1,'autre')",[kind]);
  const run=approval=>pg.transaction(tx=>legacyCatalog({query:async(sql,args)=>{const r=await tx.query(sql,args);return {...r,rowCount:r.affectedRows};}},'ba126','2000-02-01T00:00:00Z',approval));
  const preview=await run();
  assert.ok(Object.values(preview.counts).every(n=>n===1));
  assert.deepEqual((await pg.query("SELECT * FROM mbc_sites.content_site WHERE site='ba126'")).rows,[]);
  await pg.exec("UPDATE events SET updated_at='2000-01-04' WHERE document_id='historique'");
  await assert.rejects(run(preview.fingerprint),/périmètre/);
  const updated=await run();
  await run(updated.fingerprint);
  assert.ok(Object.values((await run()).counts).every(n=>n===0));
  assert.equal((await pg.query("SELECT * FROM mbc_sites.content_site WHERE site='ba126' AND document_id='historique'")).rows.length,8);
});
