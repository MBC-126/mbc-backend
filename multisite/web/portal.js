'use strict';
// Espace de gestion — one queue of decisions first, then the base's information, team, referents, catalogue and settings.
// Same design language as the mobile app. Each decision answers at once: the card settles, folds away, the counters follow.

const desk = document.querySelector('#desk'),
  selector = document.querySelector('#site'),
  statusLine = document.querySelector('#status'),
  menu = document.querySelector('#menu'),
  tabbar = document.querySelector('#tabbar'),
  sheet = document.querySelector('#sheet'),
  toastBox = document.querySelector('#toast'),
  directory = document.querySelector('#directory'),
  baseCard = document.querySelector('#base-card');
const ICONS = window.MBC_ICONS || {};
const calm = !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let generation = 0;
let selectedGroup = '';
let central = false;
let requestAccess = false;
let handled = 0;
let stage = desk;

const groupIcons = {
  'À traiter': 'Tray', 'Informer la base': 'Megaphone', 'Équipe': 'UsersThree', 'Référents': 'ChatCircleDots', 'Catalogue': 'SquaresFour',
  'Réglages': 'GearSix', 'Journal': 'ClockCounterClockwise', 'Administration': 'Buildings', 'Demander un rôle': 'IdentificationBadge'
};
const shortNames = {'À traiter': 'À traiter', 'Informer la base': 'Informer', 'Équipe': 'Équipe', 'Référents': 'Référents', 'Catalogue': 'Catalogue'};
const roles = {manager: 'Responsable de la base', editor: 'Rédacteur', member: 'Personne affectée'};
const pages = {
  'À traiter': 'Les demandes et les contenus qui attendent votre décision, du plus urgent au moins urgent.',
  'Informer la base': 'Les annonces et les menus que les personnes de la base voient dans l’application.',
  'Équipe': 'Les personnes affectées à la base et leur rôle dans cet espace.',
  'Référents': 'Les fonctions que les personnes de la base peuvent contacter depuis l’onglet Messages.',
  'Catalogue': 'Les fiches de la base visibles dans l’application.',
  'Réglages': 'Les services ouverts sur la base.',
  'Journal': 'Les dernières opérations enregistrées sur la base.',
  'Administration': 'Les bases ouvertes dans l’application, leurs responsables et les signalements remontés à l’administration centrale.',
  'Demander un rôle': 'Pour gérer une base ou y publier des informations, demandez un rôle à son responsable.'
};

const element = (tag, text) => Object.assign(document.createElement(tag), {textContent: text || ''});
const wait = ms => new Promise(resolve => setTimeout(resolve, calm ? 0 : ms));
function icon(name, weight = 'r') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  for (const d of (ICONS[name]?.[weight] || ICONS[name]?.r || [])) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
function initials(text) {
  const words = String(text || '?').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || '')).toUpperCase();
}

async function api(path, data) {
  const response = await fetch('/multisite' + path, data ? {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)
  } : {});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Service indisponible. Réessayez dans un instant.'), {status: response.status});
  return result;
}

let toastTimer;
function toast(text, tone = 'ok') {
  clearTimeout(toastTimer);
  toastBox.className = 'toast ' + tone;
  toastBox.replaceChildren(icon(tone === 'ok' ? 'CheckCircle' : 'X', 'f'), element('span', text));
  (window.requestAnimationFrame || setTimeout)(() => toastBox.classList.add('show'));
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3600);
}

// Building blocks: a section of the page, a stack of cards, one card per decision or record.
function section(title, group, intro, parent = stage, iconName) {
  const box = element('section');
  box.dataset.group = group;
  const heading = element('h2');
  if (iconName) heading.append(icon(iconName));
  heading.append(document.createTextNode(title));
  box.append(heading);
  if (intro) box.append(element('p', intro));
  parent.append(box);
  return box;
}
function list(parent) {
  const box = element('div');
  box.className = 'stack';
  parent.append(box);
  return box;
}
function card(parent, title, options = {}) {
  const box = element('article');
  if (options.form) box.className = 'form';
  else if (options.avatar) { const a = element('span', initials(options.avatar)); a.className = 'avatar'; box.append(a); }
  else if (options.icon) { const tile = element('span'); tile.className = 'tile'; tile.append(icon(options.icon)); box.append(tile); if (options.below) box.className = 'below'; }
  else box.className = 'plain';
  box.append(element('h3', title));
  parent.append(box);
  return box;
}
function line(box, text, kind) {
  const p = element('p', text);
  if (kind) p.className = kind;
  box.append(p);
  return p;
}
function facts(box, items) {
  const row = element('p');
  row.className = 'meta-line';
  for (const [name, text] of items.filter(item => item && item[1])) {
    const span = element('span');
    span.append(icon(name), document.createTextNode(text));
    row.append(span);
  }
  box.append(row);
  return row;
}
function pill(text, kind) {
  const b = element('span', text);
  b.className = 'pill' + (kind ? ' ' + kind : '');
  return b;
}
function input(box, label, value, multiline = false) {
  const wrap = element('label', label), control = element(multiline ? 'textarea' : 'input');
  control.value = value;
  wrap.append(control);
  box.append(wrap);
  return control;
}
function toggle(box, label, checked) {
  const wrap = element('label', label), control = element('input');
  wrap.className = 'switch';
  control.type = 'checkbox';
  control.setAttribute('role', 'switch');
  control.checked = checked;
  wrap.append(control);
  box.append(wrap);
  return control;
}
function selectField(parent, label, options, placeholder) {
  const wrap = element('label', label);
  const control = element('select');
  const first = element('option', placeholder);
  first.value = '';
  control.append(first);
  for (const item of options) {
    const option = element('option', item.name);
    option.value = item.code;
    control.append(option);
  }
  wrap.append(control);
  parent.append(wrap);
  return control;
}
// A button shows its work while the request runs; errors are said plainly above the page.
function button(box, text, action, kind = '', iconName) {
  const btn = element('button');
  if (iconName) btn.append(icon(iconName));
  btn.append(document.createTextNode(text));
  if (kind) btn.className = kind;
  btn.onclick = async () => {
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      statusLine.textContent = '';
      await action();
    } catch (e) {
      statusLine.textContent = e.message;
      statusLine.scrollIntoView?.({block: 'nearest', behavior: calm ? 'auto' : 'smooth'});
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
    }
  };
  let target = box;
  if (box.tagName === 'ARTICLE') {
    target = box.querySelector(':scope > .actions');
    if (!target) {
      target = element('div');
      target.className = 'actions';
      box.append(target);
    }
  }
  target.append(btn);
  return btn;
}
// Refusing opens in place: a few frequent reasons, a free text, then one clear action.
function refusal(box, label, reasons, send) {
  const details = element('details');
  details.append(element('summary', label));
  const body = element('div');
  body.className = 'sheet-body';
  details.append(body);
  box.append(details);
  const reason = input(body, 'Motif communiqué à la personne', '', true);
  reason.maxLength = 500;
  if (reasons.length) {
    const chips = element('div');
    chips.className = 'reasons';
    for (const [label, text] of reasons) {
      const chip = element('button', label);
      chip.type = 'button';
      chip.onclick = () => { reason.value = text; reason.focus(); };
      chips.append(chip);
    }
    reason.parentElement.after(chips);
  }
  details.ontoggle = () => { if (details.open) reason.focus(); };
  button(body, 'Envoyer le refus', () => {
    if (!reason.value.trim()) { reason.focus(); throw new Error('Indiquez le motif du refus.'); }
    return send(reason.value.trim());
  }, 'danger');
}
function baseIdentity(name) {
  const match = /^Base aérienne\s+(\d+)\s*[·-]\s*(.+)$/.exec(name);
  return match ? {number: 'BA ' + match[1], city: match[2]} : {number: name, city: ''};
}

