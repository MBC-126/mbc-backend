const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

test('L’administration centrale gère toutes les bases, nomme les responsables, qui donnent le rôle de rédacteur', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name,active) VALUES ('a','Base A',true),('b','Base B',true),('c','Base C',false);
    CREATE TABLE public.up_users(id serial PRIMARY KEY, document_id text, email text, confirmed bool DEFAULT true, blocked bool DEFAULT false);
    INSERT INTO public.up_users(document_id,email) VALUES ('central','central@example.invalid'),('chef','chef@example.invalid'),
      ('agent','Agent@Example.invalid'),('bloque','bloque@example.invalid');
    UPDATE public.up_users SET blocked=true WHERE document_id='bloque';`);
  const tokens = {};
  for (const who of ['central', 'chef', 'agent']) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES ($1,$2,'x@example.invalid','portal',now(),now()+interval '1 hour')`,
      [hash(tokens[who]), 'strapi:' + who]);
  }
  const cfg = {origin: 'https://portail.invalid', centralSubjects: ['strapi:central']};
  const call = (who, path, body) => pg.transaction(tx => dispatch({method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => tokens[who]}, get: k => k === 'origin' ? cfg.origin : ''}, {query: async (q, a) => { const r = await tx.query(q, a); return {...r, rowCount: r.affectedRows}; }}, cfg));

  // Every base, even in preparation, is open to the central administration without an appointment.
  const me = await call('central', '/me');
  assert.equal(me.central, true);
  assert.deepEqual(me.sites.map(s => [s.code, s.role, s.active]), [['a', 'manager', true], ['b', 'manager', true], ['c', 'manager', false]]);
  assert.ok(await call('central', '/sites/c/board'));
  await assert.rejects(call('chef', '/sites/a/board'), {status: 403});

  // Appointing by the address of an app account; unknown or blocked accounts are refused.
  await assert.rejects(call('central', '/directory', {action: 'appoint-email', code: 'a', email: 'inconnu@example.invalid'}), {status: 404});
  await assert.rejects(call('central', '/directory', {action: 'appoint-email', code: 'a', email: 'bloque@example.invalid'}), {status: 404});
  await assert.rejects(call('chef', '/directory', {action: 'appoint-email', code: 'a', email: 'chef@example.invalid'}), {status: 403});
  await call('central', '/directory', {action: 'appoint-email', code: 'a', email: ' CHEF@example.invalid '});
  const directory = await call('central', '/directory');
  assert.deepEqual(directory.managers.map(m => [m.site, m.email]), [['a', 'chef@example.invalid']]);

  // The local manager adds a person of the app as editor, on their base only.
  assert.ok(await call('chef', '/sites/a/board'));
  await call('chef', '/sites/a/members', {email: 'agent@example.invalid', role: 'editor'});
  const members = await call('chef', '/sites/a/members');
  assert.deepEqual(members.map(m => [m.email, m.role]), [['Agent@Example.invalid', 'editor'], ['chef@example.invalid', 'manager']]);
  await assert.rejects(call('chef', '/sites/b/members', {email: 'agent@example.invalid', role: 'editor'}), {status: 403});
  await assert.rejects(call('chef', '/sites/a/members', {email: 'chef@example.invalid', role: 'member'}), {status: 403});
  await assert.rejects(call('agent', '/sites/a/members', {email: 'chef@example.invalid', role: 'member'}), {status: 403});
  // The editor works on the base's content; the manager can take the role back.
  assert.ok(await call('agent', '/sites/a/board'));
  await call('chef', '/sites/a/members', {subject: 'strapi:agent', role: 'member'});
  await assert.rejects(call('agent', '/sites/a/board'), {status: 403});
  // A manager is never demoted by a local manager.
  await call('central', '/directory', {action: 'appoint-email', code: 'a', email: 'agent@example.invalid'});
  await assert.rejects(call('chef', '/sites/a/members', {subject: 'strapi:agent', role: 'member'}), {status: 409});
});

test('Un agent rejoint sa base d’affectation sans validation avec une adresse intradef, sinon par une demande', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name,active) VALUES ('a','Base A',true),('b','Base B',true),('c','Base C',false);
    INSERT INTO mbc_sites.membership(site,subject,role) VALUES ('b','redacteur','editor');`);
  const tokens = {};
  const people = {mute: 'agent.mute@intradef.gouv.fr', civil: 'prestataire@example.invalid', redacteur: 'redac@intradef.gouv.fr'};
  for (const [who, email] of Object.entries(people)) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,expires) VALUES ($1,$2,$3,'mobile',now()+interval '1 hour')`, [hash(tokens[who]), who, email]);
  }
  const cfg = {origin: 'https://portail.invalid', centralSubjects: [], trustedDomains: ['intradef.gouv.fr']};
  const call = (who, path, body) => pg.transaction(tx => dispatch({method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => undefined}, get: k => k === 'authorization' ? 'Bearer ' + tokens[who] : ''}, {query: async (q, a) => { const r = await tx.query(q, a); return {...r, rowCount: r.affectedRows}; }}, cfg));
  const home = async who => (await call(who, '/me')).sites.map(s => s.code);

  assert.deepEqual(await call('mute', '/sites/a/access', {}), {ok: true, joined: true});
  assert.deepEqual(await home('mute'), ['a']);
  // A transfer: joining another base leaves the previous home base.
  assert.deepEqual(await call('mute', '/sites/b/access', {}), {ok: true, joined: true});
  assert.deepEqual(await home('mute'), ['b']);
  const {rows: [row]} = await pg.query("SELECT joined_at FROM mbc_sites.membership WHERE site='b' AND subject='mute'");
  assert.ok(row.joined_at);
  // Other addresses go through the manager.
  assert.deepEqual(await call('civil', '/sites/a/access', {}), {ok: true, pending: true});
  assert.deepEqual(await home('civil'), []);
  // An editor of another base keeps that role: the move goes through a request.
  assert.deepEqual(await call('redacteur', '/sites/a/access', {}), {ok: true, pending: true, keeps: {base: 'Base B', role: 'editor'}});
  assert.deepEqual(await home('redacteur'), ['b']);
  await assert.rejects(call('mute', '/sites/c/access', {}), {status: 404});
});

