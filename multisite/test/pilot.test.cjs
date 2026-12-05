const {
  test,
  before,
  after
} = require('node:test');
const assert = require('node:assert/strict');
const {
  readFileSync
} = require('node:fs');
const {
  join
} = require('node:path');
const {
  randomBytes,
  generateKeyPairSync
} = require('node:crypto');
const workerKey = generateKeyPairSync('ed25519');
const {
  dispatch
} = require('../api.cjs');
const {
  hash
} = require('../store.cjs');
const {
  strongTime,
  challenge
} = require('../auth.cjs');
const secret = () => randomBytes(32).toString('base64url');
const origin = 'https://example.invalid';
const keys = {
  a: secret(),
  b: secret(),
  author: secret(),
  reviewer: secret(),
  other: secret(),
  member: secret(),
  newcomer: secret()
};
let pg, db;
before(async () => {
  const {
    PGlite
  } = require('@electric-sql/pglite');
  pg = new PGlite();
  db = {
    query: async (sql, args) => {
      const r = await pg.query(sql, args);
      return {
        ...r,
        rowCount: r.affectedRows
      };
    }
  };
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec("INSERT INTO mbc_sites.site VALUES ('a','Base A'),('b','Base B');");
  for (const site of ['a', 'b']) await db.query('INSERT INTO mbc_sites.mail_source VALUES ($1,$2,$3,$4,true)', [hash(keys[site]), site, 'mess@intradef.gouv.fr', workerKey.publicKey.export({
    format: 'jwk'
  }).x]);
  for (const [name, site, role] of [['author', 'a', 'manager'], ['reviewer', 'a', 'editor'], ['other', 'b', 'manager'], ['member', 'a', 'member'], ['newcomer', null, null]]) {
    if (site) await db.query('INSERT INTO mbc_sites.membership VALUES ($1,$2,$3)', [site, name, role]);
    await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,$4,now(),now()+interval '1 hour')", [hash(keys[name]), name, name + '@example.invalid', ['member', 'newcomer'].includes(name) ? 'mobile' : 'portal']);
  }
});
after(async () => {
  await pg?.close();
});

