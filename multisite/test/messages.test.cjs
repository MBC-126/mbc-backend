const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {dispatch} = require('../api.cjs');
const {deliver} = require('../deliver.cjs');
const {hash} = require('../store.cjs');

const origin = 'https://example.invalid';
const mobile = ['agent', 'ref', 'successor', 'stranger', 'boss'];
const keys = Object.fromEntries([...mobile, 'manager', 'central'].map(name => [name, randomBytes(32).toString('base64url')]));
const cfg = {origin, centralSubjects: ['central']};
let pg, db;
before(async () => {
  const {PGlite} = require('@electric-sql/pglite');
  pg = new PGlite();
  db = {query: async (sql, args) => {const r = await pg.query(sql, args); return {...r, rowCount: r.affectedRows};}};
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec("INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A'),('b','Base B')");
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  // The agent is assigned to base B and writes to base A as a visitor. 'boss' is a manager of A using the mobile app.
  for (const [site, subject, role] of [['a','manager','manager'],['a','boss','manager'],['a','ref','member'],['a','successor','member'],['b','agent','member']])
    await db.query('INSERT INTO mbc_sites.membership VALUES ($1,$2,$3)', [site, subject, role]);
  await db.query("INSERT INTO mbc_sites.visit(subject,site,until) VALUES ('agent','a',current_date+5)");
  for (const name of Object.keys(keys))
    await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,$4,now(),now()+interval '1 hour')",
      [hash(keys[name]), name, name + '@example.invalid', mobile.includes(name) ? 'mobile' : 'portal']);
});
after(async () => { await pg?.close(); });

async function call(path, name, body, extra = {}) {
  const [route, search = ''] = path.split('?');
  const isMobile = mobile.includes(name);
  const ctx = {
    method: body ? 'POST' : 'GET', path: '/multisite' + route, query: Object.fromEntries(new URLSearchParams(search)), request: {body},
    get: k => k === 'origin' ? origin : k === 'authorization' && isMobile ? 'Bearer ' + keys[name] : '',
    cookies: {get: () => isMobile ? undefined : keys[name], set: () => {}}
  };
  await pg.exec('BEGIN');
  try {
    const r = await dispatch(ctx, db, {...cfg, ...extra});
    await pg.exec('COMMIT');
    return r;
  } catch (e) {
    await pg.exec('ROLLBACK');
    throw e;
  }
}
const send = (who, id, text, key, extra) => call('/messages/' + id, who, {action: 'send', text, requestKey: key}, extra);
const mixite = async () => (await call('/sites/a/referents', 'manager')).functions.find(f => f.label === 'Référent Mixité');
const designate = async (subject, name) => call('/sites/a/referents', 'manager', {action: 'appoint', subject, name, functionId: (await mixite()).id});
const holder = async name => (await call('/sites/a/referents', 'agent')).functions.find(f => f.label === 'Référent Mixité').people.find(p => p.name === name);
const write = (who, person, text, key, extra) => call('/sites/a/contact/' + person.id, who,
  {text, requestKey: key, name: person.name, function: 'Référent Mixité'}, extra);

test('un visiteur choisit la fonction puis la personne, et le référent lui répond', async () => {
  await designate('ref', 'Camille Test');
  await designate('successor', 'Alex Test');
  const {functions} = await call('/sites/a/referents', 'agent');
  assert.deepEqual(functions.map(f => [f.label, f.people.map(p => p.name)]), [['Référent Mixité', ['Alex Test', 'Camille Test']]]);
  assert.equal((await call('/sites/a/referents', 'ref')).functions[0].people.find(p => p.name === 'Camille Test').mine, true);
  const person = await holder('Camille Test');
  await assert.rejects(write('agent', {...person, name: 'Autre nom'}, 'Bonjour', 'envoi-0001'), {status: 409});
  await assert.rejects(write('ref', person, 'Bonjour', 'envoi-0001'), {status: 403});
  const {id} = await write('agent', person, 'Bonjour, puis-je vous voir ?', 'envoi-0001');
  assert.deepEqual(await write('agent', person, 'Bonjour, puis-je vous voir ?', 'envoi-0001'), {id});
  assert.equal((await call('/messages/' + id, 'agent')).messages.length, 1, 'un nouvel essai ne duplique pas le message');
  assert.deepEqual((await call('/messages', 'successor')).items, [], 'l’autre titulaire de la fonction ne lit pas l’échange');

  const [inbox] = (await call('/messages', 'ref')).items;
  assert.deepEqual({...inbox, lastAt: undefined}, {id, site: 'a', siteName: 'Base A', function: 'Référent Mixité', topic: 'referent', documentId: null, itemTitle: null, role: 'referent',
    counterpart: 'agent@example.invalid', lastAt: undefined, lastText: 'Bonjour, puis-je vous voir ?', open: true, blockedByMe: false, unread: true});
  await call('/messages/' + id, 'ref', {action: 'read'});
  assert.equal((await call('/messages', 'ref')).items[0].unread, false);
  await send('ref', id, 'Oui, demain à 10 h.', 'reponse-001');
  const thread = await call('/messages/' + id, 'agent');
  assert.deepEqual(thread.messages.map(m => [m.mine, m.text]), [[true, 'Bonjour, puis-je vous voir ?'], [false, 'Oui, demain à 10 h.']]);
  assert.equal(thread.conversation.counterpart, 'Camille Test');
  assert.ok(!JSON.stringify(thread).includes('"ref"'), 'les identifiants de session ne sortent pas du serveur');

  await assert.rejects(call('/messages/' + id, 'stranger'), {status: 404});
  await assert.rejects(send('stranger', id, 'Intrusion', 'intrus-0001'), {status: 404});
  await assert.rejects(call('/messages/' + id, 'manager'), {status: 404});
  const {rows} = await db.query("SELECT 1 FROM mbc_sites.audit WHERE detail::text LIKE '%Bonjour%' OR detail::text LIKE '%' || $1 || '%'", [id]);
  assert.equal(rows.length, 0, 'le journal lisible par les responsables ignore les échanges');
});

