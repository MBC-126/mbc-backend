import {createContext, useContext, useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion, Reorder, useDragControls} from 'motion/react';
import {Icon, spring} from './ui.jsx';
import {baseIdentity, pillDay, shortDay, addDays} from './api.js';
import {parts, toEditable} from './menuModel.js';

// The menu as the app shows it: a coloured badge per course, one dish per line, nutrition underneath.
function MenuView({menu}) {
  const dishes = toEditable(menu);
  return <div className="space-y-3">{parts.filter(([part]) => dishes[part].length).map(([part, label, tone]) => <div key={part}>
    <span className={'mb-1.5 inline-block rounded-lg px-2.5 py-1 text-[12px] font-bold text-[#1f2937] ' + tone}>{label}</span>
    {dishes[part].map((d, i) => <div key={i} className="mb-1">
      <div className="text-[16px] leading-snug">• {d.nom}</div>
      {(d.calories || d.proteines || d.glucides) && <div className="pl-3 text-[13px] text-app-text3">{[d.calories, d.proteines && d.proteines + ' protéines', d.glucides && d.glucides + ' glucides'].filter(Boolean).join(' • ')}</div>}
    </div>)}
  </div>)}</div>;
}

const tabs = [['Accueil', 'House'], ['Réserver', 'CalendarBlank'], ['Covoit’', 'Car'], ['Annonces', 'ShoppingCart'], ['Messages', 'ChatCircleText']];

// Scroll the phone by clicking and dragging, with a little inertia; a drag never counts as a click.
function useDragScroll(ref) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let start = null, frame = 0;
    const down = e => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('input,textarea,select,[data-drag-handle]')) return;
      cancelAnimationFrame(frame);
      start = {y: e.clientY, top: el.scrollTop, moved: false, last: e.clientY, time: performance.now(), v: 0};
    };
    const move = e => {
      if (!start) return;
      const dy = e.clientY - start.y;
      if (!start.moved && Math.abs(dy) > 4) { start.moved = true; el.style.cursor = 'grabbing'; }
      if (!start.moved) return;
      const now = performance.now();
      start.v = (e.clientY - start.last) / Math.max(1, now - start.time);
      start.last = e.clientY; start.time = now;
      el.scrollTop = start.top - dy;
    };
    const up = () => {
      if (!start) return;
      el.style.cursor = '';
      if (start.moved) {
        const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); };
        el.addEventListener('click', swallow, {capture: true, once: true});
        setTimeout(() => el.removeEventListener('click', swallow, {capture: true}), 50);
        let v = start.v * 16;
        const glide = () => { if (Math.abs(v) < 0.4) return; el.scrollTop -= v; v *= 0.94; frame = requestAnimationFrame(glide); };
        frame = requestAnimationFrame(glide);
      }
      start = null;
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { el.removeEventListener('pointerdown', down); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); cancelAnimationFrame(frame); };
  }, [ref]);
}

