import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, LayoutGroup, motion} from 'motion/react';
import {Phone} from './Phone.jsx';
import {Drawer, ContentDrawer, PostDrawer, BookingSettingsDrawer, expiryToDate} from './Drawer.jsx';
import {AdminDrawer} from './Admin.jsx';
import {Icon, Toasts, spring, softSpring, inputClass} from './ui.jsx';
import {api, requestKey, baseIdentity, expiryLabel, longDay} from './api.js';
import {toEditable, fromEditable, isEmpty} from './menuModel.js';

const emptyDrafts = {notices: {}, menus: {}, visibility: {}, content: {}, booking: null};
// Unpublished changes survive a reload or an expired session, for one person on one base, for a week at most.
const draftsTtl = 7 * 24 * 3600 * 1000;
const draftsKey = (account, site) => account && site ? 'mbc-cms-drafts:' + account + ':' + site : null;
function loadDrafts(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (saved && Date.now() - saved.at < draftsTtl && saved.drafts) return {...emptyDrafts, ...saved.drafts};
    localStorage.removeItem(key);
  } catch { /* unreadable: start empty */ }
  return null;
}
const contentKinds = ['infrastructures', 'contacts', 'events', 'bulletins', 'equipment'];
const defaultRules = {openDays: [1, 2, 3, 4, 5], openHours: [{start: '08:00', end: '18:00'}], minDurationMin: 30, maxDurationMin: 120, leadTimeMin: 120, cooldownMin: 0};

// Form fields of a Strapi record, as the forms and the API expect them.
function toFields(kind, row, today) {
  if (kind === 'infrastructures') return {name: row?.name || '', description: row?.description || '', type: row?.type || 'salle', capacity: row?.capacity ?? null,
    location: row?.location || '', freeAccess: !!row?.freeAccess, openToVisitors: !!row?.openToVisitors, iconKey: row?.iconKey || 'Buildings', isActive: row ? row.isActive !== false : true,
    bookingRules: row?.rules ? {openDays: row.rules.open_days, openHours: row.rules.open_hours, minDurationMin: row.rules.min_duration_min, maxDurationMin: row.rules.max_duration_min,
      leadTimeMin: row.rules.lead_time_min, cooldownMin: row.rules.cooldown_min} : defaultRules, managers: row?.managers || []};
  if (kind === 'contacts') return {title: row?.title || '', number: row?.number || '', order: row?.order ?? 0};
  if (kind === 'events') return {name: row?.name || '', date: row?.date || today, time: row?.time ? String(row.time).slice(0, 5) : '', location: row?.location || '', description: row?.description || '',
    isRecurring: !!row?.isRecurring, recurrencePattern: row?.recurrencePattern || 'weekly', recurrenceEndDate: row?.recurrenceEndDate || null, isActive: row ? row.isActive !== false : true};
  if (kind === 'bulletins') return {title: row?.title || '', content: row?.content || '', priority: row?.priority || 'normal', startDate: row?.startDate || null, displayUntil: row?.displayUntil || null,
    isActive: row ? row.isActive !== false : true};
  return {name: row?.name || '', description: row?.description || '', category: row?.category || '', condition: row?.condition || 'bon', mode: row?.mode || 'pret', quantity: row?.quantity ?? 1, unit: row?.unit || null};
}
const archived = (kind, row) => kind === 'equipment' ? row.status === 'archive' : row.isActive === false;

// Merge what the server knows with the person's unpublished changes: the phone shows the result live.
function compose(board, drafts, moderation) {
  const admin = board.admin;
  const hiddenIds = new Set();
  const content = kind => {
    if (!admin) return [];
    const rows = admin[kind].map(row => {
      const d = drafts.content[kind + ':' + row.id];
      const fields = d?.fields || toFields(kind, row, board.site.today);
      const gone = d?.op === 'archive' || d?.op === 'remove' ? true : d?.op === 'restore' ? false : archived(kind, kind === 'equipment' ? row : {...row, isActive: fields.isActive});
      return {key: kind + ':' + row.id, id: row.id, ...fields, muted: gone, hidden: gone,
        badge: d?.op === 'remove' ? 'Supprimé à la publication' : d?.op === 'archive' ? 'Archivé à la publication' : gone ? 'Archivé' : d ? 'Modifié, non publié' : null};
    });
    for (const [key, d] of Object.entries(drafts.content)) if (key.startsWith(kind + ':new:')) rows.push({key, ...d.fields, muted: true, badge: 'Brouillon, non publié'});
    return rows;
  };
  const notices = [], events = [];
  if (admin) for (const b of content('bulletins')) notices.push({...b, body: b.content, icon: 'Info', badge: b.badge || 'Information permanente'});
  else for (const b of board.bulletins) notices.push({key: 'b:' + b.id, title: b.title, body: b.content, icon: 'Info', readonly: true});
  for (const n of board.notices) {
    const hidden = drafts.visibility[n.id] !== undefined ? drafts.visibility[n.id] : !n.show_notice;
    if (hidden) hiddenIds.add(n.id);
    const pending = n.status === 'pending';
    const item = {key: 'n:' + n.id, id: n.id, title: n.title, body: n.body, hidden, canHide: !pending, muted: pending || hidden,
      badge: pending ? 'En attente de publication' : hidden ? 'Masqué sur l’app' : expiryLabel(n.expires_at) || 'Flash info'};
    if (n.show_notice || pending || hidden) notices.push(item);
    if (n.event_date && pending) events.push({key: item.key, name: n.title, date: n.event_date, muted: true, badge: item.badge});
  }
  for (const [key, d] of Object.entries(drafts.notices)) {
    if (d.kind === 'event') events.push({key, name: d.title, date: d.eventDate, muted: true, badge: 'Brouillon, non publié'});
    else if (d.showNotice) notices.push({key, title: d.title, body: d.body, muted: true, badge: 'Brouillon, non publié'});
  }
  if (admin) for (const e of content('events')) events.push({...e, recurring: e.isRecurring});
  else for (const e of board.events) events.push({key: 'e:' + e.id, name: e.name, date: e.date, time: e.time, location: e.location, readonly: true});
  events.sort((a, b) => String(a.date || '9').localeCompare(String(b.date || '9')));
  const menus = board.menus.filter(m => drafts.menus[m.date] === undefined).map(m => ({...m}));
  for (const [date, ed] of Object.entries(drafts.menus)) if (!isEmpty(ed)) menus.push({date, courses: fromEditable(ed), draft: true});
  const posts = (kind, removedState) => (admin?.[kind] || []).map(row => ({...row, key: kind + ':' + row.id, hidden: row.state === removedState, muted: row.state === removedState,
    badge: row.state === removedState ? 'Retiré de l’application' : row.report === 'reported' ? 'Signalé' : null}));
  const booking = drafts.booking || {limit: board.site.booking_limit ?? 2, managersExempt: board.site.booking_limit_managers_exempt ?? true};
  return {notices, events, menus, hiddenIds, booking, bookingChanged: !!drafts.booking, places: content('infrastructures'), equipment: content('equipment'),
    contacts: admin ? content('contacts').sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : board.contacts.map(c => ({key: 'c:' + c.id, title: c.title, number: c.number, readonly: true})),
    trips: posts('carpools', 'cancelled'), ads: posts('marketplace', 'supprimée'),
    pendingTrips: moderation.trips, pendingAds: moderation.ads, reports: moderation.reports,
    unitName: id => admin?.units.find(u => u.id === id)?.name || ''};
}

