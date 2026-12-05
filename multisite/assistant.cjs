// Drafting assistant with a human loop inside n8n.
// 1. The portal (or the mail Worker) starts the n8n workflow.
// 2. n8n drafts a proposal, deposits it here with its resume link, then waits.
// 3. A person validates, steers (instruction) or abandons in the portal; the server calls the resume link.
// 4. n8n loops back to the AI on a new instruction, or ends. Publication is done here, under the base's own rules:
//    a menu validated by an editor or a manager is published, a news flash still goes to a second reviewer.
const {randomUUID, randomBytes, timingSafeEqual, createHash} = require('node:crypto');
const {fail, field, audit, role, editors, strong} = require('./store.cjs');

const kinds = ['menu', 'notice', 'event'];
const fileTypes = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function config(env) {
  const url = env.MBC_SITES_ASSIST_URL || '';
  if (!url) return null;
  const parsed = new URL(url);
  const local = ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) throw new Error('Adresse de l’assistant invalide.');
  for (const name of ['MBC_SITES_ASSIST_SECRET', 'MBC_SITES_ASSIST_CALLBACK_SECRET'])
    if (!env[name] || env[name].length < 32) throw new Error(name + ' trop court.');
  return {url: parsed.toString(), origin: parsed.origin, secret: env.MBC_SITES_ASSIST_SECRET, callback: env.MBC_SITES_ASSIST_CALLBACK_SECRET};
}

function day(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toISOString().slice(0, 10) === value ? value : null;
}

// Any proposal, from n8n or edited by a person, is checked as strictly as a form typed by hand.
function check(kind, answer, today) {
  if (!answer || typeof answer !== 'object') fail(400, 'Proposition illisible.');
  if (kind === 'menu') {
    const first = Date.parse(today) - 86400000, last = Date.parse(today) + 62 * 86400000;
    const menus = require('./menus.cjs');
    const items = (Array.isArray(answer.items) ? answer.items : []).map(item => {
      // n8n sends starter, main course and dessert with nutrition; an older answer may still send one text.
      let courses = null;
      const source = item?.courses || item;
      try { courses = source && (source.entree || source.plat || source.dessert) ? menus.courses(source) : null; } catch { courses = null; }
      const meal = courses ? menus.meal(courses) : typeof item?.meal === 'string' ? item.meal.trim().slice(0, 4000) : '';
      return {date: day(item?.date), meal, ...(courses ? {courses} : {})};
    }).filter(item => item.date && item.meal && Date.parse(item.date) >= first && Date.parse(item.date) <= last).slice(0, 31);
    if (!items.length) fail(400, 'Aucun menu daté dans la proposition.');
    return {items};
  }
  if (kind === 'event') {
    // An agenda event, as the editor creates it: the content rules check it again when it is published.
    const text = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
    const name = text(answer.name, 160), date = day(answer.date);
    if (!name || !date) fail(400, 'L’événement doit avoir un nom et une date.');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(answer.time || '') ? answer.time : null;
    const isRecurring = answer.isRecurring === true;
    return {name, date, time, location: text(answer.location, 200), description: text(answer.description, 4000), isRecurring,
      recurrencePattern: isRecurring && ['daily', 'weekly', 'monthly'].includes(answer.recurrencePattern) ? answer.recurrencePattern : isRecurring ? 'weekly' : null,
      recurrenceEndDate: isRecurring ? day(answer.recurrenceEndDate) : null};
  }
  const title = typeof answer.title === 'string' ? answer.title.trim().slice(0, 160) : '';
  const body = typeof answer.body === 'string' ? answer.body.trim().slice(0, 4000) : '';
  if (!title || !body) fail(400, 'La proposition doit avoir un titre et un texte.');
  return {title, body, eventDate: day(answer.eventDate), showNotice: answer.showNotice !== false, sendPush: answer.sendPush === true && answer.showNotice !== false};
}

async function send(url, secret, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {method: 'POST', signal: controller.signal, redirect: 'error',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + secret}, body: JSON.stringify(payload)});
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function base(db, site) {
  const {rows: [row]} = await db.query(`SELECT code,name,timezone,menus_enabled,notices_enabled,(now() AT TIME ZONE timezone)::date::text AS today
    FROM mbc_sites.site WHERE code=$1 AND active`, [site]);
  if (!row) fail(404, 'Base indisponible.');
  return row;
}