// One element of the phone. In edit mode it answers the pointer: glowing ring, edit and hide pills.
// Hidden, archived, pending or draft elements stay visible in edit mode, faded and dashed, with a clear badge.
const DiscardContext = createContext(null);
function Editable({edit, item, onEdit, onHide, hideLabel, active, children, className = ''}) {
  const [hover, setHover] = useState(false);
  const discard = useContext(DiscardContext);
  const draftKind = item?.key && discard?.kindOf(item.key);
  if (!edit && item?.muted) return null;
  return <motion.div layout transition={spring} onHoverStart={() => setHover(true)} onHoverEnd={() => setHover(false)}
    animate={{scale: edit && hover ? 1.01 : 1, opacity: edit && item?.muted ? 0.6 : 1}}
    onClick={edit && onEdit ? e => { e.stopPropagation(); onEdit(); } : undefined}
    className={'relative rounded-2xl ' + (edit && onEdit ? 'cursor-pointer ' : '') + (edit && item?.muted ? 'dashed-item ' : '') + className}>
    {/* The badge sits above the element, in the flow, so it never covers a title. */}
    {edit && item?.badge && <span className="pointer-events-none mb-1 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 ring-1 ring-slate-200">{item.badge}</span>}
    {children}
    {edit && (hover || active) && <div className={'pointer-events-none absolute -inset-1 rounded-[20px] ring-2 transition ' + (active ? 'ring-indigo-500 shadow-[0_0_0_6px_rgba(99,102,241,.15)]' : 'ring-app-primary/70')}/>}
    <AnimatePresence>
      {edit && hover && (onEdit || onHide || draftKind) && <motion.div initial={{opacity: 0, y: 4, scale: .9}} animate={{opacity: 1, y: 0, scale: 1}} exit={{opacity: 0, y: 4, scale: .9}} transition={spring}
        className="absolute -top-3.5 right-2 z-10 flex gap-1">
        {onEdit && <span className="flex items-center gap-1 rounded-full bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-lg"><Icon name="PencilSimple" size={12}/>Modifier</span>}
        {onHide && <button type="button" onClick={e => { e.stopPropagation(); onHide(); }}
          className="flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 shadow-lg ring-1 ring-slate-200 hover:bg-slate-50">
          <Icon name={item?.hidden ? 'Eye' : 'EyeSlash'} size={12}/>{hideLabel || (item?.hidden ? 'Afficher' : 'Masquer')}</button>}
        {draftKind && <button type="button" onClick={e => { e.stopPropagation(); discard.run(item.key); }}
          className="flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-lg hover:bg-red-700">
          <Icon name={draftKind === 'new' ? 'Trash' : 'ArrowCounterClockwise'} size={12}/>{draftKind === 'new' ? 'Supprimer' : 'Annuler'}</button>}
      </motion.div>}
    </AnimatePresence>
    {edit && item?.readonly && hover && <span className="pointer-events-none absolute -bottom-2.5 right-3 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-white">{item.readonly === true ? 'Géré par l’administration centrale' : item.readonly}</span>}
  </motion.div>;
}

// A useful number in edit mode: dragged by its handle to change its place in the list shown in the app.
function ContactRow({c, edit, selected, onSelect}) {
  const controls = useDragControls();
  const row = <Editable edit={edit} item={c} active={selected === c.key} onEdit={c.readonly ? undefined : () => onSelect(c.key)}>
    <div className="flex items-center gap-3 rounded-[20px] border border-app-border bg-app-surface p-4">
      {edit && !c.readonly && <button type="button" data-drag-handle aria-label={'Déplacer ' + (c.title || 'ce numéro')} onClick={e => e.stopPropagation()}
        onPointerDown={e => { e.stopPropagation(); controls.start(e); }}
        className="-ml-2 grid h-10 w-7 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-app-text3 hover:bg-app-surface2 active:cursor-grabbing"><Icon name="DotsSixVertical" size={20}/></button>}
      <Tile icon="Phone" tone="red"/>
      <div className="min-w-0 flex-1"><div className="text-[17px] font-semibold">{c.title || 'Nouveau numéro'}</div><div className="text-[15px] text-app-text3">{c.number}</div></div>
      <span className="grid h-10 w-10 place-items-center rounded-full bg-emerald-500 text-white"><Icon name="Phone" fill size={18}/></span>
    </div></Editable>;
  if (!edit || c.readonly) return row;
  return <Reorder.Item value={c.key} dragListener={false} dragControls={controls} whileDrag={{scale: 1.03, boxShadow: '0 18px 40px rgba(15,23,42,.18)', zIndex: 20}}
    transition={spring} className="relative list-none rounded-[20px]">{row}</Reorder.Item>;
}

function AddButton({edit, label, onClick, dark}) {
  if (!edit || !onClick) return null;
  return <motion.button type="button" whileHover={{scale: 1.02}} whileTap={{scale: .97}} transition={spring} onClick={e => { e.stopPropagation(); onClick(); }}
    className={'mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed py-2 text-[13px] font-semibold ' +
      (dark ? 'border-white/30 text-white/80 hover:bg-white/10' : 'border-app-primary/40 text-app-primary hover:bg-app-primary-light')}>
    <Icon name="Plus" size={14}/>{label}
  </motion.button>;
}

const Card = ({title, children, dark}) => <section className={'rounded-[24px] p-5 ' + (dark ? 'bg-app-hero text-white' : 'border border-app-border bg-app-surface')}>
  {title && <h2 className="mb-3 text-[22px] font-bold tracking-[-0.02em]">{title}</h2>}{children}</section>;