// A settled decision: the outcome is written on the card, which folds away; counters and the queue follow.
async function settle(row, tone, label, message) {
  row.classList.add('settled', tone);
  const note = element('div');
  note.className = 'settle ' + tone;
  note.append(icon(tone === 'ok' ? 'CheckCircle' : 'X', 'f'), element('span', label));
  row.append(note);
  handled++;
  if (message) toast(message, tone === 'ok' ? 'ok' : 'no');
  await wait(850);
  row.style.height = row.offsetHeight + 'px';
  void row.offsetHeight;
  row.classList.add('leaving');
  row.style.height = '0px';
  await wait(320);
  const stack = row.parentElement, box = stack?.closest('section');
  row.remove();
  const badge = box?.querySelector('h2 .pill');
  const left = stack ? stack.querySelectorAll(':scope > article').length : 0;
  if (badge) badge.textContent = String(left);
  if (box && !left) box.remove();
  for (const count of document.querySelectorAll('[data-count="À traiter"]')) {
    const next = Math.max(0, Number(count.textContent) - 1);
    count.textContent = String(next);
    count.classList.remove('bump'); void count.offsetWidth; count.classList.add('bump');
    if (!next) count.remove();
  }
  if (!desk.querySelector(':scope > section[data-group="À traiter"]')) celebrate(desk);
}
function celebrate(parent) {
  const done = section('', 'À traiter', '', parent);
  done.querySelector('h2').remove();
  const box = element('div');
  box.className = 'clear';
  const medal = element('div');
  medal.className = 'medal';
  medal.append(icon('CheckCircle', 'f'));
  box.append(medal, element('strong', 'Tout est à jour'), element('span', handled
    ? 'Vous avez traité ' + handled + ' décision' + (handled > 1 ? 's' : '') + '. Rien d’autre n’attend votre décision.'
    : 'Aucune demande ni aucun contenu n’attend votre décision.'));
  done.append(box);
  done.hidden = selectedGroup !== 'À traiter';
}

