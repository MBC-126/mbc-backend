// Nominative messages between an agent and the person designated as a base referent,
// or between an agent and the author of a trip or a listing published on a base.
// Subjects never leave the server. Nothing here is written to mbc_sites.audit, which managers can read.
const {randomUUID} = require('node:crypto');
const {audit, fail, field, role, strong} = require('./store.cjs');
const {isCentral} = require('./directory.cjs');
const {services} = require('./services.cjs');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const designated = `CASE WHEN c.topic='referent' THEN EXISTS (SELECT 1 FROM mbc_sites.referent r JOIN mbc_sites.site b ON b.code=r.site AND b.active
  WHERE r.site=c.site AND r.subject=c.referent_subject AND lower(r.function_label)=lower(c.function_label))
  ELSE EXISTS (SELECT 1 FROM mbc_sites.content_site x JOIN mbc_sites.site b ON b.code=x.site AND b.active
  WHERE x.kind=c.topic AND x.document_id=c.document_id) END`;
const items = {
  carpools: {table: 'carpools', link: 'carpools_driver_lnk', column: 'carpool_id', label: 'Covoiturage', title: "concat_ws(' → ',r.departure_location,r.arrival_location)"},
  marketplace: {table: 'announcements', link: 'announcements_seller_lnk', column: 'announcement_id', label: 'Petite annonce', title: 'r.title'}
};

// The name shown to the other participant: the account's name when known, otherwise its address.
async function displayName(db, subject, fallback) {
  if (subject.startsWith('strapi:')) {
    const {rows: [account]} = await db.query(`SELECT nullif(trim(concat_ws(' ',first_name,last_name)),'') AS name
      FROM public.up_users WHERE document_id=$1`, [subject.slice(7)]);
    if (account?.name) return account.name;
  }
  return fallback;
}

function mobile(user) {
  if (user.kind !== 'mobile') fail(403, 'Session mobile requise.');
}

// The blocked person only learns that sending is impossible.
async function refuseBlocked(db, sender, recipient) {
  const {rows} = await db.query(`SELECT blocker=$1 AS mine FROM mbc_sites.message_block
    WHERE (blocker=$1 AND blocked=$2) OR (blocker=$2 AND blocked=$1) FOR SHARE`, [sender, recipient]);
  if (rows.some(r => r.mine)) fail(409, 'Vous avez bloqué cette personne. Débloquez-la pour lui écrire.');
  if (rows.length) fail(409, 'Envoi impossible.');
}

function requestKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) fail(400, 'Identifiant d’envoi invalide.');
  return value;
}

async function append(db, conversation, user, body, pushEnabled) {
  const text = field(body.text, 2000), key = requestKey(body.requestKey);
  const {rows: [created]} = await db.query(`INSERT INTO mbc_sites.conversation_message(conversation,author,body,request_key)
    VALUES ($1,$2,$3,$4) ON CONFLICT (conversation,author,request_key) DO NOTHING RETURNING id,created_at`,
    [conversation.id, user.subject, text, key]);
  if (!created) return;
  const mine = user.subject === conversation.agent_subject ? 'agent_read_at' : 'referent_read_at';
  await db.query(`UPDATE mbc_sites.conversation SET last_at=$2,last_author=$3,${mine}=$2 WHERE id=$1`,
    [conversation.id, created.created_at, user.subject]);
  if (!pushEnabled) return;
  const recipient = user.subject === conversation.agent_subject ? conversation.referent_subject : conversation.agent_subject;
  await db.query(`INSERT INTO mbc_sites.message_delivery(message,subject,device,session_hash)
    SELECT $1,s.subject,d.token,s.token_hash FROM mbc_sites.device d JOIN mbc_sites.session s ON s.token_hash=d.session_hash
    WHERE s.subject=$2 AND s.kind='mobile' AND s.expires>now() AND NOT s.revoked ON CONFLICT DO NOTHING`, [created.id, recipient]);
}

