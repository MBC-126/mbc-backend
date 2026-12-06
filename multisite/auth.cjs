const {
  randomBytes,
  createHash
} = require('node:crypto');
const {
  hash,
  fail
} = require('./store.cjs');
const secret = () => randomBytes(32).toString('base64url');
const challenge = value => createHash('sha256').update(value).digest('base64url');
const mfaLevels = ['eidas0-mfa', 'eidas1-mfa', 'eidas2', 'eidas3'];
const cookie = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
  signed: false,
  overwrite: true
};
const browserCookie = '__Host-mbc-login';
const sessionCookie = '__Host-mbc-portal';
const callback = '/multisite/auth/callback';
const appCallback = '/api/auth/proconnect/callback';
const providers = new Map();

async function provider(issuer) {
  const previous = providers.get(issuer);
  if (previous && previous.expires > Date.now()) return previous;
  const response = await fetch(issuer + '/.well-known/openid-configuration', {
    redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error('Configuration ProConnect indisponible.');
  const metadata = await response.json();
  if (metadata.issuer !== issuer) throw new Error('Émetteur ProConnect incohérent.');
  const endpoint = key => {
    const url = new URL(metadata[key]);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Adresse ProConnect invalide.');
    return url.href;
  };
  const jwks = endpoint('jwks_uri');
  const settings = {
    authorization: endpoint('authorization_endpoint'),
    token: endpoint('token_endpoint'),
    userinfo: endpoint('userinfo_endpoint'),
    jwks, keys: previous?.jwks === jwks ? previous.keys : require('jose').createRemoteJWKSet(new URL(jwks)),
    pkce: metadata.code_challenge_methods_supported?.includes('S256') === true,
    expires: Date.now() + 3600000
  };
  providers.set(issuer, settings);
  return settings;
}

function subjects(env) {
  const list = JSON.parse(env.MBC_SITES_CENTRAL_SUBJECTS || '[]');
  if (!Array.isArray(list) || !list.every(subject => typeof subject === 'string' && subject.length > 0))
    throw new Error('Liste des administrateurs centraux invalide.');
  return list;
}

function config(env) {
  const origin = new URL(env.MBC_SITES_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== env.MBC_SITES_ORIGIN) throw new Error('Origine multi-sites invalide.');
  const pushEnabled = env.MBC_SITES_PUSH_ENABLED === 'true';
  if (env.MBC_SITES_STRAPI_MOBILE === 'true' &&
      !env.MBC_SITES_ISSUER && !env.MBC_SITES_CLIENT_ID && !env.MBC_SITES_CLIENT_SECRET) {
    if (!env.PROCONNECT_DOMAIN || !env.PROCONNECT_CLIENT_ID || !env.PROCONNECT_CLIENT_SECRET)
      return {origin: origin.origin, oidcDisabled: true, centralSubjects: [], pushEnabled};
    // The editor signs in with the app's own ProConnect client, so a person keeps the same account everywhere.
    // Its callback reuses the address already declared to ProConnect for the app.
    const domain = env.PROCONNECT_DOMAIN.startsWith('http') ? env.PROCONNECT_DOMAIN : 'https://' + env.PROCONNECT_DOMAIN;
    const issuer = new URL(domain.replace(/\/$/, '') + '/api/v2');
    const redirect = new URL(env.PROCONNECT_REDIRECT_URI_HTTPS || origin.origin + appCallback);
    if (issuer.protocol !== 'https:' || redirect.origin !== origin.origin || redirect.pathname !== appCallback || redirect.search)
      throw new Error('Configuration ProConnect de l’éditeur invalide.');
    return {
      origin: origin.origin, pushEnabled, portalOnly: true, centralSubjects: subjects(env),
      issuer: issuer.href, clientId: env.PROCONNECT_CLIENT_ID, clientSecret: env.PROCONNECT_CLIENT_SECRET,
      redirect: redirect.href, scope: 'openid email given_name usual_name'
    };
  }
  const issuer = new URL(env.MBC_SITES_ISSUER);
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash || !env.MBC_SITES_CLIENT_ID || !env.MBC_SITES_CLIENT_SECRET) throw new Error('Configuration OIDC multi-sites incomplète.');
  const centralSubjects = subjects(env);
  return {
    centralSubjects,
    pushEnabled,
    origin: origin.origin,
    issuer: issuer.href.replace(/\/$/, ''),
    clientId: env.MBC_SITES_CLIENT_ID,
    clientSecret: env.MBC_SITES_CLIENT_SECRET
  };
}

function strongTime(claims, anyMethod = false) {
  // With its own client, the portal requires an explicit key-backed method. With the app's client, any
  // second factor accepted by ProConnect is enough (code by email or application, passkey, agency card).
  const age = Date.now() / 1000 - claims.auth_time;
  const keyed = Array.isArray(claims.amr) && claims.amr.some(method => ['pop', 'hwk'].includes(method));
  if (!mfaLevels.includes(claims.acr) || !(anyMethod || keyed) || !Number.isSafeInteger(claims.auth_time) || age < -30 || age > 600)
    fail(403, anyMethod ? 'La double authentification ProConnect est requise pour l’espace de gestion.' : 'Une authentification récente avec une clé compatible est requise.');
  return new Date(claims.auth_time * 1000);
}

async function start(ctx, db, cfg) {
  const proof = ctx.query.challenge;
  if (proof !== undefined && (cfg.portalOnly || typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof))) fail(400, 'Demande mobile invalide.');
  const endpoints = await provider(cfg.issuer);
  const state = secret(),
    browser = secret(),
    nonce = secret(),
    verifier = endpoints.pkce ? secret() : '';
  await db.query(`INSERT INTO mbc_sites.login_attempt VALUES ($1,$2,$3,$4,$5,now()+interval '5 minutes')`, [hash(state), hash(browser), nonce, verifier, proof || null]);
  ctx.cookies.set(browserCookie, browser, {
    ...cookie,
    maxAge: 300000
  });
  const url = new URL(endpoints.authorization);
  const params = {
    client_id: cfg.clientId,
    redirect_uri: cfg.redirect || cfg.origin + callback,
    response_type: 'code',
    scope: cfg.scope || 'openid email',
    state,
    nonce
  };
  if (verifier) Object.assign(params, { code_challenge: challenge(verifier), code_challenge_method: 'S256' });
  // With the app's client, an older ProConnect session asks again for both factors instead of signing in silently.
  if (cfg.portalOnly) params.max_age = '600';
  if (!proof) Object.assign(params, {
    claims: JSON.stringify({
      id_token: {
        acr: {
          essential: true,
          values: mfaLevels
        },
        amr: {
          essential: true
        },
        auth_time: {
          essential: true
        }
      }
    })
  });
  url.search = new URLSearchParams(params).toString();
  ctx.redirect(url.href);
}

