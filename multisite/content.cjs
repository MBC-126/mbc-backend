// Base administration from the visual editor: what can be added or changed in Strapi for one base.
// Each kind maps to its Strapi table; every record is reached through mbc_sites.content_site, so a manager only
// touches the records of the base they manage. Strapi content types here do not use draft & publish: one row per document.
const {randomBytes} = require('node:crypto');
const {fail, field, audit, role} = require('./store.cjs');
const {rowId} = require('./auth.cjs');

const text = (v, max, required) => {
  if (v == null || v === '') { if (required) fail(400, 'Champ obligatoire manquant.'); return null; }
  if (typeof v !== 'string' || v.length > max) fail(400, 'Champ trop long ou invalide.');
  return v.trim() || (required ? fail(400, 'Champ obligatoire manquant.') : null);
};
const int = (v, min, max) => v == null || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : fail(400, 'Nombre invalide.');
const bool = v => v === true;
const oneOf = (v, list, fallback) => v == null || v === '' ? fallback : list.includes(v) ? v : fail(400, 'Choix invalide.');
const day = v => v == null || v === '' ? null : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v).toISOString().slice(0, 10) === v ? v : fail(400, 'Date invalide.');
const instant = v => v == null || v === '' ? null : Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : fail(400, 'Date invalide.');
const clock = v => v == null || v === '' ? null : typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fail(400, 'Heure invalide.');

// Columns, validation and the archive/restore pair of each kind. Strapi column names, snake_case.
const kinds = {
  infrastructures: {table: 'infrastructures', archive: ['is_active', false, true], fields: {
    name: f => text(f.name, 160, true), description: f => text(f.description, 4000), type: f => oneOf(f.type, ['salle', 'terrain', 'équipement', 'autre'], 'salle'),
    capacity: f => int(f.capacity, 0, 100000), location: f => text(f.location, 200), is_free_access: f => bool(f.freeAccess),
    open_to_visitors: f => bool(f.openToVisitors), icon_key: f => text(f.iconKey, 60), is_active: f => f.isActive !== false}},
  contacts: {table: 'emergency_contacts', remove: true, fields: {
    title: f => text(f.title, 120, true), number: f => text(f.number, 40, true), icon: f => text(f.icon, 40) || 'phone', order: f => int(f.order, 0, 1000)}},
  events: {table: 'events', archive: ['is_active', false, true], fields: {
    name: f => text(f.name, 160, true), location: f => text(f.location, 200), description: f => text(f.description, 4000), date: f => day(f.date) || fail(400, 'Choisissez la date.'),
    time: f => clock(f.time), is_recurring: f => bool(f.isRecurring), recurrence_pattern: f => f.isRecurring ? oneOf(f.recurrencePattern, ['daily', 'weekly', 'monthly'], 'weekly') : null,
    recurrence_end_date: f => f.isRecurring ? day(f.recurrenceEndDate) : null, is_active: f => f.isActive !== false}},
  bulletins: {table: 'important_announcements', archive: ['is_active', false, true], fields: {
    title: f => text(f.title, 160, true), content: f => text(f.content, 4000, true), icon: f => text(f.icon, 40), priority: f => oneOf(f.priority, ['very high', 'high', 'normal', 'low'], 'normal'),
    start_date: f => instant(f.startDate), display_until: f => instant(f.displayUntil), is_active: f => f.isActive !== false}},
  equipment: {table: 'equipments', archive: ['status', 'archive', 'disponible'], fields: {
    name: f => text(f.name, 160, true), description: f => text(f.description, 4000), category: f => text(f.category, 80), condition: f => oneOf(f.condition, ['neuf', 'bon', 'usage'], 'bon'),
    mode: f => oneOf(f.mode, ['don', 'pret', 'both'], 'pret'), quantity: f => int(f.quantity, 1, 10000) ?? 1, status: f => oneOf(f.status, ['disponible', 'archive'], 'disponible')}},
  // Posts of the people of the base: only moderation (withdraw, restore).
  carpools: {table: 'carpools', archive: ['etat_covoiturage', 'cancelled', 'active'], moderation: true},
  marketplace: {table: 'announcements', archive: ['etat', 'supprimée', 'disponible'], moderation: true}
};

function bookingRules(r) {
  if (r == null) return null;
  const days = Array.isArray(r.openDays) ? [...new Set(r.openDays.map(Number))].filter(d => d >= 1 && d <= 7).sort() : fail(400, 'Jours d’ouverture invalides.');
  const hours = (Array.isArray(r.openHours) ? r.openHours : []).map(h => ({start: clock(h.start) || fail(400, 'Horaire invalide.'), end: h.end === '24:00' ? '24:00' : clock(h.end) || fail(400, 'Horaire invalide.')}));
  if (!days.length || !hours.length || hours.some(h => h.start >= h.end)) fail(400, 'Indiquez au moins un jour et une plage horaire valide.');
  const min = int(r.minDurationMin, 5, 1440) ?? 30, max = int(r.maxDurationMin, 5, 1440) ?? 120;
  if (min > max) fail(400, 'La durée minimale dépasse la durée maximale.');
  return {open_days: days, open_hours: hours, min_duration_min: min, max_duration_min: max, lead_time_min: int(r.leadTimeMin, 0, 43200) ?? 0, cooldown_min: int(r.cooldownMin, 0, 1440) ?? 0};
}

