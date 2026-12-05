// Only fields displayed to readers belong in these projections. Never serialize a full Strapi row.
const {fail, field, audit} = require('./store.cjs');
const {randomUUID} = require('node:crypto');
const services = {
  carpools: {
    name: 'Covoiturage', table: 'carpools',
    visible: "etat_covoiturage='active' AND (departure_time >= now() OR is_recurring) AND coalesce(report_status,'none') IN ('none','approved')",
    title: "concat_ws(' → ',departure_location,arrival_location)", description: 'description',
    fields: {Type:'trip_type', Départ:"to_char(departure_time::timestamptz AT TIME ZONE s.timezone,'DD/MM/YYYY HH24:MI')", Retour:"to_char(return_time::timestamptz AT TIME ZONE s.timezone,'DD/MM/YYYY HH24:MI')", Places:'available_seats', 'Prix par place (€)':'price_per_seat', 'Rendez-vous':'meeting_point'}
  },
  infrastructures: {
    name:'Infrastructures', table:'infrastructures', media:'api::infrastructure.infrastructure', visible:'is_active', title:'r.name', description:'description',
    fields:{Type:'type', Lieu:'location', Capacité:'capacity', Accès:"CASE WHEN is_free_access THEN 'Libre' ELSE 'Sur réservation' END"}
  },
  marketplace: {
    name:'Petites annonces', table:'announcements', media:'api::announcement.announcement',
    visible:"etat='disponible' AND (expiration_date IS NULL OR expiration_date >= now()) AND coalesce(report_status,'none') IN ('none','approved')",
    title:'title', description:'description', fields:{Catégorie:'category', Prix:'price', Lieu:'location', Contact:'contact_info'}
  },
  equipment: {
    name:'Matériel', table:'equipments', media:'api::equipment.equipment', visible:"r.status='disponible'", title:'r.name', description:'description',
    fields:{Catégorie:'category', État:'condition', Modalité:'mode', Quantité:'quantity'}
  },
  events: {
    name:'Agenda', table:'events', visible:"is_active AND (date >= (now() AT TIME ZONE s.timezone)::date OR (is_recurring AND (recurrence_end_date IS NULL OR recurrence_end_date >= (now() AT TIME ZONE s.timezone)::date)))", title:'r.name', description:'description',
    fields:{Date:"to_char(date,'DD/MM/YYYY')", Heure:'time', Lieu:'location', Récurrence:'recurrence_pattern'}
  },
  bulletins: {
    name:'Informations de la base', table:'important_announcements', visible:'is_active AND (start_date IS NULL OR start_date <= now()) AND (display_until IS NULL OR display_until >= now())',
    title:'title', description:'content', fields:{Priorité:'priority'}
  },
  contacts: {
    name:'Contacts utiles', table:'emergency_contacts', visible:'true', title:'title', description:'number', fields:{}
  },
  alerts: {
    name:'Alertes générales', table:'emergency_alerts',
    visible:"is_active AND (expires_at IS NULL OR expires_at >= now()) AND (target_units IS NULL OR target_units::jsonb='[]'::jsonb)",
    title:'title', description:'message', fields:{Catégorie:'category', Gravité:'severity'}
  }
};