async function verifyIdentity(token, keys, cfg, nonce) {
  let claims;
  try {
    ({
      payload: claims
    } = await require('jose').jwtVerify(token, keys, {
      issuer: cfg.issuer,
      audience: cfg.clientId,
      algorithms: ['RS256', 'ES256'],
      requiredClaims: ['sub', 'exp', 'iat', 'nonce']
    }));
  } catch {
    fail(401, 'Identité non vérifiée.');
  }
  if (claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub || (Array.isArray(claims.aud) && claims.aud.length > 1 || claims.azp) && claims.azp !== cfg.clientId) fail(401, 'Identité invalide.');
  return claims;
}
async function finish(ctx, db, cfg) {
  const browser = ctx.cookies.get(browserCookie, {
    signed: false
  });
  if (!browser || typeof ctx.query.state !== 'string' || typeof ctx.query.code !== 'string') fail(401, 'Connexion interrompue.');
  const {
    rows: [attempt]
  } = await db.query(`DELETE FROM mbc_sites.login_attempt WHERE state_hash=$1 AND browser_hash=$2
    AND expires>now() RETURNING *`, [hash(ctx.query.state), hash(browser)]);
  if (!attempt) fail(401, 'Connexion expirée.');
  ctx.cookies.set(browserCookie, null, cookie);
  const endpoints = await provider(cfg.issuer);
  const response = await fetch(endpoints.token, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code: ctx.query.code,
      grant_type: 'authorization_code',
      redirect_uri: cfg.redirect || cfg.origin + callback,
      ...(attempt.verifier && {code_verifier: attempt.verifier})
    })
  });
  if (!response.ok) fail(401, 'Connexion refusée.');
  const tokens = await response.json();
  const {jwtVerify} = require('jose');
  const keyset = endpoints.keys;
  const claims = await verifyIdentity(tokens.id_token, keyset, cfg, attempt.nonce);
  let subject = cfg.issuer + '#' + claims.sub;
  let email = typeof claims.email === 'string' ? claims.email : '';
  let names = claims;
  if ((!email || cfg.portalOnly) && tokens.access_token) {
    const profileResponse = await fetch(endpoints.userinfo, {
      headers: {
        Authorization: 'Bearer ' + tokens.access_token
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!profileResponse.ok) fail(401, 'Profil ProConnect indisponible.');
    const isJson = (profileResponse.headers.get('content-type') || '').includes('application/json');
    const profile = isJson ? await profileResponse.json() : (await jwtVerify(await profileResponse.text(), keyset, {
      issuer: cfg.issuer,
      audience: cfg.clientId,
      algorithms: ['RS256', 'ES256']
    })).payload;
    if (profile.sub !== claims.sub) fail(401, 'Profil ProConnect incohérent.');
    email = typeof profile.email === 'string' ? profile.email : email;
    names = {...claims, ...profile};
  }
  if (cfg.portalOnly) {
    strongTime(claims, true);
    if (!email) fail(401, 'Adresse électronique absente du profil ProConnect.');
    subject = 'strapi:' + await account(db, cfg, {email, sub: claims.sub, given_name: names.given_name, usual_name: names.usual_name});
  }
  const token = secret();
  if (attempt.mobile_challenge) {
    await db.query("INSERT INTO mbc_sites.ticket VALUES ($1,$2,$3,$4,now()+interval '1 minute')", [hash(token), attempt.mobile_challenge, subject, email]);
    ctx.redirect('mabase://multisite/callback?ticket=' + token);
  } else {
    const at = strongTime(claims, cfg.portalOnly);
    // One hour without activity closes the session; it never outlives the working day opened by the strong sign-in.
    await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,'portal',$4,least(now()+interval '1 hour',$4::timestamptz+interval '8 hours'))", [hash(token), subject, email, at]);
    ctx.cookies.set(sessionCookie, token, {
      ...cookie,
      sameSite: 'strict',
      maxAge: 8 * 3600000
    });
    ctx.redirect('/multisite/cms/');
  }
}