async function owned(db, site, kind, id) {
  const def = kinds[kind];
  const {rows: [row]} = await db.query(`SELECT r.id,r.document_id FROM public.${def.table} r
    JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2 WHERE c.site=$1 AND r.id=$3 FOR UPDATE OF r`, [site, kind, rowId(id)]);
  if (!row) fail(404, 'Fiche introuvable sur cette base.');
  return row;
}

async function saveRules(db, infraId, rules) {
  const {rows: [link]} = await db.query(`SELECT cmp_id FROM public.infrastructures_cmps WHERE entity_id=$1 AND component_type='infrastructure.booking-rules' AND field='bookingRules' LIMIT 1`, [infraId]);
  const values = [JSON.stringify(rules.open_days), JSON.stringify(rules.open_hours), rules.min_duration_min, rules.max_duration_min, rules.lead_time_min, rules.cooldown_min];
  if (link) await db.query(`UPDATE public.components_infrastructure_booking_rules SET open_days=$1,open_hours=$2,min_duration_min=$3,max_duration_min=$4,lead_time_min=$5,cooldown_min=$6 WHERE id=$7`, [...values, link.cmp_id]);
  else {
    const {rows: [cmp]} = await db.query(`INSERT INTO public.components_infrastructure_booking_rules(open_days,open_hours,min_duration_min,max_duration_min,lead_time_min,cooldown_min)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, values);
    await db.query(`INSERT INTO public.infrastructures_cmps(entity_id,cmp_id,component_type,field,"order") VALUES ($1,$2,'infrastructure.booking-rules','bookingRules',1)`, [infraId, cmp.id]);
  }
}

async function change(db, site, user, kind, body, cfg = {}, checked = false) {
  // checked: the caller has already established that this person may publish on the base (validated mail reply).
  if (!checked) await role(db, site, user, ['manager']);
  const def = kinds[kind];
  if (!def) fail(404, 'Rubrique inconnue.');
  const action = body.action;
  if (['archive', 'restore'].includes(action) && def.archive) {
    const row = await owned(db, site, kind, body.id);
    const [column, off, on] = def.archive;
    await db.query(`UPDATE public.${def.table} SET ${column}=$1,updated_at=now() WHERE id=$2`, [action === 'archive' ? off : on, row.id]);
    await audit(db, site, user.subject, action + '-' + kind, {id: row.id});
    return {ok: true};
  }
  if (def.moderation) fail(400, 'Seuls le retrait et le rétablissement sont possibles pour les publications des personnes.');
  if (action === 'remove' && def.remove) {
    const row = await owned(db, site, kind, body.id);
    await db.query(`DELETE FROM mbc_sites.content_site WHERE kind=$1 AND document_id=$2`, [kind, row.document_id]);
    await db.query(`DELETE FROM public.${def.table} WHERE id=$1`, [row.id]);
    await audit(db, site, user.subject, 'remove-' + kind, {id: row.id});
    return {ok: true};
  }
  if (!['create', 'update'].includes(action)) fail(400, 'Action invalide.');
  const fields = body.fields && typeof body.fields === 'object' ? body.fields : fail(400, 'Champs manquants.');
  const values = Object.fromEntries(Object.entries(def.fields).map(([column, read]) => [column, read(fields)]));
  const columns = Object.keys(values), quoted = columns.map(c => '"' + c + '"');
  let id;
  if (action === 'create') {
    const doc = randomBytes(12).toString('hex');
    const {rows: [row]} = await db.query(`INSERT INTO public.${def.table}(document_id,${quoted.join(',')},created_at,updated_at,published_at)
      VALUES ($1,${columns.map((_, i) => '$' + (i + 2)).join(',')},now(),now(),now()) RETURNING id`, [doc, ...columns.map(c => values[c])]);
    await db.query('INSERT INTO mbc_sites.content_site(site,kind,document_id) VALUES ($1,$2,$3)', [site, kind, doc]);
    id = row.id;
  } else {
    id = (await owned(db, site, kind, body.id)).id;
    await db.query(`UPDATE public.${def.table} SET ${quoted.map((c, i) => c + '=$' + (i + 1)).join(',')},updated_at=now() WHERE id=$${columns.length + 1}`, [...columns.map(c => values[c]), id]);
  }
  if (kind === 'infrastructures' && fields.bookingRules !== undefined && !values.is_free_access) await saveRules(db, id, bookingRules(fields.bookingRules));
  if (kind === 'infrastructures' && Array.isArray(fields.managers)) await setManagers(db, site, id, fields.managers);
  if (kind === 'equipment' && fields.unit !== undefined) {
    await db.query('DELETE FROM public.equipments_owner_unit_lnk WHERE equipment_id=$1', [id]);
    if (fields.unit) {
      const {rows: [unit]} = await db.query('SELECT id FROM public.units WHERE document_id=$1', [text(fields.unit, 64, true)]);
      if (!unit) fail(400, 'Unité inconnue.');
      await db.query('INSERT INTO public.equipments_owner_unit_lnk(equipment_id,unit_id) VALUES ($1,$2)', [id, unit.id]);
    }
  }
  if (kind === 'bulletins' && body.notify === true && values.is_active !== false) await announce(db, cfg, site, user, id, values);
  await audit(db, site, user.subject, action + '-' + kind, {id, title: values.name || values.title || null, notified: kind === 'bulletins' && body.notify === true});
  return {id};
}

// Notifies the people assigned to the base (bell and phone), at the start of display when it is later.
async function announce(db, cfg, site, user, id, values) {
  const note = randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const when = values.start_date && Date.parse(values.start_date) > Date.now() ? values.start_date : new Date().toISOString();
  await db.query(`INSERT INTO mbc_sites.notice(id,site,author,reviewer,title,body,status,show_notice,send_push,bulletin)
    VALUES ($1,$2,$3,$3,$4,$5,'published',false,true,$6)`, [note, site, user.subject, values.title, values.content || '', String(id)]);
  await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,created_at) SELECT site,subject,'notice',$2,'published',$3,$4
    FROM mbc_sites.membership WHERE site=$1 ON CONFLICT DO NOTHING`, [site, note, values.title, when]);
  if (cfg.pushEnabled) await db.query(`INSERT INTO mbc_sites.delivery(notice,device,session_hash,due)
    SELECT $1,d.token,s.token_hash,$3 FROM mbc_sites.device d
    JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND s.expires>now()
    JOIN mbc_sites.membership m ON m.subject=s.subject AND m.site=$2
    WHERE NOT s.revoked ON CONFLICT DO NOTHING`, [note, site, when]);
}

// Place managers are chosen among the people assigned to the base who have an app account.
async function setManagers(db, site, infraId, documentIds) {
  if (documentIds.some(d => typeof d !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d))) fail(400, 'Gestionnaire invalide.');
  const wanted = [...new Set(documentIds)];
  const {rows} = wanted.length ? await db.query(`SELECT u.id FROM public.up_users u JOIN mbc_sites.membership m ON m.subject='strapi:'||u.document_id AND m.site=$1
    WHERE u.document_id=ANY($2::text[]) AND u.confirmed AND NOT u.blocked`, [site, wanted]) : {rows: []};
  if (rows.length !== wanted.length) fail(400, 'Un gestionnaire choisi n’est pas affecté à cette base.');
  await db.query('DELETE FROM public.infrastructures_managers_lnk WHERE infrastructure_id=$1', [infraId]);
  for (const r of rows) await db.query('INSERT INTO public.infrastructures_managers_lnk(infrastructure_id,user_id) VALUES ($1,$2)', [infraId, r.id]);
}