async function readService(db, site, kind, before, search = '') {
  if (typeof search !== 'string' || search.length > 120) fail(400,'Recherche invalide.');
  if (!Object.hasOwn(services,kind)) fail(404, 'Service inconnu.');
  if (before !== undefined && (!/^[1-9][0-9]{0,9}$/.test(String(before)) || Number(before)>2147483647)) fail(400,'Page invalide.');
  const {table, visible, title, description, fields, media} = services[kind];
  const {rows:[open]} = await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE',[site]);
  if (!open) fail(404,'Cette base est indisponible.');
  const details = Object.entries(fields).map(([label,expression])=>`'${label}', ${expression}`).join(', ');
  const actions = {infrastructures:'NOT r.is_free_access AS bookable,',equipment:'r.mode,s.timezone,'};
  const {rows} = await db.query(`SELECT r.id, ${actions[kind] || ''} ${title} AS title, ${description} AS description,
      jsonb_strip_nulls(jsonb_build_object(${details}))::text AS details
    FROM public.${table} r JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2
    JOIN mbc_sites.site s ON s.code=c.site
    WHERE c.site=$1 AND s.active AND r.published_at IS NOT NULL AND (${visible}) AND ($3::integer IS NULL OR r.id<$3)
      AND ($4='' OR strpos(lower(concat_ws(' ',${title},${description},jsonb_build_object(${details})::text)),lower($4))>0)
    ORDER BY r.id DESC LIMIT 31`,[site,kind,before ?? null,search.trim()]);
  const items = rows.slice(0,30).map(row => ({...row, details: JSON.parse(row.details), images: []}));
  if (media && items.length) {
    const byId = new Map(items.map(item => [item.id, item]));
    const photos = await db.query(`SELECT link.related_id, f.url, f.alternative_text
      FROM public.files_related_mph link JOIN public.files f ON f.id=link.file_id
      WHERE link.related_type=$1 AND link.field='images' AND link.related_id=ANY($2::int[])
        AND f.mime LIKE 'image/%' ORDER BY link.related_id,link."order",link.id`,[media,[...byId.keys()]]);
    for (const photo of photos.rows) {
      if (/^https:\/\//i.test(photo.url) || /^\/uploads\/[a-z0-9_./%-]+$/i.test(photo.url)) {
        byId.get(photo.related_id).images.push({url:photo.url, label:photo.alternative_text});
      }
    }
  }
  return {items,next: rows.length>30 ? items[items.length-1].id : null};
}

async function attachContent(db, site, kind, documentId) {
  if (!Object.hasOwn(services,kind) || !documentId) throw new Error('Service ou document inconnu.');
  const {rowCount} = await db.query(`INSERT INTO mbc_sites.content_site(site,kind,document_id)
    SELECT $1,$2,document_id FROM public.${services[kind].table} WHERE document_id=$3 LIMIT 1
    ON CONFLICT (kind,document_id) DO NOTHING`,[site,kind,documentId]);
  if (!rowCount && !(await db.query('SELECT 1 FROM mbc_sites.content_site WHERE site=$1 AND kind=$2 AND document_id=$3',
    [site,kind,documentId])).rows.length) throw new Error('Document absent ou déjà associé à une autre base.');
}
// All identifiers and expressions come from the same allowlist as the mobile reader.
function sourceQuery(kind) {
  if (!Object.hasOwn(services, kind)) fail(400, 'Rubrique inconnue.');
  const {table, title, description, visible} = services[kind];
  return `SELECT r.id AS row_id, r.document_id, (${title})::text AS title,
      left(coalesce((${description})::text,''),600) AS summary,
      concat(r.id, '/', r.updated_at::text, '/', r.published_at::text) AS revision
    FROM public.${table} r CROSS JOIN mbc_sites.site s
    WHERE s.code=$1 AND s.active AND r.published_at IS NOT NULL AND (${visible})
      AND NOT EXISTS (SELECT 1 FROM mbc_sites.content_site c WHERE c.kind=$2 AND c.document_id=r.document_id)`;
}

async function contentCandidates(db, site, kind, query) {
  const search = query.search ?? '';
  if (typeof search !== 'string' || search.length > 120) fail(400, 'Recherche invalide.');
  const before = query.before ?? null;
  if (before !== null && (!/^[1-9][0-9]{0,9}$/.test(String(before)) || Number(before)>2147483647)) fail(400,'Page invalide.');
  const {rows} = await db.query(`SELECT * FROM (${sourceQuery(kind)}) src
    WHERE ($3::integer IS NULL OR row_id<$3) AND
      (strpos(lower(title),lower($4))>0 OR document_id=$4 OR $4='')
      AND NOT EXISTS (SELECT 1 FROM mbc_sites.content_proposal p WHERE p.kind=$2 AND p.document_id=src.document_id)
    ORDER BY row_id DESC LIMIT 21`, [site,kind,before,search.trim()]);
  return {items: rows.slice(0,20), next: rows.length>20 ? rows[19].row_id : null};
}

async function unchangedSource(db, site, kind, doc, revision) {
  const {rows:[row]} = await db.query(`SELECT * FROM (
      ${sourceQuery(kind)} AND r.document_id=$3 FOR SHARE OF r,s
    ) src WHERE revision=$4`, [site,kind,doc,revision]);
  if (!row) fail(409,'La fiche a changé ou est indisponible. Recherchez sa version actuelle.');
  return row;
}