// Portal: start an analysis. The answer comes back through n8n a few seconds later.
async function start(db, cfg, site, user, kind, body) {
  strong(user);
  const membership = await role(db, site, user, editors);
  if (!kinds.includes(kind)) fail(404, 'Type d’analyse inconnu.');
  if (kind === 'menu' && !membership.menus_enabled) fail(403, 'Le mess est désactivé pour cette base.');
  if (kind !== 'menu' && !membership.notices_enabled) fail(403, 'Les annonces sont désactivées.');
  if (!cfg.assistant) fail(409, 'L’assistant n’est pas encore relié à n8n sur cet environnement. Saisissez le contenu à la main.');
  const text = typeof body.text === 'string' ? body.text.slice(0, 20000) : '';
  let file = null;
  if (body.file != null) {
    if (typeof body.file !== 'object' || !fileTypes.includes(body.file.type) || typeof body.file.data !== 'string' || body.file.data.length > 11_000_000 ||
        !/^[A-Za-z0-9+/]+=*$/.test(body.file.data)) fail(400, 'Déposez une photo (PNG, JPEG, WebP) ou un PDF de moins de 8 Mo.');
    file = {type: body.file.type, name: typeof body.file.name === 'string' ? body.file.name.slice(0, 120) : 'document', data: body.file.data};
  }
  if (!text.trim() && !file) fail(400, kind === 'menu' ? 'Collez le menu ou déposez sa photo.' : 'Écrivez ou collez le flash info.');
  const where = await base(db, site);
  const {rows: [busy]} = await db.query(`SELECT count(*)::int AS n FROM mbc_sites.proposal WHERE site=$1 AND status='analyzing' AND updated_at>now()-interval '5 minutes'`, [site]);
  if (busy.n >= 3) fail(409, 'Plusieurs analyses sont déjà en cours sur cette base. Réessayez dans un instant.');
  const id = randomUUID();
  const source = file ? file.name : text.trim().replace(/\s+/g, ' ').slice(0, 160);
  await db.query(`INSERT INTO mbc_sites.proposal(id,site,kind,origin,requester,source) VALUES ($1,$2,$3,'portal',$4,$5)`, [id, site, kind, user.subject, source]);
  const accepted = await send(cfg.assistant.url, cfg.assistant.secret, {proposalId: id, origin: 'portal', kind,
    site: {code: where.code, name: where.name, timezone: where.timezone}, today: where.today, text, file});
  if (!accepted) fail(409, 'L’assistant n8n ne répond pas. Réessayez ou saisissez le contenu à la main.');
  await audit(db, site, user.subject, 'assist-' + kind, {id});
  return {id, status: 'analyzing'};
}