// Unavailability periods of a place.
async function blackout(db, site, user, body) {
  await role(db, site, user, ['manager']);
  const place = await owned(db, site, 'infrastructures', body.place);
  if (body.action === 'remove') {
    const {rowCount} = await db.query(`DELETE FROM public.infrastructure_blackouts b USING public.infrastructure_blackouts_infrastructure_lnk l
      WHERE l.infrastructure_blackout_id=b.id AND l.infrastructure_id=$1 AND b.id=$2`, [place.id, rowId(body.id)]);
    if (!rowCount) fail(404, 'Période introuvable.');
  } else {
    const start = instant(body.start), end = instant(body.end);
    if (!start || !end || start >= end) fail(400, 'La fin doit suivre le début.');
    const {rows: [b]} = await db.query(`INSERT INTO public.infrastructure_blackouts(document_id,start_at,end_at,reason,created_at,updated_at,published_at)
      VALUES ($1,$2,$3,$4,now(),now(),now()) RETURNING id`, [randomBytes(12).toString('hex'), start, end, text(body.reason, 200, true)]);
    await db.query('INSERT INTO public.infrastructure_blackouts_infrastructure_lnk(infrastructure_blackout_id,infrastructure_id) VALUES ($1,$2)', [b.id, place.id]);
  }
  await audit(db, site, user.subject, (body.action === 'remove' ? 'remove' : 'add') + '-blackout', {place: place.id});
  return {ok: true};
}

