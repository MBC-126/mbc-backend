const {
  createHash,
  randomUUID,
  createPublicKey,
  verify
} = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');

function fail(status, message) {
  throw Object.assign(new Error(message), {
    status
  });
}

function field(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, 'Champ invalide.');
  return value.trim();
}

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail(400, 'Date invalide.');
  return value;
}

async function audit(db, site, actor, action, detail) {
  await db.query('INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ($1,$2,$3,$4)', [site, actor, action, JSON.stringify(detail)]);
}
// All calls that change state run in the caller's transaction.

async function ingest(db, authorization, body) {
  if (!/^Bearer [A-Za-z0-9_-]{43,128}$/.test(authorization)) fail(401, 'Identifiant de dépôt requis.');
  const {
    rows: [source]
  } = await db.query(`SELECT m.site,m.sender,m.worker_public_key FROM mbc_sites.mail_source m
    JOIN mbc_sites.site s ON s.code=m.site WHERE m.token_hash=$1 AND m.enabled AND NOT m.publications_enabled AND s.active AND s.menus_enabled FOR SHARE`, [hash(authorization.slice(7))]);
  if (!source || source.sender !== field(body.sender, 254).toLowerCase()) fail(403, 'Source non autorisée.');
  const message = field(body.messageId, 320),
    day = date(body.date);
  const {meal, courses} = require('./menus.cjs').read(body);
  const receipt = body.receipt;
  if (!Number.isSafeInteger(receipt?.timestamp) || !/^[A-Za-z0-9_-]{86}$/.test(receipt?.signature) || Math.abs(Date.now() / 1000 - receipt.timestamp) > 900) fail(403, 'Attestation du Worker absente ou expirée.');
  const key = createPublicKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: source.worker_public_key
    },
    format: 'jwk'
  });
  const payload = JSON.stringify(['mbc-menu-v1', source.site, source.sender, message, receipt.timestamp]);
  if (!verify(null, Buffer.from(payload), key, Buffer.from(receipt.signature, 'base64url'))) fail(403, 'Origine du message non vérifiée.');
  const args = [source.site, source.sender, message, day];
  const {
    rows: [created]
  } = await db.query(`INSERT INTO mbc_sites.draft(site,sender,message_id,menu_date,id,meal,courses)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (site,sender,message_id,menu_date) DO NOTHING RETURNING id`, [...args, randomUUID(), meal, courses && JSON.stringify(courses)]);
  if (created) {
    await audit(db, source.site, source.sender, 'received', {
      id: created.id
    });
    return created;
  }
  const {
    rows: [existing]
  } = await db.query('SELECT id FROM mbc_sites.draft WHERE site=$1 AND sender=$2 AND message_id=$3 AND menu_date=$4', args);
  return existing;
}

async function role(db, site, user, allowed) {
  // The central administration manages every base, opened or in preparation, without being appointed there.
  if (user.central) {
    const {rows: [base]} = await db.query(`SELECT 'manager' AS role,timezone,menus_enabled,notices_enabled,booking_limit,booking_limit_managers_exempt
      FROM mbc_sites.site WHERE code=$1 FOR SHARE`, [site]);
    if (!base) fail(404, 'Base inconnue.');
    return base;
  }
  const {
    rows: [membership]
  } = await db.query(`SELECT m.role,s.timezone,s.menus_enabled,s.notices_enabled,s.booking_limit,s.booking_limit_managers_exempt FROM mbc_sites.membership m JOIN mbc_sites.site s
    ON s.code=m.site WHERE m.site=$1 AND m.subject=$2 AND s.active FOR SHARE`, [site, user.subject]);
  if (!membership || !allowed.includes(membership.role)) fail(403, 'Accès refusé pour cette base.');
  return membership;
}
// Home base (any membership), declared temporary assignment, or neither.
async function standing(db, site, subject) {
  const {rows: [row]} = await db.query(`SELECT EXISTS (SELECT 1 FROM mbc_sites.membership WHERE site=$1 AND subject=$2) AS member,
      EXISTS (SELECT 1 FROM mbc_sites.visit v JOIN mbc_sites.site s ON s.code=v.site
        WHERE v.site=$1 AND v.subject=$2 AND v.until>=(now() AT TIME ZONE s.timezone)::date) AS visitor`, [site, subject]);
  return row.member ? 'member' : row.visitor ? 'visitor' : 'none';
}
// A person who can be given a role: an account of the app (ProConnect) that is confirmed and not blocked.
async function account(db, subject) {
  if (!subject.startsWith('strapi:')) return true;
  if (!(await db.query("SELECT to_regclass('public.up_users') IS NOT NULL AS ok")).rows[0].ok) return false;
  const {rows: [row]} = await db.query('SELECT 1 FROM public.up_users WHERE document_id=$1 AND confirmed AND NOT coalesce(blocked,false)', [subject.slice(7)]);
  return !!row;
}
// Addresses of app accounts, for lists shown to managers.
async function emails(db, subjects) {
  const ids = subjects.filter(s => typeof s === 'string' && s.startsWith('strapi:')).map(s => s.slice(7));
  if (!ids.length || !(await db.query("SELECT to_regclass('public.up_users') IS NOT NULL AS ok")).rows[0].ok) return {};
  const {rows} = await db.query('SELECT document_id,email FROM public.up_users WHERE document_id = ANY($1)', [ids]);
  return Object.fromEntries(rows.map(r => ['strapi:' + r.document_id, r.email]));
}
const readers = ['member', 'editor', 'manager'];
const editors = ['editor', 'manager'];