async function proposeContent(db, site, kind, user, body) {
  const doc = field(body.documentId,255);
  const row = await unchangedSource(db,site,kind,doc,field(body.revision,180));
  const id = randomUUID();
  const {rowCount} = await db.query(`INSERT INTO mbc_sites.content_proposal
    (id,site,kind,document_id,row_id,revision,title,summary,author)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(kind,document_id) DO NOTHING`,
    [id,site,kind,doc,row.row_id,row.revision,row.title,row.summary,user.subject]);
  if (!rowCount) fail(409,'Un rattachement est déjà en attente pour cette fiche.');
  await audit(db,site,user.subject,'propose-content',{id,kind,documentId:doc,title:row.title});
  return {id};
}

async function decideContent(db, site, id, user, action) {
  if (!['accept','reject'].includes(action)) fail(400,'Décision invalide.');
  const {rows:[p]} = await db.query('SELECT * FROM mbc_sites.content_proposal WHERE site=$1 AND id=$2 FOR UPDATE',[site,id]);
  if (!p) fail(409,'Cette demande est indisponible ou déjà traitée.');
  if (p.author === user.subject) fail(403,'Un autre responsable doit examiner ce rattachement.');
  if (action === 'accept') {
    await unchangedSource(db,site,p.kind,p.document_id,p.revision);
    const {rowCount} = await db.query(`INSERT INTO mbc_sites.content_site(site,kind,document_id)
      VALUES ($1,$2,$3) ON CONFLICT(kind,document_id) DO NOTHING`,[site,p.kind,p.document_id]);
    if (!rowCount) fail(409,'Cette fiche possède déjà une base.');
  }
  await db.query('DELETE FROM mbc_sites.content_proposal WHERE id=$1',[id]);
  await audit(db,site,user.subject,action+'-content',{id,kind:p.kind,documentId:p.document_id,title:p.title});
  return {ok:true};
}
// A request belongs to the site of its Strapi parent, including for a visiting agent.
async function pendingRequests(db, site, kind, before) {
  const reservations = kind === 'reservations';
  if (!reservations && kind !== 'equipment') fail(404, 'Type de demande inconnu.');
  if (before !== undefined && (!/^[1-9][0-9]{0,9}$/.test(String(before)) || Number(before)>2147483647)) fail(400,'Page invalide.');
  const query = reservations
    ? `SELECT r.id, p.name, r.start_time AS starts, r.end_time AS ends, 'reservation' AS type, r.notes AS note,
         (SELECT nullif(trim(concat_ws(' ',u.rank,u.first_name,u.last_name)),'') FROM public.reservations_user_lnk ul
           JOIN public.up_users u ON u.id=ul.user_id WHERE ul.reservation_id=r.id LIMIT 1) AS requester
       FROM public.reservations r
       JOIN public.reservations_infrastructure_lnk l ON l.reservation_id=r.id
       JOIN public.infrastructures p ON p.id=l.infrastructure_id
       JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
       WHERE c.site=$1 AND r.etat_reservation='pending' AND r.end_time>CURRENT_TIMESTAMP`
    : `SELECT r.id, p.name, r.start_date AS starts, r.end_date AS ends, r.type
       FROM public.materiel_requests r
       JOIN public.materiel_requests_equipment_lnk l ON l.materiel_request_id=r.id
       JOIN public.equipments p ON p.id=l.equipment_id
       JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='equipment'
       WHERE c.site=$1 AND r.status='demande'`;
  const {rows} = await db.query(query + (before === undefined ? '' : ' AND r.id<$2') + ' ORDER BY r.id DESC LIMIT 31',
    before === undefined ? [site] : [site,Number(before)]);
  return {items:rows.slice(0,30),next:rows.length>30 ? rows[29].id : null};
}
const sourceTables = Object.freeze(Object.fromEntries(Object.entries(services).map(([kind,service])=>[kind,service.table])));
module.exports = {services, sourceTables, readService, attachContent, contentCandidates, proposeContent, decideContent, pendingRequests, serviceList:Object.entries(services).map(([code,{name}])=>({code,name}))};
