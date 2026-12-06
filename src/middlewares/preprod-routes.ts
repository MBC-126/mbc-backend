export default () => async (ctx, next) => {
  if (ctx.path === '/_health' || ctx.path === '/api/health') return next();
  if (process.env.MBC_SITES_STRAPI_MOBILE === 'true' && ctx.method === 'POST' && ctx.path === '/api/auth/local') return next();
  // Places and bookings keep their historical routes, guarded by the place-manager policy, for the app's management screen.
  if (process.env.MBC_SITES_STRAPI_MOBILE === 'true' && /^\/api\/(infrastructures|reservations)(\/|$)/.test(ctx.path)) return next();
  // The editor's ProConnect sign-in comes back on the app's callback; the multisite middleware takes it from there.
  if (process.env.PROCONNECT_CLIENT_ID && ctx.method === 'GET' && ctx.path === '/api/auth/proconnect/callback' &&
      typeof ctx.query.state === 'string' && /^[A-Za-z0-9_-]{43}$/.test(ctx.query.state)) return next();
  if (ctx.path.startsWith('/multisite/')) {
    if (process.env.MBC_SITES_ENABLED === 'true') return next();
    ctx.set('Cache-Control', 'no-store');
    ctx.status = 503;
    ctx.body = { error: 'Le client ProConnect de recette reste à configurer.' };
    return;
  }
  ctx.status = 404;
};