function count(drafts, board) {
  const visibility = Object.entries(drafts.visibility).filter(([id, hidden]) => !!board.notices.find(n => n.id === id && !n.show_notice !== hidden)).length;
  return Object.keys(drafts.notices).length + Object.keys(drafts.menus).length + visibility + Object.keys(drafts.content).length + (drafts.booking ? 1 : 0);
}

// What « Publier les changements » will do, line by line, and which lines will notify people.
const kindNames = {infrastructures: ['Lieu', 'Buildings'], contacts: ['Numéro utile', 'Phone'], events: ['Événement', 'CalendarBlank'],
  bulletins: ['Information permanente', 'Info'], equipment: ['Matériel des unités', 'Package']};
const opNames = {create: 'Ajouté', update: 'Modifié', archive: 'Archivé', restore: 'Rétabli', remove: 'Supprimé'};
function summarize(drafts, board) {
  const out = [];
  for (const d of Object.values(drafts.notices)) out.push({icon: d.kind === 'event' ? 'CalendarBlank' : 'Megaphone',
    label: (d.kind === 'event' ? 'Événement' : 'Flash info') + ' « ' + (d.title || 'sans titre') + ' »', detail: d.replaces ? 'Nouvelle version, remplace celle publiée' : 'Nouveau',
    notify: d.showNotice && d.sendPush ? 'Notification envoyée aux personnes affectées à la base' : null});
  for (const [date, ed] of Object.entries(drafts.menus)) out.push({icon: 'ForkKnife', label: 'Menu du ' + longDay(date),
    detail: isEmpty(ed) ? 'Vide : ignoré' : board.menus.some(m => m.date === date) ? 'Modifié' : 'Nouveau'});
  const moved = [];
  for (const [key, d] of Object.entries(drafts.content)) {
    // A number only moved in the list is summed up in one line with the new order.
    if (d.kind === 'contacts' && d.op === 'update') {
      const row = board.admin.contacts.find(r => 'contacts:' + r.id === key), was = toFields('contacts', row);
      if (was.title === d.fields.title && was.number === d.fields.number) { moved.push(d); continue; }
    }
    const [name, icon] = kindNames[d.kind];
    const later = d.fields.startDate && Date.parse(d.fields.startDate) > Date.now();
    out.push({icon, label: name + ' « ' + (d.fields.name || d.fields.title || 'sans nom') + ' »', detail: opNames[d.op],
      notify: d.kind === 'bulletins' && d.fields.notify && d.fields.isActive !== false && ['create', 'update'].includes(d.op)
        ? 'Notification envoyée aux personnes affectées à la base' + (later ? ', le ' + new Date(d.fields.startDate).toLocaleString('fr-FR', {weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'}) : '') : null});
  }
  if (moved.length) {
    const order = board.admin.contacts.map(r => drafts.content['contacts:' + r.id]?.fields || toFields('contacts', r))
      .concat(Object.entries(drafts.content).filter(([k]) => k.startsWith('contacts:new:')).map(([, d]) => d.fields))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(f => f.title || 'Nouveau numéro');
    out.push({icon: 'Phone', label: 'Ordre des numéros utiles', detail: 'Nouvel ordre : ' + order.join(', ')});
  }
  for (const [id, hidden] of Object.entries(drafts.visibility)) {
    const n = board.notices.find(x => x.id === id);
    if (n && !n.show_notice !== hidden) out.push({icon: hidden ? 'EyeSlash' : 'Eye', label: 'Flash info « ' + n.title + ' »', detail: hidden ? 'Masqué' : 'Réaffiché'});
  }
  if (drafts.booking) out.push({icon: 'CalendarCheck', label: 'Règles de réservation de la base',
    detail: (drafts.booking.limit === 0 ? 'Aucune limite de réservations' : 'Jusqu’à ' + (drafts.booking.limit === 1 ? 'une réservation' : drafts.booking.limit + ' réservations') + ' à venir en même temps par personne') +
      (drafts.booking.managersExempt ? ', gestionnaires des lieux sans limite' : '')});
  return out;
}

function Recap({changes, onCancel, onConfirm}) {
  const notifying = changes.filter(c => c.notify);
  return <motion.div className="fixed inset-0 z-40 grid place-items-center bg-slate-900/30 p-6 backdrop-blur-[2px]" initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}} onClick={onCancel}>
    <motion.div role="dialog" aria-modal="true" aria-label="Récapitulatif avant publication" onClick={e => e.stopPropagation()}
      initial={{opacity: 0, y: 16, scale: .97}} animate={{opacity: 1, y: 0, scale: 1}} exit={{opacity: 0, y: 10, scale: .98}} transition={spring}
      className="flex max-h-[80vh] w-full max-w-[560px] flex-col overflow-hidden rounded-[28px] bg-white shadow-2xl">
      <div className="border-b border-app-border px-6 pb-4 pt-6">
        <h2 className="text-[20px] font-bold tracking-[-0.02em]">Vérifier avant de publier</h2>
        <p className="mt-1 text-[14px] text-app-text3">{changes.length} changement{changes.length > 1 ? 's' : ''} {changes.length > 1 ? 'seront visibles' : 'sera visible'} dans l’application dès la publication.</p>
      </div>
      <div className={'mx-6 mt-4 flex items-start gap-3 rounded-2xl px-4 py-3 text-[14px] ' + (notifying.length ? 'bg-amber-50 text-amber-900' : 'bg-app-surface2 text-app-text2')}>
        <Icon name="Bell" fill size={18} className={notifying.length ? 'text-amber-600' : 'text-app-text3'}/>
        <span>{notifying.length ? notifying.length + ' changement' + (notifying.length > 1 ? 's enverront' : ' enverra') + ' une notification sur les téléphones des personnes affectées.'
          : 'Aucune notification ne sera envoyée.'}</span>
      </div>
      <ul className="flex-1 space-y-2 overflow-y-auto px-6 py-4">
        {changes.map((c, i) => <li key={i} className="flex items-start gap-3 rounded-2xl border border-app-border px-4 py-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-app-primary-light text-app-primary"><Icon name={c.icon} fill size={18}/></span>
          <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">{c.label}</span><span className="block text-[13px] text-app-text3">{c.detail}</span>
            {c.notify && <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[12px] font-semibold text-amber-800"><Icon name="Bell" fill size={12}/>{c.notify}</span>}</span>
        </li>)}
      </ul>
      <div className="flex justify-end gap-2 border-t border-app-border px-6 py-4">
        <button type="button" onClick={onCancel} className="min-h-11 rounded-2xl px-4 text-[15px] font-semibold text-app-text2 hover:bg-app-surface2">Revenir aux modifications</button>
        <motion.button type="button" whileTap={{scale: .97}} onClick={onConfirm} className="flex min-h-11 items-center gap-2 rounded-2xl bg-app-primary px-5 text-[15px] font-semibold text-white shadow-lg hover:bg-blue-700">
          <Icon name="Check" size={18}/>Publier {changes.length > 1 ? 'les ' + changes.length + ' changements' : 'le changement'}</motion.button>
      </div>
    </motion.div>
  </motion.div>;
}

export default function App() {
  const [me, setMe] = useState(null);
  const [site, setSite] = useState(() => localStorage.getItem('mbc-cms-site') || '');
  const [board, setBoard] = useState(null);
  const [proposals, setProposals] = useState([]);
  const [moderation, setModeration] = useState({trips: [], ads: [], reports: []});
  const [drafts, setDrafts] = useState(emptyDrafts);
  const [draftsOwner, setDraftsOwner] = useState(null);
  const [mode, setMode] = useState('edit');
  const [panel, setPanel] = useState(null);
  const [tab, setTab] = useState('Accueil');
  const [publishing, setPublishing] = useState('idle');
  const [recap, setRecap] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [error, setError] = useState('');
  // An expired or missing session always leads to the sign-in screen, even if another request fails afterwards.
  const fail = useCallback(e => setError(previous => previous === 'login' || e.status === 401 ? 'login' : e.message), []);
  const toastId = useRef(0);
  const stageRef = useRef(null);
  const [fit, setFit] = useState(1);
  // On a phone the editor shows the app screen itself, full width, without the device frame.
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => { const q = window.matchMedia('(max-width: 767px)'); const on = () => setCompact(q.matches); q.addEventListener('change', on); return () => q.removeEventListener('change', on); }, []);
  const [hint, setHint] = useState(() => localStorage.getItem('mbc-cms-hint') !== 'closed');
  const closeHint = () => { localStorage.setItem('mbc-cms-hint', 'closed'); setHint(false); };

  const toast = useCallback((text, tone = 'ok') => {
    const id = ++toastId.current;
    setToasts(t => [...t, {id, text, tone}]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3800);
  }, []);

  // The phone keeps its real proportions and scales down to the available height, and to the room left by the drawer.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setFit(Math.min(1, (el.clientHeight - 40) / 868, (el.clientWidth - (panel ? 460 : 0) - 40) / 414));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [panel, board]);

  useEffect(() => {
    api('/me').then(data => {
      setMe(data);
      const managed = data.sites.filter(s => s.role !== 'member');
      if (!managed.some(s => s.code === site)) setSite(managed[0]?.code || '');
    }).catch(fail);
  }, []);

  const refresh = useCallback(async () => {
    if (!site) return;
    const base = '/sites/' + site;
    const [b, p] = await Promise.all([api(base + '/board'), api(base + '/proposals').catch(() => ({items: []}))]);
    let m = {trips: [], ads: [], reports: []};
    if (b.admin) {
      const [trips, ads, reports] = await Promise.all([api(base + '/visitor-posts/carpools').catch(() => ({items: []})),
        api(base + '/visitor-posts/marketplace').catch(() => ({items: []})), api(base + '/moderation').catch(() => ({items: []}))]);
      m = {trips: trips.items, ads: ads.items, reports: reports.items};
    }
    setBoard(b);
    setProposals(p.items);
    setModeration(m);
  }, [site]);
  const storageKey = draftsKey(me?.account, site);
  const meReady = !!me;
  // Managers of this base, and the central administration everywhere, reach the base settings behind the cog.
  const canAdmin = me?.sites?.find(s => s.code === site)?.role === 'manager';
  const reloadMe = useCallback(() => api('/me').then(setMe).catch(fail), [fail]);
  useEffect(() => {
    if (!site || !meReady) return;
    localStorage.setItem('mbc-cms-site', site);
    const restored = storageKey ? loadDrafts(storageKey) : null;
    setDrafts(restored || emptyDrafts);
    setDraftsOwner(storageKey);
    if (restored) toast('Vos modifications non publiées ont été retrouvées.');
    setPanel(null);
    refresh().catch(fail);
  }, [site, meReady, storageKey, refresh, fail, toast]);
  // Saved only once the drafts shown belong to this person and this base.
  useEffect(() => {
    if (!storageKey || draftsOwner !== storageKey) return;
    try {
      if (JSON.stringify(drafts) === JSON.stringify(emptyDrafts)) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify({at: Date.now(), drafts}));
    } catch { /* storage full, for example with large photos: changes stay in the page */ }
  }, [drafts, draftsOwner, storageKey]);
  // Proposals stay current without reloading: checked every 15 s while the page is shown, and as soon as it is shown again.
  // Only the proposals are read, so drafts and open forms are never disturbed.
  const known = useRef(null);
  const canAdminRef = useRef(false);
  canAdminRef.current = canAdmin;
  const [teamPending, setTeamPending] = useState({joins: 0, editors: 0});
  const checkRef = useRef(null);
  useEffect(() => {
    if (!site || !meReady) return;
    known.current = null;
    let stopped = false;
    const check = async () => {
      if (document.hidden) return;
      const {items} = await api('/sites/' + site + '/proposals').catch(() => ({items: null}));
      if (stopped || !items) return;
      const ready = items.filter(p => p.status !== 'analyzing');
      if (known.current && ready.some(p => !known.current.has(p.id))) toast('Nouvelle proposition à valider.');
      known.current = new Set(ready.map(p => p.id));
      setProposals(items);
      if (canAdminRef.current) {
        const [joins, editors] = await Promise.all([api('/sites/' + site + '/requests').catch(() => []), api('/sites/' + site + '/editor-requests').catch(() => [])]);
        if (!stopped) setTeamPending({joins: Array.isArray(joins) ? joins.length : 0, editors: Array.isArray(editors) ? editors.length : 0});
      } else setTeamPending({joins: 0, editors: 0});
    };
    checkRef.current = check;
    check();
    const timer = setInterval(check, 15000);
    const onShow = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onShow); };
  }, [site, meReady]);
  useEffect(() => {
    if (!proposals.some(p => p.status === 'analyzing')) return;
    const timer = setTimeout(() => refresh().catch(() => {}), 2500);
    return () => clearTimeout(timer);
  }, [proposals, refresh]);

  const view = useMemo(() => board ? compose(board, drafts, moderation) : null, [board, drafts, moderation]);
  const pending = board ? count(drafts, board) : 0;
  const edit = mode === 'edit';

  // Drafts
  const add = kind => {
    if (kind === 'assistant-menu') { setPanel({key: 'assistant-menu'}); return; }
    if (contentKinds.includes(kind)) {
      const key = kind + ':new:' + requestKey();
      // A new number goes to the end of the list; it can then be dragged into place.
      const fields = toFields(kind, null, board.site.today);
      if (kind === 'contacts') fields.order = view.contacts.reduce((max, c) => Math.max(max, (c.order ?? 0) + 1), 0);
      setDrafts(d => ({...d, content: {...d.content, [key]: {kind, op: 'create', fields}}}));
      setPanel({key});
      return;
    }
    const key = 'd:' + requestKey();
    setDrafts(d => ({...d, notices: {...d.notices, [key]: {kind, title: '', body: '', showNotice: kind !== 'event', sendPush: false,
      eventDate: kind === 'event' ? board.site.today : null, expiry: 'none', expiryDate: ''}}}));
    setPanel({key});
  };
  const setDraft = (key, patch) => setDrafts(d => ({...d, notices: {...d.notices, [key]: {...d.notices[key], ...patch}}}));
  const removeDraft = key => setDrafts(d => { const notices = {...d.notices}; delete notices[key]; return {...d, notices}; });
  const setMenu = (date, edited) => setDrafts(d => ({...d, menus: {...d.menus, [date]: edited}}));
  const menuEditable = date => drafts.menus[date] ?? toEditable(board.menus.find(m => m.date === date));
  // Numbers are ordered by dragging: each moved number gets its new position.
  const reorderContacts = keys => setDrafts(d => {
    const content = {...d.content};
    keys.forEach((key, index) => {
      if (key.includes(':new:')) { content[key] = {...content[key], fields: {...content[key].fields, order: index}}; return; }
      // Every number gets an explicit position (a number without one would otherwise go last in the app).
      const row = board.admin.contacts.find(r => 'contacts:' + r.id === key);
      const current = content[key] || {kind: 'contacts', op: 'update', fields: toFields('contacts', row)};
      if (content[key] ? current.fields.order !== index : row?.order !== index) content[key] = {...current, op: current.op === 'remove' ? 'remove' : 'update', fields: {...current.fields, order: index}};
    });
    return {...d, content};
  });
  const clearMenu = date => setDrafts(d => { const menus = {...d.menus}; delete menus[date]; return {...d, menus}; });
  const toggleHidden = ({id, hidden}) => setDrafts(d => ({...d, visibility: {...d.visibility, [id]: !hidden}}));
  const duplicate = notice => {
    const key = 'd:' + requestKey();
    setDrafts(d => ({...d, notices: {...d.notices, [key]: {kind: 'notice', title: notice.title, body: notice.body, showNotice: true, sendPush: false,
      eventDate: notice.event_date, expiry: 'none', expiryDate: '', replaces: notice.id}}}));
    setPanel({key});
  };
  const contentDraft = key => {
    const existing = drafts.content[key];
    if (existing) return existing;
    const [kind, id] = key.split(':');
    const row = board.admin[kind].find(r => String(r.id) === id);
    return {kind, op: 'update', fields: toFields(kind, row, board.site.today)};
  };
  const setContent = (key, patch) => setDrafts(d => {
    const current = d.content[key] || contentDraft(key);
    return {...d, content: {...d.content, [key]: {...current, op: current.op === 'create' ? 'create' : 'update', touched: true, fields: {...current.fields, ...patch}}}};
  });
  const markContent = (key, op) => setDrafts(d => ({...d, content: {...d.content, [key]: {...(d.content[key] || contentDraft(key)), op}}}));
  const discardContent = key => setDrafts(d => { const content = {...d.content}; delete content[key]; return {...d, content}; });

  // Drafts can be dropped straight from the phone: a new draft is deleted, a modified element goes back to its published state.
  const discard = {
    kindOf: key => {
      if (key.startsWith('d:') || key.includes(':new:')) return 'new';
      if (key.startsWith('menu:')) return drafts.menus[key.slice(5)] !== undefined ? (board.menus.some(m => m.date === key.slice(5)) ? 'changed' : 'new') : null;
      if (key === 'booking-settings') return drafts.booking ? 'changed' : null;
      return drafts.content[key] ? 'changed' : null;
    },
    run: key => {
      if (key.startsWith('d:')) removeDraft(key);
      else if (key.startsWith('menu:')) clearMenu(key.slice(5));
      else if (key === 'booking-settings') setDrafts(d => ({...d, booking: null}));
      else discardContent(key);
      if (panel?.key === key) setPanel(null);
      toast(key.startsWith('d:') || key.includes(':new:') ? 'Brouillon supprimé.' : 'Modifications annulées.');
    }
  };

  async function publish() {
    setPublishing('busy');
    const base = '/sites/' + site;
    try {
      const menus = Object.entries(drafts.menus).filter(([, ed]) => !isEmpty(ed)).map(([date, ed]) => ({date, courses: fromEditable(ed)}));
      if (menus.length) await api(base + '/menus', {requestId: requestKey(), items: menus});
      for (const [key, d] of Object.entries(drafts.content)) {
        const id = key.includes(':new:') ? undefined : Number(key.split(':')[1]);
        await api(base + '/content/' + d.kind, d.op === 'create' || d.op === 'update' ? {action: d.op, id, fields: d.fields, notify: d.kind === 'bulletins' && d.fields.notify === true} : {action: d.op, id});
        discardContent(key);
      }
      let reviews = 0;
      for (const [key, d] of Object.entries(drafts.notices)) {
        if (!d.title.trim() || !d.body.trim()) throw new Error('Un flash info n’a pas de titre ou de texte. Complétez-le ou supprimez le brouillon.');
        const fields = {title: d.title, body: d.body, showNotice: d.showNotice, sendPush: d.sendPush, eventDate: d.eventDate || null};
        if (d.proposalId) await api(base + '/proposals/' + d.proposalId, {action: 'approve', proposal: fields});
        else await api(base + '/notices', {...fields, expiresAt: d.showNotice ? expiryToDate(d.expiry, d.expiryDate) : null});
        if (d.replaces) await api(base + '/notices/' + d.replaces, {action: 'hide'});
        reviews++;
        removeDraft(key);
      }
      for (const [id, hidden] of Object.entries(drafts.visibility)) await api(base + '/notices/' + id, {action: hidden ? 'hide' : 'show'});
      if (drafts.booking) await api(base + '/booking-settings', drafts.booking);
      setDrafts(emptyDrafts);
      setPublishing('done');
      toast(reviews ? 'Changements publiés. Les flash infos sont en ligne.' : 'Changements publiés dans l’application.');
      await refresh();
      setTimeout(() => setPublishing('idle'), 1400);
    } catch (e) {
      setPublishing('idle');
      toast(e.message, 'error');
      await refresh().catch(() => {});
    }
  }

  // Immediate decisions: moderation, reports, posts of people passing through, assistant, review.
  const act = async (fn, message) => { try { await fn(); toast(message); await refresh(); } catch (e) { toast(e.message, 'error'); } };
  const moderate = (kind, item) => act(() => api('/sites/' + site + '/content/' + kind, {action: item.hidden ? 'restore' : 'archive', id: item.id}),
    item.hidden ? 'Rétabli dans l’application.' : 'Retiré de l’application.');
  const decideReport = (r, action) => act(() => api('/sites/' + site + '/moderation/' + r.id, {action, kind: r.kind, revision: r.revision}),
    action === 'remove' ? 'Fiche retirée de l’application.' : 'Signalement classé, la fiche reste visible.');
  const decidePost = (p, action) => act(() => api('/sites/' + site + '/visitor-posts/' + p.id, action === 'accept' ? {action} : {action, reason: 'Publication refusée par le responsable de la base.'}),
    action === 'accept' ? 'Publié sur la base.' : 'Publication refusée.');
  const blackout = body => act(() => api('/sites/' + site + '/blackouts', body), body.action === 'remove' ? 'Période retirée.' : 'Période d’indisponibilité ajoutée.');
  const start = async (kind, text, file) => { await api('/sites/' + site + '/assist/' + kind, {text, file}); toast('Analyse lancée. La proposition arrive dans quelques secondes.'); await refresh(); };
  const decide = async (p, body) => {
    await api('/sites/' + site + '/proposals/' + p.id, body);
    toast(body.action === 'approve' ? (p.kind === 'event' ? 'Événement publié dans l’agenda.' : 'Menus publiés dans l’application.') : body.action === 'revise' ? 'Consigne envoyée à l’assistant.' : 'Proposition abandonnée.');
    await refresh();
  };
  // A flash info proposed by the assistant becomes a draft, adjusted in its form, then published with the other changes.
  const useNotice = p => {
    const key = 'd:' + requestKey();
    setDrafts(d => ({...d, notices: {...d.notices, [key]: {kind: 'notice', title: p.proposal.title, body: p.proposal.body, showNotice: p.proposal.showNotice !== false,
      sendPush: !!p.proposal.sendPush, eventDate: p.proposal.eventDate || null, expiry: 'none', expiryDate: '', proposalId: p.id}}}));
    setPanel({key});
    toast('Proposition reprise. Ajustez-la, puis publiez.');
  };
  const waiting = proposals.filter(p => p.status !== 'analyzing').length + teamPending.joins + teamPending.editors;
  const review = async (notice, action) => {
    await api('/sites/' + site + '/notices/' + notice.id, {action, version: notice.version});
    toast(action === 'publish' ? 'Flash info publié dans l’application.' : 'Flash info refusé.');
    await refresh();
  };

  async function logout() {
    if (pending > 0 && !window.confirm('Vos modifications non publiées seront perdues. Se déconnecter quand même ?')) return;
    if (storageKey) localStorage.removeItem(storageKey);
    try { await api('/logout', {}); } catch { /* the session may already be closed */ }
    location.reload();
  }

  if (error === 'login') return <Login/>;
  if (error) return <div className="grid h-full place-items-center p-6 text-[15px] font-semibold text-red-600">{error}</div>;
  if (me && !me.sites.some(s => s.role !== 'member')) return <div className="workspace grid h-full place-items-center p-6">
    <div className="w-full max-w-md rounded-[28px] bg-white p-10 text-center shadow-xl">
      <img src="/multisite/cms/logo.png" alt="" className="mx-auto mb-5 h-20 w-20 rounded-[20px] shadow-lg"/>
      <h1 className="text-[24px] font-bold tracking-[-0.02em]">Aucune base à gérer</h1>
      <p className="mt-3 text-[15px] text-app-text2">Vous êtes bien connecté, mais votre compte n’est gestionnaire ni rédacteur d’aucune base. Demandez l’accès au responsable de votre base ou à votre CLIS, puis rechargez cette page.</p>
      <button type="button" onClick={logout} className="mt-6 inline-flex items-center gap-2 rounded-2xl bg-app-surface2 px-6 py-3.5 font-semibold"><Icon name="SignOut" size={18}/>Se déconnecter</button>
    </div>
  </div>;
  if (!me || !board || !view) return <div className="workspace grid h-full place-items-center"><span className="h-6 w-6 animate-spin rounded-full border-2 border-app-primary border-r-transparent"/></div>;

  const identity = baseIdentity(board.site);
  const managed = me.sites.filter(s => s.role !== 'member');
  const kindOf = panel?.key?.split(':')[0];
  let drawer = null;
  if (panel?.key === 'admin' && canAdmin) {
    drawer = <AdminDrawer key={site} site={site} siteName={board.site.name} central={!!me.central} tab={panel.tab} toast={toast} onClose={() => setPanel(null)}
      onTeamChange={() => checkRef.current?.()} onSitesChange={reloadMe}/>;
  } else if (panel?.key === 'booking-settings' && board.admin) {
    drawer = <BookingSettingsDrawer value={view.booking} set={patch => setDrafts(d => ({...d, booking: {...view.booking, ...patch}}))} onClose={() => setPanel(null)}/>;
  } else if (panel && contentKinds.includes(kindOf) && board.admin) {
    const key = panel.key;
    drawer = <ContentDrawer panel={panel} admin={board.admin} draft={contentDraft(key)} setFields={patch => setContent(key, patch)}
      archive={() => markContent(key, 'archive')} restore={() => markContent(key, 'restore')} remove={() => markContent(key, 'remove')} discard={() => discardContent(key)}
      isArchived={!!view[{infrastructures: 'places', equipment: 'equipment', contacts: 'contacts', events: 'events', bulletins: 'notices'}[kindOf]]?.find(i => i.key === key)?.hidden}
      blackout={blackout} onClose={() => setPanel(null)}/>;
  } else if (panel && ['carpools', 'marketplace'].includes(kindOf)) {
    const item = (kindOf === 'carpools' ? view.trips : view.ads).find(i => i.key === panel.key);
    drawer = item ? <PostDrawer kind={kindOf} item={item} moderate={() => moderate(kindOf, item)} onClose={() => setPanel(null)}/> : null;
  } else if (panel) {
    drawer = <Drawer panel={{...panel, duplicate}} board={board} view={view} drafts={drafts} setDraft={setDraft} removeDraft={removeDraft} setMenu={setMenu} clearMenu={clearMenu} menuEditable={menuEditable}
      proposals={proposals} start={start} decide={decide} review={review} onHide={toggleHidden} onClose={() => setPanel(null)} toast={toast} useNotice={useNotice} teamPending={canAdmin ? teamPending : {joins: 0, editors: 0}} openTeam={tab => setPanel({key: 'admin', tab})}/>;
  }
  return <LayoutGroup>
    <div className="flex h-full flex-col">
      <header className={'relative z-20 flex shrink-0 items-center justify-between border-b border-slate-200/80 bg-white/80 backdrop-blur ' + (compact ? 'h-14 gap-2 px-3' : 'h-16 gap-4 px-5')}>
        <div className="flex min-w-0 items-center gap-2.5">
          <img src="/multisite/cms/logo.png" alt="" className={compact ? 'h-8 w-8 rounded-[9px]' : 'h-9 w-9 rounded-[10px]'}/>
          <div className="min-w-0">
            {managed.length > 1 ? <select value={site} onChange={e => setSite(e.target.value)} className="max-w-[260px] truncate rounded-lg bg-transparent text-[15px] font-bold outline-none">
              {managed.map(s => <option key={s.code} value={s.code}>{baseIdentity(s).number} · {baseIdentity(s).city || s.name}{s.active === false ? ' (en préparation)' : ''}</option>)}</select>
              : <span className="block truncate text-[15px] font-bold">{compact ? identity.number : identity.number + ' · ' + identity.city}</span>}
            {me.sites.find(s => s.code === site)?.active === false
              ? <div className="flex items-center gap-1.5 text-[12px] font-semibold text-app-text3"><span className="h-2 w-2 rounded-full bg-slate-400"/>En préparation, invisible dans l’app</div>
              : <div className="flex items-center gap-1.5 text-[12px] font-semibold text-emerald-600"><span className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,.2)]"/>En ligne</div>}
          </div>
          {canAdmin && <button type="button" onClick={() => setPanel(panel?.key === 'admin' ? null : {key: 'admin', tab: 'team'})} aria-label="Réglages de la base" title="Réglages de la base"
            className={'grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-slate-100 ' + (panel?.key === 'admin' ? 'bg-slate-100 text-app-text' : 'text-app-text2')}>
            <Icon name="GearSix" size={20}/></button>}
        </div>
        <div className={'flex rounded-full bg-slate-100 p-1 ' + (compact ? 'shrink-0' : 'absolute left-1/2 -translate-x-1/2')}>
          {[['edit', 'Mode édition', 'PencilSimple'], ['preview', 'Mode aperçu', 'Eye']].map(([code, label, icon]) => <button key={code} type="button" aria-label={label} title={label} onClick={() => { setMode(code); if (code === 'preview') setPanel(null); }}
            className={'relative flex items-center gap-2 rounded-full py-2 text-[14px] font-semibold transition-colors ' + (compact ? 'px-3 ' : 'px-4 ') + (mode === code ? 'text-app-text' : 'text-app-text3 hover:text-app-text')}>
            {mode === code && <motion.span layoutId="mode-pill" transition={spring} className="absolute inset-0 rounded-full bg-white shadow-sm"/>}
            <span className="relative flex items-center gap-2"><Icon name={icon} size={compact ? 18 : 16}/>{compact ? null : label}</span>
          </button>)}
        </div>
        <div className="flex items-center gap-3">
          {(waiting > 0 || board?.admin) && <button type="button" onClick={() => setPanel({key: 'assistant-inbox'})} aria-label={waiting ? waiting + ' propositions à valider' : 'Mails et propositions'}
            className="flex h-11 shrink-0 items-center gap-2 rounded-2xl bg-indigo-50 px-3.5 text-[14px] font-semibold text-indigo-700 ring-1 ring-indigo-100 hover:bg-indigo-100">
            <Icon name="Tray" size={18}/>{waiting > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-indigo-600 px-1.5 text-[12px] font-bold text-white">{waiting}</span>}
            {compact ? null : waiting ? 'À valider' : 'Mails'}</button>}
          <AnimatePresence>
            {(pending > 0 || publishing !== 'idle') && <motion.button key="publish" type="button" onClick={() => setRecap(true)} disabled={publishing !== 'idle'}
              initial={{opacity: 0, scale: .8, y: -6}} animate={{opacity: 1, scale: 1, y: 0}} exit={{opacity: 0, scale: .8}} transition={{type: 'spring', stiffness: 500, damping: 22}}
              className={'flex h-11 shrink-0 items-center gap-2 rounded-2xl text-[15px] font-semibold text-white shadow-lg ' + (compact ? 'px-3.5 ' : 'px-5 ') + (publishing === 'done' ? 'bg-emerald-500' : 'bg-app-primary hover:bg-blue-700')}>
              {publishing === 'busy' ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-r-transparent"/>
                : publishing === 'done' ? <motion.span initial={{scale: 0}} animate={{scale: 1}} transition={{type: 'spring', stiffness: 600, damping: 15}}><Icon name="Check" size={18}/></motion.span>
                : <span className="grid h-5 min-w-5 place-items-center rounded-full bg-white/25 px-1.5 text-[12px] font-bold">{pending}</span>}
              {publishing === 'done' ? 'Publié' : compact ? 'Publier' : 'Publier les changements'}
            </motion.button>}
          </AnimatePresence>
          <button type="button" onClick={logout} aria-label="Se déconnecter" title="Se déconnecter"
            className={'flex h-11 shrink-0 items-center gap-2 rounded-2xl text-[14px] font-semibold text-app-text2 hover:bg-slate-100 hover:text-app-text ' + (compact ? 'w-11 justify-center' : 'px-3.5')}>
            <Icon name="SignOut" size={18}/>{compact ? null : 'Se déconnecter'}</button>
        </div>
      </header>

      <main ref={stageRef} className={'relative flex flex-1 overflow-hidden ' + (compact ? 'flex-col bg-app-bg' : 'workspace')}>
        <AnimatePresence>{edit && hint && compact && <motion.div key="hint" initial={{height: 0, opacity: 0}} animate={{height: 'auto', opacity: 1}} exit={{height: 0, opacity: 0}} transition={softSpring} className="shrink-0 overflow-hidden">
          <div className="flex items-start gap-3 border-b border-indigo-100 bg-indigo-50 px-4 py-3 text-[14px] leading-snug text-indigo-950">
            <Icon name="PencilSimple" size={18} className="mt-0.5 shrink-0 text-indigo-600"/>
            <span className="flex-1">Touchez un élément pour le modifier. Le téléphone rouge ouvre les numéros utiles. Rien ne change dans l’app avant « Publier ».</span>
            <button type="button" aria-label="Fermer l’aide" onClick={closeHint} className="-m-1.5 grid h-9 w-9 shrink-0 place-items-center rounded-full text-indigo-700 hover:bg-indigo-100"><Icon name="X" size={18}/></button>
          </div>
        </motion.div>}</AnimatePresence>
        {compact ? <div className="relative min-h-0 flex-1">
          <Phone bare board={board} view={view} edit={edit} selected={panel?.key} tab={tab} setTab={setTab}
            onSelect={key => edit && setPanel(key ? {key} : null)} onAdd={add}
            onHide={item => { toggleHidden({id: item.id, hidden: item.hidden}); toast(item.hidden ? 'Sera réaffiché à la publication.' : 'Sera masqué à la publication.'); }}
            onModerate={moderate} onReport={decideReport} onPost={decidePost} discard={discard} onReorderContacts={reorderContacts}/>
        </div> : <>
        {/* Layers are prepared from the start: the first slide no longer makes the phone blink. */}
        <motion.div className="flex flex-1 items-center justify-center" style={{willChange: 'transform'}} initial={false} animate={{x: panel ? -220 : 0}} transition={softSpring}>
          <motion.div style={{willChange: 'transform'}} initial={false} animate={{scale: fit}} transition={softSpring} className="relative shrink-0 rounded-[60px] bg-[#0f1115] p-[12px] shadow-[0_40px_80px_-20px_rgba(15,23,42,.45),0_0_0_1px_rgba(255,255,255,.06)_inset]">
            <Phone board={board} view={view} edit={edit} selected={panel?.key} tab={tab} setTab={setTab}
              onSelect={key => edit && setPanel(key ? {key} : null)} onAdd={add}
              onHide={item => { toggleHidden({id: item.id, hidden: item.hidden}); toast(item.hidden ? 'Sera réaffiché à la publication.' : 'Sera masqué à la publication.'); }}
              onModerate={moderate} onReport={decideReport} onPost={decidePost} discard={discard} onReorderContacts={reorderContacts}/>
          </motion.div>
        </motion.div>
        <AnimatePresence>
          {drawer && <motion.aside key="drawer" style={{willChange: 'transform'}} initial={{x: 460}} animate={{x: 0}} exit={{x: 460}} transition={softSpring}
            className="absolute inset-y-3 right-3 z-10 flex w-[420px] flex-col overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-[0_24px_60px_-12px_rgba(15,23,42,.25)]">
            {drawer}
          </motion.aside>}
        </AnimatePresence>
        </>}
        <AnimatePresence>
          {compact && drawer && <motion.aside key="sheet" initial={{y: '100%'}} animate={{y: 0}} exit={{y: '100%'}} transition={softSpring}
            className="fixed inset-x-0 bottom-0 top-3 z-30 flex flex-col overflow-hidden rounded-t-[24px] bg-white shadow-[0_-12px_40px_rgba(15,23,42,.25)]">
            {drawer}
          </motion.aside>}
        </AnimatePresence>
        {!compact && edit && hint && !panel && <motion.div initial={{opacity: 0, x: -8}} animate={{opacity: 1, x: 0}} transition={softSpring}
          className="absolute left-5 top-5 max-w-[250px] rounded-2xl bg-white/90 py-3 pl-4 pr-10 text-[13px] text-app-text2 shadow-sm ring-1 ring-slate-200 backdrop-blur">
          <button type="button" aria-label="Fermer l’aide" onClick={closeHint} className="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-full text-app-text3 hover:bg-slate-100 hover:text-app-text"><Icon name="X" size={16}/></button>
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-app-text"><Icon name="PencilSimple" size={14}/>Mode édition</div>
          Survolez un élément pour le modifier ou le masquer. Cliquez-glissez pour faire défiler. Le téléphone rouge ouvre les numéros utiles.
        </motion.div>}
      </main>
    </div>
    <AnimatePresence>{recap && <Recap changes={summarize(drafts, board)} onCancel={() => setRecap(false)} onConfirm={() => { setRecap(false); publish(); }}/>}</AnimatePresence>
    <Toasts items={toasts}/>
  </LayoutGroup>;
}