async function call(path, name, body, from = origin) {
  if (path === '/mail/menus' && !body.receipt) {
    const {
      signMailReceipt
    } = await import('../cloudflare/mail-receipt.mjs');
    body = {
      ...body,
      receipt: await signMailReceipt({
        site: name,
        sender: body.sender,
        messageId: body.messageId
      }, workerKey.privateKey.export({
        format: 'jwk'
      }))
    };
  }
  const mobile = ['member', 'newcomer', 'a', 'b'].includes(name);
  const ctx = {
    method: body ? 'POST' : 'GET',
    path: '/multisite' + path,
    query: {},
    request: {
      body
    },
    get: k => k === 'origin' ? from : k === 'authorization' && mobile ? 'Bearer ' + keys[name] : '',
    cookies: {
      get: () => mobile ? undefined : keys[name],
      set: () => {}
    }
  };
  await pg.exec('BEGIN');
  try {
    const r = await dispatch(ctx, db, {
      origin
    });
    await pg.exec('COMMIT');
    return r;
  } catch (e) {
    await pg.exec('ROLLBACK');
    throw e;
  }
}
const day = new Date().toISOString().slice(0, 10);
const mail = {
  sender: 'mess@intradef.gouv.fr',
  messageId: '<menu-1>',
  date: day,
  meal: 'Ravioles'
};
test('annuaire local consultable en visite, administré par le responsable de la base', async () => {
  const {functions:list} = await call('/sites/a/referents','author');
  assert.deepEqual(list.map(f=>f.label),['Président des Officiers','Président des Sous-Officiers','Président des Militaires du Rang','Référent Mixité']);
  const mixite = list[3].id;
  const entry = {action:'appoint',subject:'member',name:'Camille Test',functionId:mixite};
  await assert.rejects(call('/sites/a/referents','member',entry),{status:403});
  await assert.rejects(call('/sites/a/referents','other',entry),{status:403});
  await assert.rejects(call('/sites/a/referents','reviewer',entry),{status:403});
  await assert.rejects(call('/sites/a/referents','author',{...entry,subject:'other'}),{status:409});
  await call('/sites/a/referents','author',entry);
  await call('/sites/a/referents','author',entry);
  await call('/sites/a/referents','author',{...entry,subject:'reviewer',name:'Alex Test'});
  const {functions} = await call('/sites/a/referents','newcomer');
  assert.deepEqual(functions.map(f=>[f.label,f.people.map(p=>p.name)]),[['Référent Mixité',['Alex Test','Camille Test']]]);
  const {id} = functions[0].people[1];
  assert.deepEqual(functions[0].people[1],{id,name:'Camille Test',mine:false});
  assert.deepEqual((await call('/sites/b/referents','newcomer')).functions,[]);
  await assert.rejects(call('/sites/b/referents','other',{action:'remove',id}),{status:404});
  await assert.rejects(call('/sites/a/referents','author',{action:'remove-function',id:mixite}),{status:409});
  await call('/sites/a/referents','author',{action:'add-function',label:'Référent Handicap'});
  await assert.rejects(call('/sites/a/referents','author',{action:'add-function',label:'référent handicap'}),{status:409});
  assert.equal((await call('/sites/a/referents','author')).functions.at(-1).label,'Référent Handicap');
  await call('/sites/a/referents','author',{action:'remove',id});
  await call('/sites/a/referents','author',{action:'remove',id:functions[0].people[0].id});
  await call('/sites/a/referents','author',{action:'remove-function',id:mixite});
  assert.equal((await call('/sites/a/referents','author')).functions.length,4);
  assert.deepEqual((await call('/sites/a/referents','member')).functions,[]);
});
test('Dépôt idempotent, publication locale, corrections versionnées et menus indépendants', async () => {
  const a = await call('/mail/menus', 'a', mail),
    b = await call('/mail/menus', 'b', {
      ...mail,
      meal: 'Poisson'
    });
  assert.notEqual(a.id, b.id);
  assert.equal((await call('/mail/menus', 'a', mail)).id, a.id);
  await assert.rejects(call('/mail/menus', 'a', {
    ...mail,
    sender: 'autre@intradef.gouv.fr'
  }), {
    status: 403
  });
  assert.deepEqual((await call('/sites/a/feed', 'member')).menus, []);
  await assert.rejects(call('/sites/b/feed', 'member'), {
    status: 403
  });
  await assert.rejects(call('/sites/a/menus/' + a.id, 'member', {
    action: 'publish',
    version: 1
  }), {
    status: 403
  });
  await assert.rejects(call('/sites/b/menus/' + a.id, 'other', {
    action: 'publish',
    version: 1
  }), {
    status: 404
  });
  await call('/sites/a/menus/' + a.id, 'author', {
    action: 'save',
    meal: 'Ravioles et salade',
    version: 1
  });
  await assert.rejects(call('/sites/a/menus/' + a.id, 'author', {
    action: 'publish',
    version: 1
  }), {
    status: 409
  });
  await call('/sites/a/menus/' + a.id, 'author', {
    action: 'publish',
    version: 2
  });
  await call('/sites/b/menus/' + b.id, 'other', {
    action: 'publish',
    version: 1
  });
  assert.equal((await call('/sites/a/feed', 'member')).menus[0].meal, 'Ravioles et salade');
  assert.equal((await call('/sites/b/feed', 'other')).menus[0].meal, 'Poisson');
  const newer = await call('/mail/menus', 'a', {
    ...mail,
    messageId: 'replacement'
  });
  await assert.rejects(call('/sites/a/menus/' + newer.id, 'author', {
    action: 'publish',
    version: 1
  }), {
    status: 409
  });
  await call('/sites/a/menus/' + newer.id, 'author', {
    action: 'publish',
    version: 1,
    previousId: a.id
  });
  assert.equal((await call('/sites/a/desk', 'author')).drafts.length, 0);
});
test('Annonce publiée directement par son auteur, sans deuxième relecture', async () => {
  const n = await call('/sites/a/notices', 'author', {
    title: 'Horaires',
    body: 'Lundi'
  });
  assert.equal((await call('/sites/a/feed', 'member')).notices[0].body, 'Lundi');
  assert.equal((await call('/sites/b/feed', 'other')).notices.length, 0);
  await assert.rejects(call('/sites/a/notices/' + n.id, 'reviewer', {action: 'publish', version: 1}), {status: 409});
});
test('Demande, affectation et révocation immédiate', async () => {
  await call('/sites/b/access', 'newcomer', {});
  await assert.rejects(call('/sites/b/feed', 'newcomer'), {
    status: 403
  });
  assert.equal((await call('/sites/b/requests', 'other'))[0].subject, 'newcomer');
  await call('/sites/b/requests', 'other', {
    subject: 'newcomer',
    action: 'accept'
  });
  assert.deepEqual((await call('/me', 'newcomer')).sites.map(s => s.code), ['b']);
  await db.query("DELETE FROM mbc_sites.membership WHERE subject='newcomer'");
  await assert.rejects(call('/sites/b/feed', 'newcomer'), {
    status: 403
  });
});
test('MFA récente exigée, ticket mobile lié au téléphone et consommé une seule fois', async () => {
  const claims = {
    acr: 'eidas1-mfa',
    amr: ['pop'],
    auth_time: Math.floor(Date.now() / 1000)
  };
  assert.ok(strongTime(claims));
  for (const c of [{
    ...claims,
    amr: ['mail']
  }, {
    ...claims,
    acr: 'eidas1'
  }, {
    ...claims,
    auth_time: 0
  }]) assert.throws(() => strongTime(c), {
    status: 403
  });
  const ticket = secret(),
    verifier = secret();
  await db.query("INSERT INTO mbc_sites.ticket VALUES ($1,$2,'member','',now()+interval '1 minute')", [hash(ticket), challenge(verifier)]);
  await assert.rejects(call('/auth/exchange', 'member', {
    ticket,
    verifier: secret()
  }), {
    status: 401
  });
  assert.ok((await call('/auth/exchange', 'member', {
    ticket,
    verifier
  })).token);
  await assert.rejects(call('/auth/exchange', 'member', {
    ticket,
    verifier
  }), {
    status: 401
  });
});
test('Diffusion limitée aux appareils encore habilités et sans envoi doublé après succès', async () => {
  const {
    deliver
  } = require('../deliver.cjs');
  const enabledCall = async (path, name, body) => {
    const mobile = ['member', 'newcomer'].includes(name);
    return dispatch({
      method: 'POST',
      path: '/multisite' + path,
      request: {
        body
      },
      cookies: {
        get: () => keys[name]
      },
      get: k => k === 'origin' ? origin : k === 'authorization' && mobile ? 'Bearer ' + keys[name] : ''
    }, db, {
      origin,
      pushEnabled: true
    });
  };
  await enabledCall('/device', 'member', {
    token: 'device-a'
  });
  await enabledCall('/device', 'newcomer', {
    token: 'device-b'
  });
  const n = await enabledCall('/sites/a/notices', 'author', {
    title: 'Exercice fictif', sendPush: true, showNotice: true,
    body: 'Texte de test'
  });
  const queued = await db.query('SELECT device FROM mbc_sites.delivery WHERE notice=$1', [n.id]);
  assert.deepEqual(queued.rows, [{
    device: 'device-a'
  }]);
  await db.query("DELETE FROM mbc_sites.membership WHERE subject='member'");
  assert.equal(await deliver(db, () => assert.fail('Envoi après révocation')), false);
  await db.query("INSERT INTO mbc_sites.membership VALUES ('a','member','member')");
  // Reassignment after logout must not deliver a predecessor's queued push.
  await enabledCall('/device', 'newcomer', {
    token: 'device-a'
  });
  assert.equal(await deliver(db, () => assert.fail('Envoi au mauvais compte')), false);
  await enabledCall('/device', 'member', {
    token: 'device-a'
  });
  let sends = 0;
  assert.ok(await deliver(db, async msg => {
    assert.equal(msg.token, 'device-a');
    sends++;
  }));
  assert.equal(await deliver(db, () => assert.fail('Double livraison')), false);
  assert.equal(sends, 1);
});
test('Délégations limitées au gestionnaire de base et révocation', async () => {
  await assert.rejects(call('/sites/a/members', 'reviewer', {
    subject: 'member',
    role: 'editor'
  }), {
    status: 403
  });
  await call('/sites/a/members', 'author', {
    subject: 'member',
    role: 'editor'
  });
  assert.equal((await call('/me', 'member')).sites[0].role, 'editor');
  await assert.rejects(call('/sites/a/members', 'author', {
    subject: 'member',
    role: 'manager'
  }), {
    status: 403
  });
  await call('/sites/a/members', 'author', {
    subject: 'member',
    role: 'revoke'
  });
  assert.equal((await call('/me', 'member')).sites.length, 0);
});
test('Reprise historique rejouable en brouillons, sans modifier les menus Strapi', async () => {
  await pg.exec("CREATE TABLE public.daily_menus (id int,date date,entree text,plat text,dessert text,is_active bool); INSERT INTO public.daily_menus VALUES (1,current_date,'Entrée','Plat','Dessert',true)");
  const sql = readFileSync(join(__dirname, '../import-menus.sql'), 'utf8');
  assert.equal((await db.query(sql, ['a'])).rowCount, 1);
  assert.equal((await db.query(sql, ['a'])).rowCount, 0);
  assert.equal((await db.query(sql, ['b'])).rowCount, 0);
  const {
    rows: [draft]
  } = await db.query("SELECT meal,status FROM mbc_sites.draft WHERE sender='legacy-import'");
  assert.deepEqual(draft, {
    meal: 'Entrée\nPlat\nDessert',
    status: 'pending'
  });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.daily_menus')).rows[0].n, 1);
});
test('Callback OIDC lié au fournisseur, à l’application et au navigateur initiateur', async () => {
  const {
    generateKeyPair,
    SignJWT
  } = require('jose');
  const {
    publicKey,
    privateKey
  } = await generateKeyPair('ES256');
  const {
    verifyIdentity
  } = require('../auth.cjs');
  const cfg = {
    issuer: 'https://test.invalid/api/v2',
    clientId: 'mbc-test'
  };
  const token = await new SignJWT({
    nonce: 'unique'
  }).setProtectedHeader({
    alg: 'ES256'
  }).setIssuedAt().setSubject('agent-test').setAudience(cfg.clientId).setIssuer(cfg.issuer).setExpirationTime('5m').sign(privateKey);
  assert.equal((await verifyIdentity(token, publicKey, cfg, 'unique')).sub, 'agent-test');
  await assert.rejects(verifyIdentity(token, publicKey, cfg, 'ancien'), {
    status: 401
  });
  await assert.rejects(verifyIdentity(token, publicKey, {
    ...cfg,
    clientId: 'autre'
  }, 'unique'), {
    status: 401
  });
  await assert.rejects(verifyIdentity(token, publicKey, {
    ...cfg,
    issuer: 'https://autre.invalid'
  }, 'unique'), {
    status: 401
  });
});
test('Le jeton n8n seul ne permet pas de fabriquer une provenance Intr@def', async () => {
  const {
    signMailReceipt
  } = await import('../cloudflare/mail-receipt.mjs');
  const event = {
    site: 'a',
    sender: mail.sender,
    messageId: mail.messageId
  };
  const jwk = workerKey.privateKey.export({
    format: 'jwk'
  });
  const receipt = await signMailReceipt(event, jwk);
  await assert.rejects(call('/mail/menus', 'a', {
    ...mail,
    messageId: 'autre',
    receipt
  }), {
    status: 403
  });
  await assert.rejects(call('/mail/menus', 'b', {
    ...mail,
    receipt
  }), {
    status: 403
  });
  await assert.rejects(call('/mail/menus', 'a', {
    ...mail,
    receipt: {}
  }), {
    status: 403
  });
  const stale = await signMailReceipt(event, jwk, Date.now() - 3600000);
  await assert.rejects(call('/mail/menus', 'a', {
    ...mail,
    receipt: stale
  }), {
    status: 403
  });
});
test('Les modules et le fuseau horaire sont propres à chaque base', async () => {
  await call('/sites/a/settings', 'author', {
    timezone: 'Europe/Paris',
    menusEnabled: false,
    noticesEnabled: false
  });
  const a = await call('/sites/a/feed', 'author');
  const {sessionExpiresAt, ...feed} = a;
  assert.ok(sessionExpiresAt > Date.now());
  assert.deepEqual(feed, {
    menus: [],
    notices: [],
    menusEnabled: false
  });
  assert.equal((await call('/sites/b/feed', 'other')).menus.length, 1);
  await assert.rejects(call('/mail/menus', 'a', mail), {
    status: 403
  });
  await assert.rejects(call('/sites/a/notices', 'reviewer', {
    title: 'Titre',
    body: 'Texte'
  }), {
    status: 403
  });
});
test('Ouverture et suspension centrales sans privilèges de lecture implicites', async () => {
  const {directory} = require('../directory.cjs');
  const central = {subject:'central',kind:'portal',strong_at:new Date()};
  const config = {centralSubjects:['central']};
  await assert.rejects(directory(db,config,{...central,subject:'author'},'GET',{}),{status:403});
  await directory(db,config,central,'POST',{action:'create',code:'c',name:'Base C'});
  await assert.rejects(call('/sites/c/access','newcomer',{}),{status:404});
  await directory(db,config,central,'POST',{action:'open',code:'c'});
  await call('/sites/c/access','newcomer',{});
  await assert.rejects(directory(db,config,central,'POST',{action:'appoint',code:'c',subject:'newcomer'}),{status:409});
  await call('/sites/c/management-access','author',{role:'editor'});
  await assert.rejects(directory(db,config,central,'POST',{action:'appoint',code:'c',subject:'author'}),{status:409});
  await call('/sites/c/management-access','reviewer',{});
  assert.equal((await directory(db,config,central,'GET',{})).candidates.some(r=>r.site==='c' && r.subject==='reviewer'),true);
  await directory(db,config,central,'POST',{action:'appoint',code:'c',subject:'reviewer'});
  assert.equal((await call('/me','reviewer')).sites.find(s=>s.code==='c').role,'manager');
  assert.deepEqual((await call('/sites/c/editor-requests','reviewer')).map(row=>row.subject),['author']);
  await call('/sites/c/editor-requests','reviewer',{action:'accept',subject:'author'});
  assert.equal((await call('/me','author')).sites.find(s=>s.code==='c').role,'editor');
  await directory(db,config,central,'POST',{action:'remove-manager',code:'c',subject:'reviewer'});
  assert.equal((await call('/me','reviewer')).sites.find(s=>s.code==='c').role,'member');
  await directory(db,config,central,'POST',{action:'suspend',code:'c'});
  await assert.rejects(call('/sites/c/feed','newcomer'),{status:403});
  const me=await call('/me','newcomer');
  assert.ok(me.closedSites.some(s=>s.code==='c') && !me.openSites.some(s=>s.code==='c'),'une base fermée reste listée, à part, sans être consultable');
});