// The agent confirms the name and function shown before sending. A changed or removed designation is refused.
async function contact(db, site, user, referentId, body, pushEnabled) {
  mobile(user);
  if (!uuid.test(referentId)) fail(404, 'Référent introuvable.');
  const {rows: [person]} = await db.query(`SELECT r.subject,r.function_label,r.display_name FROM mbc_sites.referent r
    JOIN mbc_sites.site b ON b.code=r.site AND b.active WHERE r.site=$1 AND r.id=$2 FOR SHARE OF r,b`, [site, referentId]);
  if (!person) fail(409, 'Cette personne n’est plus référente sur cette base. Consultez l’annuaire à jour.');
  if (body.name !== person.display_name || body.function !== person.function_label)
    fail(409, 'La fiche de ce référent a changé. Vérifiez le destinataire avant d’envoyer.');
  if (person.subject === user.subject) fail(403, 'Vous ne pouvez pas vous écrire.');
  await refuseBlocked(db, user.subject, person.subject);
  const {rows: [conversation]} = await db.query(`INSERT INTO mbc_sites.conversation
    (id,site,referent_subject,referent_name,function_label,agent_subject,agent_label,last_author)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$6)
    ON CONFLICT (site,referent_subject,lower(function_label),agent_subject) WHERE topic='referent' DO UPDATE SET referent_name=excluded.referent_name
    RETURNING id,agent_subject,referent_subject`,
    [randomUUID(), site, person.subject, person.display_name, person.function_label, user.subject, await displayName(db, user.subject, user.email)]);
  await append(db, conversation, user, body, pushEnabled);
  return {id: conversation.id};
}

// The author is the agent who published through the app, or the account linked to the Strapi record.
async function itemAuthor(db, site, kind, documentId) {
  const item = items[kind];
  if (!item) fail(404, 'Rubrique inconnue.');
  if (typeof documentId !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(documentId)) fail(404, 'Publication introuvable.');
  const {rows: [found]} = await db.query(`SELECT ${item.title} AS title,
      (SELECT p.subject FROM mbc_sites.community_post p WHERE p.kind=$2 AND p.document_id=r.document_id) AS posted_by,
      (SELECT 'strapi:'||u.document_id FROM public.${item.link} l JOIN public.up_users u ON u.id=l.user_id WHERE l.${item.column}=r.id LIMIT 1) AS linked
    FROM public.${item.table} r JOIN mbc_sites.content_site c ON c.document_id=r.document_id AND c.kind=$2
    JOIN mbc_sites.site s ON s.code=c.site AND s.active
    WHERE c.site=$1 AND r.document_id=$3 AND r.published_at IS NOT NULL AND (${services[kind].visible}) FOR SHARE OF c,s`, [site, kind, documentId]);
  if (!found) fail(409, 'Cette publication n’est plus disponible sur cette base.');
  const subject = found.posted_by || found.linked;
  if (!subject) fail(409, 'L’auteur de cette publication ne peut pas être contacté dans l’application.');
  return {subject, title: found.title, label: item.label};
}

async function discussion(db, site, user, kind, documentId) {
  mobile(user);
  const author = await itemAuthor(db, site, kind, documentId);
  if (author.subject === user.subject) return {id: null, own: true};
  const {rows: [found]} = await db.query(`SELECT id FROM mbc_sites.conversation WHERE topic=$1 AND document_id=$2 AND agent_subject=$3`,
    [kind, documentId, user.subject]);
  return {id: found?.id ?? null, own: false};
}

async function discuss(db, site, user, kind, body, pushEnabled) {
  mobile(user);
  const author = await itemAuthor(db, site, kind, body.documentId);
  if (author.subject === user.subject) fail(403, 'Il s’agit de votre propre publication.');
  await refuseBlocked(db, user.subject, author.subject);
  const {rows: [session]} = await db.query('SELECT email FROM mbc_sites.session WHERE subject=$1 ORDER BY expires DESC LIMIT 1', [author.subject]);
  const {rows: [conversation]} = await db.query(`INSERT INTO mbc_sites.conversation
    (id,site,referent_subject,referent_name,function_label,agent_subject,agent_label,last_author,topic,document_id,item_title)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$8,$9,$10)
    ON CONFLICT (topic,document_id,agent_subject) WHERE topic<>'referent' DO UPDATE SET item_title=excluded.item_title
    RETURNING id,agent_subject,referent_subject`,
    [randomUUID(), site, author.subject, await displayName(db, author.subject, session?.email || 'Auteur de la publication'), author.label,
      user.subject, await displayName(db, user.subject, user.email), kind, body.documentId, author.title]);
  await append(db, conversation, user, body, pushEnabled);
  return {id: conversation.id};
}