// The portal session opens with a strong ProConnect sign-in and lasts a working day at most.
const portalDay = 8 * 3600000;
function strong(user) {
  const age = Date.now() - new Date(user.strong_at).getTime();
  if (user.kind !== 'portal' || !user.strong_at || !Number.isFinite(age) || age < -30000 || age > portalDay) fail(403, 'Votre session a expiré. Reconnectez-vous avec ProConnect.');
}

async function decide(db, site, user, id, body) {
  strong(user);
  const membership = await role(db, site, user, editors);
  if (!membership.menus_enabled) fail(403, 'Le mess est désactivé pour cette base.');
  if (!['save', 'publish', 'reject'].includes(body.action) || !Number.isSafeInteger(body.version)) fail(400, 'Décision invalide.');
  const {
    rows: [draft]
  } = await db.query(`SELECT id,meal,courses,menu_date::text AS date,version,status FROM mbc_sites.draft
    WHERE site=$1 AND id=$2 FOR UPDATE`, [site, id]);
  if (!draft) fail(404, 'Proposition introuvable.');
  if (draft.status !== 'pending' || draft.version !== body.version) fail(409, 'Cette proposition a changé. Rechargez-la.');
  const menus = require('./menus.cjs');
  const edited = body.action === 'save' ? menus.read(body) : null;
  const meal = edited ? edited.meal : draft.meal;
  const courses = edited ? edited.courses : menus.parse(draft.courses);
  const status = {
    save: 'pending',
    publish: 'published',
    reject: 'rejected'
  }[body.action];
  if (body.action === 'publish') {
    if (body.previousId != null && (typeof body.previousId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.previousId))) fail(400, 'Menu précédent invalide.');
    const replacement = await db.query(`INSERT INTO mbc_sites.menu(site,menu_date,meal,draft_id,courses)
      VALUES ($1,$2,$3,$4,$6) ON CONFLICT(site,menu_date) DO UPDATE SET meal=excluded.meal,draft_id=excluded.draft_id,courses=excluded.courses
      WHERE mbc_sites.menu.draft_id=$5 RETURNING draft_id`, [site, draft.date, meal, id, body.previousId || null, courses && JSON.stringify(courses)]);
    if (!replacement.rows.length) fail(409, 'Le menu publié a changé.');
  }
  await db.query('UPDATE mbc_sites.draft SET version=version+1,meal=$1,status=$2,courses=$5 WHERE site=$3 AND id=$4', [meal, status, site, id, courses && JSON.stringify(courses)]);
  await audit(db, site, user.subject, body.action, {
    id,
    date: draft.date,
    version: draft.version + 1,
    meal
  });
  return {
    status
  };
}
module.exports = {
  account, emails,
  standing,
  hash,
  fail,
  field,
  ingest,
  role,
  readers,
  editors,
  strong,
  decide,
  audit
};
