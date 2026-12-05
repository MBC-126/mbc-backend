const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const {records} = require('../records.cjs');

test('Les fiches complètes suivent la base propriétaire et ne révèlent de l’auteur que son nom et son grade', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
  await pg.exec(`INSERT INTO mbc_sites.site(code,name) VALUES ('a','A'),('b','B');
    CREATE TABLE up_users(id int, document_id text, first_name text, last_name text, rank text, email text, phone text);
    INSERT INTO up_users VALUES (7,'u7','Alex','Test','Sergent','alex@example.invalid','0600000000');
    CREATE TABLE carpools(id int, document_id text, trip_type text, departure_location text, arrival_location text,
      departure_time timestamp, return_time timestamp, available_seats int, price_per_seat numeric, is_recurring boolean,
      recurring_days jsonb, vehicle_info text, meeting_point text, description text, etat_covoiturage text, report_status text, published_at timestamptz);
    CREATE TABLE carpools_driver_lnk(carpool_id int, user_id int);
    INSERT INTO carpools VALUES (1,'c1','offre','Gare','Base',now()+interval '1 day',NULL,3,2,false,NULL,NULL,'Parking','Trajet A','active','none',now()),
      (2,'c2','offre','Gare','Base',now()-interval '1 day',NULL,3,2,false,NULL,NULL,NULL,'Passé','active','none',now()),
      (3,'c3','demande','Ville','Base',now()+interval '2 day',NULL,1,NULL,false,NULL,NULL,NULL,'Autre base','active','none',now());
    INSERT INTO carpools_driver_lnk VALUES (1,7);
    CREATE TABLE announcements(id int, document_id text, title text, price text, category text, description text, created_at timestamptz,
      location text, contact_info text, etat text, expiration_date timestamptz, report_status text, published_at timestamptz);
    CREATE TABLE announcements_seller_lnk(announcement_id int, user_id int);
    CREATE TABLE files_related_mph(id int, related_type text, related_id int, file_id int, field text, "order" int);
    CREATE TABLE files(id int, url text, alternative_text text, mime text);
    INSERT INTO announcements VALUES (5,'a5','Vélo','60 €','Sport','Bon état',now(),'Foyer','Poste 12','disponible',NULL,'none',now());
    INSERT INTO files VALUES (1,'/uploads/velo.jpg','Vélo','image/jpeg');
    INSERT INTO files_related_mph VALUES (1,'api::announcement.announcement',5,1,'images',1);
    INSERT INTO mbc_sites.content_site VALUES ('a','carpools','c1'),('a','carpools','c2'),('b','carpools','c3'),('a','marketplace','a5');`);
  const db = {async query(sql, args) { const r = await pg.query(sql, args); return {...r, rowCount: r.affectedRows}; }};

  const {items: trips} = await records(db, 'a', 'carpools');
  assert.deepEqual(trips.map(c => c.id), ['c1'], 'trajet passé et trajet d’une autre base exclus');
  assert.equal(trips[0].departureLocation, 'Gare');
  const {rows: [stored]} = await pg.query("SELECT departure_time AT TIME ZONE 'UTC' AS instant FROM carpools WHERE id=1");
  assert.equal(Date.parse(trips[0].departureTime), stored.instant.getTime(), 'Strapi stocke en UTC sans fuseau : l’app reçoit un instant explicite');
  assert.equal(trips[0].availableSeats, 3);
  assert.deepEqual(trips[0].user, {id: 'u7', firstName: 'Alex', lastName: 'Test', grade: 'Sergent'});
  assert.ok(!JSON.stringify(trips).match(/alex@|0600000000/), 'ni courriel ni téléphone');
  assert.deepEqual((await records(db, 'b', 'carpools')).items.map(c => c.id), ['c3']);

  const {items: ads} = await records(db, 'a', 'marketplace');
  assert.equal(ads[0].title, 'Vélo');
  assert.equal(ads[0].user, null);
  assert.deepEqual(ads[0].images, ['/uploads/velo.jpg']);
  const asText = {async query(sql, args) { const r = await db.query(sql, args); return {...r, rows: r.rows.map(x => 'item' in x ? {...x, item: JSON.stringify(x.item)} : x)}; }};
  assert.deepEqual((await records(asText, 'a', 'marketplace')).items, ads, 'même résultat quand le pilote renvoie le jsonb en texte');
  await pg.exec(`CREATE TABLE infrastructures(id int, document_id text, name text, description text, type text, location text, capacity int,
      is_free_access boolean, open_to_visitors boolean, icon_key text, is_active boolean, published_at timestamptz);
    CREATE TABLE infrastructures_cmps(entity_id int, cmp_id int, component_type text, field text);
    CREATE TABLE components_infrastructure_booking_rules(id int, open_days jsonb, open_hours jsonb, min_duration_min int, max_duration_min int, lead_time_min int, cooldown_min int);
    CREATE TABLE infrastructures_managers_lnk(infrastructure_id int, user_id int);
    INSERT INTO infrastructures VALUES (3,'p3','Salle','',NULL,NULL,10,false,false,NULL,true,now()),(4,'p4','Terrain','',NULL,NULL,NULL,true,false,NULL,true,now());
    INSERT INTO components_infrastructure_booking_rules VALUES (1,'[1,2]','[{"start":"08:00","end":"12:00"}]',30,60,0,0);
    INSERT INTO infrastructures_cmps VALUES (3,1,'infrastructure.booking-rules','bookingRules');
    INSERT INTO infrastructures_managers_lnk VALUES (3,7);
    INSERT INTO mbc_sites.content_site VALUES ('a','infrastructures','p3'),('a','infrastructures','p4');`);
  const places = Object.fromEntries((await records(asText, 'a', 'infrastructures')).items.map(p => [p.name, p]));
  assert.deepEqual(places.Salle.managers, [{id: '7'}], 'l’écran historique reconnaît le gestionnaire du lieu');
  assert.deepEqual(places.Salle.bookingRules.open_days, [1, 2]);
  assert.deepEqual([places.Terrain.managers, places.Terrain.bookingRules, places.Terrain.freeAccess], [[], null, true]);
  const passing = (await records(db, 'a', 'infrastructures', {visitor: true})).items.map(p => p.name);
  assert.deepEqual(passing, ['Terrain'], 'en déplacement : lieux en accès libre et lieux ouverts aux personnels de passage seulement');
  await assert.rejects(records(db, 'a', 'moderation'), {status: 404});
  await pg.exec("UPDATE mbc_sites.site SET active=false WHERE code='a'");
  await assert.rejects(records(db, 'a', 'carpools'), {status: 404});
});