// The same account as in the app: found by its address, or created the way the app's sign-in creates it.
async function account(db, cfg, profile) {
  if (cfg.findOrCreateUser) await cfg.findOrCreateUser(profile);
  const {rows: [user]} = await db.query(`SELECT document_id, coalesce(blocked,false) AS blocked FROM public.up_users
    WHERE email=$1 AND confirmed ORDER BY id LIMIT 1`, [profile.email]);
  if (!user?.document_id) fail(403, 'Aucun compte Ma Base Connectée ne correspond à cette adresse.');
  if (user.blocked) fail(403, 'Ce compte est bloqué.');
  return user.document_id;
}

async function exchange(db, body) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(body.ticket) || !/^[A-Za-z0-9_-]{43,128}$/.test(body.verifier)) fail(401, 'Échange invalide.');
  const {
    rows: [ticket]
  } = await db.query(`DELETE FROM mbc_sites.ticket WHERE token_hash=$1 AND challenge=$2
    AND expires>now() RETURNING subject,email`, [hash(body.ticket), challenge(body.verifier)]);
  if (!ticket) fail(401, 'Session expirée.');
  const token = secret();
  await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,'mobile',NULL,now()+interval '8 hours')", [hash(token), ticket.subject, ticket.email]);
  return {
    token
  };
}