test('blocage dans les deux sens, sans révéler le blocage à la personne bloquée', async () => {
  const [{id}] = (await call('/messages', 'agent')).items;
  await call('/messages/' + id, 'ref', {action: 'block'});
  await assert.rejects(send('agent', id, 'Relance', 'bloque-0001'), {status: 409, message: 'Envoi impossible.'});
  await assert.rejects(write('agent', await holder('Camille Test'), 'Nouvelle conversation', 'bloque-0002'), {status: 409, message: 'Envoi impossible.'});
  assert.equal((await call('/messages', 'agent')).items[0].blockedByMe, false);
  assert.equal((await call('/messages', 'ref')).items[0].blockedByMe, true);
  await assert.rejects(send('ref', id, 'Message', 'bloque-0003'), {status: 409, message: /Débloquez-la/});
  assert.equal((await call('/messages/' + id, 'agent')).messages.length, 2, 'l’historique reste lisible');
  await call('/messages/' + id, 'ref', {action: 'unblock'});
  await send('agent', id, 'Merci pour votre retour.', 'bloque-0004');
});

test('le destinataire signale un message au responsable, ou à l’administration centrale si un responsable participe', async () => {
  const [{id}] = (await call('/messages', 'agent')).items;
  const {messages} = await call('/messages/' + id, 'ref');
  const fromAgent = messages.find(m => !m.mine), fromRef = messages.find(m => m.mine);
  await assert.rejects(call('/messages/' + id, 'ref', {action: 'report', messageId: fromRef.id, reason: 'Test'}), {status: 404});
  await assert.rejects(call('/messages/' + id, 'stranger', {action: 'report', messageId: fromAgent.id, reason: 'Test'}), {status: 404});
  await call('/messages/' + id, 'ref', {action: 'report', messageId: fromAgent.id, reason: 'Propos déplacés'});
  await call('/messages/' + id, 'ref', {action: 'report', messageId: fromAgent.id, reason: 'Propos déplacés'});
  const {items} = await call('/sites/a/message-reports', 'manager');
  assert.equal(items.length, 1);
  assert.deepEqual({...items[0], id: undefined, created_at: undefined}, {id: undefined, created_at: undefined,
    author: 'agent@example.invalid', function: 'Référent Mixité', body: fromAgent.text, reason: 'Propos déplacés'});
  assert.deepEqual((await call('/sites/a/message-reports', 'central')).items, []);
  await assert.rejects(call('/sites/b/message-reports', 'manager'), {status: 403});
  await call('/sites/a/message-reports/' + items[0].id, 'manager', {action: 'close'});
  assert.deepEqual((await call('/sites/a/message-reports', 'manager')).items, []);

  // A manager of base A who is also a referent: the report goes to the central administration.
  await designate('boss', 'Dominique Test');
  const boss = await holder('Dominique Test');
  const created = await write('agent', boss, 'Message au responsable', 'envoi-boss1');
  const [message] = (await call('/messages/' + created.id, 'boss')).messages;
  await call('/messages/' + created.id, 'boss', {action: 'report', messageId: message.id, reason: 'Harcèlement'});
  assert.deepEqual((await call('/sites/a/message-reports', 'manager')).items, []);
  const escalated = (await call('/sites/a/message-reports', 'central')).items;
  assert.deepEqual(escalated.map(r => r.reason), ['Harcèlement']);
  await call('/sites/a/message-reports/' + escalated[0].id, 'central', {action: 'close'});
  await call('/sites/a/referents', 'manager', {action: 'remove', id: boss.id});
});

