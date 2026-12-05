export default () => async (ctx, next) => {
  if (ctx.path === '/_health' || ctx.path === '/api/health') return next();
  if (process.env.MBC_SITES_STRAPI_MOBILE === 'true' && ctx.method === 'POST' && ctx.path === '/api/auth/local') return next();
  // Places and bookings keep their historical routes, guarded by the place-manager policy, for the app's management screen.
  if (process.env.MBC_SITES_STRAPI_MOBILE === 'true' && /^\/api\/(infrastructures|reservations)(\/|$)/.test(ctx.path)) return next();
  if (ctx.path.startsWith('/multisite/')) {
    if (process.env.MBC_SITES_ENABLED === 'true') return next();
    ctx.set('Cache-Control', 'no-store');
    ctx.status = 503;
    ctx.body = { error: 'Le client ProConnect de recette reste à configurer.' };
    return;
  }
  ctx.status = 404;
};