function authorized(cfg, header) {
  if (!cfg.assistant || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const a = createHash('sha256').update(header.slice(7)).digest(), b = createHash('sha256').update(cfg.assistant.callback).digest();
  return timingSafeEqual(a, b);
}

// n8n: deposit a proposal (or a failure) with the link that resumes the waiting workflow.
async function deposit(db, cfg, header, body) {
  if (!authorized(cfg, header)) fail(401, 'Appel n8n non reconnu.');
  const resume = typeof body.resumeUrl === 'string' ? body.resumeUrl : '';
  let url;
  try { url = new URL(resume); } catch { fail(400, 'Lien de reprise invalide.'); }
  if (url.origin !== cfg.assistant.origin) fail(400, 'Le lien de reprise doit venir du même n8n.');
  const kind = body.kind;
  if (!kinds.includes(kind)) fail(400, 'Type de proposition inconnu.');
  let id = body.proposalId, site;
  if (id != null) {
    if (!uuid.test(id)) fail(400, 'Proposition inconnue.');
    const {rows: [row]} = await db.query(`SELECT site,kind,status FROM mbc_sites.proposal WHERE id=$1 FOR UPDATE`, [id]);
    if (!row || row.kind !== kind || row.status !== 'analyzing') fail(409, 'Cette proposition n’attend pas de réponse.');
    site = row.site;
  } else {
    // A mail opens a proposal only on the base its sender is registered to, whatever n8n says.
    site = (await senderBase(db, body.sender)).site;
    id = randomUUID();
    await base(db, site);
    await db.query(`INSERT INTO mbc_sites.proposal(id,site,kind,origin,requester,source) VALUES ($1,$2,$3,'mail',$4,$5)`,
      [id, site, kind, field(body.sender || 'courriel', 320), typeof body.source === 'string' ? body.source.slice(0, 160) : '']);
  }
  const note = typeof body.note === 'string' ? body.note.slice(0, 600) : null;
  if (body.failed) {
    await db.query(`UPDATE mbc_sites.proposal SET status='failed',note=$2,resume_url=$3,updated_at=now() WHERE id=$1`, [id, note || 'L’assistant n’a pas pu proposer de contenu.', resume]);
    return {id, status: 'failed'};
  }
  let proposal;
  try { proposal = check(kind, body.proposal, (await base(db, site)).today); }
  catch (error) {
    await db.query(`UPDATE mbc_sites.proposal SET status='failed',note=$2,resume_url=$3,updated_at=now() WHERE id=$1`, [id, error.message, resume]);
    return {id, status: 'failed'};
  }
  await db.query(`UPDATE mbc_sites.proposal SET status='proposed',proposal=$2,note=$3,resume_url=$4,round=round+1,updated_at=now() WHERE id=$1`,
    [id, JSON.stringify(proposal), note, resume]);
  return {id, status: 'proposed', reply: await replyCode(db, id, kind, proposal, note)};
}

const address = v => typeof v === 'string' ? v.trim().toLowerCase().slice(0, 320) : '';

// Reply by mail. The proposal mail carries a code in its subject; each new version gets a new code, the previous one dies.
// Only a sender allowed to validate by mail gets one, and only the address the proposal came from can use it.
async function replyCode(db, id, kind, proposal, note) {
  const {rows: [row]} = await db.query(`SELECT p.requester,p.origin,p.source,p.round,s.name AS base FROM mbc_sites.proposal p
    JOIN mbc_sites.site s ON s.code=p.site JOIN mbc_sites.mail_sender m ON m.address=p.requester AND m.site=p.site AND m.can_validate
    WHERE p.id=$1 AND p.origin='mail'`, [id]);
  if (!row) return null;
  const code = randomBytes(8).toString('hex').toUpperCase();
  await db.query(`UPDATE mbc_sites.proposal SET reply_hash=$2,reply_expires=now()+interval '14 days' WHERE id=$1`, [id, createHash('sha256').update(code).digest('hex')]);
  return {code, to: row.requester, base: row.base, source: row.source, round: row.round, kind, proposal, note};
}

const replyWords = text => {
  // The first lines written above the quoted message: « OK », « ANNULER », or an instruction for a new version.
  const lines = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*>/.test(line) || /^(le|on) .{4,120} a écrit\s*:?\s*$/i.test(line.trim()) || /^-{2,}\s*(original|message)/i.test(line.trim()) || /^de\s*:/i.test(line.trim()) || /^from\s*:/i.test(line.trim())) break;
    lines.push(line);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
};

// n8n hands over a reply to a proposal mail. The worker has already checked DMARC; the server checks the code and the sender.
async function reply(db, cfg, header, body) {
  if (!authorized(cfg, header)) fail(401, 'Appel n8n non reconnu.');
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  if (!/^[0-9A-F]{16}$/.test(code)) fail(404, 'Proposition introuvable.');
  const {rows: [row]} = await db.query(`SELECT id,site,requester,status FROM mbc_sites.proposal
    WHERE reply_hash=$1 AND reply_expires>now() FOR UPDATE`, [createHash('sha256').update(code).digest('hex')]);
  if (!row) fail(404, 'Ce lien de réponse a expiré ou a déjà servi.');
  const from = address(body.from);
  const {rows: [allowed]} = await db.query('SELECT 1 FROM mbc_sites.mail_sender WHERE address=$1 AND site=$2 AND can_validate', [from, row.site]);
  if (from !== row.requester || !allowed) fail(403, 'Seule l’adresse qui a envoyé le contenu peut répondre à cette proposition.');
  const words = replyWords(body.text);
  const action = /^ok\b/i.test(words) ? 'approve' : /^(annuler|annule|non)\b/i.test(words) ? 'abandon' : 'revise';
  if (action === 'revise' && !words) fail(400, 'Réponse vide : écrivez OK, ANNULER ou une consigne.');
  const where = await base(db, row.site);
  const user = {subject: 'mail:' + from, email: from, kind: 'mail'};
  // The code is spent whatever the outcome: a new version comes with a new code.
  await db.query('UPDATE mbc_sites.proposal SET reply_hash=NULL,reply_expires=NULL WHERE id=$1', [row.id]);
  const result = await decideAs(db, cfg, row.site, user, {...where, role: 'manager'}, row.id,
    action === 'revise' ? {action, instruction: words.slice(0, 1000)} : {action});
  await audit(db, row.site, user.subject, 'mail-reply', {id: row.id, action});
  return {id: row.id, action, to: from, base: where.name, ...result};
}