const Tile = ({icon, tone = 'blue'}) => <span className={'grid h-11 w-11 shrink-0 place-items-center rounded-[13px] ' + (tone === 'red' ? 'bg-red-50 text-red-500' : 'bg-app-primary-light text-app-primary')}><Icon name={icon} fill size={22}/></span>;
const Empty = ({children}) => <p className="py-2 text-[15px] text-app-text3">{children}</p>;
const Banner = ({icon, children}) => <div className="flex gap-3 rounded-2xl bg-app-primary-light p-4 text-[14px] text-app-primary"><Icon name={icon} fill size={20}/><div>{children}</div></div>;

function Home({board, view, edit, selected, select, add, hide, can}) {
  const today = board.site.today;
  const [menuDay, setMenuDay] = useState(today);
  const menu = view.menus.find(m => m.date === menuDay);
  return <div className="space-y-5 px-4 pt-5">
    <div>
      <div className="text-[13px] font-bold uppercase tracking-[0.1em] text-app-text2">{new Date(today + 'T12:00:00Z').toLocaleDateString('fr-FR', {weekday: 'long', day: 'numeric', month: 'long'})}</div>
      <div className="text-[34px] font-bold leading-tight tracking-[-0.03em]">Aujourd’hui</div>
    </div>
    {(view.notices.length > 0 || edit) && <Card title="Annonces importantes">
      <div className="space-y-3">
        {view.notices.map(n => <Editable key={n.key} edit={edit} item={n} active={selected === n.key} onEdit={n.readonly ? undefined : () => select(n.key)} onHide={n.canHide ? () => hide(n) : undefined}>
          <div className="flex gap-3 p-1"><Tile icon={n.icon || 'Megaphone'}/>
            <span className="min-w-0"><span className="block text-[17px] font-semibold leading-snug">{n.title || 'Titre'}</span>
              <span className="block whitespace-pre-line text-[15px] leading-snug text-app-text2">{n.body || 'Texte'}</span></span></div>
        </Editable>)}
        {!view.notices.length && <Empty>Aucune annonce pour le moment.</Empty>}
      </div>
      <AddButton edit={edit} label="Ajouter un flash info" onClick={() => add('notice')}/>
      <AddButton edit={edit} label="Ajouter une information permanente" onClick={can.admin ? () => add('bulletins') : null}/>
    </Card>}
    {(view.events.length > 0 || edit) && <Card title="Événements à venir" dark>
      <div className="space-y-4">
        {view.events.slice(0, 6).map(e => <Editable key={e.key} edit={edit} item={e} active={selected === e.key} onEdit={e.readonly ? undefined : () => select(e.key)}>
          <div className="p-1">
            <div className="mb-1.5 flex items-center gap-3"><span className="rounded-lg bg-white/12 px-2.5 py-1 text-[14px] font-semibold">{e.date ? shortDay(e.date) : 'Date à choisir'}</span>
              {e.time && <span className="text-[15px] text-[#dcecf1]">{String(e.time).replace(':', 'h').slice(0, 5)}</span>}
              {e.recurring && <span className="text-[13px] text-[#dcecf1]">Récurrent</span>}</div>
            <div className="text-[19px] font-bold leading-snug">{e.name || 'Nom de l’événement'}</div>
            {e.location && <div className="text-[15px] text-[#dcecf1]">{e.location}</div>}
          </div>
        </Editable>)}
        {!view.events.length && <p className="text-[15px] text-[#dcecf1]">Aucun événement prévu.</p>}
      </div>
      <AddButton edit={edit} dark label="Ajouter un événement" onClick={() => add(can.admin ? 'events' : 'event')}/>
    </Card>}
    {board.site.menus_enabled && <Card>
      <div className="mb-3 flex items-center justify-center gap-3">
        <button type="button" aria-label="Jour précédent" onClick={e => { e.stopPropagation(); setMenuDay(addDays(menuDay, -1)); }} className="grid h-8 w-8 place-items-center rounded-full text-app-text3 hover:bg-app-surface2"><Icon name="CaretRight" size={16} className="rotate-180"/></button>
        <span className="rounded-full bg-app-surface2 px-4 py-1.5 text-[13px] font-bold tracking-[0.06em] text-app-text2">{pillDay(menuDay)}</span>
        <button type="button" aria-label="Jour suivant" onClick={e => { e.stopPropagation(); setMenuDay(addDays(menuDay, 1)); }} className="grid h-8 w-8 place-items-center rounded-full text-app-text3 hover:bg-app-surface2"><Icon name="CaretRight" size={16}/></button>
      </div>
      <h2 className="mb-2 text-[22px] font-bold tracking-[-0.02em]">Au mess cette semaine</h2>
      <Editable edit={edit} item={menu ? {key: menu.draft ? 'menu:' + menuDay : undefined, badge: menu.draft ? 'Modifié, non publié' : null} : {badge: 'Pas de menu ce jour'}} active={selected === 'menu:' + menuDay} onEdit={() => select('menu:' + menuDay)}>
        <div className="p-1">{menu ? <MenuView menu={menu}/>
          : <div className="py-3 text-center"><div className="text-[40px]">👨‍🍳</div><p className="text-[15px] text-app-text3">Le chef est encore en train de réfléchir…</p></div>}</div>
      </Editable>
      <AddButton edit={edit} label="Analyser un menu avec l’assistant" onClick={() => add('assistant-menu')}/>
    </Card>}
  </div>;
}

