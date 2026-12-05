// Structured records for the tab app's historical screens, in the shapes those screens already display.
// Same base ownership and visibility rules as readService. Authors expose their name and rank only.
const {fail} = require('./store.cjs');
const {services} = require('./services.cjs');

const author = link => `(SELECT jsonb_build_object('id',u.document_id,'firstName',coalesce(u.first_name,''),'lastName',coalesce(u.last_name,''),'grade',coalesce(u.rank,''))
  FROM public.${link} l JOIN public.up_users u ON u.id=l.user_id WHERE l.${link.split('_')[0].replace(/s$/,'')}_id=r.id LIMIT 1)`;

const projections = {
  carpools: `jsonb_build_object('id',r.document_id,'rowId',r.id,'type','carpool','tripType',r.trip_type,
    'departureLocation',r.departure_location,'arrivalLocation',r.arrival_location,'departureTime',r.departure_time::timestamptz,'returnTime',r.return_time::timestamptz,
    'availableSeats',coalesce(r.available_seats,0),'pricePerSeat',r.price_per_seat,'isRecurring',coalesce(r.is_recurring,false),
    'recurringDays',r.recurring_days,'vehicleInfo',r.vehicle_info,'meetingPoint',r.meeting_point,'description',r.description,
    'etatCovoiturage',r.etat_covoiturage,'reportStatus',coalesce(r.report_status,'none'),'user',${author('carpools_driver_lnk')})`,
  marketplace: `jsonb_build_object('id',r.document_id,'rowId',r.id,'type','announcement','title',r.title,'price',coalesce(r.price,''),
    'category',r.category,'description',coalesce(r.description,''),'createdAt',r.created_at::timestamptz,'statut','active','location',r.location,
    'contactInfo',r.contact_info,'reportStatus',coalesce(r.report_status,'none'),'user',${author('announcements_seller_lnk')})`,
  infrastructures: `jsonb_build_object('id',r.id,'documentId',r.document_id,'name',r.name,'description',r.description,'type',r.type,
    'location',r.location,'capacity',r.capacity,'freeAccess',coalesce(r.is_free_access,false),'openToVisitors',coalesce(r.open_to_visitors,false),'iconKey',r.icon_key,
    'managers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id::text)) FROM public.infrastructures_managers_lnk m WHERE m.infrastructure_id=r.id),'[]'::jsonb),
    'bookingRules',(SELECT jsonb_build_object('open_days',b.open_days,'open_hours',b.open_hours,'min_duration_min',b.min_duration_min,
      'max_duration_min',b.max_duration_min,'lead_time_min',b.lead_time_min,'cooldown_min',b.cooldown_min)
      FROM public.infrastructures_cmps l JOIN public.components_infrastructure_booking_rules b ON b.id=l.cmp_id
      WHERE l.entity_id=r.id AND l.component_type='infrastructure.booking-rules' AND l.field='bookingRules' LIMIT 1))`,
  equipment: `jsonb_build_object('id',r.id,'documentId',r.document_id,'name',r.name,'description',r.description,'category',r.category,
    'condition',r.condition,'mode',r.mode,'quantity',r.quantity,'status',r.status,'timezone',s.timezone,'createdAt',r.created_at::timestamptz,
    'ownerUnit',coalesce((SELECT jsonb_build_object('id',u.document_id,'name',u.name,'code',u.code) FROM public.equipments_owner_unit_lnk l
      JOIN public.units u ON u.id=l.unit_id WHERE l.equipment_id=r.id LIMIT 1),jsonb_build_object('id','','name','','code','')))`,
  events: `jsonb_build_object('id',r.id,'name',r.name,'location',r.location,'description',r.description,'date',r.date::text,'time',r.time,
    'isRecurring',coalesce(r.is_recurring,false),'recurrencePattern',r.recurrence_pattern)`,
  bulletins: `jsonb_build_object('id',r.id,'title',r.title,'content',r.content,'icon',r.icon,'priority',r.priority)`,
  contacts: `jsonb_build_object('id',r.id,'title',r.title,'number',r.number,'icon',coalesce(r.icon,'phone'))`,
  alerts: `jsonb_build_object('id',r.id,'title',r.title,'message',r.message,'category',r.category,'severity',r.severity)`
};
const order = {events: 'r.date, r.id', bulletins: 'r.id DESC', contacts: 'r.id', alerts: 'r.id DESC'};

async function records(db, site, kind, {visitor = false} = {}) {
  if (!Object.hasOwn(projections, kind)) fail(404, 'Service inconnu.');
  const {table, visible, media} = services[kind];
  const {rows: [open]} = await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE', [site]);
  if (!open) fail(404, 'Cette base est indisponible.');
  const {rows} = await db.query(`SELECT r.id AS row_id, ${projections[kind]} AS item
    FROM public.${table} r JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2
    JOIN mbc_sites.site s ON s.code=c.site
    WHERE c.site=$1 AND r.published_at IS NOT NULL AND (${visible})
      ${visitor && kind === 'infrastructures' ? 'AND (coalesce(r.is_free_access,false) OR coalesce(r.open_to_visitors,false))' : ''} ORDER BY ${order[kind] || 'r.id DESC'} LIMIT 200`, [site, kind]);
  // Strapi's PostgreSQL driver leaves jsonb as text; the embedded test database parses it.
  const parsed = rows.map(r => ({row: r.row_id, item: typeof r.item === 'string' ? JSON.parse(r.item) : r.item}));
  const items = parsed.map(r => r.item);
  if (media && rows.length) {
    const byRow = new Map(parsed.map(r => [r.row, r.item]));
    const photos = await db.query(`SELECT link.related_id, f.url FROM public.files_related_mph link JOIN public.files f ON f.id=link.file_id
      WHERE link.related_type=$1 AND link.field='images' AND link.related_id=ANY($2::int[]) AND f.mime LIKE 'image/%'
      ORDER BY link.related_id, link."order", link.id`, [media, [...byRow.keys()]]);
    for (const item of items) item.images = [];
    for (const photo of photos.rows)
      if (/^https:\/\//i.test(photo.url) || /^\/uploads\/[a-z0-9_./%-]+$/i.test(photo.url)) byRow.get(photo.related_id).images.push(photo.url);
  }
  return {items};
}

module.exports = {records};