async function participant(db, user, id, lock) {
  mobile(user);
  if (!uuid.test(id)) fail(404, 'Conversation introuvable.');
  const {rows: [conversation]} = await db.query(`SELECT c.*,b.name AS site_name,${designated} AS open,
    (SELECT left(m.body,140) FROM mbc_sites.conversation_message m WHERE m.conversation=c.id ORDER BY m.id DESC LIMIT 1) AS last_text,
    EXISTS (SELECT 1 FROM mbc_sites.message_block k WHERE k.blocker=$2 AND k.blocked IN (c.agent_subject,c.referent_subject)) AS blocked_by_me
    FROM mbc_sites.conversation c JOIN mbc_sites.site b ON b.code=c.site
    WHERE c.id=$1 AND $2 IN (c.agent_subject,c.referent_subject) ${lock ? 'FOR UPDATE OF c' : ''}`, [id, user.subject]);
  if (!conversation) fail(404, 'Conversation introuvable.');
  return conversation;
}

function summary(c, subject) {
  const agent = c.agent_subject === subject;
  const read = agent ? c.agent_read_at : c.referent_read_at;
  return {
    id: c.id, site: c.site, siteName: c.site_name, function: c.function_label, topic: c.topic, documentId: c.document_id, itemTitle: c.item_title,
    role: agent ? 'agent' : 'referent', counterpart: agent ? c.referent_name : c.agent_label,
    lastAt: c.last_at, lastText: c.last_text, open: c.open, blockedByMe: c.blocked_by_me, unread: c.last_author !== subject && (!read || new Date(read) < new Date(c.last_at))
  };
}

async function list(db, user) {
  mobile(user);
  const {rows} = await db.query(`SELECT c.*,b.name AS site_name,${designated} AS open,
    (SELECT left(m.body,140) FROM mbc_sites.conversation_message m WHERE m.conversation=c.id ORDER BY m.id DESC LIMIT 1) AS last_text,
    EXISTS (SELECT 1 FROM mbc_sites.message_block k WHERE k.blocker=$1 AND k.blocked IN (c.agent_subject,c.referent_subject)) AS blocked_by_me FROM mbc_sites.conversation c
    JOIN mbc_sites.site b ON b.code=c.site WHERE $1 IN (c.agent_subject,c.referent_subject)
    ORDER BY c.last_at DESC,c.id LIMIT 100`, [user.subject]);
  return {items: rows.map(c => summary(c, user.subject))};
}

async function read(db, user, id, before) {
  const conversation = await participant(db, user, id, false);
  const cursor = before == null ? null : Number(before);
  if (cursor !== null && !Number.isSafeInteger(cursor)) fail(400, 'Curseur invalide.');
  const {rows} = await db.query(`SELECT id,author=$2 AS mine,body AS text,created_at FROM mbc_sites.conversation_message
    WHERE conversation=$1 AND ($3::bigint IS NULL OR id<$3) ORDER BY id DESC LIMIT 51`, [id, user.subject, cursor]);
  return {
    conversation: summary(conversation, user.subject),
    messages: rows.slice(0, 50).reverse().map(m => ({id: Number(m.id), mine: m.mine, text: m.text, createdAt: m.created_at})),
    previous: rows.length > 50 ? Number(rows[49].id) : null
  };
}

