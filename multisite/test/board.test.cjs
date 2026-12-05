const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

test('L’éditeur visuel voit tout ce que montre l’app, masque une annonce et la fait expirer', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A');
    INSERT INTO mbc_sites.membership VALUES ('a','redacteur','editor'),('a','chef','manager'),('a','agent','member');`);
  const tokens = {};
  for (const [who, kind] of [['redacteur', 'portal'], ['chef', 'portal'], ['agent', 'mobile']]) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES ($1,$2,'x@example.invalid',$3,now(),now()+interval '1 hour')`,
      [hash(tokens[who]), who, kind]);
  }
  const cfg = {origin: 'https://portail.invalid', centralSubjects: []};
  const call = (who, path, body) => pg.transaction(tx => dispatch({method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => tokens[who]}, get: k => k === 'origin' ? cfg.origin : k === 'authorization' && who === 'agent' ? 'Bearer ' + tokens[who] : ''},
    {query: async (sql, args) => { const r = await tx.query(sql, args); return {...r, rowCount: r.affectedRows}; }}, cfg));

  const soon = new Date(Date.now() + 3600000).toISOString();
  const {id} = await call('redacteur', '/sites/a/notices', {title: 'Exercice incendie', body: 'Jeudi 10 h.', showNotice: true, sendPush: false, expiresAt: soon});
  await assert.rejects(call('redacteur', '/sites/a/notices', {title: 'X', body: 'Y', showNotice: true, sendPush: false, expiresAt: '2001-01-01T00:00:00Z'}), {status: 400});
  let board = await call('chef', '/sites/a/board');
  assert.deepEqual(board.notices.map(n => [n.title, n.status]), [['Exercice incendie', 'published']], 'publiée directement par son auteur');
  assert.deepEqual([board.bulletins, board.events], [[], []], 'sans tables Strapi, l’instantané reste disponible');
  assert.deepEqual([board.site.booking_limit, board.site.booking_limit_managers_exempt], [2, true]);
  assert.deepEqual((await call('agent', '/sites/a/visit')).notices.map(n => n.title), ['Exercice incendie']);

  await call('redacteur', '/sites/a/notices/' + id, {action: 'hide'});
  assert.equal((await call('agent', '/sites/a/visit')).notices.length, 0, 'masquée : elle quitte l’app aussitôt');
  board = await call('chef', '/sites/a/board');
  assert.deepEqual(board.notices.map(n => [n.status, n.show_notice]), [['published', false]], 'l’éditeur la voit encore, estompée');
  await call('redacteur', '/sites/a/notices/' + id, {action: 'show'});
  assert.equal((await call('agent', '/sites/a/visit')).notices.length, 1);
  await assert.rejects(call('agent', '/sites/a/notices/' + id, {action: 'hide'}), {status: 403});

  await pg.exec(`UPDATE mbc_sites.notice SET expires_at=now()-interval '1 minute'`);
  assert.equal((await call('agent', '/sites/a/visit')).notices.length, 0, 'expirée : elle quitte l’app d’elle-même');
  assert.equal((await call('chef', '/sites/a/board')).notices.length, 0);
});
