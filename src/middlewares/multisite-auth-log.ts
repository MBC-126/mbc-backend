// Strapi's HTTP logger reads ctx.url after the downstream middleware returns.
export default () => async (ctx, next) => {
  if (!ctx.path.startsWith('/multisite/auth/')) return next();
  try {
    await next();
  } finally {
    ctx.querystring = '';
  }
};
