const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {test} = require('node:test');
const {PGlite} = require('@electric-sql/pglite');
const {SignJWT, jwtVerify} = require('jose');
const {dispatch} = require('../api.cjs');
const {config} = require('../auth.cjs');

test('La session de membre utilise le compte Strapi actif du serveur qui a signé le jeton', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  await db.exec(`CREATE TABLE up_users(id integer PRIMARY KEY, document_id text, email text,
    confirmed boolean, blocked boolean, provider text, first_name text, last_name text, rank text, unit text, is_app_admin boolean);
    INSERT INTO up_users VALUES (4,'document-agent','agent@example.invalid',true,false,'proconnect','Alex','Martin','Sergent','EPMS',null);
    INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A');
    INSERT INTO mbc_sites.membership VALUES ('a','strapi:document-agent','member');`);
  const settings = config({MBC_SITES_ORIGIN:'https://test.invalid', MBC_SITES_STRAPI_MOBILE:'true'});
  const key = randomBytes(32);
  const exp = Math.floor(Date.now()/1000)+300;
  const issue = (secret, expiry) => new SignJWT({id:4}).setProtectedHeader({alg:'HS256'}).setExpirationTime(expiry).sign(secret);
  settings.verifyStrapi = async token => (await jwtVerify(token,key,{algorithms:['HS256']})).payload;
  async function call(route, jwt, body) {
    const ctx = {method:body?'POST':'GET',path:'/multisite'+route,request:{body},
      get:name=>name==='authorization'?'Bearer '+jwt:''};
    return db.transaction(tx=>dispatch(ctx,tx,settings));
  }
  const token = await issue(key,exp);
  const profile = await call('/me',token);
  assert.deepEqual(profile.sites,[{code:'a',name:'Base A',role:'member'}]);
  assert.equal(profile.central,false);
  assert.deepEqual(profile.account,{id:'4',firstName:'Alex',lastName:'Martin',grade:'Sergent',unit:'EPMS',isAppAdmin:false},'le profil reprend le compte historique, sans courriel');
  assert.equal((await call('/sites/a/feed',token)).sessionExpiresAt, exp*1000);
  await assert.rejects(call('/sites/a/desk',token),{status:403});
  await assert.rejects(call('/directory',token),{status:403});
  await assert.rejects(call('/me',await issue(randomBytes(32),exp)),{status:401});
  await assert.rejects(call('/me',await issue(key,exp-500)),{status:401});
  await db.exec("UPDATE up_users SET provider='local'");
  await assert.rejects(call('/me',token),{status:401});
  settings.testAccounts = true;
  assert.equal((await call('/me',token)).sites.length,1);
  await db.exec('UPDATE up_users SET confirmed=false');
  await assert.rejects(call('/me',token),{status:401});
  await db.exec('UPDATE up_users SET confirmed=true, blocked=true');
  await assert.rejects(call('/me',token),{status:401});
  await db.exec('UPDATE up_users SET blocked=false');
  await call('/logout',token,{});
  await assert.rejects(call('/me',token),{status:401});
});
