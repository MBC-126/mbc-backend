const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');

test('La connexion de recette de l’éditeur n’existe que sur la préprod et seulement pour les comptes test-', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`CREATE TABLE public.up_users(id serial PRIMARY KEY, document_id text, username text, email text, password text, provider text, confirmed bool, blocked bool,
      first_name text, last_name text, rank text, unit text, is_app_admin bool);
    INSERT INTO public.up_users(document_id,username,email,password,provider,confirmed,blocked) VALUES
      ('doc-gestion','test-membre','test-membre@example.invalid','bon-mot-de-passe','local',true,false),
      ('doc-vrai','agent.reel','agent@example.invalid','bon-mot-de-passe','local',true,false);
    INSERT INTO mbc_sites.site(code,name) VALUES ('recette-a','Base A');
    INSERT INTO mbc_sites.membership VALUES ('recette-a','strapi:doc-gestion','manager');`);
  const call = async (cfg, method, body) => {
    const jar = {};
    const result = await pg.transaction(tx => dispatch({method, path: '/multisite/auth/recette', query: {}, request: {body},
      cookies: {get: () => undefined, set: (name, value) => { jar[name] = value; }}, get: () => ''}, tx, cfg));
    return {result, jar};
  };
  const verifyPassword = async (plain, stored) => plain === stored;
  await assert.rejects(call({oidcDisabled: true, recette: false}, 'GET'), {status: 404});
  await assert.rejects(call({oidcDisabled: true, recette: false, verifyPassword}, 'POST', {identifier: 'test-membre', password: 'bon-mot-de-passe'}), {status: 404});
  const cfg = {oidcDisabled: true, recette: true, verifyPassword, origin: 'https://recette.invalid', centralSubjects: []};
  assert.deepEqual((await call(cfg, 'GET')).result, {enabled: true});
  await assert.rejects(call(cfg, 'POST', {identifier: 'test-membre', password: 'faux'}), {status: 401});
  await assert.rejects(call(cfg, 'POST', {identifier: 'agent.reel', password: 'bon-mot-de-passe'}), {status: 401}, 'un vrai compte ne passe jamais par ici');
  const {jar} = await call(cfg, 'POST', {identifier: 'Test-Membre', password: 'bon-mot-de-passe'});
  const token = jar['__Host-mbc-portal'];
  assert.ok(token);
  // The session opens the editor of the base the test account manages.
  const me = await pg.transaction(tx => dispatch({method: 'GET', path: '/multisite/me', query: {}, request: {},
    cookies: {get: () => token}, get: k => k === 'origin' ? cfg.origin : ''}, tx, cfg));
  assert.deepEqual(me.sites.map(s => [s.code, s.role]), [['recette-a', 'manager']]);
});
