const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const {attachContent, readService} = require('../services.cjs');

test('Une visite conserve la portée, la visibilité et la pagination des fiches', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','A'),('b','B');
    CREATE TABLE emergency_contacts(id integer PRIMARY KEY, document_id text, title text, number text, published_at timestamptz);
    INSERT INTO emergency_contacts SELECT i,i::text,'Contact '||i,'Poste '||i,now() FROM generate_series(1,35) i;
    UPDATE emergency_contacts SET published_at=NULL WHERE id=34;
    INSERT INTO mbc_sites.content_site SELECT 'a','contacts',i::text FROM generate_series(1,32) i;`);
  const db = {async query(sql,args) {
    const result = await pg.query(sql,args);
    return {...result,rowCount:result.affectedRows};
  }};
  await attachContent(db,'b','contacts','33');
  await attachContent(db,'b','contacts','33');
  await assert.rejects(attachContent(db,'a','contacts','33'),/autre base/);
  await attachContent(db,'a','contacts','34');
  await assert.rejects(attachContent(db,'a','contacts','absent'),/absent/);
  const first = await readService(db,'a','contacts');
  assert.equal(first.items.length,30);
  assert.equal(first.next,3);
  assert.deepEqual((await readService(db,'a','contacts',undefined,'contACT 17')).items.map(x=>x.id),[17]);
  assert.equal((await readService(db,'a','contacts',undefined,'Contact 33')).items.length,0);
  assert.equal((await readService(db,'a','contacts',undefined,'%')).items.length,0);
  const last = await readService(db,'a','contacts',first.next);
  assert.deepEqual(last.items.map(x=>x.id),[2,1]);
  assert.equal(last.next,null);
  assert.deepEqual((await readService(db,'b','contacts')).items.map(x=>x.id),[33]);
  assert.deepEqual(first.items.map(x=>x.id),Array.from({length:30},(_,i)=>32-i));
  await assert.rejects(readService(db,'a','contacts','-1'),{status:400});
  await assert.rejects(readService(db,'a','moderation'),{status:404});
  await pg.exec("UPDATE mbc_sites.site SET active=false WHERE code='a'");
  await assert.rejects(readService(db,'a','contacts'),{status:404});
});

test('Une alerte ciblée, expirée ou inactive reste hors du catalogue général', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync(join(__dirname,'../schema.sql'),'utf8'));
  await db.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','A');
    CREATE TABLE emergency_alerts(id int, document_id text, title text, message text, severity text,
      category text, is_active boolean, expires_at timestamptz, target_units jsonb, published_at timestamptz);
    INSERT INTO emergency_alerts SELECT i,i::text,'Alerte '||i,'Exemple','low','autre',i<>4,
      CASE WHEN i=3 THEN now()-interval '1 day' END,
      CASE WHEN i=2 THEN '["unite"]'::jsonb ELSE '[]'::jsonb END,now() FROM generate_series(1,4) i;
    INSERT INTO mbc_sites.content_site SELECT 'a','alerts',i::text FROM generate_series(1,4) i;`);
  const page = await readService(db,'a','alerts');
  assert.deepEqual(page.items.map(x=>x.title),['Alerte 1']);
  assert.deepEqual(page.items[0].details,{'Catégorie':'autre','Gravité':'low'});
});