// Everything the manager can see and change, including archived records, for the editor's phone.
async function catalog(db, site) {
  const read = async (sql, args = [site]) => {
    await db.query('SAVEPOINT admin_read');
    try { const r = await db.query(sql, args); await db.query('RELEASE SAVEPOINT admin_read'); return r.rows; }
    catch { await db.query('ROLLBACK TO SAVEPOINT admin_read'); return []; }
  };
  const scoped = (table, kind) => `FROM public.${table} r JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind='${kind}' WHERE c.site=$1`;
  const infrastructures = await read(`SELECT r.id,r.name,r.description,r.type,r.capacity,r.location,coalesce(r.is_free_access,false) AS "freeAccess",
      coalesce(r.open_to_visitors,false) AS "openToVisitors",r.icon_key AS "iconKey",coalesce(r.is_active,true) AS "isActive",
      (SELECT row_to_json(b) FROM public.infrastructures_cmps l JOIN public.components_infrastructure_booking_rules b ON b.id=l.cmp_id
        WHERE l.entity_id=r.id AND l.component_type='infrastructure.booking-rules' LIMIT 1) AS rules,
      coalesce((SELECT json_agg(u.document_id) FROM public.infrastructures_managers_lnk m JOIN public.up_users u ON u.id=m.user_id WHERE m.infrastructure_id=r.id),'[]') AS managers,
      coalesce((SELECT json_agg(json_build_object('id',b.id,'start',b.start_at,'end',b.end_at,'reason',b.reason) ORDER BY b.start_at)
        FROM public.infrastructure_blackouts_infrastructure_lnk l JOIN public.infrastructure_blackouts b ON b.id=l.infrastructure_blackout_id
        WHERE l.infrastructure_id=r.id AND b.end_at>now()),'[]') AS blackouts
    ${scoped('infrastructures', 'infrastructures')} ORDER BY r.name`);
  const contacts = await read(`SELECT r.id,r.title,r.number,r.icon,r."order" ${scoped('emergency_contacts', 'contacts')} ORDER BY r."order" NULLS LAST,r.id`);
  const events = await read(`SELECT r.id,r.name,r.location,r.description,r.date::text AS date,r.time,coalesce(r.is_recurring,false) AS "isRecurring",
      r.recurrence_pattern AS "recurrencePattern",r.recurrence_end_date::text AS "recurrenceEndDate",coalesce(r.is_active,true) AS "isActive"
    ${scoped('events', 'events')} AND (r.date>=current_date-1 OR r.is_recurring) ORDER BY r.date`);
  const bulletins = await read(`SELECT r.id,r.title,r.content,r.icon,r.priority,r.start_date AS "startDate",r.display_until AS "displayUntil",coalesce(r.is_active,true) AS "isActive"
    ${scoped('important_announcements', 'bulletins')} ORDER BY r.id DESC`);
  const equipment = await read(`SELECT r.id,r.name,r.description,r.category,r.condition,r.mode,r.quantity,r.status,
      (SELECT u.document_id FROM public.equipments_owner_unit_lnk l JOIN public.units u ON u.id=l.unit_id WHERE l.equipment_id=r.id LIMIT 1) AS unit
    ${scoped('equipments', 'equipment')} ORDER BY r.name`);
  const carpools = await read(`SELECT r.id,r.departure_location AS "from",r.arrival_location AS "to",r.departure_time::timestamptz AS departure,r.trip_type AS "tripType",
      r.available_seats AS seats,r.etat_covoiturage AS state,r.report_status AS report,r.meeting_point AS meeting
    ${scoped('carpools', 'carpools')} AND r.departure_time>now()-interval '1 day' ORDER BY r.departure_time LIMIT 100`);
  const marketplace = await read(`SELECT r.id,r.title,r.price,r.category,r.description,r.etat AS state,r.report_status AS report,r.created_at::timestamptz AS created
    ${scoped('announcements', 'marketplace')} ORDER BY r.id DESC LIMIT 100`);
  const units = await read('SELECT document_id AS id,name,code FROM public.units ORDER BY name', []);
  const people = await read(`SELECT u.document_id AS id,nullif(trim(concat_ws(' ',u.rank,u.first_name,u.last_name)),'') AS name,u.email
    FROM mbc_sites.membership m JOIN public.up_users u ON 'strapi:'||u.document_id=m.subject WHERE m.site=$1 AND u.confirmed AND NOT u.blocked ORDER BY u.last_name`);
  const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
  return {infrastructures: infrastructures.map(i => ({...i, rules: parse(i.rules), managers: parse(i.managers), blackouts: parse(i.blackouts)})),
    contacts, events, bulletins, equipment, carpools, marketplace, units, people};
}

module.exports = {change, blackout, catalog, kinds};
