const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {JSDOM} = require('jsdom');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

const files = name => readFileSync(join(__dirname,'..',name),'utf8');
const origin = 'https://portal.example.invalid';

test('Rattacher une fiche depuis le portail et la consulter sur la base choisie', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(files('schema.sql'));
  await pg.exec(files('schema.sql'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A'),('b','Base B');
    CREATE TABLE emergency_contacts(id int PRIMARY KEY, document_id text, title text, number text, published_at timestamptz, updated_at timestamptz);
    INSERT INTO emergency_contacts SELECT i,'doc-'||i,'Accueil '||i,'Poste '||i,now(),now() FROM generate_series(1,25) i;
    UPDATE emergency_contacts SET published_at=NULL WHERE id=24;
    INSERT INTO mbc_sites.content_site VALUES ('b','contacts','doc-25');
    INSERT INTO mbc_sites.membership VALUES ('a','central','manager'),('a','local','manager'),('b','other','manager'),('a','editor','editor');`);
  const tokens = {};
  for (const name of ['central','local','other','editor','mobile']) {
    const token = randomBytes(32).toString('base64url');
    tokens[name] = token;
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires)
      VALUES ($1,$2,'user@example.invalid',$3,now(),now()+interval '1 hour')`,
      [hash(token),name,name === 'mobile' ? 'mobile' : 'portal']);
  }
  function call(who,path,body) {
    const url = new URL(path,origin);
    const ctx = {path:'/multisite'+url.pathname,query:Object.fromEntries(url.searchParams),method:body ? 'POST':'GET',
      request:{body},cookies:{get:()=>tokens[who]},get:name=> name === 'origin' ? origin : name === 'authorization' && who === 'mobile' ? 'Bearer '+tokens[who] : ''};
    return pg.transaction(tx => dispatch(ctx,{query:async(sql,args)=>{
      const result = await tx.query(sql,args);
      return {...result,rowCount:result.affectedRows};
    }},{origin,centralSubjects:['central']}));
  }
  async function open(who) {
    const dom = new JSDOM(files('web/index.html'),{url:origin+'/multisite/',runScripts:'outside-only'});
    t.after(()=>dom.window.close());
    dom.window.fetch = async (url,opts) => {
      try {
        const data=await call(who,url.slice('/multisite'.length),opts?.body ? JSON.parse(opts.body) : undefined);
        return {ok:true,json:()=>data};
      } catch(error) { return {ok:false,json:()=>({error:error.message})}; }
    };
    await dom.window.eval(files('web/portal.js'));
    const doc=dom.window.document;
    const control=label=>[...doc.querySelectorAll('label')].find(e=>e.firstChild.textContent===label)?.querySelector('input,select');
    const click=async text=>{
      const buttons=[...doc.querySelectorAll('button')].filter(e=>e.textContent===text && !e.closest('[hidden]'));
      assert.equal(buttons.length,1,text);
      await buttons[0].onclick();
      assert.equal(doc.querySelector('#status').textContent,'');
    };
    const go=async group=>{
      const tab=[...doc.querySelectorAll('#menu button')].find(e=>e.dataset.group===group);
      assert.ok(tab,group);
      await tab.onclick();
    };
    const reload=()=>doc.querySelector('#site').onchange();
    return {doc,control,click,go,reload};
  }
  const endpoint='/sites/a/content-candidates/contacts';
  for (const who of ['mobile','editor','local']) await assert.rejects(call(who,endpoint),{status:403});
  const first=await call('central',endpoint);
  assert.equal(first.items.length,20);
  assert.equal(first.items[0].row_id,23);
  assert.deepEqual((await call('central',endpoint+'?before='+first.next)).items.map(x=>x.row_id),[3,2,1]);
  await pg.exec(`CREATE TABLE infrastructures(id int PRIMARY KEY,document_id text,name text);
    CREATE TABLE equipments(LIKE infrastructures INCLUDING ALL);
    INSERT INTO infrastructures VALUES (1,'a-room','Salle A'),(2,'b-room','Salle B'),(3,'old-room','Sans base');
    INSERT INTO equipments VALUES (1,'a-kit','Kit A'),(2,'b-kit','Kit B');
    INSERT INTO mbc_sites.content_site VALUES ('a','infrastructures','a-room'),('b','infrastructures','b-room'),
      ('a','equipment','a-kit'),('b','equipment','b-kit');
    CREATE TABLE reservations(id int PRIMARY KEY,etat_reservation text,start_time timestamptz,end_time timestamptz,notes text);
    CREATE TABLE IF NOT EXISTS up_users(id int,document_id text,first_name text,last_name text,rank text);
    CREATE TABLE reservations_user_lnk(reservation_id int,user_id int);
    CREATE TABLE materiel_requests_requester_lnk(materiel_request_id int,user_id int);
    CREATE TABLE moderation_reports(id serial PRIMARY KEY,document_id text,target_type text,target_id text,reason text,status text,updated_at timestamptz);
    CREATE TABLE IF NOT EXISTS announcements(id int PRIMARY KEY,document_id text,title text,description text,etat text,report_status text,expiration_date timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE IF NOT EXISTS carpools(id int PRIMARY KEY,document_id text,departure_location text,arrival_location text,description text,etat_covoiturage text,report_status text,is_recurring bool,departure_time timestamptz,updated_at timestamptz,published_at timestamptz);
    INSERT INTO reservations SELECT i,'pending',now(),now()+interval '1 hour' FROM generate_series(1,35) i;
    UPDATE reservations SET end_time=now() WHERE id=32;
    UPDATE reservations SET etat_reservation='confirmed' WHERE id=33;
    CREATE TABLE reservations_infrastructure_lnk(reservation_id int,infrastructure_id int);
    INSERT INTO reservations_infrastructure_lnk SELECT id,CASE id WHEN 34 THEN 2 WHEN 35 THEN 3 ELSE 1 END FROM reservations;
    CREATE TABLE materiel_requests(id int PRIMARY KEY,status text,start_date timestamptz,end_date timestamptz,type text);
    INSERT INTO materiel_requests VALUES (1,'demande',null,null,'don'),(2,'demande',now(),null,'pret'),(3,'rendu',null,null,'pret');
    CREATE TABLE materiel_requests_equipment_lnk(materiel_request_id int,equipment_id int);
    ALTER TABLE materiel_requests ADD COLUMN message text,ADD COLUMN decision_reason text,ADD COLUMN created_at timestamptz;
    CREATE TABLE units(id int,name text);CREATE TABLE equipments_owner_unit_lnk(equipment_id int,unit_id int);
    INSERT INTO materiel_requests_equipment_lnk VALUES (1,1),(2,2),(3,1)`);
  const central=await open('central');
  await central.go('Administration');
  central.control('Base destinataire').value='a';
  central.control('Rubrique').value='contacts';
  central.control('Titre ou identifiant du document').value='doc-12';
  await central.click('Rechercher');
  await central.click('Proposer à Base A');
  const pending=(await call('local','/sites/a/desk')).contentProposals;
  assert.equal(pending.length,1);
  const decide='/sites/a/content-proposals/'+pending[0].id;
  assert.deepEqual((await call('mobile','/sites/a/services/contacts')).items,[]);
  await assert.rejects(call('editor',decide,{action:'accept'}),{status:403});
  await assert.rejects(call('central',decide,{action:'accept'}),{status:403});
  await assert.rejects(call('other',decide,{action:'accept'}),{status:403});
  await assert.rejects(call('other',decide.replace('/a/','/b/'),{action:'accept'}),{status:409});
  const local=await open('local');
  const queue='/sites/a/pending-requests/';
  for (const who of ['other','editor','mobile']) await assert.rejects(call(who,queue+'reservations'),{status:403});
  const reservations=await call('local',queue+'reservations');
  assert.equal(reservations.items.length,30);
  assert.ok(reservations.items.every(item=>item.name==='Salle A'));
  assert.equal(reservations.items[0].id,31);
  assert.deepEqual((await call('local',queue+'reservations?before='+reservations.next)).items.map(item=>item.id),[1]);
  assert.deepEqual((await call('other','/sites/b/pending-requests/equipment')).items.map(item=>item.name),['Kit B']);
  // Every decision of the base sits in one queue: bookings, lending and the record proposed by the central administration.
  await local.reload();
  await local.go('À traiter');
  const todo=[...local.doc.querySelectorAll('section[data-group="À traiter"]')].map(s=>s.textContent).join(' ');
  assert.match(todo,/Salle A/);
  assert.match(todo,/Kit A/);
  assert.match(local.doc.querySelector('#menu').textContent,/À traiter\d+/);
  await local.click('Afficher sur la base');
  local.control('Rubrique').value='contacts';
  await local.control('Rubrique').onchange();
  assert.match(local.doc.querySelector('#desk').textContent,/Poste 12/);
  assert.deepEqual((await call('mobile','/sites/a/services/contacts')).items.map(x=>x.title),['Accueil 12']);
  assert.deepEqual((await call('mobile','/sites/b/services/contacts')).items.map(x=>x.title),['Accueil 25']);
  await assert.rejects(call('local',decide,{action:'accept'}),{status:409});

  const candidate=(await call('central',endpoint+'?search=doc-20')).items[0];
  const body={documentId:candidate.document_id,revision:candidate.revision};
  const {id}=await call('central',endpoint,body);
  await assert.rejects(call('central',endpoint.replace('/a/','/b/'),body),{status:409});
  await pg.exec("UPDATE emergency_contacts SET updated_at=now()+interval '1 second',title='Accueil modifié' WHERE id=20");
  const review='/sites/a/content-proposals/'+id;
  await assert.rejects(call('local',review,{action:'accept'}),{status:409});
  await call('local',review,{action:'reject'});
  assert.equal((await call('central',endpoint+'?search=doc-20')).items.length,1);
  const {rows}=await pg.query("SELECT action,actor FROM mbc_sites.audit WHERE site='a' ORDER BY id");
  assert.deepEqual(rows.map(x=>[x.action,x.actor]),[['propose-content','central'],['accept-content','local'],['propose-content','central'],['reject-content','local']]);
  await pg.exec("UPDATE mbc_sites.session SET strong_at=now()-interval '15 minutes' WHERE subject='central'");
  assert.equal((await call('central',endpoint+'?search=doc-20')).items.length,1,'pas de nouvelle connexion au bout de 15 minutes');
  await pg.exec("UPDATE mbc_sites.session SET strong_at=now()-interval '9 hours' WHERE subject='central'");
  await assert.rejects(call('central',endpoint),{status:403});
});
