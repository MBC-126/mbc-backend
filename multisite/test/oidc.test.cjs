const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {randomBytes} = require('node:crypto');
const {PGlite} = require('@electric-sql/pglite');
const {SignJWT, exportJWK, generateKeyPair} = require('jose');
const {start, finish, exchange, current, challenge} = require('../auth.cjs');

test('Connexion avec découverte OIDC, session portail forte et ticket mobile', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  const cfg = {issuer: 'https://identity.example.invalid/v2', origin: 'https://app.example.invalid', clientId: 'mbc', clientSecret: 'fixture'};
  const {publicKey, privateKey} = await generateKeyPair('ES256');
  const jwk = {...await exportJWK(publicKey), kid: 'integration', alg: 'ES256'};
  const authority = 'https://provider.example.invalid';
  const metadata = {
    issuer: cfg.issuer, authorization_endpoint: authority + '/login', token_endpoint: authority + '/exchange',
    userinfo_endpoint: authority + '/profile', jwks_uri: authority + '/keys'
  };
  let nonce, method, responseClaims;
  const sign = payload => new SignJWT(payload).setProtectedHeader({alg:'ES256',kid:jwk.kid})
    .setIssuer(cfg.issuer).setAudience(cfg.clientId).setSubject('agent').setIssuedAt().setExpirationTime('1m').sign(privateKey);
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = String(target);
    if (url === cfg.issuer + '/.well-known/openid-configuration') return Response.json(metadata);
    if (url === metadata.jwks_uri) return Response.json({keys: [jwk]});
    if (url === metadata.token_endpoint) {
      assert.equal(options.body.get('client_secret'), cfg.clientSecret);
      assert.equal(options.body.get('redirect_uri'), cfg.origin + '/multisite/auth/callback');
      if (method) assert.equal(challenge(options.body.get('code_verifier')), method);
      else assert.equal(options.body.has('code_verifier'), false);
      return Response.json({id_token: await sign({nonce, ...responseClaims}), access_token:'fixture'});
    }
    assert.equal(url, metadata.userinfo_endpoint);
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    return new Response(await sign({email:'agent@example.invalid'}), {headers:{'Content-Type':'application/jwt'}});
  });
  async function login(mobile, claims) {
    responseClaims = claims;
    const verifier = randomBytes(32).toString('base64url');
    const cookies = new Map();
    let redirect;
    const ctx = {
      method:'GET', query: mobile ? {challenge:challenge(verifier)} : {}, get:()=> '',
      cookies:{get:key=>cookies.get(key),set:(key,value)=>cookies.set(key,value)},
      redirect:value=>{redirect=value;}
    };
    await start(ctx, pg, cfg);
    const url = new URL(redirect);
    assert.equal(url.origin + url.pathname, metadata.authorization_endpoint);
    assert.equal(url.searchParams.has('max_age'), false);
    assert.equal(url.searchParams.has('prompt'), false);
    nonce = url.searchParams.get('nonce');
    method = url.searchParams.get('code_challenge');
    assert.equal(Boolean(method), metadata.code_challenge_methods_supported?.includes('S256') ?? false);
    ctx.query = {state:url.searchParams.get('state'), code:'fixture'};
    await finish(ctx, pg, cfg);
    if (mobile) {
      const link = new URL(redirect);
      assert.equal(link.protocol + '//' + link.host + link.pathname, 'mabase://multisite/callback');
      const {token} = await exchange(pg, {ticket: link.searchParams.get('ticket'), verifier});
      ctx.get = name => name === 'authorization' ? 'Bearer ' + token : '';
    } else assert.equal(redirect, '/multisite/cms/');
    return current(ctx, pg, cfg);
  }
  const fresh = {acr:'eidas2',amr:['pop'],auth_time:Math.floor(Date.now()/1000)};
  const manager = await login(false, fresh);
  assert.equal(manager.kind, 'portal');
  assert.equal(manager.email, 'agent@example.invalid');
  await assert.rejects(login(false, {...fresh,auth_time:fresh.auth_time-3600}), {status:403});
  await assert.rejects(login(false, {...fresh,amr:['mail']}), {status:403});
  // A second integration tenant advertises PKCE for the confidential server-side exchange.
  cfg.issuer += '-pkce';
  metadata.issuer = cfg.issuer;
  metadata.code_challenge_methods_supported = ['S256'];
  const member = await login(true, {});
  assert.equal(member.subject, cfg.issuer + '#agent');
  assert.equal(member.kind, 'mobile');
});
