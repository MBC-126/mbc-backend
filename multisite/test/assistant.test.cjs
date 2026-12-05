const assert = require('node:assert/strict');
const {test} = require('node:test');
const http = require('node:http');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

test('n8n propose, la personne réoriente puis valide : rien ne part sans décision humaine', async t => {
  // A stand-in for n8n: it records the start call and every call to its resume link.
  const calls = [];
  const n8n = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => { calls.push({path: req.url, auth: req.headers.authorization, body: JSON.parse(raw)}); res.end('{}'); });
  });
  await new Promise(r => n8n.listen(0, '127.0.0.1', r));
  t.after(() => n8n.close());
  const origin = 'http://127.0.0.1:' + n8n.address().port;
  const assistant = {url: origin + '/webhook/mbc-assistant', origin, secret: 's'.repeat(40), callback: 'c'.repeat(40)};

  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A'),('b','Base B');
    INSERT INTO mbc_sites.membership VALUES ('a','redacteur','editor'),('a','chef','manager'),('b','autre','manager');
    CREATE TABLE public.events(id serial PRIMARY KEY, document_id text, name text, location text, description text, date date, time time,
      is_recurring bool, recurrence_pattern text, recurrence_end_date date, is_active bool, created_at timestamptz, updated_at timestamptz, published_at timestamptz);`);
  const tokens = {};
  for (const who of ['redacteur', 'chef', 'autre']) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES ($1,$2,$3,'portal',now(),now()+interval '1 hour')`,
      [hash(tokens[who]), who, who + '@example.invalid']);
  }
  const cfg = {origin: 'https://portail.invalid', centralSubjects: [], assistant};
  const call = (who, path, body, auth) => pg.transaction(tx => dispatch({
    method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => tokens[who]}, get: k => k === 'origin' ? cfg.origin : k === 'authorization' ? auth || '' : ''
  }, tx, cfg));
  const n8nCall = body => call(null, '/assist/proposals', body, 'Bearer ' + assistant.callback);
  const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  await assert.rejects(call('redacteur', '/sites/a/assist/menu', {}), {status: 400});
  await assert.rejects(call('autre', '/sites/a/assist/menu', {text: 'Lundi : poulet'}), {status: 403});
  const {id} = await call('redacteur', '/sites/a/assist/menu', {text: 'Lundi : poulet rôti. Mardi : lasagnes.'});
  assert.equal(calls[0].path, '/webhook/mbc-assistant');
  assert.equal(calls[0].auth, 'Bearer ' + assistant.secret);
  assert.deepEqual([calls[0].body.proposalId, calls[0].body.kind, calls[0].body.site.code], [id, 'menu', 'a']);

  // n8n deposits its proposal with its resume link; a wrong secret or a foreign link is refused.
  const proposal = {items: [{date: today, meal: 'Poulet rôti'}, {date: tomorrow, meal: 'Lasagnes'}]};
  await assert.rejects(call(null, '/assist/proposals', {proposalId: id, kind: 'menu', proposal, resumeUrl: origin + '/webhook-waiting/1'}, 'Bearer faux'), {status: 401});
  await assert.rejects(n8nCall({proposalId: id, kind: 'menu', proposal, resumeUrl: 'https://ailleurs.invalid/webhook-waiting/1'}), {status: 400});
  await n8nCall({proposalId: id, kind: 'menu', proposal, note: 'Deux jours reconnus.', resumeUrl: origin + '/webhook-waiting/1'});
  let [item] = (await call('chef', '/sites/a/proposals')).items;
  assert.deepEqual([item.status, item.round, item.proposal.items.length, item.note], ['proposed', 1, 2, 'Deux jours reconnus.']);
  assert.equal((await call('chef', '/sites/a/feed')).menus.length, 0, 'rien n’est publié avant la décision');

  // Steering: the instruction reaches the waiting workflow, which drafts again.
  await call('chef', '/sites/a/proposals/' + id, {action: 'revise', instruction: 'Le mardi, c’est des lasagnes végétariennes.'});
  assert.deepEqual([calls[1].path, calls[1].body.decision, calls[1].body.instruction], ['/webhook-waiting/1', 'revise', 'Le mardi, c’est des lasagnes végétariennes.']);
  await assert.rejects(call('chef', '/sites/a/proposals/' + id, {action: 'approve'}), {status: 409});
  await n8nCall({proposalId: id, kind: 'menu', proposal: {items: [{date: today, meal: 'Poulet rôti'}, {date: tomorrow, meal: 'Lasagnes végétariennes'}]},
    resumeUrl: origin + '/webhook-waiting/2'});
  [item] = (await call('chef', '/sites/a/proposals')).items;
  assert.equal(item.round, 2);

  // Validation with a last human touch: published at once, and n8n is told so it can end.
  await call('redacteur', '/sites/a/proposals/' + id, {action: 'approve',
    proposal: {items: [{date: today, meal: 'Poulet rôti, haricots verts'}, {date: tomorrow, meal: 'Lasagnes végétariennes'}]}});
  assert.deepEqual((await call('chef', '/sites/a/feed')).menus.map(m => m.meal), ['Poulet rôti, haricots verts', 'Lasagnes végétariennes']);
  assert.deepEqual([calls[2].path, calls[2].body.decision], ['/webhook-waiting/2', 'approved']);
  assert.equal((await call('chef', '/sites/a/proposals')).items.length, 0);
  await assert.rejects(call('chef', '/sites/a/proposals/' + id, {action: 'approve'}), {status: 409});

  // A structured menu from n8n keeps starter, main course, dessert and the nutrition of each dish, up to the app.
  const third = await call('redacteur', '/sites/a/assist/menu', {text: 'Jeudi : velouté, rôti, tarte'});
  const nextDay = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  await n8nCall({proposalId: third.id, kind: 'menu', resumeUrl: origin + '/webhook-waiting/9', proposal: {items: [{date: nextDay,
    entree: 'Velouté de potiron', plat: 'Rôti de porc\nHaricots verts', dessert: 'Tarte aux pommes',
    nutrition: {plat: [{nom: 'Rôti de porc', nutrition: {calories: '~380 kcal', proteines: '36g', glucides: '2g'}}, {nom: 'Inventé', nutrition: {calories: '1 kcal'}}]}}]}});
  await call('chef', '/sites/a/proposals/' + third.id, {action: 'approve'});
  const structured = (await call('chef', '/sites/a/feed')).menus.find(m => m.date === nextDay);
  assert.deepEqual([structured.courses.entree, structured.courses.plat, structured.courses.dessert], ['Velouté de potiron', 'Rôti de porc\nHaricots verts', 'Tarte aux pommes']);
  assert.deepEqual(structured.courses.nutrition.plat, [{nom: 'Rôti de porc', nutrition: {calories: '~380 kcal', proteines: '36g', glucides: '2g'}}], 'une valeur sur un plat absent du menu est écartée');
  assert.equal(structured.meal, 'Velouté de potiron\nRôti de porc\nHaricots verts\nTarte aux pommes');
  // A flat nutrition list for the whole day is sorted into starter, main course and dessert by dish name.
  const flat = require('../menus.cjs').courses({entree: 'Crudités', plat: 'Blanquette\nRiz', dessert: 'Éclair',
    nutrition: [{nom: 'Riz', nutrition: {calories: '~150 kcal'}}, {nom: 'Crudités', nutrition: {calories: '~60 kcal'}}, {nom: 'Éclair', nutrition: {calories: '~300 kcal'}}]});
  assert.deepEqual([flat.nutrition.entree.map(d => d.nom), flat.nutrition.plat.map(d => d.nom), flat.nutrition.dessert.map(d => d.nom)], [['Crudités'], ['Riz'], ['Éclair']]);

  // Mail senders: a manager allows an address for the base; it then belongs to that base only.
  await assert.rejects(call('redacteur', '/sites/a/mail-senders', {action: 'add', address: 'bcom@intradef.invalid'}), {status: 403});
  for (const address of ['BCom@intradef.invalid', 'sport@intradef.invalid']) await call('chef', '/sites/a/mail-senders', {action: 'add', address});
  await assert.rejects(call('autre', '/sites/b/mail-senders', {action: 'add', address: 'bcom@intradef.invalid'}), {status: 409});
  assert.deepEqual((await call('chef', '/sites/a/mail-senders')).items.map(i => i.address), ['bcom@intradef.invalid', 'sport@intradef.invalid']);
  const senderCall = body => call(null, '/assist/sender', body, 'Bearer ' + assistant.callback);
  assert.equal((await senderCall({address: 'bcom@intradef.invalid'})).site.code, 'a');
  await assert.rejects(senderCall({address: 'inconnu@intradef.invalid'}), {status: 403});
  await assert.rejects(call(null, '/assist/sender', {address: 'bcom@intradef.invalid'}, 'Bearer faux'), {status: 401});
  // An unknown sender is refused, and a known one lands on its own base even if n8n names another.
  await assert.rejects(n8nCall({kind: 'notice', site: 'a', sender: 'inconnu@intradef.invalid', proposal: {title: 'x', body: 'y'}, resumeUrl: origin + '/webhook-waiting/8'}), {status: 403});

  // A news flash received by mail through n8n is published by the person who validates it.
  const mail = await n8nCall({kind: 'notice', site: 'b', sender: 'bcom@intradef.invalid', source: 'Coupure d’eau',
    proposal: {title: 'Coupure d’eau jeudi', body: 'Bâtiments 10 à 14, de 8 h à 12 h.'}, resumeUrl: origin + '/webhook-waiting/3'});
  [item] = (await call('chef', '/sites/a/proposals')).items;
  assert.deepEqual([item.origin, item.kind, item.status], ['mail', 'notice', 'proposed']);
  await call('chef', '/sites/a/proposals/' + mail.id, {action: 'approve'});
  assert.deepEqual((await call('chef', '/sites/a/feed')).notices.map(n => n.title), ['Coupure d’eau jeudi'], 'publiée par la personne qui valide, sans deuxième relecture');
  assert.equal((await call('redacteur', '/sites/a/desk')).notices.length, 0);

  // An agenda event read in a mail: the editor cannot publish it, a manager of the base can, and it lands in the base's events.
  const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const event = await n8nCall({kind: 'event', site: 'a', sender: 'sport@intradef.invalid', source: 'Cross de la base',
    proposal: {name: 'Cross de la base', date: nextWeek, time: '09:30', location: 'Piste d’athlétisme', description: 'Inscriptions au CSA.', isRecurring: false},
    resumeUrl: origin + '/webhook-waiting/5'});
  await assert.rejects(call('redacteur', '/sites/a/proposals/' + event.id, {action: 'approve'}), {status: 403});
  await call('chef', '/sites/a/proposals/' + event.id, {action: 'approve'});
  const {rows: [agenda]} = await pg.query(`SELECT e.name,e.location,e.date::text AS date,left(e.time::text,5) AS time FROM public.events e
    JOIN mbc_sites.content_site c ON c.document_id=e.document_id AND c.kind='events' AND c.site='a'`);
  assert.deepEqual(agenda, {name: 'Cross de la base', location: 'Piste d’athlétisme', date: nextWeek, time: '09:30'});

  // Reply by mail: only an address allowed to validate gets a code, and only that address can use it.
  const quiet = await n8nCall({kind: 'notice', site: 'a', sender: 'sport@intradef.invalid', source: 'Tournoi',
    proposal: {title: 'Tournoi de foot', body: 'Vendredi midi au stade.'}, resumeUrl: origin + '/webhook-waiting/20'});
  assert.equal(quiet.reply, null, 'pas de validation par mail sans autorisation');
  await assert.rejects(call('redacteur', '/sites/a/mail-senders', {action: 'validate', address: 'sport@intradef.invalid', enabled: true}), {status: 403});
  await call('chef', '/sites/a/mail-senders', {action: 'validate', address: 'sport@intradef.invalid', enabled: true});
  assert.equal((await call('chef', '/sites/a/mail-senders')).items.find(i => i.address === 'sport@intradef.invalid').canValidate, true);
  const offered = await n8nCall({kind: 'notice', site: 'a', sender: 'sport@intradef.invalid', source: 'Gala',
    proposal: {title: 'Gala de fin d’année', body: 'Samedi soir au mess, inscription au secrétariat.'}, resumeUrl: origin + '/webhook-waiting/21'});
  assert.match(offered.reply.code, /^[0-9A-F]{16}$/);
  assert.deepEqual([offered.reply.to, offered.reply.proposal.title], ['sport@intradef.invalid', 'Gala de fin d’année']);
  const replyCall = (body, auth = 'Bearer ' + assistant.callback) => call(null, '/assist/reply', body, auth);
  await assert.rejects(replyCall({code: offered.reply.code, from: 'sport@intradef.invalid', text: 'OK'}, 'Bearer faux'), {status: 401});
  await assert.rejects(replyCall({code: offered.reply.code, from: 'bcom@intradef.invalid', text: 'OK'}), {status: 403}, 'une autre adresse ne valide pas');
  await assert.rejects(replyCall({code: '0000000000000000', from: 'sport@intradef.invalid', text: 'OK'}), {status: 404});
  // A free reply steers a new version; the quoted message below it is ignored.
  const steered = await replyCall({code: offered.reply.code, from: 'Sport@intradef.invalid',
    text: 'Préciser que la tenue de soirée est demandée.\n\nLe 5 déc. 2026, Ma Base Connectée a écrit :\n> Voici la proposition\n> OK'});
  assert.deepEqual([steered.action, steered.status], ['revise', 'analyzing']);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).body.instruction], ['/webhook-waiting/21', 'Préciser que la tenue de soirée est demandée.']);
  await assert.rejects(replyCall({code: offered.reply.code, from: 'sport@intradef.invalid', text: 'OK'}), {status: 404}, 'un code ne sert qu’une fois');
  const revised = await n8nCall({proposalId: offered.id, kind: 'notice', proposal: {title: 'Gala de fin d’année', body: 'Samedi soir au mess, tenue de soirée.'},
    resumeUrl: origin + '/webhook-waiting/22'});
  assert.notEqual(revised.reply.code, offered.reply.code);
  const approved = await replyCall({code: revised.reply.code, from: 'sport@intradef.invalid', text: 'ok merci\n'});
  assert.equal(approved.action, 'approve');
  assert.ok((await call('chef', '/sites/a/feed')).notices.some(n => n.title === 'Gala de fin d’année'), 'publié par la réponse OK');
  assert.equal(calls.at(-1).body.decision, 'approved');
  // « ANNULER » abandons.
  const loto = await n8nCall({kind: 'notice', site: 'a', sender: 'sport@intradef.invalid', source: 'Loto',
    proposal: {title: 'Loto', body: 'Jeudi.'}, resumeUrl: origin + '/webhook-waiting/23'});
  assert.equal((await replyCall({code: loto.reply.code, from: 'sport@intradef.invalid', text: 'Annuler, erreur de ma part'})).action, 'abandon');

  // Abandon tells n8n to stop; an empty answer from n8n is shown as a failure, never published.
  const second = await call('redacteur', '/sites/a/assist/notice', {text: 'Pot de départ vendredi'});
  await n8nCall({proposalId: second.id, kind: 'notice', failed: true, note: 'Texte trop court.', resumeUrl: origin + '/webhook-waiting/4'});
  [item] = (await call('chef', '/sites/a/proposals')).items.filter(p => p.id === second.id);
  assert.deepEqual([item.status, item.note], ['failed', 'Texte trop court.']);
  await call('redacteur', '/sites/a/proposals/' + second.id, {action: 'abandon'});
  assert.equal(calls.at(-1).body.decision, 'abandoned');
});
