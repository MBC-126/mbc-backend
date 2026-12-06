const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {PGlite} = require('@electric-sql/pglite');
const {SignJWT, exportJWK, generateKeyPair} = require('jose');
const {config, start, finish, current} = require('../auth.cjs');

const env = {
  MBC_SITES_ORIGIN: 'https://api.example.invalid', MBC_SITES_STRAPI_MOBILE: 'true',
  PROCONNECT_DOMAIN: 'identity.example.invalid', PROCONNECT_CLIENT_ID: 'app-client', PROCONNECT_CLIENT_SECRET: 'fixture',
  PROCONNECT_REDIRECT_URI_HTTPS: 'https://api.example.invalid/api/auth/proconnect/callback'
};

test('Sans client ProConnect, l’éditeur reste fermé ; une adresse de retour étrangère est refusée', () => {
  assert.equal(config({...env, PROCONNECT_CLIENT_ID: ''}).oidcDisabled, true);
  assert.throws(() => config({...env, PROCONNECT_REDIRECT_URI_HTTPS: 'https://autre.invalid/api/auth/proconnect/callback'}));
  const cfg = config(env);
  assert.equal(cfg.portalOnly, true);
  assert.equal(cfg.issuer, 'https://identity.example.invalid/api/v2');
  assert.equal(cfg.redirect, env.PROCONNECT_REDIRECT_URI_HTTPS);
  assert.deepEqual(config({...env, MBC_SITES_CENTRAL_SUBJECTS: '["strapi:doc-agent"]'}).centralSubjects, ['strapi:doc-agent']);
});

test('L’éditeur se connecte avec le client ProConnect de l’app, double authentification exigée, même compte que l’app', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`CREATE TABLE public.up_users(id serial PRIMARY KEY, document_id text, username text, email text, provider text, confirmed bool, blocked bool);
    INSERT INTO public.up_users(document_id,username,email,provider,confirmed,blocked) VALUES
      ('doc-agent','agent','agent@example.invalid','proconnect',true,false),
      ('doc-bloque','bloque','bloque@example.invalid','proconnect',true,true);`);
  const cfg = config(env);
  const created = [];
  cfg.findOrCreateUser = async profile => {
    created.push(profile.email);
    if (profile.email === 'nouveau@example.invalid')
      await pg.query(`INSERT INTO public.up_users(document_id,username,email,provider,confirmed,blocked) VALUES ('doc-nouveau','nouveau',$1,'proconnect',true,false)`, [profile.email]);
  };
  const {publicKey, privateKey} = await generateKeyPair('ES256');
  const jwk = {...await exportJWK(publicKey), kid: 'k', alg: 'ES256'};
  const authority = 'https://identity.example.invalid/api/v2';
  const metadata = {issuer: cfg.issuer, authorization_endpoint: authority + '/authorize', token_endpoint: authority + '/token',
    userinfo_endpoint: authority + '/userinfo', jwks_uri: authority + '/jwks', code_challenge_methods_supported: ['S256']};
  let nonce, claims, email;
  const sign = payload => new SignJWT(payload).setProtectedHeader({alg: 'ES256', kid: 'k'})
    .setIssuer(cfg.issuer).setAudience(cfg.clientId).setSubject('agent-pc').setIssuedAt().setExpirationTime('1m').sign(privateKey);
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = String(target);
    if (url === cfg.issuer + '/.well-known/openid-configuration') return Response.json(metadata);
    if (url === metadata.jwks_uri) return Response.json({keys: [jwk]});
    if (url === metadata.token_endpoint) {
      assert.equal(options.body.get('client_id'), 'app-client');
      assert.equal(options.body.get('redirect_uri'), env.PROCONNECT_REDIRECT_URI_HTTPS);
      return Response.json({id_token: await sign({nonce, ...claims}), access_token: 'fixture'});
    }
    assert.equal(url, metadata.userinfo_endpoint);
    return new Response(await sign({email, given_name: 'Camille', usual_name: 'Martin'}), {headers: {'Content-Type': 'application/jwt'}});
  });
  async function login(address, idClaims) {
    email = address;
    claims = idClaims;
    const cookies = new Map();
    let redirect;
    const ctx = {method: 'GET', path: '/multisite/auth/start', query: {}, get: () => '',
      cookies: {get: key => cookies.get(key), set: (key, value) => cookies.set(key, value)}, redirect: value => { redirect = value; }};
    await start(ctx, pg, cfg);
    const url = new URL(redirect);
    assert.equal(url.searchParams.get('redirect_uri'), env.PROCONNECT_REDIRECT_URI_HTTPS);
    assert.equal(url.searchParams.get('scope'), 'openid email given_name usual_name');
    assert.equal(url.searchParams.get('max_age'), '600');
    assert.deepEqual(JSON.parse(url.searchParams.get('claims')).id_token.acr.values, ['eidas0-mfa', 'eidas1-mfa', 'eidas2', 'eidas3']);
    nonce = url.searchParams.get('nonce');
    ctx.query = {state: url.searchParams.get('state'), code: 'fixture'};
    await finish(ctx, pg, cfg);
    assert.equal(redirect, '/multisite/cms/');
    return current(ctx, pg, cfg);
  }
  const now = Math.floor(Date.now() / 1000);
  // A code sent by email or an authenticator application is enough with the app's client.
  const user = await login('agent@example.invalid', {acr: 'eidas1-mfa', amr: ['pwd', 'otp'], auth_time: now});
  assert.equal(user.subject, 'strapi:doc-agent');
  assert.equal(user.kind, 'portal');
  assert.ok(user.strong_at);
  await assert.rejects(login('agent@example.invalid', {acr: 'eidas1', amr: ['pwd'], auth_time: now}), {status: 403});
  await assert.rejects(login('agent@example.invalid', {acr: 'eidas2', amr: ['mfa'], auth_time: now - 3600}), {status: 403});
  await assert.rejects(login('bloque@example.invalid', {acr: 'eidas2', amr: ['mfa'], auth_time: now}), {status: 403});
  const fresh = await login('nouveau@example.invalid', {acr: 'eidas2', amr: ['mfa'], auth_time: now});
  assert.equal(fresh.subject, 'strapi:doc-nouveau');
  assert.ok(created.includes('nouveau@example.invalid'));
  // The mobile ticket flow is not offered on the app's client: the app keeps its own sign-in.
  await assert.rejects(start({query: {challenge: 'a'.repeat(43)}, cookies: {set() {}}, redirect() {}}, pg, cfg), {status: 400});
});