async function senderBase(db, value) {
  const {rows: [row]} = await db.query('SELECT site FROM mbc_sites.mail_sender WHERE address=$1', [address(value)]);
  if (!row) fail(403, 'Cette adresse n’est autorisée sur aucune base.');
  return row;
}

// n8n asks which base a mail belongs to before spending an analysis on it.
async function sender(db, cfg, header, body) {
  if (!authorized(cfg, header)) fail(401, 'Appel n8n non reconnu.');
  const where = await base(db, (await senderBase(db, body.address)).site);
  return {site: {code: where.code, name: where.name, timezone: where.timezone}, today: where.today};
}

// The managers of a base choose the addresses allowed to send it content by mail.
async function senders(db, site, user, method, body) {
  if (method === 'POST') strong(user);
  await role(db, site, user, ['manager']);
  if (method === 'POST') {
    const value = address(body.address);
    if (!/^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)) fail(400, 'Adresse mail invalide.');
    if (body.action === 'add') {
      const {rows: [owner]} = await db.query('SELECT site FROM mbc_sites.mail_sender WHERE address=$1', [value]);
      if (owner && owner.site !== site) fail(409, 'Cette adresse est déjà rattachée à une autre base.');
      await db.query('INSERT INTO mbc_sites.mail_sender(address,site,added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [value, site, user.subject]);
    } else if (body.action === 'validate') {
      const {rows} = await db.query('UPDATE mbc_sites.mail_sender SET can_validate=$3 WHERE address=$1 AND site=$2 RETURNING 1', [value, site, body.enabled === true]);
      if (!rows.length) fail(404, 'Adresse inconnue sur cette base.');
    } else if (body.action === 'remove') {
      await db.query('DELETE FROM mbc_sites.mail_sender WHERE address=$1 AND site=$2', [value, site]);
    } else fail(400, 'Action invalide.');
    await audit(db, site, user.subject, 'mail-sender-' + body.action, {address: value});
  }
  return {items: (await db.query('SELECT address,can_validate AS "canValidate",created_at FROM mbc_sites.mail_sender WHERE site=$1 ORDER BY address', [site])).rows};
}

async function list(db, site, user) {
  strong(user);
  await role(db, site, user, editors);
  const {rows} = await db.query(`SELECT id,kind,origin,status,proposal,note,instruction,source,round,requester=$2 AS mine,created_at,updated_at
    FROM mbc_sites.proposal WHERE site=$1 AND (status IN ('analyzing','proposed','failed') AND updated_at>now()-interval '14 days')
    ORDER BY created_at DESC LIMIT 30`, [site, user.subject]);
  return {items: rows.map(r => ({...r, proposal: typeof r.proposal === 'string' ? JSON.parse(r.proposal) : r.proposal}))};
}

// A person decides. Steering sends the instruction to n8n, which drafts again; validating publishes here.
async function decide(db, cfg, site, user, id, body) {
  strong(user);
  return decideAs(db, cfg, site, user, await role(db, site, user, editors), id, body);
}