test('retrait puis remplacement : historique conservé, successeur sur une nouvelle conversation', async () => {
  const person = await holder('Camille Test');
  const id = (await call('/messages', 'agent')).items.find(c => c.counterpart === 'Camille Test').id;
  await call('/sites/a/referents', 'manager', {action: 'remove', id: person.id});
  // Selected in the directory before the removal, sent after it.
  await assert.rejects(write('agent', person, 'Encore une question', 'envoi-0002'), {status: 409});
  await assert.rejects(send('agent', id, 'Relance', 'relance-001'), {status: 409});
  await assert.rejects(send('ref', id, 'Je reste disponible', 'reponse-002'), {status: 409});
  for (const who of ['agent', 'ref']) {
    const thread = await call('/messages/' + id, who);
    assert.equal(thread.messages.length, 3);
    assert.equal(thread.conversation.open, false);
  }
  const next = await holder('Alex Test');
  const created = await write('agent', next, 'Encore une question', 'envoi-0003');
  assert.notEqual(created.id, id);
  await assert.rejects(call('/messages/' + id, 'successor'), {status: 404});
  assert.deepEqual((await call('/messages', 'successor')).items.map(c => c.id), [created.id]);
});

test('la notification verrouillée indique la fonction et la base, sans nom ni contenu', async () => {
  await designate('ref', 'Camille Test');
  const person = await holder('Camille Test');
  await db.query('INSERT INTO mbc_sites.device VALUES ($1,$2),($3,$4)', ['device-ref', hash(keys.ref), 'device-agent', hash(keys.agent)]);
  const {id} = await write('agent', person, 'Sujet confidentiel', 'envoi-0004', {pushEnabled: true});
  const sent = [];
  for (;;) {
    await pg.exec('BEGIN');
    const more = await deliver(db, async m => { sent.push(m); });
    await pg.exec('COMMIT');
    if (!more) break;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, 'device-ref');
  assert.deepEqual(sent[0].notification, {title: 'Ma Base Connectée', body: 'Nouveau message · Référent Mixité · Base A'});
  assert.deepEqual(sent[0].data, {type: 'message', site: 'a', conversation: id});
  assert.ok(!JSON.stringify(sent[0]).match(/confidentiel|Camille|agent@/));
});

test('un agent contacte l’auteur d’une annonce publiée sur la base, en échange privé', async () => {
  await pg.exec(`CREATE TABLE announcements(id int, document_id text, title text, etat text, expiration_date timestamptz, report_status text, published_at timestamptz);
    CREATE TABLE announcements_seller_lnk(announcement_id int, user_id int);
    CREATE TABLE up_users(id int, document_id text, first_name text, last_name text);
    INSERT INTO announcements VALUES (1,'ad1','Vélo de ville','disponible',NULL,'none',now());
    INSERT INTO mbc_sites.content_site VALUES ('a','marketplace','ad1');
    INSERT INTO mbc_sites.community_post(id,site,subject,kind,payload,signature,request_key,document_id,state)
      VALUES (gen_random_uuid(),'a','ref','marketplace','{}','x','k1','ad1','published');`);
  assert.deepEqual(await call('/sites/a/discussion/marketplace?document=ad1', 'agent'), {id: null, own: false});
  assert.deepEqual(await call('/sites/a/discussion/marketplace?document=ad1', 'ref'), {id: null, own: true});
  await assert.rejects(call('/sites/a/discussion/marketplace', 'ref', {documentId: 'ad1', text: 'Moi', requestKey: 'item-0001'}), {status: 403});
  const {id} = await call('/sites/a/discussion/marketplace', 'agent', {documentId: 'ad1', text: 'Toujours disponible ?', requestKey: 'item-0002'});
  assert.deepEqual(await call('/sites/a/discussion/marketplace?document=ad1', 'agent'), {id, own: false});
  const [thread] = (await call('/messages', 'ref')).items.filter(c => c.id === id);
  assert.equal(thread.topic, 'marketplace');
  assert.equal(thread.itemTitle, 'Vélo de ville');
  assert.equal(thread.function, 'Petite annonce');
  assert.equal(thread.counterpart, 'agent@example.invalid');
  await send('ref', id, 'Oui, passez demain.', 'item-0003');
  await assert.rejects(call('/messages/' + id, 'stranger'), {status: 404});
  await pg.exec("DELETE FROM mbc_sites.content_site WHERE document_id='ad1'");
  await assert.rejects(send('agent', id, 'Encore là ?', 'item-0004'), {status: 409});
  assert.equal((await call('/messages/' + id, 'agent')).messages.length, 2);
  await assert.rejects(call('/sites/a/discussion/marketplace', 'agent', {documentId: 'ad1', text: 'Re', requestKey: 'item-0005'}), {status: 409});
});
