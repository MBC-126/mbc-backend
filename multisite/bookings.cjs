// The caller owns the PostgreSQL transaction. Historic and multisite reservations share the same inventory.
const {randomBytes} = require('node:crypto');
const {strapiUser,rowId} = require('./auth.cjs');
const {fail, audit, field} = require('./store.cjs');

const activeStates = "('pending','confirmed')";
const roomScope = `FROM public.infrastructures p
  JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
  JOIN mbc_sites.site s ON s.code=c.site AND s.active`;

// Away from the home base, only the places their manager opened to people passing through can be booked.
async function room(db, site, id, lock, visitor = false) {
  const {rows:[result]} = await db.query(`SELECT p.id,p.name,s.timezone,
      (CURRENT_TIMESTAMP AT TIME ZONE s.timezone)::date::text AS today
    ${roomScope} WHERE c.site=$1 AND p.id=$2 AND p.is_active AND p.published_at IS NOT NULL AND NOT p.is_free_access
      AND ($3::boolean IS NOT TRUE OR coalesce(p.open_to_visitors,false))
    FOR SHARE OF s,c ${lock ? 'FOR UPDATE OF p' : ''}`,[site,rowId(id),visitor]);
  if (!result) fail(404,visitor ? 'Ce lieu est réservé aux personnels affectés à cette base.' : 'Ce lieu est indisponible sur cette base.');
  return result;
}

function ownerFilter(subject, userId) {
  return `(EXISTS (SELECT 1 FROM mbc_sites.booking_owner o WHERE o.document_id=r.document_id AND o.subject=${subject})
  OR EXISTS (SELECT 1 FROM public.reservations_user_lnk u WHERE u.reservation_id=r.id AND u.user_id=${userId}))`;
}
const owned = ownerFilter('$2','$3');

function calendarDate(input) {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input) || !Number.isFinite(Date.parse(input)) ||
      new Date(input).toISOString().slice(0,10)!==input) fail(400,'Date invalide.');
  return input;
}

async function slots(db, place, user, userId, firstDay, days) {
  // Generate wall-clock opening windows in the site's timezone before comparing absolute instants.
  const {rows} = await db.query(`WITH rules AS (
      SELECT b.* FROM public.infrastructures_cmps l JOIN public.components_infrastructure_booking_rules b ON b.id=l.cmp_id
      WHERE l.entity_id=$1 AND l.component_type='infrastructure.booking-rules' AND l.field='bookingRules'
    ), windows AS (
      SELECT d::date AS day, (d::date + (w->>'start')::time) AT TIME ZONE $4 AS opens,
        (d::date + (w->>'end')::time) AT TIME ZONE $4 AS closes,
        make_interval(mins=>min_duration_min) AS duration, make_interval(mins=>lead_time_min) AS notice,
        make_interval(mins=>cooldown_min) AS cooldown
      FROM rules CROSS JOIN generate_series($5::date::timestamp,($5::date+$6::integer-1)::timestamp,interval '1 day') d
      CROSS JOIN LATERAL jsonb_array_elements(open_hours::jsonb) w
      WHERE open_days::jsonb @> jsonb_build_array(extract(isodow FROM d)::int)
        AND min_duration_min BETWEEN 1 AND max_duration_min
    ), candidates AS (
      SELECT day,t AS starts,t+duration AS ends,cooldown FROM windows
      CROSS JOIN LATERAL generate_series(opens,closes-duration,duration) t
      WHERE t >= clock_timestamp()+notice
    )
    SELECT DISTINCT day::text,starts,ends FROM candidates a
    WHERE NOT EXISTS (SELECT 1 FROM public.reservations r
      JOIN public.reservations_infrastructure_lnk i ON i.reservation_id=r.id
      WHERE i.infrastructure_id=$1 AND r.etat_reservation IN ${activeStates}
        AND ((r.start_time<a.ends AND r.end_time>a.starts) OR
          (${owned} AND r.start_time<a.ends+a.cooldown AND r.end_time>a.starts-a.cooldown)))
      AND NOT EXISTS (SELECT 1 FROM public.infrastructure_blackouts b
        JOIN public.infrastructure_blackouts_infrastructure_lnk i ON i.infrastructure_blackout_id=b.id
        WHERE i.infrastructure_id=$1 AND b.start_at<a.ends AND b.end_at>a.starts)
    ORDER BY starts`,[place.id,user.subject,userId,place.timezone,calendarDate(firstDay),days]);
  return rows;
}

async function available(db,site,user,id,query,visitor=false) {
  const place = await room(db,site,id,false,visitor);
  const firstDay = calendarDate(query.day ?? place.today);
  if (firstDay < place.today) fail(400,'Choisissez une date à venir.');
  const availableSlots = await slots(db,place,user,await strapiUser(db,user),firstDay,query.day ? 1 : 7);
  const day = query.day ? firstDay : availableSlots[0]?.day ?? firstDay;
  return {day,today:place.today,timezone:place.timezone,slots:availableSlots.filter(slot=>slot.day===day)};
}