// Sign-in screen: ProConnect everywhere. On the staging server only, a test- account can also open the editor.
function Login() {
  const [recette, setRecette] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api('/auth/recette').then(r => setRecette(!!r.enabled)).catch(() => {}); }, []);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('/auth/recette', {identifier, password}); setPassword(''); location.reload(); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  return <div className="workspace grid h-full place-items-center p-6">
    <motion.div initial={{opacity: 0, y: 12}} animate={{opacity: 1, y: 0}} transition={softSpring} className="w-full max-w-md rounded-[28px] bg-white p-10 text-center shadow-xl">
      <img src="/multisite/cms/logo.png" alt="" className="mx-auto mb-5 h-20 w-20 rounded-[20px] shadow-lg"/>
      <h1 className="text-[28px] font-bold tracking-[-0.03em]">Éditeur visuel</h1>
      <p className="mt-2 text-[15px] text-app-text2">Modifiez l’application de votre base directement sur un téléphone, et publiez quand c’est prêt.</p>
      <a href="/multisite/auth/start" className="mt-6 inline-flex rounded-2xl bg-app-primary px-6 py-3.5 font-semibold text-white shadow-lg">Se connecter avec ProConnect</a>
      {recette && <form onSubmit={submit} className="mt-6 space-y-3 border-t border-black/5 pt-6 text-left">
        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-[14px] text-amber-900">Serveur de recette : connectez-vous avec un compte de test.</p>
        <input className={inputClass} autoComplete="username" placeholder="Identifiant (test-…)" aria-label="Identifiant" value={identifier} onChange={e => setIdentifier(e.target.value)}/>
        <input className={inputClass} type="password" autoComplete="current-password" placeholder="Mot de passe" aria-label="Mot de passe" value={password} onChange={e => setPassword(e.target.value)}/>
        {error && <p className="text-[14px] font-semibold text-red-600">{error}</p>}
        <button type="submit" disabled={busy || !identifier || !password} className="w-full rounded-2xl bg-app-surface2 px-6 py-3.5 font-semibold disabled:opacity-50">{busy ? 'Connexion…' : 'Se connecter avec le compte de test'}</button>
      </form>}
    </motion.div>
  </div>;
}