test('Une personne nommée ou retirée est prévenue dans l’app et par mail, après l’enregistrement', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name,active) VALUES ('a','Base aérienne 126 · Ventiseri-Solenzara',true);
    CREATE TABLE public.up_users(id serial PRIMARY KEY, document_id text, email text, confirmed bool DEFAULT true, blocked bool DEFAULT false);
    INSERT INTO public.up_users(document_id,email) VALUES ('central','central@example.invalid'),('chef','chef@example.invalid'),('agent','agent@example.invalid');`);
  const tokens = {};
  for (const who of ['central', 'chef']) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES ($1,$2,'x@example.invalid','portal',now(),now()+interval '1 hour')`, [hash(tokens[who]), 'strapi:' + who]);
  }
  const sent = [];
  const cfg = {origin: 'https://api.example.invalid', centralSubjects: ['strapi:central'], mailer: async m => { sent.push(m); }};
  const call = async (who, path, body) => {
    const ctx = {method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body}, state: {},
      cookies: {get: () => tokens[who]}, get: k => k === 'origin' ? cfg.origin : ''};
    const result = await pg.transaction(tx => dispatch(ctx, {query: async (q, a) => { const r = await tx.query(q, a); return {...r, rowCount: r.affectedRows}; }}, cfg));
    for (const job of ctx.state.mbcAfter || []) await job();
    return result;
  };
  await call('central', '/directory', {action: 'appoint-email', code: 'a', email: 'chef@example.invalid'});
  await call('chef', '/sites/a/members', {email: 'agent@example.invalid', role: 'editor'});
  await call('chef', '/sites/a/members', {subject: 'strapi:agent', role: 'member'});
  await call('central', '/directory', {action: 'remove-manager', code: 'a', subject: 'strapi:chef'});
  assert.deepEqual(sent.map(m => [m.to, m.subject]), [
    ['chef@example.invalid', 'Vous êtes responsable de la base aérienne 126 · Ventiseri-Solenzara sur Ma Base Connectée'],
    ['agent@example.invalid', 'Vous êtes rédacteur de la base aérienne 126 · Ventiseri-Solenzara sur Ma Base Connectée'],
    ['agent@example.invalid', 'Vous n’êtes plus rédacteur de la base aérienne 126 · Ventiseri-Solenzara sur Ma Base Connectée'],
    ['chef@example.invalid', 'Vous n’êtes plus responsable de la base aérienne 126 · Ventiseri-Solenzara sur Ma Base Connectée']]);
  assert.ok(sent[0].text.includes('https://api.example.invalid/multisite/cms/') && sent[0].text.includes('chap@alt155.com'));
  assert.equal(sent[0].replyTo, 'chap@alt155.com');
  const {rows} = await pg.query("SELECT subject,source FROM mbc_sites.inbox WHERE kind='role' ORDER BY id");
  assert.deepEqual(rows.map(r => [r.subject, r.source]), [['strapi:chef', 'manager-appointed'], ['strapi:agent', 'editor-named'],
    ['strapi:agent', 'editor-removed'], ['strapi:chef', 'manager-removed']]);
});

test('Le parcours d’accueil : compte migré reconnu, grade et unité enregistrés, accueil fait une fois', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name,active) VALUES ('ba126','Base aérienne 126',true);
    CREATE TABLE public.up_users(id serial PRIMARY KEY, document_id text, email text, first_name text, last_name text, rank text, unit text,
      is_app_admin bool, confirmed bool DEFAULT true, blocked bool DEFAULT false, updated_at timestamptz);
    INSERT INTO public.up_users(document_id,email,first_name,last_name) VALUES ('ancien','a@intradef.gouv.fr','Camille','Durand'),('nouveau','n@intradef.gouv.fr','Léo','Martin');
    INSERT INTO mbc_sites.membership(site,subject,role,joined_at) VALUES ('ba126','strapi:ancien','member',NULL);`);
  const tokens = {};
  for (const who of ['ancien', 'nouveau']) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,expires) VALUES ($1,$2,'x@intradef.gouv.fr','mobile',now()+interval '1 hour')`, [hash(tokens[who]), 'strapi:' + who]);
  }
  const cfg = {origin: 'https://api.example.invalid', centralSubjects: []};
  const call = (who, path, body) => pg.transaction(tx => dispatch({method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => undefined}, get: k => k === 'authorization' ? 'Bearer ' + tokens[who] : ''}, {query: async (q, a) => { const r = await tx.query(q, a); return {...r, rowCount: r.affectedRows}; }}, cfg));
  assert.deepEqual((await call('ancien', '/me')).onboarding, {done: false, migrated: {code: 'ba126', name: 'Base aérienne 126'}});
  assert.deepEqual((await call('nouveau', '/me')).onboarding, {done: false, migrated: null});
  await call('nouveau', '/profile', {grade: ' Sergent-chef ', unit: 'EC 2/5'});
  const me = await call('nouveau', '/me');
  assert.deepEqual([me.account.firstName, me.account.grade, me.account.unit], ['Léo', 'Sergent-chef', 'EC 2/5']);
  await assert.rejects(call('nouveau', '/profile', {grade: 'x'.repeat(81), unit: ''}), {status: 400});
  await call('nouveau', '/onboarding', {});
  assert.equal((await call('nouveau', '/me')).onboarding.done, true);
});