async function current(ctx, db, cfg) {
  const auth = ctx.get('authorization');
  const mobile = Boolean(auth);
  if (mobile && !auth.startsWith('Bearer ')) fail(401, 'Session mobile requise.');
  const token = mobile ? auth.slice(7) : ctx.cookies.get(sessionCookie, {
    signed: false
  });
  const localJwt = mobile && cfg.verifyStrapi && typeof token === 'string' && token.length <= 8192 &&
    /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
  let localSubject;
  if (localJwt) {
    let claims;
    try { claims = await cfg.verifyStrapi(token); } catch { fail(401, 'Session Strapi invalide.'); }
    if (!Number.isSafeInteger(claims?.id) || !Number.isSafeInteger(claims.exp) ||
        claims.exp <= Date.now() / 1000) fail(401, 'Session Strapi expirée.');
    const {rows: [account]} = await db.query(`SELECT document_id,email FROM up_users WHERE id=$1
      AND confirmed AND NOT blocked AND (provider='proconnect' OR ($2 AND provider='local')) FOR SHARE`,
      [claims.id, cfg.testAccounts === true]);
    if (!account?.document_id) fail(401, 'Compte indisponible.');
    localSubject = 'strapi:' + account.document_id;
    await db.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,expires)
      VALUES ($1,$2,$3,'mobile',to_timestamp($4)) ON CONFLICT(token_hash) DO NOTHING`,
      [hash(token),localSubject,account.email,claims.exp]);
  } else if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'Veuillez vous connecter.');
  if (!mobile && ctx.method !== 'GET' && ctx.get('origin') !== cfg.origin) fail(403, 'Origine non autorisée.');
  const lock = ctx.path === '/multisite/logout' ? 'FOR UPDATE' : 'FOR SHARE';
  const {
    rows: [user]
  } = await db.query(`SELECT token_hash,subject,email,strong_at,kind,expires FROM mbc_sites.session
    WHERE token_hash=$1 AND expires>now() AND NOT revoked AND kind=$2 ${lock}`, [hash(token), mobile ? 'mobile' : 'portal']);
  if (!user || (localSubject && user.subject !== localSubject)) fail(401, 'Session expirée.');
  if (!mobile && user.strong_at) await db.query(`UPDATE mbc_sites.session SET expires=least(now()+interval '1 hour',strong_at+interval '8 hours')
    WHERE token_hash=$1 AND expires<now()+interval '55 minutes'`, [user.token_hash]);
  return user;
}
function rowId(input) {
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) fail(400,'Identifiant invalide.');
  return value;
}

async function strapiUser(db, user) {
  if (!user.subject.startsWith('strapi:')) return null;
  const {rows:[account]} = await db.query('SELECT id FROM public.up_users WHERE document_id=$1 AND confirmed AND NOT blocked',[user.subject.slice(7)]);
  if (!account) fail(401,'Compte indisponible.');
  return account.id;
}

// Staging only: the visual editor opens with a test- account, since ProConnect is not configured there.
// Never available elsewhere: the flag and the staging application id are both required.
const stagingId = 'app_cab76311-7860-480f-b5dd-d825f638108a';
const recetteEnabled = cfg => 'recette' in cfg ? !!cfg.recette : process.env.MBC_PREPROD === 'true' && process.env.APP_ID === stagingId;

async function recette(ctx, db, cfg, body) {
  if (!recetteEnabled(cfg)) fail(404, 'Page introuvable.');
  if (ctx.method === 'GET') return {enabled: true};
  const username = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!/^test-[a-z0-9-]{1,30}$/.test(username) || !password || password.length > 200) fail(401, 'Identifiant ou mot de passe incorrect.');
  const {rows: [user]} = await db.query(`SELECT document_id,email,password FROM public.up_users
    WHERE username=$1 AND provider='local' AND confirmed AND NOT coalesce(blocked,false)`, [username]);
  const verify = cfg.verifyPassword || ((plain, stored) => strapi.plugin('users-permissions').service('user').validatePassword(plain, stored));
  if (!user || !user.password || !await verify(password, user.password)) fail(401, 'Identifiant ou mot de passe incorrect.');
  const token = secret();
  await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,'portal',now(),now()+interval '1 hour')", [hash(token), 'strapi:' + user.document_id, user.email || '']);
  ctx.cookies.set(sessionCookie, token, {...cookie, sameSite: 'strict', maxAge: 8 * 3600000});
  return {ok: true};
}

module.exports = {
  strapiUser,rowId,recette,appCallback,
  config,
  start,
  finish,
  exchange,
  current,
  sessionCookie,
  cookie,
  strongTime,
  challenge,
  verifyIdentity
};
