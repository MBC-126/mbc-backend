const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

test('Le responsable administre les contenus de sa base, et seulement de sa base', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A'),('b','Base B');
    INSERT INTO mbc_sites.membership VALUES ('a','chef','manager'),('a','redacteur','editor'),('b','autre','manager'),('a','strapi:u-camille','member');
    CREATE TABLE up_users(id serial PRIMARY KEY, document_id text, first_name text, last_name text, rank text, email text, confirmed bool DEFAULT true, blocked bool DEFAULT false);
    INSERT INTO up_users(document_id,first_name,last_name,rank,email) VALUES ('u-camille','Camille','Durand','Adjudant','c@example.invalid'),('u-ailleurs','Léo','Martin','Capitaine','l@example.invalid');
    CREATE TABLE infrastructures(id serial PRIMARY KEY, document_id text, name text, description text, type text, capacity int, location text, is_free_access bool,
      open_to_visitors bool, icon_key text, is_active bool, ics_token text, created_at timestamptz, updated_at timestamptz, published_at timestamptz);
    CREATE TABLE components_infrastructure_booking_rules(id serial PRIMARY KEY, open_days jsonb, open_hours jsonb, min_duration_min int, max_duration_min int, lead_time_min int, cooldown_min int);
    CREATE TABLE infrastructures_cmps(id serial PRIMARY KEY, entity_id int, cmp_id int, component_type text, field text, "order" int);
    CREATE TABLE infrastructures_managers_lnk(infrastructure_id int, user_id int);
    CREATE TABLE infrastructure_blackouts(id serial PRIMARY KEY, document_id text, start_at timestamptz, end_at timestamptz, reason text, created_at timestamptz, updated_at timestamptz, published_at timestamptz);
    CREATE TABLE infrastructure_blackouts_infrastructure_lnk(infrastructure_blackout_id int, infrastructure_id int);
    CREATE TABLE emergency_contacts(id serial PRIMARY KEY, document_id text, title text, number text, icon text, "order" int, created_at timestamptz, updated_at timestamptz, published_at timestamptz);
    CREATE TABLE carpools(id serial PRIMARY KEY, document_id text, departure_location text, arrival_location text, departure_time timestamp, trip_type text, available_seats int,
      etat_covoiturage text, report_status text, meeting_point text, updated_at timestamptz);
    INSERT INTO carpools(document_id,departure_location,arrival_location,departure_time,trip_type,available_seats,etat_covoiturage,report_status) VALUES ('trip','Gare','Base',now()+interval '1 day','offre',2,'active','reported');
    INSERT INTO mbc_sites.content_site VALUES ('a','carpools','trip');
    CREATE TABLE important_announcements(id serial PRIMARY KEY, document_id text, title text, content text, icon text, priority text, start_date timestamptz, display_until timestamptz,
      is_active bool, created_at timestamptz, updated_at timestamptz, published_at timestamptz);`);
  const tokens = {};
  for (const who of ['chef', 'redacteur', 'autre']) {
    tokens[who] = randomBytes(32).toString('base64url');
    await pg.query(`INSERT INTO mbc_sites.session(token_hash,subject,email,kind,strong_at,expires) VALUES ($1,$2,'x@example.invalid','portal',now(),now()+interval '1 hour')`, [hash(tokens[who]), who]);
  }
  const cfg = {origin: 'https://portail.invalid', centralSubjects: []};
  const call = (who, path, body) => pg.transaction(tx => dispatch({method: body ? 'POST' : 'GET', path: '/multisite' + path, query: {}, request: {body},
    cookies: {get: () => tokens[who]}, get: k => k === 'origin' ? cfg.origin : ''}, {query: async (q, a) => { const r = await tx.query(q, a); return {...r, rowCount: r.affectedRows}; }}, cfg));

  const room = {name: 'Salle de réunion', type: 'salle', capacity: 20, location: 'Bât. 12', freeAccess: false, openToVisitors: true,
    bookingRules: {openDays: [1, 2, 3, 4, 5], openHours: [{start: '08:00', end: '18:00'}], minDurationMin: 30, maxDurationMin: 120, leadTimeMin: 60, cooldownMin: 0},
    managers: ['u-camille']};
  await assert.rejects(call('redacteur', '/sites/a/content/infrastructures', {action: 'create', fields: room}), {status: 403});
  await assert.rejects(call('chef', '/sites/a/content/infrastructures', {action: 'create', fields: {...room, managers: ['u-ailleurs']}}), {status: 400}, 'un gestionnaire doit être affecté à la base');
  const {id} = await call('chef', '/sites/a/content/infrastructures', {action: 'create', fields: room});
  let admin = (await call('chef', '/sites/a/board')).admin;
  const [place] = admin.infrastructures;
  assert.deepEqual([place.name, place.openToVisitors, place.rules.min_duration_min, place.managers], ['Salle de réunion', true, 30, ['u-camille']]);
  assert.deepEqual(admin.people.map(p => p.name), ['Adjudant Camille Durand']);

  await call('chef', '/sites/a/content/infrastructures', {action: 'update', id, fields: {...room, capacity: 24, bookingRules: {...room.bookingRules, minDurationMin: 60}}});
  admin = (await call('chef', '/sites/a/board')).admin;
  assert.deepEqual([admin.infrastructures[0].capacity, admin.infrastructures[0].rules.min_duration_min], [24, 60]);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM components_infrastructure_booking_rules')).rows[0].n, 1, 'les règles sont mises à jour, pas dupliquées');
  await assert.rejects(call('autre', '/sites/b/content/infrastructures', {action: 'update', id, fields: room}), {status: 404}, 'une autre base n’y touche pas');

  await call('chef', '/sites/a/blackouts', {place: id, start: new Date(Date.now() + 86400000).toISOString(), end: new Date(Date.now() + 2 * 86400000).toISOString(), reason: 'Travaux'});
  const [period] = (await call('chef', '/sites/a/board')).admin.infrastructures[0].blackouts;
  assert.equal(period.reason, 'Travaux');
  await call('chef', '/sites/a/blackouts', {place: id, action: 'remove', id: period.id});
  await call('chef', '/sites/a/content/infrastructures', {action: 'archive', id});
  assert.equal((await call('chef', '/sites/a/board')).admin.infrastructures[0].isActive, false);

  const phone = await call('chef', '/sites/a/content/contacts', {action: 'create', fields: {title: 'Infirmerie', number: '04 95 00 00 01'}});
  assert.deepEqual((await call('chef', '/sites/a/board')).admin.contacts.map(c => c.title), ['Infirmerie']);
  await call('chef', '/sites/a/content/contacts', {action: 'remove', id: phone.id});
  assert.equal((await call('chef', '/sites/a/board')).admin.contacts.length, 0);

  const [trip] = (await call('chef', '/sites/a/board')).admin.carpools;
  assert.equal(trip.report, 'reported');
  await assert.rejects(call('chef', '/sites/a/content/carpools', {action: 'update', id: trip.id, fields: {}}), {status: 400}, 'une publication ne se réécrit pas');
  await call('chef', '/sites/a/content/carpools', {action: 'archive', id: trip.id});
  assert.equal((await call('chef', '/sites/a/board')).admin.carpools[0].state, 'cancelled');
  assert.equal((await call('redacteur', '/sites/a/board')).admin, null, 'le rédacteur ne voit pas l’administration');

  // A permanent information notifies only when asked, only the people assigned to its base, and never shows as a flash info.
  const info = {title: 'Horaires de la piscine', content: 'Ouverte de 7 h à 19 h.'};
  await call('chef', '/sites/a/content/bulletins', {action: 'create', fields: info});
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM mbc_sites.inbox")).rows[0].n, 0, 'sans demande, aucune notification');
  await call('chef', '/sites/a/content/bulletins', {action: 'create', fields: {...info, title: 'Nouvelles consignes du poste'}, notify: true});
  const bell = (await pg.query("SELECT subject,title FROM mbc_sites.inbox WHERE created_at<=now() ORDER BY subject")).rows;
  assert.deepEqual(bell.map(r => r.subject), ['chef', 'redacteur', 'strapi:u-camille'], 'les personnes de la base A seulement');
  assert.ok(bell.every(r => r.title === 'Nouvelles consignes du poste'));
  const shown = await call('chef', '/sites/a/board');
  assert.deepEqual(shown.notices, [], 'la notification ne crée pas de flash info');
  assert.equal(shown.admin.bulletins.length, 2);
  // Shown later: the bell entry waits for the start of display.
  await call('chef', '/sites/a/content/bulletins', {action: 'create', fields: {...info, title: 'Fermeture estivale', startDate: new Date(Date.now() + 3 * 86400000).toISOString()}, notify: true});
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM mbc_sites.inbox WHERE title='Fermeture estivale' AND created_at>now()")).rows[0].n, 3);
});