async function reserve(db,site,user,id,body,visitor=false) {
  const place = await room(db,site,id,true,visitor);
  const day = calendarDate(body.day);
  const when = Date.parse(body.starts);
  if (!Number.isFinite(when)) fail(400,'Créneau invalide.');
  const userId = await strapiUser(db,user);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[user.subject]);
  const key = field(body.requestId,64);
  const {rows:[previous]} = await db.query(`SELECT o.site,r.id,i.infrastructure_id,r.start_time,r.etat_reservation
    FROM mbc_sites.booking_owner o JOIN public.reservations r ON r.document_id=o.document_id
    JOIN public.reservations_infrastructure_lnk i ON i.reservation_id=r.id
    WHERE o.subject=$1 AND o.request_key=$2`,[user.subject,key]);
  if (previous) {
    if (previous.site!==site || previous.infrastructure_id!==place.id || +new Date(previous.start_time)!==when) fail(409,'Cette demande correspond à un autre créneau.');
    return {id:previous.id,status:previous.etat_reservation};
  }
  const offered = (await slots(db,place,user,userId,day,1)).find(slot=>+new Date(slot.starts)===when);
  if (!offered) fail(409,'Ce créneau est indisponible. Choisissez un autre horaire.');
  // The base sets how many current or upcoming bookings a person may hold (0: no limit), and whether place managers are exempt.
  // The base's managers and the app administrators are never limited.
  const {rows:[limit]} = await db.query(`SELECT count(*)::int AS used,s.booking_limit AS cap,
    (EXISTS (SELECT 1 FROM mbc_sites.membership WHERE site=$1 AND subject=$2 AND role='manager')
      OR EXISTS (SELECT 1 FROM public.up_users u WHERE u.id=$3 AND u.is_app_admin)
      OR (s.booking_limit_managers_exempt AND EXISTS (SELECT 1 FROM public.infrastructures_managers_lnk managers JOIN public.infrastructures p ON p.id=managers.infrastructure_id
        JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
        WHERE c.site=$1 AND managers.user_id=$3))) AS exempt
    FROM mbc_sites.site s LEFT JOIN public.reservations r ON ${owned} AND r.etat_reservation IN ${activeStates} AND r.end_time>clock_timestamp()
    WHERE s.code=$1 GROUP BY s.booking_limit,s.booking_limit_managers_exempt`,[site,user.subject,userId]);
  if (!limit.exempt && limit.cap > 0 && limit.used >= limit.cap) fail(409, 'Vous avez déjà ' + (limit.cap > 1 ? limit.cap + ' réservations' : 'une réservation') +
    ' à venir : c’est le maximum sur cette base. Vous pourrez réserver de nouveau quand l’un de vos créneaux sera passé.');
  const doc = randomBytes(12).toString('hex');
  const {rows:[booking]} = await db.query(`INSERT INTO public.reservations(document_id,start_time,end_time,etat_reservation,notes,created_at,updated_at,published_at)
    VALUES ($1,$2,$3,'pending',$4,now(),now(),now()) RETURNING id`,[doc,offered.starts,offered.ends,typeof body.note==='string' && body.note.trim() ? field(body.note,1000) : null]);
  await db.query('INSERT INTO public.reservations_infrastructure_lnk(reservation_id,infrastructure_id) VALUES ($1,$2)',[booking.id,place.id]);
  if (userId) await db.query('INSERT INTO public.reservations_user_lnk(reservation_id,user_id) VALUES ($1,$2)',[booking.id,userId]);
  await db.query('INSERT INTO mbc_sites.booking_owner(document_id,site,subject,request_key) VALUES ($1,$2,$3,$4)',[doc,site,user.subject,key]);
  // The place's managers find the request in their bell, which opens their usual management screen.
  await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail)
    SELECT $1,'strapi:' || u.document_id,'infrastructures',$2,'requested',$3,$4
    FROM public.infrastructures_managers_lnk m JOIN public.up_users u ON u.id=m.user_id
    WHERE m.infrastructure_id=$5 AND u.confirmed AND NOT u.blocked AND 'strapi:' || u.document_id<>$6 ON CONFLICT DO NOTHING`,
    [site,doc,place.name,new Intl.DateTimeFormat('fr-FR',{timeZone:place.timezone,weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
      .format(new Date(offered.starts)),place.id,user.subject]);
  await audit(db,site,user.subject,'request-booking',{id:booking.id});
  return {id:booking.id,status:'pending'};
}

async function mine(db,site,user) {
  const {rows} = await db.query(`SELECT r.id,p.name,r.start_time AS starts,r.end_time AS ends,r.etat_reservation AS status,
      r.rejection_reason AS reason,s.timezone
    ${roomScope} JOIN public.reservations_infrastructure_lnk i ON i.infrastructure_id=p.id
    JOIN public.reservations r ON r.id=i.reservation_id
    WHERE c.site=$1 AND ${owned} AND r.end_time>now()
    ORDER BY r.start_time,r.id`,[site,user.subject,await strapiUser(db,user)]);
  return {items:rows};
}

async function change(db,site,user,id,body,pushEnabled=false) {
  const cancel = body.action==='cancel';
  if (!cancel && !['accept','reject'].includes(body.action)) fail(400,'Décision invalide.');
  const args = [site,rowId(id)];
  if (cancel) args.push(user.subject,await strapiUser(db,user));
  const ownership = cancel ? ownerFilter('$3','$4') : 'true';
  const {rows:[booking]} = await db.query(`SELECT r.id,r.document_id,r.etat_reservation AS status,p.name
    ${roomScope} JOIN public.reservations_infrastructure_lnk i ON i.infrastructure_id=p.id
    JOIN public.reservations r ON r.id=i.reservation_id
    WHERE c.site=$1 AND r.id=$2 AND r.end_time>clock_timestamp() AND ${ownership} FOR UPDATE OF r FOR SHARE OF c,s`,args);
  if (!booking) fail(404,'Cette réservation est indisponible.');
  const status = {cancel:'cancelled',accept:'confirmed',reject:'rejected'}[body.action];
  if (booking.status===status) return {status};
  if (booking.status!=='pending' && !(cancel && booking.status==='confirmed')) fail(409,'Cette réservation a déjà été traitée.');
  const reason = status==='rejected' ? field(body.reason,500) : null;
  await db.query('UPDATE public.reservations SET etat_reservation=$1,rejection_reason=$2,updated_at=now() WHERE id=$3',[status,reason,booking.id]);
  if (!cancel) await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail)
    SELECT $1,owners.subject,'infrastructures',$2,$3,$4,$5 FROM (
      SELECT subject FROM mbc_sites.booking_owner WHERE document_id=$2 AND site=$1
      UNION SELECT 'strapi:' || u.document_id FROM public.reservations_user_lnk l JOIN public.up_users u ON u.id=l.user_id
      WHERE l.reservation_id=$6 AND u.confirmed AND NOT u.blocked) owners ON CONFLICT DO NOTHING`,
    [site,booking.document_id,status,booking.name,reason,booking.id]);
  if (pushEnabled && !cancel) {
    await db.query(`INSERT INTO mbc_sites.booking_delivery(document_id,status,site,subject,device,session_hash)
      SELECT $1,$2,$3,s.subject,d.token,s.token_hash FROM mbc_sites.device d
      JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND NOT s.revoked AND s.expires>now()
      WHERE s.subject IN (
        SELECT subject FROM mbc_sites.booking_owner WHERE document_id=$1 AND site=$3
        UNION SELECT 'strapi:' || u.document_id FROM public.reservations_user_lnk l JOIN public.up_users u ON u.id=l.user_id
         WHERE l.reservation_id=$4 AND NOT u.blocked AND u.confirmed
      ) ON CONFLICT DO NOTHING`,[booking.document_id,status,site,booking.id]);
  }
  await audit(db,site,user.subject,body.action+'-booking',{id:booking.id});
  return {status};
}
// A decision taken in the historical management screen (Strapi routes) reaches the requester's bell on every base.
async function informOwners(db,reservationId) {
  await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail)
    SELECT c.site,owners.subject,'infrastructures',r.document_id,r.etat_reservation,p.name,
      CASE WHEN r.etat_reservation='rejected' THEN nullif(trim(r.rejection_reason),'') END
    FROM public.reservations r JOIN public.reservations_infrastructure_lnk i ON i.reservation_id=r.id
    JOIN public.infrastructures p ON p.id=i.infrastructure_id
    JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
    JOIN mbc_sites.site s ON s.code=c.site AND s.active
    CROSS JOIN LATERAL (
      SELECT subject FROM mbc_sites.booking_owner WHERE document_id=r.document_id
      UNION SELECT 'strapi:' || u.document_id FROM public.reservations_user_lnk l JOIN public.up_users u ON u.id=l.user_id
      WHERE l.reservation_id=r.id AND u.confirmed AND NOT u.blocked) owners
    WHERE r.id=$1 AND r.etat_reservation IN ('confirmed','rejected','cancelled') ON CONFLICT DO NOTHING`,[rowId(reservationId)]);
}
module.exports={available,reserve,mine,change,informOwners};
