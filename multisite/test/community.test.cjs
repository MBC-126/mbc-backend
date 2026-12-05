const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {dispatch}=require('../api.cjs');
const {hash}=require('../store.cjs');

test('Annonces et trajets des visiteurs restent privés jusqu’à validation locale, y compris au rejeu',async t=>{
  const pg=new PGlite(),origin='https://example.invalid';
  t.after(()=>pg.close());
  await pg.exec(fs.readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));
  await pg.exec(`
    CREATE TABLE announcements (id serial PRIMARY KEY,document_id text,title text,description text,price text,category text,location text,contact_info text,etat text,report_status text,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
    CREATE TABLE carpools (id serial PRIMARY KEY,document_id text,departure_location text,arrival_location text,departure_time timestamptz,trip_type text,available_seats int,meeting_point text,description text,is_recurring bool,etat_covoiturage text,report_status text,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
    INSERT INTO mbc_sites.site(code,name) VALUES ('a','A'),('b','B');
    INSERT INTO mbc_sites.membership VALUES ('a','agent','member'),('a','managerA','manager'),('b','managerB','manager');
    INSERT INTO mbc_sites.visit(subject,site,until) VALUES ('agent','b',current_date+7),('passant','b',current_date+7);`);
  const tokens={};
  for(const name of ['agent','passant','managerA','managerB']) {
    const kind=name.startsWith('manager')?'portal':'mobile';
    const token=tokens[name]=require('node:crypto').randomBytes(32).toString('base64url');
    await pg.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,$4,now(),now()+interval '1 hour')",[hash(token),name,name+'@example.invalid',kind]);
  }
  function call(who,route,body) {
    return pg.transaction(tx=>dispatch({method:body?'POST':'GET',path:'/multisite'+route,request:{body},query:{},
      cookies:{get:()=>who.startsWith('manager')?tokens[who]:undefined},get:k=>k==='origin'?origin:!who.startsWith('manager')?'Bearer '+tokens[who]:''},tx,{origin}));
  }
  const ad={title:'Vélo bleu',description:'Bon état',category:'Autre',price:'35 €',requestId:'annonce-b'};
  const trip={from:'Gare',to:'Accueil',departure:new Date(Date.now()+86400000).toISOString(),seats:2,tripType:'offre',requestId:'trajet-b'};
  // Small ads are sales between people assigned to the base: a visitor cannot publish one, an assigned agent publishes directly.
  await assert.rejects(call('agent','/sites/b/community/marketplace',ad),{status:403});
  assert.equal((await call('agent','/sites/a/community/marketplace',{...ad,requestId:'member-ad'})).state,'published');
  // Trips: published at once, also by a person passing through (decision of the user), nothing for the manager to validate.
  const submit='/sites/b/community/carpools';
  const visitor=await call('agent',submit,{...trip,member:true,state:'published',site:'a'});
  assert.equal(visitor.state,'published');
  assert.deepEqual(await call('agent',submit,trip),visitor);
  assert.equal((await pg.query('SELECT * FROM public.carpools')).rows.length,1);
  assert.equal((await pg.query("SELECT site FROM mbc_sites.content_site WHERE kind='carpools'")).rows[0].site,'b');
  assert.equal((await call('managerB','/sites/b/visitor-posts/carpools')).items.length,0,'rien à valider');
  assert.equal((await call('agent','/sites/a/community/carpools',{...trip,requestId:'member-carpools'})).state,'published');
  await pg.exec(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title) VALUES ('b','agent','infrastructures','r1','confirmed','Salle'),('b','agent','infrastructures','r2','rejected','Salle')`);
  await pg.exec("DELETE FROM mbc_sites.visit WHERE subject='passant'");
  await assert.rejects(call('passant','/sites/b/community/carpools',{...trip,requestId:'sans-declaration'}),{status:403});
  // Declaring a temporary assignment: an end date within 90 days, never on the home base, and it can be ended.
  const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  await assert.rejects(call('passant','/sites/b/visit-plan',{until:day(120)}),{status:400});
  await assert.rejects(call('passant','/sites/b/visit-plan',{until:day(-2)}),{status:400});
  await assert.rejects(call('agent','/sites/a/visit-plan',{until:day(3)}),{status:409});
  assert.deepEqual(await call('passant','/sites/b/visit-plan',{until:day(5)}),{visit:{site:'b',until:day(5)}});
  assert.deepEqual((await call('passant','/me')).visits,[{site:'b',until:day(5)}]);
  assert.equal((await call('passant','/sites/b/community/carpools',{...trip,requestId:'apres-declaration'})).state,'published');
  await call('passant','/sites/b/visit-plan',{end:true});
  assert.deepEqual((await call('passant','/me')).visits,[]);
  const inbox=(await call('agent','/inbox')).items;
  assert.equal(inbox.length,2);
  assert.ok(inbox.every(i=>i.site==='b' && !i.read_at));
  assert.equal((await call('passant','/inbox')).items.length,0);
  await assert.rejects(call('passant','/inbox/read',{id:inbox[0].id}),{status:404});
  await call('agent','/inbox/read',{id:inbox[0].id});
  assert.ok((await call('agent','/inbox')).items[0].read_at);
  await call('passant','/inbox/delete',{id:inbox[1].id});
  await call('passant','/inbox/read',{all:true});
  assert.equal((await call('agent','/inbox')).items.filter(i=>!i.read_at).length,1,'un autre compte ne lit ni ne supprime');
  await call('agent','/inbox/delete',{id:inbox[1].id});
  await call('agent','/inbox/read',{all:true});
  const rest=(await call('agent','/inbox')).items;
  assert.deepEqual([rest.length,rest.every(i=>i.read_at)],[1,true]);
  await pg.exec("UPDATE mbc_sites.site SET active=false WHERE code='b'");
  assert.equal((await call('agent','/inbox')).items.length,0);

});