// The decision itself, once the person's right to decide on this base is established (session or validated mail reply).
async function decideAs(db, cfg, site, user, membership, id, body) {
  if (!uuid.test(id)) fail(404, 'Proposition introuvable.');
  const {rows: [row]} = await db.query(`SELECT * FROM mbc_sites.proposal WHERE site=$1 AND id=$2 FOR UPDATE`, [site, id]);
  if (!row) fail(404, 'Proposition introuvable.');
  if (!['proposed', 'failed'].includes(row.status)) fail(409, row.status === 'analyzing' ? 'L’assistant prépare encore sa proposition.' : 'Cette proposition a déjà été traitée.');
  const current = typeof row.proposal === 'string' ? JSON.parse(row.proposal) : row.proposal;
  if (body.action === 'revise') {
    const instruction = field(body.instruction, 1000);
    if (!row.resume_url || !cfg.assistant) fail(409, 'Cette proposition ne peut plus être réorientée. Lancez une nouvelle analyse.');
    const resumed = await send(row.resume_url, cfg.assistant.secret, {decision: 'revise', instruction, proposal: current});
    if (!resumed) fail(409, 'L’assistant n8n ne répond pas. Réessayez dans un instant.');
    await db.query(`UPDATE mbc_sites.proposal SET status='analyzing',instruction=$2,resume_url=NULL,updated_at=now() WHERE id=$1`, [id, instruction]);
    await audit(db, site, user.subject, 'revise-proposal', {id, round: row.round});
    return {status: 'analyzing'};
  }
  if (body.action === 'abandon') {
    await db.query(`UPDATE mbc_sites.proposal SET status='abandoned',decided_by=$2,resume_url=NULL,updated_at=now() WHERE id=$1`, [id, user.subject]);
    if (row.resume_url && cfg.assistant) await send(row.resume_url, cfg.assistant.secret, {decision: 'abandoned'});
    await audit(db, site, user.subject, 'abandon-proposal', {id});
    return {status: 'abandoned'};
  }
  if (body.action !== 'approve' || row.status !== 'proposed') fail(400, 'Décision invalide.');
  const where = await base(db, site);
  const final = check(row.kind, body.proposal ?? current, where.today);
  let result;
  if (row.kind === 'menu') {
    if (!membership.menus_enabled) fail(403, 'Le mess est désactivé pour cette base.');
    result = await publishMenus(db, site, user, {requestId: 'proposal-' + id, items: final.items}, membership);
  } else if (row.kind === 'event') {
    if (!membership.notices_enabled) fail(403, 'Les annonces sont désactivées.');
    // Agenda events are place content: like in the editor, only a manager of the base publishes them.
    result = {event: (await require('./content.cjs').change(db, site, user, 'events', {action: 'create', fields: final}, {}, membership.role === 'manager')).id};
  } else {
    if (!membership.notices_enabled) fail(403, 'Les annonces sont désactivées.');
    const note = randomUUID();
    await db.query('INSERT INTO mbc_sites.notice(id,site,author,title,body,show_notice,send_push,event_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [note, site, user.subject, final.title, final.body, final.showNotice, final.sendPush, final.eventDate]);
    // The person who validates publishes: no second reviewer.
    await require('./publications.cjs').release(db, cfg, site, user, (await db.query('SELECT * FROM mbc_sites.notice WHERE id=$1', [note])).rows[0]);
    await audit(db, site, user.subject, 'publish-notice', {id: note, version: 1, title: final.title});
    result = {notice: note};
  }
  await db.query(`UPDATE mbc_sites.proposal SET status='approved',proposal=$2,decided_by=$3,resume_url=NULL,updated_at=now() WHERE id=$1`, [id, JSON.stringify(final), user.subject]);
  if (row.resume_url && cfg.assistant) await send(row.resume_url, cfg.assistant.secret, {decision: 'approved', proposal: final});
  return {status: 'approved', ...result};
}

// A menu validated by an editor or a manager is published at once: that person is the human review.
async function publishMenus(db, site, user, body, checked = null) {
  if (!checked) strong(user);
  const membership = checked || await role(db, site, user, editors);
  if (!membership.menus_enabled) fail(403, 'Le mess est désactivé pour cette base.');
  const key = field(body.requestId, 80);
  const items = Array.isArray(body.items) ? body.items.slice(0, 31) : [];
  if (!items.length) fail(400, 'Aucun menu à publier.');
  const published = [];
  for (const item of items) {
    const date = day(item?.date);
    if (!date) fail(400, 'Date de menu invalide.');
    const {meal, courses} = require('./menus.cjs').read(item);
    const stored = courses && JSON.stringify(courses);
    const {rows: [draft]} = await db.query(`INSERT INTO mbc_sites.draft(id,site,sender,message_id,menu_date,meal,status,courses)
      VALUES ($1,$2,$3,$4,$5,$6,'published',$7) ON CONFLICT DO NOTHING RETURNING id`, [randomUUID(), site, user.email || 'Espace de gestion', key + ':' + date, date, meal, stored]);
    if (!draft) continue;
    await db.query(`INSERT INTO mbc_sites.menu(site,menu_date,meal,draft_id,courses) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(site,menu_date) DO UPDATE SET meal=excluded.meal,draft_id=excluded.draft_id,courses=excluded.courses`, [site, date, meal, draft.id, stored]);
    await audit(db, site, user.subject, 'publish', {id: draft.id, date, meal});
    published.push(date);
  }
  return {published};
}

module.exports = {config, start, deposit, sender, senders, reply, list, decide, publishMenus};