async function change(db, user, id, body, pushEnabled) {
  const conversation = await participant(db, user, id, true);
  if (body.action === 'read') {
    const mine = user.subject === conversation.agent_subject ? 'agent_read_at' : 'referent_read_at';
    await db.query(`UPDATE mbc_sites.conversation SET ${mine}=greatest(coalesce(${mine},last_at),last_at) WHERE id=$1`, [id]);
    return {ok: true};
  }
  const other = user.subject === conversation.agent_subject ? conversation.referent_subject : conversation.agent_subject;
  if (body.action === 'block' || body.action === 'unblock') {
    if (body.action === 'block') await db.query('INSERT INTO mbc_sites.message_block(blocker,blocked) VALUES ($1,$2) ON CONFLICT DO NOTHING', [user.subject, other]);
    else await db.query('DELETE FROM mbc_sites.message_block WHERE blocker=$1 AND blocked=$2', [user.subject, other]);
    return {ok: true};
  }
  if (body.action === 'report') {
    const reason = field(body.reason, 500);
    const {rows: [message]} = await db.query(`SELECT id,author,body FROM mbc_sites.conversation_message
      WHERE conversation=$1 AND id=$2 AND author<>$3`, [id, Number.isSafeInteger(body.messageId) ? body.messageId : -1, user.subject]);
    if (!message) fail(404, 'Seul le destinataire d’un message peut le signaler.');
    const {rows: [managed]} = await db.query(`SELECT EXISTS (SELECT 1 FROM mbc_sites.membership WHERE site=$1 AND role='manager'
      AND subject IN ($2,$3)) AS central`, [conversation.site, conversation.agent_subject, conversation.referent_subject]);
    await db.query(`INSERT INTO mbc_sites.message_report(id,site,message,reporter,author_label,function_label,body,reason,central)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (message,reporter) DO NOTHING`,
      [randomUUID(), conversation.site, message.id, user.subject,
        message.author === conversation.agent_subject ? conversation.agent_label : conversation.referent_name,
        conversation.function_label, message.body, reason, managed.central]);
    return {ok: true};
  }
  if (body.action !== 'send') fail(400, 'Action inconnue.');
  await refuseBlocked(db, user.subject, other);
  if (conversation.topic === 'referent') {
    // Lock the designation so that a concurrent removal waits for this message or refuses it.
    const {rows: [active]} = await db.query(`SELECT 1 FROM mbc_sites.referent r JOIN mbc_sites.site b ON b.code=r.site AND b.active
      WHERE r.site=$1 AND r.subject=$2 AND lower(r.function_label)=lower($3) FOR SHARE OF r,b`,
      [conversation.site, conversation.referent_subject, conversation.function_label]);
    if (!active) fail(409, 'Cette personne n’assure plus cette fonction. Vous conservez l’historique ; écrivez au titulaire actuel depuis l’annuaire.');
  } else {
    const {rows: [still]} = await db.query(`SELECT 1 FROM mbc_sites.content_site x JOIN mbc_sites.site b ON b.code=x.site AND b.active
      WHERE x.kind=$1 AND x.document_id=$2 FOR SHARE OF x,b`, [conversation.topic, conversation.document_id]);
    if (!still) fail(409, 'Cette publication n’est plus disponible. Vous conservez l’historique.');
  }
  await append(db, conversation, user, body, pushEnabled);
  return {ok: true};
}

// Managers handle the reports of their base unless one of them takes part in the conversation; the central administration handles those.
async function reports(db, cfg, user, site, method, id, body) {
  strong(user);
  const central = isCentral(cfg, user);
  if (!central) await role(db, site, user, ['manager']);
  if (method === 'GET' && !id) {
    const {rows} = await db.query(`SELECT id,author_label AS author,function_label AS function,body,reason,created_at
      FROM mbc_sites.message_report WHERE site=$1 AND status='pending' AND central=$2 ORDER BY created_at,id`, [site, central]);
    return {items: rows};
  }
  if (method === 'POST' && uuid.test(id || '') && body.action === 'close') {
    const {rowCount} = await db.query(`UPDATE mbc_sites.message_report SET status='closed'
      WHERE site=$1 AND id=$2 AND status='pending' AND central=$3`, [site, id, central]);
    if (!rowCount) fail(409, 'Signalement déjà traité.');
    await audit(db, site, user.subject, 'close-message-report', {id});
    return {ok: true};
  }
  fail(404, 'Page introuvable.');
}

module.exports = {contact, discussion, discuss, list, read, change, reports};