function Reserve({view, edit, selected, select, add, can}) {
  if (!can.admin) return <Restricted/>;
  return <div className="space-y-4 px-4 pt-5">
    <div className="text-[28px] font-bold tracking-[-0.03em]">Lieux de la base</div>
    {edit && <Editable edit={edit} item={{key: view.bookingChanged ? 'booking-settings' : undefined, badge: view.bookingChanged ? 'Modifié, non publié' : 'Réglage de la base'}} active={selected === 'booking-settings'} onEdit={() => select('booking-settings')}>
      <div className="flex items-center gap-3 rounded-[20px] border border-dashed border-app-primary/40 bg-app-primary-light/60 p-4">
        <Tile icon="CalendarCheck"/>
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold">Limite de réservations par personne</div>
          <div className="text-[14px] text-app-text2">{(view.booking.limit === 0 ? 'Chacun peut réserver autant de créneaux qu’il le souhaite.' : 'Chacun peut avoir jusqu’à ' + (view.booking.limit === 1 ? 'une réservation' : view.booking.limit + ' réservations') + ' à venir en même temps.')}</div>
          <div className="text-[13px] text-app-text3">{view.booking.managersExempt ? 'Les gestionnaires des lieux ne sont pas limités.' : 'Les gestionnaires des lieux sont limités aussi.'}</div>
        </div>
      </div>
    </Editable>}
    <div className="space-y-3">
      {view.places.map(p => <Editable key={p.key} edit={edit} item={p} active={selected === p.key} onEdit={() => select(p.key)}>
        <div className="flex items-center gap-3 rounded-[20px] border border-app-border bg-app-surface p-4">
          <Tile icon={p.iconKey || 'Buildings'}/>
          <div className="min-w-0 flex-1">
            <div className="text-[17px] font-semibold">{p.name || 'Nouveau lieu'}</div>
            <div className="text-[14px] text-app-text3">{[p.location, p.capacity ? p.capacity + ' places' : null].filter(Boolean).join(' · ') || 'Lieu à compléter'}</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <span className={'rounded-full px-2 py-0.5 text-[11px] font-bold ' + (p.freeAccess ? 'bg-emerald-50 text-emerald-700' : 'bg-app-primary-light text-app-primary')}>{p.freeAccess ? 'Accès libre' : 'Sur réservation'}</span>
              {p.openToVisitors && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700">Ouvert aux personnels de passage</span>}
            </div>
          </div>
          <Icon name="CaretRight" size={18} className="text-app-text3"/>
        </div>
      </Editable>)}
      {!view.places.length && <Empty>Aucun lieu sur cette base.</Empty>}
    </div>
    <AddButton edit={edit} label="Ajouter un lieu" onClick={() => add('infrastructures')}/>
  </div>;
}

function Moderated({items, edit, selected, select, moderate, render, pending, reports, decideReport, decidePost, label}) {
  return <>
    {edit && reports.length > 0 && <div className="space-y-2 rounded-[20px] border border-red-200 bg-red-50 p-4">
      <div className="flex items-center gap-2 text-[14px] font-bold text-red-700"><Icon name="Flag" fill size={16}/>{reports.length} signalement{reports.length > 1 ? 's' : ''} à traiter</div>
      {reports.map(r => <div key={r.id} className="rounded-2xl bg-white p-3">
        <div className="text-[15px] font-semibold">{r.title}</div><div className="text-[13px] text-app-text3">Motif : {r.reason}</div>
        <div className="mt-2 flex gap-2"><button type="button" onClick={() => decideReport(r, 'remove')} className="rounded-xl bg-red-600 px-3 py-1.5 text-[13px] font-semibold text-white">Retirer</button>
          <button type="button" onClick={() => decideReport(r, 'keep')} className="rounded-xl bg-app-surface2 px-3 py-1.5 text-[13px] font-semibold">Conserver</button></div>
      </div>)}
    </div>}
    {edit && pending.map(p => <Editable key={p.id} edit={edit} item={{badge: 'À valider : personnel de passage'}}>
      <div className="rounded-[20px] border border-amber-200 bg-amber-50/60 p-4">{render(p.payload, true)}
        <div className="mt-3 flex gap-2"><button type="button" onClick={() => decidePost(p, 'accept')} className="rounded-xl bg-app-primary px-3 py-1.5 text-[13px] font-semibold text-white">Publier</button>
          <button type="button" onClick={() => decidePost(p, 'reject')} className="rounded-xl bg-white px-3 py-1.5 text-[13px] font-semibold ring-1 ring-app-border">Refuser</button></div>
      </div>
    </Editable>)}
    {items.map(item => <Editable key={item.key} edit={edit} item={item} hideLabel={item.hidden ? 'Rétablir' : 'Retirer'} active={selected === item.key}
      onEdit={() => select(item.key)} onHide={() => moderate(item)}>
      <div className="rounded-[20px] border border-app-border bg-app-surface p-4">{render(item)}</div>
    </Editable>)}
    {!items.length && <Empty>{label}</Empty>}
  </>;
}

function Restricted() {
  return <div className="px-6 pt-16 text-center"><div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-app-surface2 text-app-text3"><Icon name="Lock" fill size={28}/></div>
    <p className="text-[16px] font-semibold">Réservé au responsable de la base</p><p className="mt-1 text-[14px] text-app-text3">Votre rôle de rédacteur porte sur les annonces et les menus.</p></div>;
}

const tripView = (t, pending) => <div>
  <div className="flex items-center gap-2 text-[17px] font-semibold">{t.from}<Icon name="ArrowRight" size={16} className="text-app-text3"/>{t.to}</div>
  <div className="mt-1 text-[14px] text-app-text3">{t.departure ? new Date(t.departure).toLocaleString('fr-FR', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}) : ''}
    {t.seats ? ' · ' + t.seats + ' place' + (t.seats > 1 ? 's' : '') : ''}</div>
  <div className="mt-2 flex gap-1.5"><span className="rounded-full bg-app-primary-light px-2 py-0.5 text-[11px] font-bold text-app-primary">{t.tripType === 'demande' ? 'Cherche une place' : 'Propose des places'}</span>
    {t.report === 'reported' && !pending && <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-600">Signalé</span>}</div>
</div>;
const adView = (a, pending) => <div className="flex items-start justify-between gap-3">
  <div className="min-w-0"><div className="text-[17px] font-semibold">{a.title}</div><div className="text-[14px] text-app-text3">{a.category}</div>
    {a.report === 'reported' && !pending && <span className="mt-1.5 inline-block rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-600">Signalée</span>}</div>
  <span className="shrink-0 text-[17px] font-bold text-app-primary">{a.price}</span>
</div>;

export function Phone({board, view, edit, selected, onSelect, onAdd, onHide, onModerate, onReport, onPost, tab, setTab, discard, onReorderContacts, bare}) {
  const id = baseIdentity(board.site);
  const scroller = useRef(null);
  const [segment, setSegment] = useState('annonces');
  useDragScroll(scroller);
  useEffect(() => { scroller.current?.scrollTo({top: 0}); }, [tab]);
  const can = {admin: !!board.admin};
  const common = {view, edit, selected, select: key => onSelect(key), add: onAdd, can};
  const title = tab === 'Accueil' ? id.city : tab === 'Urgences' ? 'Urgences' : tab;
  return <DiscardContext.Provider value={discard}><div className={'relative overflow-hidden bg-app-bg ' + (bare ? 'h-full w-full' : 'h-[844px] w-[390px] rounded-[48px]')}>
    {!bare && <><div className="absolute inset-x-0 top-0 z-30 flex h-[50px] items-center justify-between px-8 pt-1 text-[15px] font-semibold text-app-text">
      <span>{new Date().toLocaleTimeString('fr-FR', {hour: '2-digit', minute: '2-digit'})}</span>
      <span className="flex items-center gap-1.5">
        <span className="flex items-end gap-[2px]">{[5, 7, 9, 11].map(h => <span key={h} className="w-[3px] rounded-sm bg-app-text" style={{height: h}}/>)}</span>
        <span className="relative ml-1 inline-block h-[12px] w-[25px] rounded-[4px] border border-app-text/40 p-[1.5px]"><span className="block h-full w-[78%] rounded-[2px] bg-app-text"/></span>
      </span>
    </div>
    <div className="absolute left-1/2 top-[11px] z-40 h-[34px] w-[120px] -translate-x-1/2 rounded-full bg-black"/></>}

    <div ref={scroller} className={'phone-scroll h-full overflow-y-auto pb-28 ' + (bare ? '' : 'cursor-grab select-none')} onClick={() => onSelect(null)}>
      <div className={'sticky top-0 z-20 border-b border-app-border bg-app-bg/95 px-4 pb-3 backdrop-blur ' + (bare ? 'pt-3' : 'pt-[54px]')}>
        <div className="flex items-center gap-3">
          {id.badge ? <img src={'/multisite/cms/' + id.badge} alt="" draggable="false" className="h-[46px] w-[38px] object-contain"/> : <img src="/multisite/cms/logo.png" alt="" className="h-10 w-10 rounded-xl"/>}
          <div className="min-w-0 flex-1">
            <div className="truncate whitespace-nowrap text-[12px] font-bold tracking-[0.12em] text-app-text2">{id.number}{tab !== 'Accueil' ? ' · ' + id.city : ''}</div>
            <div className="flex items-center gap-1.5 truncate text-[20px] font-bold leading-tight tracking-tight">{title}<Icon name="CaretDown" size={14} className="text-app-primary"/></div>
          </div>
          <Icon name="Bell" fill size={24} className="text-app-text2"/>
          <button type="button" aria-label="Urgences" onClick={e => { e.stopPropagation(); setTab('Urgences'); }} className="rounded-full p-0.5 hover:bg-red-50"><Icon name="Phone" fill size={24} className="text-app-emergency"/></button>
          <span className="grid h-9 w-9 place-items-center rounded-full bg-[#d1d5db] text-[13px] font-bold text-[#4b5563]">AT</span>
        </div>
      </div>

      {tab === 'Accueil' && <Home board={board} hide={onHide} {...common}/>}
      {tab === 'Réserver' && <Reserve {...common}/>}
      {tab === 'Covoit’' && (can.admin ? <div className="space-y-3 px-4 pt-5"><div className="text-[28px] font-bold tracking-[-0.03em]">Covoiturage</div>
        <Moderated items={view.trips} pending={view.pendingTrips} reports={view.reports.filter(r => r.kind === 'carpools')} render={tripView} label="Aucun trajet à venir."
          moderate={item => onModerate('carpools', item)} decideReport={onReport} decidePost={onPost} {...common}/></div> : <Restricted/>)}
      {tab === 'Annonces' && (can.admin ? <div className="space-y-3 px-4 pt-5">
        <div className="flex rounded-xl bg-app-surface2 p-[3px]">
          {[['annonces', 'Petites annonces'], ['materiel', 'Matériel des unités']].map(([code, label]) => <button key={code} type="button" onClick={e => { e.stopPropagation(); setSegment(code); }}
            className={'relative flex-1 rounded-[9px] py-2 text-[14px] font-semibold ' + (segment === code ? 'text-app-text' : 'text-app-text2')}>
            {segment === code && <motion.span layoutId="ads-segment" transition={spring} className="absolute inset-0 rounded-[9px] bg-white shadow-sm"/>}<span className="relative">{label}</span></button>)}
        </div>
        {segment === 'annonces' ? <Moderated items={view.ads} pending={view.pendingAds} reports={view.reports.filter(r => r.kind === 'marketplace')} render={adView} label="Aucune petite annonce."
          moderate={item => onModerate('marketplace', item)} decideReport={onReport} decidePost={onPost} {...common}/> : <>
          {view.equipment.map(eq => <Editable key={eq.key} edit={edit} item={eq} active={selected === eq.key} onEdit={() => onSelect(eq.key)}>
            <div className="flex items-center gap-3 rounded-[20px] border border-app-border bg-app-surface p-4"><Tile icon="Package"/>
              <div className="min-w-0 flex-1"><div className="text-[17px] font-semibold">{eq.name || 'Nouveau matériel'}</div>
                <div className="text-[14px] text-app-text3">{[view.unitName(eq.unit), eq.quantity > 1 ? eq.quantity + ' exemplaires' : null].filter(Boolean).join(' · ')}</div></div>
              <span className="rounded-full bg-app-primary-light px-2 py-0.5 text-[11px] font-bold text-app-primary">{({pret: 'Prêt', don: 'Don', both: 'Prêt ou don'})[eq.mode] || 'Prêt'}</span>
            </div></Editable>)}
          {!view.equipment.length && <Empty>Aucun matériel proposé par les unités.</Empty>}
          <AddButton edit={edit} label="Ajouter du matériel" onClick={() => onAdd('equipment')}/>
        </>}
      </div> : <Restricted/>)}
      {tab === 'Messages' && <div className="px-6 pt-16 text-center">
        <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-app-surface2 text-app-text3"><Icon name="Lock" fill size={28}/></div>
        <p className="text-[16px] font-semibold">Les conversations sont privées</p>
        <p className="mt-1 text-[14px] text-app-text3">Rien n’est visible ni modifiable ici. Les messages signalés aux référents arrivent dans « À traiter » de l’espace de gestion.</p>
      </div>}
      {tab === 'Urgences' && <div className="space-y-3 px-4 pt-5">
        <div className="text-[28px] font-bold tracking-[-0.03em]">Numéros utiles</div>
        {edit && can.admin && view.contacts.length > 1 && <p className="text-[13px] text-app-text3">Faites glisser un numéro par sa poignée pour changer l’ordre d’affichage dans l’application.</p>}
        {edit && can.admin ? <Reorder.Group axis="y" values={view.contacts.filter(c => !c.muted || !c.hidden).map(c => c.key)} onReorder={onReorderContacts} className="space-y-3">
          {view.contacts.filter(c => !c.muted || !c.hidden).map(c => <ContactRow key={c.key} c={c} edit={edit} selected={selected} onSelect={onSelect}/>)}
        </Reorder.Group> : view.contacts.map(c => <ContactRow key={c.key} c={c} edit={edit} selected={selected} onSelect={onSelect}/>)}
        {!view.contacts.length && <Empty>Aucun numéro enregistré.</Empty>}
        <AddButton edit={edit} label="Ajouter un numéro" onClick={can.admin ? () => onAdd('contacts') : null}/>
      </div>}
    </div>

    <nav className="glass absolute inset-x-3 bottom-4 z-30 flex justify-around rounded-[30px] border border-white/60 p-1.5 shadow-[0_8px_30px_rgba(0,0,0,.12)]">
      {tabs.map(([name, icon]) => <button key={name} type="button" onClick={() => setTab(name)}
        className={'relative flex flex-1 flex-col items-center gap-0.5 rounded-[24px] py-1.5 text-[11px] font-semibold ' + (tab === name ? 'text-app-primary' : 'text-app-text')}>
        {tab === name && <motion.span layoutId="phone-tab" transition={spring} className="absolute inset-0 rounded-[24px] bg-black/5"/>}
        <span className="relative"><Icon name={icon} fill size={25}/></span><span className="relative">{name}</span>
      </button>)}
    </nav>
  </div></DiscardContext.Provider>;
}
