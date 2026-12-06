// Optional pilot, served outside the legacy content API and its public permissions.
import path from 'path';

export default (_config, { strapi }) => {
  if (process.env.MBC_SITES_ENABLED !== 'true') return (_ctx, next) => next();
  const directory = path.join(process.cwd(), 'multisite');
  const { dispatch } = require(path.join(directory, 'api.cjs'));
  const cfg = require(path.join(directory, 'auth.cjs')).config(process.env);
  if (process.env.MBC_SITES_STRAPI_MOBILE === 'true') {
    cfg.verifyStrapi = token => strapi.plugin('users-permissions').service('jwt').verify(token);
    cfg.testAccounts = process.env.MBC_PREPROD === 'true';
  }
  if (cfg.portalOnly) cfg.findOrCreateUser = profile => strapi.service('api::auth.auth').findOrCreateUser(profile);
  return async (ctx, next) => {
    // The editor shares the app's ProConnect callback. Its random state never has the dots of the app's signed state.
    if (cfg.portalOnly && ctx.path === '/api/auth/proconnect/callback' && typeof ctx.query.state === 'string' &&
        /^[A-Za-z0-9_-]{43}$/.test(ctx.query.state)) ctx.path = '/multisite/auth/callback';
    if (!ctx.path.startsWith('/multisite/')) return next();
    ctx.set('Cache-Control', 'no-store');
    ctx.set('Referrer-Policy', 'no-referrer');
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const pool = strapi.db.connection.client;
    const db = await pool.acquireConnection();
    try {
      await db.query('BEGIN');
      ctx.state = ctx.state || {};
      const result = await dispatch(ctx, db, cfg);
      await db.query('COMMIT');
      // Mails announcing a change leave only once it is saved; a failed mail never undoes the change.
      for (const job of ctx.state.mbcAfter || []) job().catch(() => strapi.log.warn('Multi-sites : mail de rôle non envoyé.'));
      if (result !== undefined) ctx.body = result;
    } catch (err) {
      await db.query('ROLLBACK');
      const status = Number(err.status);
      ctx.status = [400,401,403,404,409].includes(status) ? status : 503;
      if (ctx.status === 503) strapi.log.error('Multi-sites: opération indisponible.');
      ctx.body = { error: ctx.status === 503 ? 'Service multi-sites indisponible.' : err.message };
    } finally {
      await pool.releaseConnection(db);
    }
  };
};
