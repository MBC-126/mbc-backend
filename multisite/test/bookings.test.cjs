const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {dispatch}=require('../api.cjs');
const {hash}=require('../store.cjs');

test('Un agent en visite réserve, suit et annule son créneau sur la bonne base',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(fs.readFileSync(join(__dirname,'../schema.sql'),'utf8'));
  await pg.exec(`
    CREATE TABLE infrastructures(id int PRIMARY KEY,document_id text,name text,is_active bool,published_at timestamptz,is_free_access bool,open_to_visitors bool);
    CREATE TABLE infrastructures_cmps(entity_id int,cmp_id int,component_type text,field text);
    CREATE TABLE components_infrastructure_booking_rules(id int,open_days jsonb,open_hours jsonb,min_duration_min int,max_duration_min int,lead_time_min int,cooldown_min int);
    CREATE TABLE reservations(id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,document_id text,start_time timestamptz,end_time timestamptz,etat_reservation text,rejection_reason text,notes text,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE reservations_infrastructure_lnk(reservation_id int,infrastructure_id int);
    CREATE TABLE reservations_user_lnk(reservation_id int,user_id int);
    CREATE TABLE infrastructure_blackouts(id int,start_at timestamptz,end_at timestamptz);
    CREATE TABLE infrastructure_blackouts_infrastructure_lnk(infrastructure_blackout_id int,infrastructure_id int);
    CREATE TABLE up_users(id int,document_id text,confirmed bool,blocked bool,provider text,is_app_admin bool,first_name text,last_name text,rank text);
    CREATE TABLE infrastructures_managers_lnk(infrastructure_id int,user_id int);
    INSERT INTO mbc_sites.site(code,name,timezone) VALUES ('a','Base A','Europe/Paris'),('b','Base B','America/Guadeloupe');
    INSERT INTO infrastructures VALUES (1,'a-room','Salle A',true,now(),false,false),(2,'b-room','Salle B',true,now(),false,false);
    INSERT INTO mbc_sites.visit(subject,site,until) VALUES ('visitor','b',current_date+10),('other','b',current_date+10);
    INSERT INTO mbc_sites.content_site VALUES ('a','infrastructures','a-room'),('b','infrastructures','b-room');
    INSERT INTO components_infrastructure_booking_rules VALUES (1,'[1,2,3,4,5,6,7]','[{"start":"08:00","end":"10:00"}]',30,120,0,0);
    INSERT INTO infrastructures_cmps VALUES (1,1,'infrastructure.booking-rules','bookingRules'),(2,1,'infrastructure.booking-rules','bookingRules');
    INSERT INTO up_users VALUES (9,'gest-b',true,false,'local',false);
    INSERT INTO infrastructures_managers_lnk VALUES (2,9);
    INSERT INTO mbc_sites.membership VALUES ('a','visitor','member'),('a','managerA','manager'),('b','managerB','manager'),('b','editor','editor');`);
  const tokens={};
  for (const [subject,kind] of Object.entries({visitor:'mobile',other:'mobile',managerA:'portal',managerB:'portal',editor:'portal'})) {
    const token=require('node:crypto').randomBytes(32).toString('base64url');
    tokens[subject]=token;
    await pg.query('INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES($1,$2,$3,$4,now(),now()+interval \'1 hour\')',[hash(token),subject,'test@example.invalid',kind]);
  }
  async function call(who,path,body) {
    const url=new URL(path,'https://test.invalid');
    return pg.transaction(tx=>dispatch({method:body?'POST':'GET',path:'/multisite'+url.pathname,query:Object.fromEntries(url.searchParams),request:{body},
      cookies:{get:()=>tokens[who]},get:k=>k==='origin'?url.origin:k==='authorization'&&['visitor','other'].includes(who)?'Bearer '+tokens[who]:''},
      tx,{origin:url.origin,centralSubjects:[],pushEnabled:true}));
  }
  const tomorrow=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  const slotPath='/sites/b/booking-slots/2?day='+tomorrow;
  // Away from the home base, a place can be booked only once its manager opens it to people passing through.
  await assert.rejects(call('visitor',slotPath),{status:404});
  await pg.exec('UPDATE infrastructures SET open_to_visitors=true WHERE id=2');
  const schedule=await call('visitor',slotPath);
  assert.equal(schedule.slots.length,4);
  assert.equal(new Date(schedule.slots[0].starts).getUTCHours(),12);
  await assert.rejects(call('visitor',slotPath.replace('/b/','/a/')),{status:404});
  const payload=n=>({day:tomorrow,starts:schedule.slots[n].starts,requestId:'operation-'+n,...(n===0?{note:'  Réunion de section  '}:{})});
  const book='/sites/b/book/2';
  const first=await call('visitor',book,payload(0));
  assert.equal((await pg.query('SELECT notes FROM reservations WHERE id=$1',[first.id])).rows[0].notes,'Réunion de section','la note du formulaire historique est transmise au gestionnaire');
  assert.deepEqual(await call('visitor',book,payload(0)),first);
  const alert=(await pg.query("SELECT site,state,title FROM mbc_sites.inbox WHERE subject='strapi:gest-b'")).rows;
  assert.deepEqual(alert.map(r=>[r.site,r.state,r.title]),[['b','requested','Salle B']],'le gestionnaire du lieu est prévenu une seule fois');
  await assert.rejects(call('other',book,payload(0)),{status:409});
  await assert.rejects(call('visitor',book,{...payload(1),requestId:'operation-0'}),{status:409});
  const decision='/sites/b/bookings/'+first.id;
  for (const who of ['managerA','editor','other']) await assert.rejects(call(who,decision,{action:'accept'}),{status:403});
  await assert.rejects(call('other',decision,{action:'cancel'}),{status:404});
  assert.equal((await call('visitor','/sites/a/my-bookings')).items.length,0);
  assert.equal((await call('other','/sites/b/my-bookings')).items.length,0);
  await call('visitor','/device',{token:'appareil-visiteur'});
  await call('other','/device',{token:'appareil-tiers'});
  await call('managerB',decision,{action:'accept'});
  const {deliver}=require('../deliver.cjs');
  const sent=[];
  assert.ok(await pg.transaction(tx=>deliver(tx,async msg=>sent.push(msg))));
  assert.deepEqual(sent.map(msg=>[msg.token,msg.data.site,msg.data.type]),[['appareil-visiteur','b','booking']]);
  assert.equal(await pg.transaction(tx=>deliver(tx,()=>assert.fail('Double envoi'))),false);
  assert.equal((await call('visitor','/sites/b/my-bookings')).items[0].status,'confirmed');
  const second=await call('visitor',book,payload(1));
  await assert.rejects(call('visitor',book,payload(2)),{status:409});
  await pg.query("UPDATE reservations SET start_time=now()-interval '1 hour',end_time=now() WHERE id=$1",[first.id]);
  const third=await call('visitor',book,payload(2));
  await call('visitor','/sites/b/bookings/'+second.id,{action:'cancel'});
  await call('managerB','/sites/b/bookings/'+third.id,{action:'reject',reason:'Salle réquisitionnée'});
  const recent=(await call('visitor','/sites/b/my-bookings')).items;
  assert.deepEqual(recent.map(r=>r.status),['cancelled','rejected']);
  assert.equal(recent[1].reason,'Salle réquisitionnée');
  // A cancellation decided in the historical management screen goes through Strapi, then reaches the requester's bell.
  await pg.query("UPDATE reservations SET etat_reservation='cancelled' WHERE id=$1",[first.id]);
  await pg.transaction(tx=>require('../bookings.cjs').informOwners(tx,first.id));
  await pg.transaction(tx=>require('../bookings.cjs').informOwners(tx,first.id));
  const bell=(await call('visitor','/inbox')).items.filter(i=>i.state==='cancelled');
  assert.deepEqual(bell.map(i=>[i.site,i.title]),[['b','Salle B']]);
  assert.equal((await call('visitor',slotPath)).slots.length,4);
  await pg.query('INSERT INTO infrastructure_blackouts VALUES (1,$1,$2)',[schedule.slots[3].starts,schedule.slots[3].ends]);
  await pg.exec('INSERT INTO infrastructure_blackouts_infrastructure_lnk VALUES (1,2)');
  assert.equal((await call('visitor',slotPath)).slots.length,3);
  await assert.rejects(call('visitor',book,payload(3)),{status:409});
  await pg.exec(`
    CREATE TABLE equipments(id int PRIMARY KEY,document_id text,name text,mode text,quantity int,status text,published_at timestamptz);
    CREATE TABLE materiel_requests(id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,document_id text,type text,status text,start_date timestamp,
      end_date timestamp,message text,decision_reason text,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE materiel_requests_equipment_lnk(materiel_request_id int,equipment_id int);
    CREATE TABLE materiel_requests_requester_lnk(materiel_request_id int,user_id int);
    INSERT INTO equipments VALUES (1,'kit-a','Kit A','both',1,'disponible',now()),(2,'kit-b','Kit B','pret',1,'disponible',now());
    INSERT INTO mbc_sites.content_site VALUES ('a','equipment','kit-a'),('b','equipment','kit-b');
    CREATE TABLE units(id int,document_id text,name text,code text);
    CREATE TABLE equipments_owner_unit_lnk(equipment_id int,unit_id int);
    INSERT INTO units VALUES (1,'u-1','Escadron de soutien','ES');
    INSERT INTO equipments_owner_unit_lnk VALUES (2,1);`);
  // The base sets its own limit of current bookings per person, and whether place managers are exempt.
  await assert.rejects(call('editor','/sites/b/booking-settings',{limit:3,managersExempt:true}),{status:403});
  await assert.rejects(call('managerB','/sites/b/booking-settings',{limit:99,managersExempt:true}),{status:400});
  await call('managerB','/sites/b/booking-settings',{limit:1,managersExempt:false});
  assert.deepEqual((await pg.query("SELECT booking_limit,booking_limit_managers_exempt FROM mbc_sites.site WHERE code='b'")).rows[0],{booking_limit:1,booking_limit_managers_exempt:false});
  // Lending between units concerns people assigned to the base: not even the catalogue while away.
  await assert.rejects(call('visitor','/sites/b/records/equipment'),{status:403});
  await assert.rejects(call('visitor','/sites/b/equipment-availability/2'),{status:403});
  await assert.rejects(call('visitor','/sites/b/request-equipment/2',{type:'pret',from:tomorrow,through:tomorrow,requestId:'en-visite'}),{status:403});
  await pg.exec("INSERT INTO mbc_sites.membership VALUES ('b','visitor','member'),('b','other','member')");
  const free=await call('visitor','/sites/b/equipment-availability/2?from='+tomorrow+'&through='+tomorrow);
  assert.deepEqual(free,{quantity:1,booked:[],used:0,available:true});
  await assert.rejects(call('visitor','/sites/a/equipment-availability/2'),{status:404});
  const loan={type:'pret',from:tomorrow,through:tomorrow,requestId:'equipment-request'};
  await assert.rejects(call('visitor','/sites/a/request-equipment/2',loan),{status:404});
  const route='/sites/b/request-equipment/2';
  await assert.rejects(call('visitor',route,{type:'don',requestId:'invalid-mode'}),{status:400});
  const req=await call('visitor',route,loan);
  assert.deepEqual(await call('visitor',route,loan),req);
  const also=await call('other',route,loan);
  const path='/sites/b/equipment-requests/';
  await assert.rejects(call('other',path+req.id,{action:'accept'}),{status:403});
  await assert.rejects(call('managerA',path+req.id,{action:'accept'}),{status:403});
  await assert.rejects(call('other',path+req.id,{action:'cancel'}),{status:404});
  await call('managerB',path+req.id,{action:'accept'});
  const taken=await call('visitor','/sites/b/equipment-availability/2?from='+tomorrow+'&through='+tomorrow);
  assert.deepEqual([taken.available,taken.booked],[false,[{first_day:tomorrow,last_day:tomorrow}]],'la fiche montre la période prêtée');
  await assert.rejects(call('managerB',path+also.id,{action:'accept'}),{status:409});
  await assert.rejects(call('visitor',route,{...loan,requestId:'unavailable'}),{status:409});
  await call('managerB',path+req.id,{action:'handover'});
  await assert.rejects(call('visitor',path+req.id,{action:'cancel'}),{status:409});
  await call('managerB',path+req.id,{action:'return'});
  const mine=(await call('visitor','/sites/b/my-equipment')).items[0];
  assert.deepEqual([mine.status,mine.owner_unit,mine.equipment_id],['rendu','Escadron de soutien',2]);
  assert.equal((await call('visitor','/sites/a/my-equipment')).items.length,0);
  await call('managerB',path+also.id,{action:'reject',reason:'Matériel en maintenance'});
  assert.equal((await call('other','/sites/b/my-equipment')).items[0].reason,'Matériel en maintenance');

  await pg.exec(`
    CREATE TABLE announcements (id int PRIMARY KEY,document_id text,title text,description text,etat text,report_status text,expiration_date timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE carpools (id int PRIMARY KEY,document_id text,departure_location text,arrival_location text,description text,etat_covoiturage text,report_status text,is_recurring bool,departure_time timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE moderation_reports (id serial PRIMARY KEY,document_id text,target_type text,target_id text,reason text,status text,resolved_at timestamptz,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE moderation_reports_reporter_lnk(moderation_report_id int,user_id int);
    INSERT INTO announcements VALUES(1,'bike','Vélo','Occasion','disponible','none',null,now(),now());
    INSERT INTO mbc_sites.content_site VALUES('b','marketplace','bike');`);
  const signal={id:1,reason:'Information à vérifier'};
  await assert.rejects(call('visitor','/sites/a/reports/marketplace',signal),{status:404});
  const report=await call('visitor','/sites/b/reports/marketplace',signal);
  assert.deepEqual(await call('visitor','/sites/b/reports/marketplace',signal),report);
  assert.equal((await call('managerA','/sites/a/moderation')).items.length,0);
  const review=(await call('managerB','/sites/b/moderation')).items[0];
  const decisionBody={kind:review.kind,revision:review.revision,action:'remove'};
  await assert.rejects(call('managerA','/sites/a/moderation/'+report.id,decisionBody),{status:409});
  await assert.rejects(call('visitor','/sites/b/moderation/'+report.id,decisionBody),{status:403});
  await pg.exec("UPDATE announcements SET updated_at=updated_at+interval '1 second'");
  await assert.rejects(call('managerB','/sites/b/moderation/'+report.id,decisionBody),{status:409});
  const fresh=(await call('managerB','/sites/b/moderation')).items[0];
  await call('managerB','/sites/b/moderation/'+report.id,{...decisionBody,revision:fresh.revision});
  assert.equal((await pg.query('SELECT etat FROM announcements')).rows[0].etat,'supprimée');
  assert.equal((await call('managerB','/sites/b/moderation')).items.length,0);

});