test('Une enveloppe éditoriale signée donne un seul brouillon et une diffusion choisie par deux agents',async()=>{
  await call('/sites/a/settings','author',{timezone:'Europe/Paris',menusEnabled:true,noticesEnabled:true});
  const workflow=require('../n8n/publications-pilote.json');
  const {signPublicationReceipt}=await import('../cloudflare/mail-receipt.mjs');
  const credential=secret(), sender='communication@intradef.gouv.fr';
  await db.query('INSERT INTO mbc_sites.mail_source(token_hash,site,sender,worker_public_key,publications_enabled) VALUES ($1,$2,$3,$4,true)',
    [hash(credential),'a',sender,workerKey.publicKey.export({format:'jwk'}).x]);
  await pg.exec('CREATE TABLE events(id serial PRIMARY KEY,document_id text,name text,description text,date date,location text,time text,recurrence_pattern text,is_active bool,is_recurring bool,recurrence_end_date date,created_at timestamptz,updated_at timestamptz,published_at timestamptz)');
  const envelope={site:'a',sender,messageId:'synthetic-message',title:'Atelier',body:'Inscription à l’accueil.'};
  envelope.receipt=await signPublicationReceipt(envelope,workerKey.privateKey.export({format:'jwk'}));
  const transform=new Function('$input',workflow.nodes[1].parameters.jsCode);
  const body=transform({first:()=>({json:{body:envelope}})})[0].json;
  const receive=(mail,token)=>dispatch({method:'POST',path:'/multisite/mail/publications',request:{body:mail},get:()=> 'Bearer '+token},db,{origin});
  await assert.rejects(receive({...body,title:'Texte modifié'},credential),{status:403});
  await assert.rejects(receive(body,keys.a),{status:403});
  const first=await receive(body,credential);
  const {forwardPublication}=await import('../cloudflare/forward-publication.mjs');
  const route={recipient:'info@example.invalid',sender,site:'a',headerSecret:'synthetic',webhook:'https://staging.invalid/webhook/editorial'};
  const mail={authenticatedSender:sender,recipient:route.recipient,messageId:body.messageId,subject:body.title,textPlain:body.body};
  const relay=async(url,options)=>{
    assert.equal(url,route.webhook);
    assert.equal(options.headers.Authorization,'Bearer synthetic');
    const data=transform({first:()=>({json:{body:JSON.parse(options.body)}})})[0].json;
    return Response.json(await receive(data,credential));
  };
  assert.deepEqual(await forwardPublication(mail,[route],workerKey.privateKey.export({format:'jwk'}),relay),{handled:true,id:first.id});
  assert.deepEqual(await forwardPublication({...mail,authenticatedSender:'autre@intradef.gouv.fr'},[route],null,()=>assert.fail()),{handled:false});
  assert.deepEqual(await receive(body,credential),first);
  const path='/sites/a/notices/'+first.id;
  await assert.rejects(call(path,'reviewer',{action:'publish',version:1}),{status:403});
  await assert.rejects(call(path,'author',{action:'prepare',version:1,title:body.title,body:body.body,eventDate:'2099-12-03',showNotice:false,sendPush:true}),{status:400});
  await call(path,'author',{action:'prepare',version:1,title:body.title,body:body.body,eventDate:'2099-12-03',showNotice:false,sendPush:false});
  await call(path,'author',{action:'publish',version:2});
  assert.equal((await receive(body,credential)).id,first.id);
  assert.deepEqual((await call('/sites/a/services/events','member')).items.map(e=>e.title),['Atelier']);
  assert.deepEqual((await call('/sites/b/services/events','member')).items,[]);
  assert.ok(!(await call('/sites/a/visit','member')).notices.some(n=>n.title==='Atelier'));
  assert.equal((await db.query('SELECT 1 FROM mbc_sites.delivery WHERE notice=$1',[first.id])).rows.length,0);
});