async function load(options = {}) {
  const gen = ++generation, site = selector.value;
  const option = selector.selectedOptions[0];
  const isManager = option.dataset.role === 'manager';
  const identity = baseIdentity(option.textContent);
  baseCard.hidden = false;
  baseCard.querySelector('.number').textContent = identity.number;
  baseCard.querySelector('.city').textContent = identity.city;
  baseCard.querySelector('.role').textContent = roles[option.dataset.role];
  if (!options.quiet) {
    statusLine.textContent = '';
    desk.replaceChildren();
    for (let i = 0; i < 3; i++) { const s = element('div'); s.className = 'skeleton'; desk.append(s); }
  }
  const base = '/sites/' + encodeURIComponent(site);
  // Writes outside the queue refresh the page quietly, keeping the section and the scroll position.
  const write = async (path, data, message) => {
    await api(base + path, data);
    if (message) toast(message);
    if (gen === generation) await load({quiet: true});
  };
  // A queue decision answers on the card itself.
  const act = async (row, path, data, tone, label, message) => {
    await api(base + path, data);
    await settle(row, tone, label, message);
  };
  const managed = (path, empty) => isManager ? api(base + path) : Promise.resolve(empty);
  try {
    const [view, feed, requests, members, editorialRequests, contacts, bookings, loans, reports, flagged, trips, ads, assisted] = await Promise.all([
      api(base + '/desk'), api(base + '/feed'), managed('/requests', []), managed('/members', []), managed('/editor-requests', []),
      managed('/referents', {functions: []}), managed('/pending-requests/reservations', {items: []}), managed('/equipment-requests', {items: []}),
      managed('/moderation', {items: []}), managed('/message-reports', {items: []}),
      managed('/visitor-posts/carpools', {items: []}), managed('/visitor-posts/marketplace', {items: []}),
      api(base + '/proposals').catch(() => ({items: []}))
    ]);
    if (gen !== generation) return;
    stage = document.createElement('div');
    const timezone = view.settings.timezone;
    const day = new Intl.DateTimeFormat('fr-FR', {timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long'});
    const hour = new Intl.DateTimeFormat('fr-FR', {timeZone: timezone, hour: '2-digit', minute: '2-digit'});
    const span = (starts, ends) => {
      const a = new Date(starts), b = new Date(ends);
      return day.format(a) === day.format(b) ? day.format(a) + ', ' + hour.format(a) + ' – ' + hour.format(b)
        : day.format(a) + ' ' + hour.format(a) + ' → ' + day.format(b) + ' ' + hour.format(b);
    };
    const calendar = iso => day.format(new Date(iso + 'T12:00:00Z'));

    // À traiter: every pending decision, most urgent first.
    let pending = 0;
    const queue = (title, items, iconName, intro) => {
      if (!items.length) return null;
      pending += items.length;
      const box = section(title, 'À traiter', intro, stage, iconName);
      box.querySelector('h2').append(pill(String(items.length)));
      return list(box);
    };
    // Proposals of the n8n assistant: nothing reaches the app before a person validates, steers or abandons.
    const assistedItems = assisted.items;
    const assistedRows = queue('Propositions de l’assistant', assistedItems, 'Sparkle',
      'L’assistant attend votre décision : validez, réorientez avec une consigne, ou abandonnez.');
    for (const item of assistedItems) {
      const kindName = item.kind === 'menu' ? 'Menu du mess' : 'Flash info';
      const row = card(assistedRows, item.status === 'analyzing' ? 'Analyse en cours…' : item.status === 'failed' ? 'L’assistant n’a pas abouti' : 'Voici ce que je vous propose',
        {icon: item.kind === 'menu' ? 'ForkKnife' : 'Megaphone', below: true});
      row.querySelector('h3').append(pill(kindName, 'go'), ...(item.origin === 'mail' ? [pill('Reçu par courriel')] : []), ...(item.round > 1 ? [pill('Version ' + item.round)] : []));
      if (item.source) facts(row, [['Quotes', item.source]]);
      if (item.instruction && item.status !== 'proposed') facts(row, [['PencilSimple', 'Consigne : ' + item.instruction]]);
      if (item.status === 'analyzing') { line(row, 'La proposition apparaîtra ici dans quelques secondes.', 'meta'); continue; }
      if (item.note) line(row, item.note, 'quote');
      const path = '/proposals/' + item.id;
      let collect = () => undefined;
      if (item.status === 'proposed' && item.kind === 'menu') {
        const fields = item.proposal.items.map(entry => ({date: entry.date, control: input(row, calendar(entry.date), entry.meal, true)}));
        collect = () => ({items: fields.map(f => ({date: f.date, meal: f.control.value}))});
      } else if (item.status === 'proposed') {
        const t = input(row, 'Titre', item.proposal.title), b = input(row, 'Texte', item.proposal.body, true);
        const s = toggle(row, 'Afficher sur l’accueil de la base', item.proposal.showNotice);
        const p = toggle(row, 'Envoyer une notification aux personnes affectées', item.proposal.sendPush);
        const e = input(row, 'Ajouter à l’agenda le (facultatif)', item.proposal.eventDate || '');
        e.type = 'date';
        collect = () => ({title: t.value, body: b.value, showNotice: s.checked, sendPush: p.checked, eventDate: e.value || null});
      }
      if (item.status === 'proposed') button(row, item.kind === 'menu' ? 'Valider et publier' : 'Valider et publier', () =>
        act(row, path, {action: 'approve', proposal: collect()}, 'ok', item.kind === 'menu' ? 'Menus publiés' : 'Flash info publié',
          item.kind === 'menu' ? 'Menus publiés dans l’application.' : 'Flash info publié dans l’application.'), 'primary', 'Check');
      const steer = element('details');
      steer.append(element('summary', 'Réorienter l’assistant'));
      const body = element('div');
      body.className = 'sheet-body';
      steer.append(body);
      row.append(steer);
      const instruction = input(body, 'Votre consigne', '', true);
      instruction.placeholder = item.kind === 'menu' ? 'Exemple : le menu commence lundi 8, ajoute les desserts' : 'Exemple : plus court, précise l’horaire de 14 h';
      const chips = element('div');
      chips.className = 'reasons';
      for (const [label, text] of item.kind === 'menu'
        ? [['Corriger les dates', 'Vérifie les dates : '], ['Ajouter les desserts', 'Ajoute les desserts quand ils figurent sur le menu.']]
        : [['Plus court', 'Fais plus court, trois phrases au plus.'], ['Plus formel', 'Prends un ton plus formel.'], ['Ajouter l’horaire', 'Ajoute l’horaire : ']]) {
        const chip = element('button', label);
        chip.type = 'button';
        chip.onclick = () => { instruction.value = text; instruction.focus(); };
        chips.append(chip);
      }
      instruction.parentElement.after(chips);
      button(body, 'Envoyer la consigne', async () => {
        if (!instruction.value.trim()) { instruction.focus(); throw new Error('Écrivez votre consigne pour l’assistant.'); }
        await api(base + path, {action: 'revise', instruction: instruction.value.trim()});
        toast('Consigne envoyée. Nouvelle proposition dans quelques secondes.');
        await load({quiet: true});
      }, 'primary', 'ArrowsClockwise');
      button(row, 'Abandonner', () => act(row, path, {action: 'abandon'}, 'no', 'Abandonné', 'Proposition abandonnée.'), '', 'X');
    }
    if (assistedItems.some(item => item.status === 'analyzing')) setTimeout(() => { if (gen === generation) load({quiet: true}); }, 3000);

    const rooms = queue('Réservations de lieux', bookings.items, 'CalendarCheck');
    for (const item of bookings.items) {
      const row = card(rooms, item.name, {icon: 'CalendarCheck'});
      facts(row, [['Clock', span(item.starts, item.ends)], ['User', item.requester]]);
      if (item.note) line(row, item.note, 'quote');
      button(row, 'Confirmer la réservation', () => act(row, '/bookings/' + item.id, {action: 'accept'}, 'ok', 'Réservation confirmée',
        item.name + ' : réservation confirmée. La personne est prévenue.'), 'primary', 'Check');
      refusal(row, 'Refuser la demande', [['Déjà occupé', 'Le lieu est déjà occupé sur ce créneau.'], ['Indisponible', 'Le lieu est indisponible ce jour-là.'], ['Objet à préciser', 'Merci de préciser l’objet de la réservation.']],
        reason => act(row, '/bookings/' + item.id, {action: 'reject', reason}, 'no', 'Demande refusée', 'Demande refusée. La personne reçoit votre motif.'));
    }
    const lending = queue('Prêt et don de matériel', loans.items, 'Package', 'Une demande acceptée reste ici jusqu’à la remise, puis jusqu’au retour du matériel prêté.');
    for (const item of loans.items) {
      const row = card(lending, item.name, {icon: 'Package'});
      const state = {demande: ['À examiner', 'wait'], accepte: ['À remettre', 'go'], remis: ['En prêt', 'ok']}[item.status] || [item.status, ''];
      row.querySelector('h3').append(pill(item.type === 'don' ? 'Don' : 'Prêt'), pill(state[0], state[1]));
      facts(row, [['CalendarBlank', item.first_day && (item.first_day === item.last_day ? calendar(item.first_day) : calendar(item.first_day) + ' → ' + calendar(item.last_day))],
        ['User', item.requester]]);
      if (item.message) line(row, item.message, 'quote');
      const path = '/equipment-requests/' + item.id;
      if (item.status === 'demande') {
        button(row, 'Accepter la demande', () => act(row, path, {action: 'accept'}, 'ok', 'Demande acceptée',
          item.name + ' : demande acceptée. Elle reste ici jusqu’à la remise.'), 'primary', 'Check');
        refusal(row, 'Refuser la demande', [['Indisponible', 'Le matériel est indisponible sur cette période.'], ['Besoin à préciser', 'Merci de préciser votre besoin.']],
          reason => act(row, path, {action: 'reject', reason}, 'no', 'Demande refusée', 'Demande refusée. La personne reçoit votre motif.'));
      } else if (item.status === 'accepte') button(row, 'Confirmer la remise', () => write(path, {action: 'handover'}, item.name + ' : remise enregistrée.'), 'primary', 'Check');
      else if (item.status === 'remis') button(row, 'Enregistrer le retour', () => act(row, path, {action: 'return'}, 'ok', 'Matériel rendu',
        item.name + ' : retour enregistré.'), 'primary', 'Check');
    }
    const passing = queue('Trajets proposés par des personnels de passage', trips.items, 'Car',
      'Les personnes en déplacement sur la base publient leurs trajets après votre accord.');
    for (const post of trips.items) {
      const d = post.payload, row = card(passing, d.from + ' → ' + d.to, {icon: 'Car'});
      row.querySelector('h3').append(pill(d.tripType === 'offre' ? 'Propose des places' : 'Cherche une place'));
      facts(row, [['Clock', new Date(d.departure).toLocaleString('fr-FR', {timeZone: post.timezone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'})],
        ['UsersThree', d.seats && d.seats + ' place' + (d.seats > 1 ? 's' : '')], ['House', d.meeting]]);
      if (d.description) line(row, d.description, 'quote');
      button(row, 'Publier le trajet', () => act(row, '/visitor-posts/' + post.id, {action: 'accept'}, 'ok', 'Trajet publié', 'Trajet publié sur la base.'), 'primary', 'Check');
      refusal(row, 'Refuser la publication', [['Rendez-vous à préciser', 'Merci de préciser le lieu de rendez-vous.'], ['Déjà proposé', 'Ce trajet est déjà proposé.']],
        reason => act(row, '/visitor-posts/' + post.id, {action: 'reject', reason}, 'no', 'Publication refusée', 'Publication refusée. La personne reçoit votre motif.'));
    }
    const sales = queue('Petites annonces proposées', ads.items, 'ShoppingCart');
    for (const post of ads.items) {
      const d = post.payload, row = card(sales, d.title, {icon: 'ShoppingCart'});
      facts(row, [['Info', d.category], ['ShoppingCart', d.price], ['House', d.location]]);
      if (d.description) line(row, d.description, 'quote');
      button(row, 'Publier l’annonce', () => act(row, '/visitor-posts/' + post.id, {action: 'accept'}, 'ok', 'Annonce publiée', 'Annonce publiée sur la base.'), 'primary', 'Check');
      refusal(row, 'Refuser la publication', [['Objet à préciser', 'Merci de préciser l’objet de l’annonce.']],
        reason => act(row, '/visitor-posts/' + post.id, {action: 'reject', reason}, 'no', 'Publication refusée', 'Publication refusée.'));
    }
    const drafts = view.settings.menus_enabled ? view.drafts : [];
    const meals = queue('Menus du mess à vérifier', drafts, 'ForkKnife', 'Les menus reçus du mess sont publiés dans l’application après votre vérification.');
    for (const d of drafts) {
      const row = card(meals, calendar(d.date), {icon: 'ForkKnife', below: true});
      if (d.previous) row.querySelector('h3').append(pill('Remplace le menu publié', 'wait'));
      facts(row, [['Envelope', 'Reçu de ' + d.sender]]);
      const meal = input(row, 'Menu', d.meal, true);
      button(row, 'Publier le menu', () => {
        if (meal.value !== d.meal) throw new Error('Enregistrez la correction avant de publier le menu.');
        return act(row, '/menus/' + d.id, {action: 'publish', version: d.version, previousId: d.previous}, 'ok', 'Menu publié', 'Menu du ' + calendar(d.date) + ' publié.');
      }, 'primary', 'Check');
      button(row, 'Enregistrer la correction', () => write('/menus/' + d.id, {action: 'save', meal: meal.value, version: d.version}, 'Correction enregistrée.'), '', 'PencilSimple');
      button(row, 'Refuser', () => act(row, '/menus/' + d.id, {action: 'reject', version: d.version}, 'no', 'Menu refusé', 'Menu refusé.'));
    }
    const toReview = view.settings.notices_enabled ? view.notices.filter(n => n.prepared) : [];
    const reviews = queue('Annonces en attente de publication', toReview, 'Megaphone', 'Des annonces préparées qui n’ont pas encore été publiées.');
    for (const n of toReview) {
      const row = card(reviews, n.title, {icon: 'Megaphone', below: true});
      line(row, n.body, 'quote');
      facts(row, [['House', n.show_notice && 'Accueil de la base'], ['CalendarPlus', n.event_date && 'Agenda du ' + calendar(n.event_date)],
        ['Bell', n.send_push && 'Notification aux personnes affectées']]);
      button(row, 'Publier l’annonce', () => act(row, '/notices/' + n.id, {action: 'publish', version: n.version}, 'ok', 'Annonce publiée',
        '« ' + n.title + ' » est publiée.'), 'primary', 'Check');
      button(row, 'Refuser', () => act(row, '/notices/' + n.id, {action: 'reject', version: n.version}, 'no', 'Annonce refusée', 'Annonce refusée.'));
    }
    const signals = queue('Contenus signalés', reports.items, 'Flag', 'Un trajet ou une annonce signalé reste visible tant que vous ne l’avez pas retiré.');
    for (const item of reports.items) {
      const row = card(signals, item.title, {icon: 'Flag'});
      if (item.description) line(row, item.description, 'quote');
      facts(row, [['Flag', 'Motif : ' + item.reason]]);
      const resolve = (action, tone, label, message) => act(row, '/moderation/' + item.id, {action, kind: item.kind, revision: item.revision}, tone, label, message);
      button(row, 'Retirer la fiche', () => window.confirm('Retirer « ' + item.title + ' » de l’application ?') &&
        resolve('remove', 'ok', 'Fiche retirée', '« ' + item.title + ' » est retirée de l’application.'), 'danger', 'Trash');
      button(row, 'Conserver', () => resolve('keep', 'ok', 'Fiche conservée', 'Signalement classé, la fiche reste visible.'));
    }
    const messages = queue('Messages signalés aux référents', flagged.items, 'ChatCircleText',
      'Seul le message signalé par son destinataire vous est transmis, jamais le reste de la conversation.');
    for (const item of flagged.items) {
      const row = card(messages, item.function, {icon: 'ChatCircleText'});
      line(row, item.body, 'quote');
      facts(row, [['User', 'Écrit par ' + item.author], ['Flag', 'Motif : ' + item.reason]]);
      button(row, 'Marquer comme traité', () => act(row, '/message-reports/' + item.id, {action: 'close'}, 'ok', 'Signalement traité', 'Signalement traité.'), 'primary', 'Check');
    }
    const arrivals = queue('Demandes d’affectation', requests, 'UserPlus', 'Une personne affectée accède à toute la base dans l’application.');
    for (const r of requests) {
      const row = card(arrivals, r.email || r.subject, {avatar: r.email || r.subject});
      button(row, 'Accepter l’affectation', () => act(row, '/requests', {action: 'accept', subject: r.subject}, 'ok', 'Affectation acceptée',
        (r.email || 'La personne') + ' est affecté(e) à la base.'), 'primary', 'Check');
      button(row, 'Refuser', () => act(row, '/requests', {action: 'refuse', subject: r.subject}, 'no', 'Demande refusée', 'Demande d’affectation refusée.'));
    }
    const writers = queue('Demandes du rôle de rédacteur', editorialRequests, 'PencilSimple', 'Un rédacteur publie et relit les informations de la base dans cet espace.');
    for (const person of editorialRequests) {
      const row = card(writers, person.email, {avatar: person.email});
      button(row, 'Donner le rôle de rédacteur', () => act(row, '/editor-requests', {action: 'accept', subject: person.subject}, 'ok', 'Rôle donné',
        person.email + ' peut publier et relire les informations.'), 'primary', 'Check');
      button(row, 'Refuser', () => act(row, '/editor-requests', {action: 'refuse', subject: person.subject}, 'no', 'Demande refusée', 'Demande refusée.'));
    }
    const proposals = queue('Fiches proposées pour la base', view.contentProposals, 'FileText',
      'L’administration centrale propose d’afficher ces fiches dans l’application de la base.');
    for (const proposal of view.contentProposals) {
      const row = card(proposals, proposal.title, {icon: 'FileText'});
      row.querySelector('h3').append(pill(proposal.service));
      if (proposal.summary) line(row, proposal.summary, 'meta');
      row.append(Object.assign(element('small', 'Document Strapi ' + proposal.document_id), {className: 'ref'}));
      if (proposal.reviewable) {
        button(row, 'Afficher sur la base', () => act(row, '/content-proposals/' + proposal.id, {action: 'accept'}, 'ok', 'Fiche affichée',
          '« ' + proposal.title + ' » apparaît dans l’application.'), 'primary', 'Check');
        button(row, 'Refuser', () => act(row, '/content-proposals/' + proposal.id, {action: 'reject'}, 'no', 'Fiche refusée', 'Fiche refusée.'));
      } else line(row, 'En attente de la décision d’un autre responsable de la base.', 'meta');
    }
    if (!pending) celebrate(stage);

    // Informer la base: the assistant first (paste or drop, n8n proposes), then writing by hand.
    const modes = [view.settings.menus_enabled && ['menu', 'Menu du mess', 'ForkKnife'], view.settings.notices_enabled && ['notice', 'Flash info', 'Megaphone']].filter(Boolean);
    if (modes.length) {
      const helper = section('Préparer avec l’assistant', 'Informer la base',
        'Collez un menu ou déposez sa photo, écrivez ou collez un flash info : l’assistant vous fait une proposition, que vous validez ou réorientez.', stage, 'Sparkle');
      const form = card(list(helper), 'Que voulez-vous préparer ?', {form: true});
      const choice = element('div');
      choice.className = 'reasons';
      form.append(choice);
      let mode = modes[0][0];
      const text = input(form, 'Texte', '', true);
      const fileWrap = element('label', 'Photo ou PDF du menu (facultatif)');
      const file = element('input');
      file.type = 'file';
      file.accept = 'image/png,image/jpeg,image/webp,application/pdf';
      fileWrap.append(file);
      form.append(fileWrap);
      const paint = () => {
        for (const b of choice.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
        text.placeholder = mode === 'menu' ? 'Collez ici le menu reçu du mess, ou déposez sa photo ci-dessous' : 'Écrivez ou collez le flash info, même en vrac : l’assistant le met en forme';
        fileWrap.hidden = mode !== 'menu';
      };
      for (const [code, label, iconName] of modes) {
        const b = element('button');
        b.type = 'button';
        b.dataset.mode = code;
        b.append(icon(iconName), document.createTextNode(label));
        b.onclick = () => { mode = code; paint(); };
        choice.append(b);
      }
      paint();
      button(form, 'Analyser avec l’assistant', async () => {
        let attachment = null;
        if (mode === 'menu' && file.files[0]) {
          const f = file.files[0];
          if (f.size > 8 * 1024 * 1024) throw new Error('Le fichier dépasse 8 Mo.');
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Lecture du fichier impossible.'));
            reader.readAsDataURL(f);
          });
          attachment = {type: f.type, name: f.name, data};
        }
        await api(base + '/assist/' + mode, {text: text.value, file: attachment});
        toast('Analyse lancée. La proposition arrive dans « À traiter ».');
        selectedGroup = 'À traiter';
        await load({quiet: true});
      }, 'primary', 'Sparkle');
    }

    // Informer la base: write a notice, follow the ones in preparation, see the published menus.
    if (view.settings.notices_enabled) {
      const compose = section('Publier une annonce', 'Informer la base', 'L’annonce apparaît dans l’application dès que vous la publiez.', stage, 'Megaphone');
      const form = card(list(compose), 'Nouvelle annonce', {form: true});
      const title = input(form, 'Titre', ''), body = input(form, 'Texte de l’annonce', '', true);
      const show = toggle(form, 'Afficher sur l’accueil de la base', true);
      const push = toggle(form, 'Envoyer une notification aux personnes affectées', false);
      show.onchange = () => { push.disabled = !show.checked; if (!show.checked) push.checked = false; };
      const date = input(form, 'Ajouter à l’agenda le (facultatif)', '');
      date.type = 'date';
      const lasting = selectField(form, 'Durée d’affichage', [
        {code: 'eod', name: 'Jusqu’à ce soir, 23 h 59'}, {code: 'tomorrow', name: 'Jusqu’à demain soir, 23 h 59'}, {code: 'week', name: 'Pendant 7 jours'}
      ], 'Sans date de fin : jusqu’à ce que vous la masquiez');
      button(form, 'Publier l’annonce', () => {
        if (!title.value.trim() || !body.value.trim()) throw new Error('Renseignez le titre et le texte de l’annonce.');
        const end = new Date();
        if (lasting.value === 'tomorrow') end.setDate(end.getDate() + 1);
        if (lasting.value === 'week') end.setDate(end.getDate() + 7);
        end.setHours(23, 59, 0, 0);
        return write('/notices', {title: title.value, body: body.value, showNotice: show.checked, sendPush: push.checked, eventDate: date.value || null,
          expiresAt: lasting.value && show.checked ? end.toISOString() : null},
          'Annonce publiée dans l’application.');
      }, 'primary', 'Megaphone');
      const drafting = view.notices.filter(n => !n.prepared);
      if (drafting.length) {
        const box = list(section('Annonces en préparation', 'Informer la base',
          'Les annonces reçues par courriel : mettez-les en forme, puis publiez-les.', stage));
        for (const n of drafting) {
          const row = card(box, n.title, {form: true});
          row.querySelector('h3').append(pill('Reçue par courriel', 'go'));
          if (n.mail_sender) line(row, 'Envoyée par ' + n.mail_sender, 'meta');
          const t = input(row, 'Titre', n.title), b = input(row, 'Texte', n.body, true);
          const s = toggle(row, 'Afficher sur l’accueil de la base', n.show_notice ?? true);
          const p = toggle(row, 'Envoyer une notification aux personnes affectées', n.send_push ?? false);
          const e = input(row, 'Ajouter à l’agenda le (facultatif)', n.event_date || '');
          e.type = 'date';
          button(row, 'Publier l’annonce', () => write('/notices/' + n.id,
            {action: 'publish', version: n.version, title: t.value, body: b.value, showNotice: s.checked, sendPush: p.checked, eventDate: e.value || null},
            'Annonce publiée dans l’application.'), 'primary', 'Check');
          button(row, 'Écarter ce courriel', () => write('/notices/' + n.id, {action: 'reject', version: n.version}, 'Courriel écarté.'), '', 'Trash');
        }
      }
    }
    if (view.settings.menus_enabled) {
      const menus = section('Menus publiés', 'Informer la base', '', stage, 'ForkKnife');
      if (feed.menus.length) {
        const box = list(menus);
        for (const m of feed.menus) line(card(box, calendar(m.date)), m.meal, 'meta');
      } else line(menus, 'Aucun menu publié pour les prochains jours.', 'empty');
    }
    if (!view.settings.notices_enabled && !view.settings.menus_enabled)
      line(section('Aucun service d’information ouvert', 'Informer la base', isManager
        ? 'Ouvrez les annonces ou les menus du mess dans les réglages de la base.'
        : 'Le responsable de la base n’a ouvert ni les annonces ni les menus du mess.', stage), '', 'empty');

    if (isManager) {
      // Équipe: who is assigned, and their role in this space.
      const team = section('Personnes affectées', 'Équipe', 'Responsable : toutes les rubriques. Rédacteur : publier et relire les informations. ' +
        'Les autres personnes affectées utilisent seulement l’application.', stage, 'UsersThree');
      if (members.length) {
        const box = list(team);
        for (const m of members) {
          const row = card(box, m.email || m.subject, {avatar: m.email || m.subject});
          row.querySelector('h3').append(pill(roles[m.role], m.role === 'manager' ? 'go' : m.role === 'editor' ? 'ok' : ''));
          if (m.role === 'manager') continue;
          const next = m.role === 'member' ? 'editor' : 'member';
          if (!m.subject.startsWith('strapi:')) button(row, next === 'editor' ? 'Donner le rôle de rédacteur' : 'Retirer le rôle de rédacteur',
            () => write('/members', {subject: m.subject, role: next}, next === 'editor' ? 'Rôle de rédacteur donné.' : 'Rôle de rédacteur retiré.'), '', 'PencilSimple');
          button(row, 'Retirer l’affectation', () => {
            if (window.confirm('Retirer l’affectation de ' + (m.email || m.subject) + ' et ses droits sur la base ?'))
              return write('/members', {subject: m.subject, role: 'revoke'}, 'Affectation retirée.');
          }, 'danger', 'UserMinus');
        }
      } else line(team, 'Personne n’est encore affecté à la base.', 'empty');

      // Référents: functions, holders, and adding functions.
      const roster = section('Fonctions de référent', 'Référents',
        'Dans l’onglet Messages, les personnes choisissent une fonction puis, s’il y en a plusieurs, la personne à contacter. Seule la personne choisie lit la conversation.', stage, 'ChatCircleDots');
      const accounts = members.map(m => ({code: m.subject, name: m.email || m.subject}));
      const box = list(roster);
      for (const duty of contacts.functions) {
        const row = card(box, duty.label, {icon: 'ChatCircleDots'});
        if (!duty.people.length) line(row, 'Personne n’est désigné : la fonction n’apparaît pas dans l’application.', 'meta');
        else {
          const people = element('div');
          people.className = 'people';
          for (const person of duty.people) {
            const chip = element('span');
            chip.className = 'person';
            const a = element('span', initials(person.name));
            a.className = 'avatar';
            chip.append(a, document.createTextNode(person.name));
            const remove = button(chip, '', () => {
              if (window.confirm('Retirer ' + person.name + ' de la fonction « ' + duty.label + ' » ? Ses conversations restent lisibles par leurs participants.'))
                return write('/referents', {action: 'remove', id: person.id}, person.name + ' n’est plus ' + duty.label + '.');
            }, 'remove', 'X');
            remove.setAttribute('aria-label', 'Retirer ' + person.name);
            people.append(chip);
          }
          row.append(people);
        }
        const designate = element('details');
        designate.append(element('summary', duty.people.length ? 'Désigner une autre personne' : 'Désigner une personne'));
        const body = element('div');
        body.className = 'sheet-body';
        designate.append(body);
        row.append(designate);
        const fields = element('div');
        fields.className = 'fields';
        body.append(fields);
        const account = selectField(fields, 'Compte de la personne', accounts, 'Choisir une personne affectée');
        const name = input(fields, 'Prénom et nom affichés', '');
        button(body, 'Désigner', () => {
          if (!account.value || !name.value.trim()) throw new Error('Choisissez la personne et renseignez le nom affiché.');
          return write('/referents', {action: 'appoint', functionId: duty.id, subject: account.value, name: name.value.trim()}, name.value.trim() + ' est désigné(e) ' + duty.label + '.');
        }, 'primary', 'Check');
        if (!duty.people.length) button(body, 'Supprimer la fonction', () => {
          if (window.confirm('Supprimer la fonction « ' + duty.label + ' » de cette base ?')) return write('/referents', {action: 'remove-function', id: duty.id}, 'Fonction supprimée.');
        }, 'danger', 'Trash');
      }
      const extra = card(box, 'Ajouter une fonction', {form: true});
      const label = input(extra, 'Intitulé de la fonction', '');
      button(extra, 'Ajouter la fonction', () => {
        if (!label.value.trim()) throw new Error('Renseignez l’intitulé de la fonction.');
        return write('/referents', {action: 'add-function', label: label.value.trim()}, 'Fonction « ' + label.value.trim() + ' » ajoutée.');
      }, '', 'Plus');

      // Réglages: each switch saves at once.
      const settings = card(list(section('Services de la base', 'Réglages', 'Chaque réglage est enregistré dès que vous le changez.', stage, 'GearSix')), 'Services ouverts', {form: true});
      const save = data => api(base + '/settings', {timezone: view.settings.timezone, menusEnabled: view.settings.menus_enabled, noticesEnabled: view.settings.notices_enabled, ...data});
      for (const [key, field, text] of [['menusEnabled', 'menus_enabled', 'Menus du mess'], ['noticesEnabled', 'notices_enabled', 'Annonces de la base']]) {
        const control = toggle(settings, text, view.settings[field]);
        control.onchange = async () => {
          control.disabled = true;
          try {
            await save({[key]: control.checked});
            view.settings[field] = control.checked;
            toast(text + (control.checked ? ' ouverts sur la base.' : ' fermés sur la base.'));
            await load({quiet: true});
          } catch (e) { control.checked = !control.checked; statusLine.textContent = e.message; } finally { control.disabled = false; }
        };
      }
      const bookingCard = card(list(section('Réservations des lieux', 'Réglages', 'S’applique à toutes les réservations de lieux sur la base.', stage, 'CalendarCheck')), 'Limite de réservations par personne', {form: true});
      const cap = selectField(bookingCard, 'Nombre maximum de réservations à venir en même temps, par personne', [...Array.from({length: 10}, (_, i) => ({code: String(i + 1), name: String(i + 1)})), {code: '0', name: 'Sans limite'}], 'Choisir');
      cap.value = String(view.settings.booking_limit ?? 2);
      const exempt = toggle(bookingCard, 'Les gestionnaires des lieux n’ont pas de limite', view.settings.booking_limit_managers_exempt ?? true);
      const saveBooking = async () => {
        await api(base + '/booking-settings', {limit: Number(cap.value), managersExempt: exempt.checked});
        view.settings.booking_limit = Number(cap.value); view.settings.booking_limit_managers_exempt = exempt.checked;
        toast(cap.value === '0' ? 'Aucune limite de réservations sur la base.' : 'Chacun peut avoir jusqu’à ' + (cap.value === '1' ? 'une réservation' : cap.value + ' réservations') + ' à venir en même temps.');
      };
      cap.onchange = () => saveBooking().catch(e => { statusLine.textContent = e.message; });
      exempt.onchange = () => saveBooking().catch(e => { exempt.checked = !exempt.checked; statusLine.textContent = e.message; });
      line(bookingCard, 'Le responsable de la base n’est jamais limité.', 'meta');
      const zone = input(settings, 'Fuseau horaire', view.settings.timezone);
      button(settings, 'Enregistrer le fuseau horaire', () => write('/settings', {
        timezone: zone.value, menusEnabled: view.settings.menus_enabled, noticesEnabled: view.settings.notices_enabled
      }, 'Fuseau horaire enregistré.'), '', 'Clock');
    }

    // Catalogue: what the app shows for each section of the base.
    const visible = section('Fiches visibles dans l’application', 'Catalogue', '', stage, 'SquaresFour');
    const catalogKind = selectField(visible, 'Rubrique', view.services, 'Choisir une rubrique');
    const listing = element('div');
    visible.append(listing);
    let revision = 0;
    async function browse(before = null) {
      const current = ++revision;
      if (!before) listing.replaceChildren();
      if (!catalogKind.value) return;
      try {
        const page = await api(base + '/catalog/' + encodeURIComponent(catalogKind.value) + (before ? '?before=' + before : ''));
        if (gen !== generation || current !== revision) return;
        listing.querySelector('.next-page')?.remove();
        if (!page.items.length && !before) { line(listing, 'Aucune fiche visible dans cette rubrique.', 'empty'); return; }
        const box = listing.querySelector('.stack') || list(listing);
        for (const item of page.items) { const row = card(box, item.title); if (item.description) line(row, item.description, 'meta'); }
        if (page.next) {
          const next = element('div');
          next.className = 'next-page';
          box.append(next);
          button(next, 'Voir la suite', () => browse(page.next), 'link');
        }
      } catch (e) {
        if (gen === generation && current === revision) statusLine.textContent = e.message;
      }
    }
    catalogKind.onchange = () => browse();

    // Journal
    const labels = {
      'propose-content': ['Fiche proposée', 'FileText'], 'accept-content': ['Fiche affichée sur la base', 'FileText'], 'reject-content': ['Fiche refusée', 'FileText'],
      received: ['Menu reçu', 'ForkKnife'], save: ['Menu corrigé', 'ForkKnife'], publish: ['Menu publié', 'ForkKnife'], reject: ['Menu refusé', 'ForkKnife'],
      'request-access': ['Affectation demandée', 'UserPlus'], 'accept-access': ['Affectation acceptée', 'UserPlus'], 'refuse-access': ['Affectation refusée', 'UserPlus'],
      'submit-notice': ['Annonce proposée', 'Megaphone'], 'publish-notice': ['Annonce publiée', 'Megaphone'], 'reject-notice': ['Annonce refusée', 'Megaphone'], 'save-notice': ['Annonce corrigée', 'Megaphone'],
      'accept-editor': ['Rôle de rédacteur donné', 'PencilSimple'], 'refuse-editor': ['Rôle de rédacteur refusé', 'PencilSimple'],
      'accept-booking': ['Réservation confirmée', 'CalendarCheck'], 'reject-booking': ['Réservation refusée', 'CalendarCheck'], 'request-booking': ['Réservation demandée', 'CalendarCheck'],
      'cancel-booking': ['Réservation annulée', 'CalendarCheck'],
      'accept-equipment': ['Prêt ou don accepté', 'Package'], 'reject-equipment': ['Prêt ou don refusé', 'Package'], 'handover-equipment': ['Matériel remis', 'Package'],
      'return-equipment': ['Matériel rendu', 'Package'], 'request-equipment': ['Matériel demandé', 'Package'],
      'declare-visit': ['Déplacement déclaré', 'House'], 'submit-community': ['Publication proposée', 'Car'], 'report-content': ['Contenu signalé', 'Flag']
    };
    const journal = section('Opérations récentes', 'Journal', '', stage, 'ClockCounterClockwise');
    if (view.history.length) {
      const box = element('div');
      box.className = 'journal';
      const when = new Intl.DateTimeFormat('fr-FR', {timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
      for (const event of view.history) {
        const [text, name] = labels[event.action] || [event.action, 'Info'];
        const entry = element('div');
        entry.className = 'entry';
        const middle = element('div');
        middle.append(Object.assign(element('div', text + (event.detail?.title ? ' : ' + event.detail.title : '')), {className: 'what'}),
          Object.assign(element('div', event.actor), {className: 'who'}));
        entry.append(icon(name), middle, Object.assign(element('span', when.format(new Date(event.at))), {className: 'when'}));
        box.append(entry);
      }
      journal.append(box);
    } else line(journal, 'Aucune opération enregistrée.', 'empty');

    const scroll = window.scrollY;
    desk.replaceChildren(...stage.children);
    stage = desk;
    statusLine.textContent = '';
    await buildMenu({'À traiter': pending});
    if (options.quiet) window.scrollTo?.(0, scroll);
  } catch (e) {
    stage = desk;
    if (gen === generation) { desk.replaceChildren(); statusLine.textContent = e.message; }
  }
}

// The rail on large screens, a tab bar on phones: same sections, same counters.
function buildMenu(counts = {}) {
  const groups = ['À traiter', 'Informer la base', 'Équipe', 'Référents', 'Catalogue', 'Réglages', 'Journal']
    .filter(group => desk.querySelector(':scope > section[data-group="' + group + '"]'));
  const extra = [central && 'Administration', requestAccess && 'Demander un rôle'].filter(Boolean);
  if (!groups.includes(selectedGroup) && !extra.includes(selectedGroup)) selectedGroup = groups[0] || extra[0];
  const entry = (group, short) => {
    const item = element('button');
    item.dataset.group = group;
    item.append(icon(groupIcons[group]), Object.assign(element('span', short ? shortNames[group] || group : group), {className: 'label'}));
    if (counts[group]) {
      const count = element('span', String(counts[group]));
      count.className = 'count';
      count.dataset.count = group;
      count.setAttribute('aria-label', counts[group] + ' en attente');
      item.append(count);
    }
    item.onclick = () => selectGroup(group);
    return item;
  };
  menu.replaceChildren(...groups.map(g => entry(g)));
  if (groups.length && extra.length) { const sep = element('div'); sep.className = 'separator'; menu.append(sep); }
  menu.append(...extra.map(g => entry(g)));
  // Phone tab bar: the first sections, then « Plus » for the rest and the account.
  const all = [...groups, ...extra];
  const direct = all.length > 4 ? all.slice(0, 3) : all;
  tabbar.replaceChildren(...direct.map(g => entry(g, true)));
  if (all.length > direct.length) {
    const more = element('button');
    more.dataset.more = 'true';
    more.append(icon('DotsThreeOutline', 'f'), Object.assign(element('span', 'Plus'), {className: 'label'}));
    more.onclick = () => openSheet(all.slice(direct.length));
    tabbar.append(more);
  }
  tabbar.hidden = !all.length;
  return selectGroup(selectedGroup);
}
function openSheet(groups) {
  const panel = element('div');
  panel.className = 'panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Autres rubriques');
  const grab = element('div');
  grab.className = 'grabber';
  panel.append(grab);
  for (const group of groups) {
    const b = element('button');
    b.append(icon(groupIcons[group]), document.createTextNode(group));
    b.onclick = () => { sheet.hidden = true; selectGroup(group); };
    panel.append(b);
  }
  const out = element('button');
  out.append(icon('SignOut'), document.createTextNode('Se déconnecter'));
  out.onclick = () => document.querySelector('#logout').click();
  panel.append(out);
  sheet.replaceChildren(panel);
  sheet.hidden = false;
  sheet.onclick = event => { if (event.target === sheet) sheet.hidden = true; };
  panel.querySelector('button')?.focus();
}

async function selectGroup(group) {
  selectedGroup = group;
  for (const item of document.querySelectorAll('#menu button, #tabbar button')) {
    const active = item.dataset.group === group || (item.dataset.more && ![...tabbar.querySelectorAll('[data-group]')].some(b => b.dataset.group === group));
    item.setAttribute('aria-pressed', String(!!active));
    const svg = item.querySelector('svg');
    if (svg && item.dataset.group) svg.replaceWith(icon(groupIcons[item.dataset.group], active ? 'f' : 'r'));
  }
  const outside = group === 'Administration' || group === 'Demander un rôle';
  for (const item of desk.querySelectorAll(':scope > section')) item.hidden = outside || item.dataset.group !== group;
  for (const item of directory.querySelectorAll(':scope > section')) item.hidden = item.dataset.group !== group;
  const heading = document.querySelector('#page-title');
  heading.replaceChildren(element('h1', group), element('p', pages[group] || ''));
  if (document.activeElement?.closest?.('#menu, #tabbar, #sheet')) window.scrollTo?.({top: 0, behavior: calm ? 'auto' : 'smooth'});
}

// Central administration: open bases, appoint managers, attach Strapi records, and messages escalated to it.
function contentIntake(parent, sites, services) {
  const openSites = sites.filter(site => site.active);
  if (!openSites.length) return;
  const box = card(list(section('Proposer une fiche à une base', 'Administration',
    'Le responsable de la base choisie vérifie la fiche avant qu’elle apparaisse dans l’application.', parent, 'FileText')), 'Rechercher une fiche Strapi', {form: true});
  const fields = element('div');
  fields.className = 'fields';
  box.append(fields);
  const target = selectField(fields, 'Base destinataire', openSites, 'Choisir une base');
  const kind = selectField(fields, 'Rubrique', services, 'Choisir une rubrique');
  const search = input(box, 'Titre ou identifiant du document', '');
  const feedback = element('p');
  feedback.className = 'meta';
  feedback.setAttribute('role', 'status');
  const results = element('div');
  let revision = 0;
  function clear() { revision++; feedback.textContent = ''; results.replaceChildren(); }
  target.onchange = kind.onchange = search.oninput = clear;
  async function lookup(before = null) {
    if (!target.value || !kind.value) { feedback.textContent = 'Choisissez une base et une rubrique.'; return; }
    if (!before) clear();
    const version = revision;
    const endpoint = '/sites/' + encodeURIComponent(target.value) + '/content-candidates/' + encodeURIComponent(kind.value);
    const destination = target.selectedOptions[0].textContent;
    const query = new URLSearchParams({search: search.value});
    if (before) query.set('before', before);
    const page = await api(endpoint + '?' + query);
    if (version !== revision || !box.isConnected) return;
    results.querySelector('.next-page')?.remove();
    const rows = results.querySelector('.stack') || list(results);
    for (const item of page.items) {
      const row = card(rows, item.title, {icon: 'FileText'});
      if (item.summary) line(row, item.summary, 'meta');
      row.append(Object.assign(element('small', 'Document Strapi ' + item.document_id), {className: 'ref'}));
      button(row, 'Proposer à ' + destination, async () => {
        await api(endpoint, {documentId: item.document_id, revision: item.revision});
        if (version !== revision || !box.isConnected) return;
        await settle(row, 'ok', 'Proposée', 'Fiche proposée à ' + destination + '.');
        handled--;
        if (selector.value === target.value) await load({quiet: true});
      }, 'primary', 'ArrowRight');
    }
    feedback.textContent = rows.childElementCount ? '' : 'Aucune fiche disponible pour cette recherche.';
    if (page.next) {
      const next = element('div');
      next.className = 'next-page';
      rows.append(next);
      button(next, 'Voir la suite', () => lookup(page.next), 'link');
    }
  }
  button(box, 'Rechercher', () => lookup(), 'primary', 'MagnifyingGlass');
  search.onkeydown = event => { if (event.key === 'Enter') lookup(); };
  box.append(feedback, results);
}

async function loadDirectory() {
  const {sites, candidates, managers, services, messageReports = []} = await api('/directory');
  directory.replaceChildren();
  async function change(data, message) {
    await api('/directory', data);
    toast(message);
    await loadDirectory();
    if (selector.value) await load({quiet: true});
    else await buildMenu();
  }
  if (messageReports.length) {
    const escalated = section('Messages signalés à l’administration', 'Administration',
      'Un responsable de la base participe à ces conversations : le signalement vous revient. Seul le message signalé est transmis.', directory, 'ChatCircleText');
    const box = list(escalated);
    for (const report of messageReports) {
      const site = sites.find(s => s.code === report.site);
      const row = card(box, report.function, {icon: 'ChatCircleText'});
      row.querySelector('h3').append(pill(site?.name || report.site));
      line(row, report.body, 'quote');
      facts(row, [['User', 'Écrit par ' + report.author], ['Flag', 'Motif : ' + report.reason]]);
      button(row, 'Marquer comme traité', async () => {
        await api('/sites/' + encodeURIComponent(report.site) + '/message-reports/' + report.id, {action: 'close'});
        await settle(row, 'ok', 'Signalement traité', 'Signalement traité.');
      }, 'primary', 'Check');
    }
  }
  const bases = list(section('Bases', 'Administration', '', directory, 'Buildings'));
  for (const site of sites) {
    const row = card(bases, site.name, {icon: 'Buildings'});
    row.querySelector('h3').append(pill(site.active ? 'Ouverte' : 'En préparation', site.active ? 'ok' : 'wait'));
    const heads = managers.filter(p => p.site === site.code);
    facts(row, [['Info', 'Code ' + site.code], ['User', heads.length ? heads.map(p => p.email || p.subject).join(', ') : 'Aucun responsable nommé']]);
    button(row, site.active ? 'Suspendre' : 'Ouvrir la base', () => {
      if (site.active && !window.confirm('Suspendre ' + site.name + ' ? Elle disparaît de l’application.')) return;
      return change({action: site.active ? 'suspend' : 'open', code: site.code}, site.name + (site.active ? ' est suspendue.' : ' est ouverte.'));
    }, site.active ? 'danger' : 'primary');
    for (const person of heads) button(row, 'Retirer ' + (person.email || person.subject), () => {
      if (window.confirm('Retirer les droits de responsable de cette personne sur ' + site.name + ' ?'))
        return change({action: 'remove-manager', code: site.code, subject: person.subject}, 'Responsable retiré.');
    }, '', 'UserMinus');
    for (const person of candidates.filter(p => p.site === site.code)) {
      const who = person.email || person.subject;
      line(row, who + ' demande à devenir responsable.', 'quote');
      button(row, 'Nommer ' + who, () => {
        if (window.confirm('Nommer ' + who + ' responsable de ' + site.name + ' ?')) return change({action: 'appoint', code: site.code, subject: person.subject}, who + ' est responsable de ' + site.name + '.');
      }, 'primary', 'Check');
      button(row, 'Refuser ' + who, () => change({action: 'decline-manager', code: site.code, subject: person.subject}, 'Candidature refusée.'));
    }
  }
  const form = card(bases, 'Préparer une nouvelle base', {form: true});
  const fields = element('div');
  fields.className = 'fields';
  form.append(fields);
  const code = input(fields, 'Code de la base', ''), name = input(fields, 'Nom affiché', '');
  button(form, 'Créer la base en préparation', () => change({action: 'create', code: code.value, name: name.value}, (name.value || 'La base') + ' est créée en préparation.'), 'primary', 'Plus');
  contentIntake(directory, sites, services);
}

// Asking for a role on a base: editor (publish and review information) or manager.
function roleRequest(sites, openSites, managementRequests) {
  const box = section('Votre demande', 'Demander un rôle', '', directory, 'IdentificationBadge');
  const request = card(list(box), 'Demander un rôle sur une base', {form: true});
  const pending = new Set(managementRequests.filter(item => item.status === 'pending').map(item => item.site));
  for (const site of openSites.filter(item => pending.has(item.code))) line(request, 'Demande en attente : ' + site.name, 'meta');
  const eligible = openSites.filter(site => !pending.has(site.code) && !sites.some(s => s.code === site.code && s.role === 'manager'));
  if (!eligible.length) return;
  const fields = element('div');
  fields.className = 'fields';
  request.append(fields);
  const field = selectField(fields, 'Base', eligible, 'Choisir une base');
  if (eligible.length === 1) field.value = eligible[0].code;
  const role = selectField(fields, 'Rôle souhaité', [
    {code: 'editor', name: 'Rédacteur : publier et relire les informations'},
    {code: 'manager', name: 'Responsable : gérer la base et son équipe'}
  ], 'Choisir un rôle');
  role.value = 'editor';
  button(request, 'Envoyer ma demande', async () => {
    const site = eligible.find(s => s.code === field.value);
    if (!site) throw new Error('Choisissez une base.');
    await api('/sites/' + site.code + '/management-access', {role: role.value});
    request.replaceChildren(element('h3', 'Demander un rôle sur une base'), Object.assign(element('p', 'Demande en attente : ' + site.name), {className: 'meta'}));
    toast('Demande envoyée au responsable de ' + site.name + '.');
  }, 'primary', 'ArrowRight');
}

async function init() {
  const {sites, central: isCentral, openSites, managementRequests} = await api('/me');
  central = isCentral;
  document.querySelector('#login').hidden = true;
  const logout = document.querySelector('#logout');
  logout.hidden = false;
  logout.prepend(icon('SignOut'));
  logout.onclick = async () => {
    try { await api('/logout', {}); location.reload(); } catch (e) { statusLine.textContent = e.message; }
  };
  if (central) await loadDirectory();
  for (const s of sites.filter(s => s.role !== 'member')) {
    const opt = element('option', s.name);
    opt.value = s.code;
    opt.dataset.role = s.role;
    selector.append(opt);
  }
  if (!central) { requestAccess = true; roleRequest(sites, openSites, managementRequests); }
  if (!selector.options.length) {
    if (!central) selectedGroup = 'Demander un rôle';
    await buildMenu();
    return;
  }
  document.querySelector('#site-label').hidden = selector.options.length < 2;
  selector.onchange = () => { selectedGroup = ''; return load(); };
  await load();
}

init().catch(e => {
  if (e.status !== 401) { statusLine.textContent = e.message; return; }
  const welcome = element('div');
  welcome.className = 'welcome';
  const medal = Object.assign(element('img'), {src: '/multisite/logo.png', alt: '', className: 'logo'});
  const go = element('a', 'Se connecter avec ProConnect');
  go.href = '/multisite/auth/start';
  go.className = 'login';
  welcome.append(medal, element('h1', 'Gérer votre base'),
    element('p', 'Validez les réservations et les demandes de matériel, publiez les annonces et les menus, et organisez l’équipe de votre base. ' +
      'Une seule connexion ProConnect renforcée suffit pour votre journée de travail.'), go);
  document.querySelector('#page-title').replaceChildren();
  desk.replaceChildren(welcome);
});
