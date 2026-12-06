import {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {Icon, Toggle, Field, inputClass, spring} from './ui.jsx';
import {api, longDay, readFile} from './api.js';
import placeIcons from './placeIcons.json';
import {parts, toEditable, blankDish} from './menuModel.js';

// A menu as the app shows it, used for the assistant's proposals.
function MenuPreview({menu}) {
  const dishes = toEditable(menu);
  return <div className="mt-1 space-y-1.5">{parts.filter(([part]) => dishes[part].length).map(([part, label, tone]) => <div key={part} className="flex items-start gap-2">
    <span className={'mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-[#1f2937] ' + tone}>{label}</span>
    <div className="text-app-text2">{dishes[part].map((d, i) => <div key={i}>{d.nom}{d.calories && <span className="text-app-text3"> · {d.calories}</span>}</div>)}</div>
  </div>)}</div>;
}

// Starter, main course, dessert: one line per dish, nutrition values estimated by the assistant and editable.
function MenuForm({value, onChange}) {
  const [open, setOpen] = useState({});
  const update = (part, i, patch) => onChange({...value, [part]: value[part].map((d, j) => j === i ? {...d, ...patch} : d)});
  return <div className="space-y-4">{parts.map(([part, label, tone]) => <section key={part} className="rounded-2xl border border-app-border p-4">
    <span className={'inline-block rounded-lg px-2.5 py-1 text-[13px] font-bold text-[#1f2937] ' + tone}>{label}</span>
    <AnimatePresence initial={false}>{value[part].map((d, i) => {
      const id = part + i, nutrition = d.calories || d.proteines || d.glucides;
      return <motion.div key={i} layout initial={{opacity: 0, height: 0}} animate={{opacity: 1, height: 'auto'}} exit={{opacity: 0, height: 0}} transition={spring} className="mt-3">
        <div className="flex gap-2">
          <input className={inputClass + ' py-2.5'} value={d.nom} onChange={e => update(part, i, {nom: e.target.value})} placeholder={{entree: 'Exemple : Salade de lentilles', plat: 'Exemple : Poulet rôti', dessert: 'Exemple : Tarte aux pommes'}[part]}/>
          <button type="button" aria-label="Retirer ce plat" onClick={() => onChange({...value, [part]: value[part].filter((_, j) => j !== i)})}
            className="grid w-11 shrink-0 place-items-center rounded-2xl text-app-text3 hover:bg-red-50 hover:text-red-600"><Icon name="Trash" size={18}/></button>
        </div>
        <button type="button" onClick={() => setOpen({...open, [id]: !open[id]})} className="mt-1.5 flex items-center gap-1.5 px-1 text-[13px] font-semibold text-app-text3 hover:text-app-primary">
          <Icon name="CaretRight" size={12} className={'transition ' + (open[id] ? 'rotate-90' : '')}/>
          {nutrition ? [d.calories, d.proteines && d.proteines + ' protéines', d.glucides && d.glucides + ' glucides'].filter(Boolean).join(' • ') : 'Ajouter les valeurs nutritionnelles'}</button>
        <AnimatePresence initial={false}>{open[id] && <motion.div initial={{opacity: 0, height: 0}} animate={{opacity: 1, height: 'auto'}} exit={{opacity: 0, height: 0}} transition={spring} className="overflow-hidden">
          <div className="grid grid-cols-3 gap-2 pt-2">{[['calories', 'Calories', '~380 kcal'], ['proteines', 'Protéines', '36g'], ['glucides', 'Glucides', '18g']].map(([k, l, ph]) =>
            <label key={k} className="text-[12px] font-semibold text-app-text3">{l}<input className={inputClass + ' mt-1 px-3 py-2 text-[14px]'} value={d[k]} onChange={e => update(part, i, {[k]: e.target.value})} placeholder={ph}/></label>)}</div>
        </motion.div>}</AnimatePresence>
      </motion.div>;
    })}</AnimatePresence>
    <button type="button" onClick={() => onChange({...value, [part]: [...value[part], blankDish()]})}
      className="mt-3 flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-[14px] font-semibold text-app-primary hover:bg-app-primary-light"><Icon name="Plus" size={14}/>Ajouter {part === 'plat' ? 'un plat ou un accompagnement' : part === 'entree' ? 'une entrée' : 'un dessert'}</button>
  </section>)}</div>;
}

export function Header({title, subtitle, onClose}) {
  return <div className="flex items-start justify-between gap-4 border-b border-app-border px-6 pb-4 pt-6">
    <div><h2 className="text-[20px] font-bold tracking-[-0.02em]">{title}</h2>{subtitle && <p className="mt-0.5 text-[14px] text-app-text3">{subtitle}</p>}</div>
    <button type="button" onClick={onClose} aria-label="Fermer" className="grid h-9 w-9 place-items-center rounded-full text-app-text3 hover:bg-app-surface2"><Icon name="X" size={18}/></button>
  </div>;
}

export function Button({children, onClick, tone = 'primary', icon, busy, disabled, type = 'button'}) {
  const styles = {primary: 'bg-app-primary text-white shadow-[0_4px_14px_rgba(37,99,235,.3)] hover:bg-blue-700', soft: 'bg-app-surface2 text-app-text hover:bg-slate-200',
    danger: 'bg-red-50 text-red-600 hover:bg-red-100', ghost: 'text-app-primary hover:bg-app-primary-light'};
  return <motion.button type={type} whileTap={{scale: .97}} transition={spring} onClick={onClick} disabled={busy || disabled}
    className={'inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 text-[15px] font-semibold transition disabled:opacity-60 ' + styles[tone]}>
    {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"/> : icon && <Icon name={icon} size={18}/>}{children}
  </motion.button>;
}

// Deleting asks twice, gently: the button turns into a confirmation for a few seconds.
export function TwoStepDelete({label, confirm, onConfirm}) {
  const [armed, setArmed] = useState(false);
  return <motion.button type="button" layout transition={spring} onClick={() => { if (armed) onConfirm(); else { setArmed(true); setTimeout(() => setArmed(false), 3500); } }}
    className={'inline-flex min-h-11 items-center gap-2 rounded-2xl px-4 text-[15px] font-semibold ' + (armed ? 'bg-red-600 text-white' : 'text-red-600 hover:bg-red-50')}>
    <Icon name="Trash" size={18}/>{armed ? confirm : label}
  </motion.button>;
}

const expiries = [['none', 'Sans date de fin'], ['eod', 'Jusqu’à ce soir'], ['tomorrow', 'Jusqu’à demain soir'], ['date', 'Jusqu’à une date']];
export function expiryToDate(choice, date) {
  const end = new Date();
  if (choice === 'eod') { end.setHours(23, 59, 0, 0); return end.toISOString(); }
  if (choice === 'tomorrow') { end.setDate(end.getDate() + 1); end.setHours(23, 59, 0, 0); return end.toISOString(); }
  if (choice === 'date' && date) return new Date(date + 'T23:59:00').toISOString();
  return null;
}

// New notice or event: every keystroke updates the phone at once.
function NoticeForm({draft, update, event, onDelete, assist}) {
  return <div className="space-y-5">
    {assist}
    <Field label="Titre"><input className={inputClass} value={draft.title} maxLength={160} autoFocus placeholder={event ? 'Exemple : Cérémonie des couleurs' : 'Exemple : Coupure d’eau jeudi'}
      onChange={e => update({title: e.target.value})}/></Field>
    <Field label={event ? 'Description' : 'Texte'} hint={draft.body.length + ' / 4000'}>
      <textarea className={inputClass + ' min-h-32 resize-y'} value={draft.body} maxLength={4000} placeholder="Quoi, où, quand, que faire."
        onChange={e => update({body: e.target.value})}/></Field>
    <Field label={event ? 'Date de l’événement' : 'Ajouter à l’agenda (facultatif)'}>
      <input type="date" className={inputClass} value={draft.eventDate || ''} onChange={e => update({eventDate: e.target.value || null})}/></Field>
    <div className="divide-y divide-app-border rounded-2xl border border-app-border px-4">
      <Toggle label="Afficher sur l’accueil" hint="Dans « Annonces importantes »" checked={draft.showNotice} onChange={v => update({showNotice: v, sendPush: v && draft.sendPush})}/>
      <Toggle label="Envoyer une notification" hint="Aux personnes affectées à la base" checked={draft.sendPush} disabled={!draft.showNotice} onChange={v => update({sendPush: v})}/>
    </div>
    {draft.showNotice && <div>
      <span className="mb-2 block text-[13px] font-semibold text-app-text2">Durée d’affichage sur l’accueil</span>
      <div className="flex flex-wrap gap-2">
        {expiries.map(([code, label]) => <button key={code} type="button" onClick={() => update({expiry: code})}
          className={'relative rounded-full px-3.5 py-2 text-[14px] font-semibold ' + (draft.expiry === code ? 'text-app-primary' : 'text-app-text2 hover:bg-app-surface2')}>
          {draft.expiry === code && <motion.span layoutId="expiry-pill" transition={spring} className="absolute inset-0 rounded-full bg-app-primary-light ring-1 ring-app-primary/30"/>}
          <span className="relative">{label}</span>
        </button>)}
      </div>
      <AnimatePresence initial={false}>
        {draft.expiry === 'date' && <motion.div initial={{height: 0, opacity: 0}} animate={{height: 'auto', opacity: 1}} exit={{height: 0, opacity: 0}} transition={spring} className="overflow-hidden">
          <div className="pt-3"><input type="date" className={inputClass} value={draft.expiryDate || ''} onChange={e => update({expiryDate: e.target.value})}/></div>
        </motion.div>}
      </AnimatePresence>
      <p className="mt-2.5 text-[13px] text-app-text3">{(() => {
        const end = expiryToDate(draft.expiry, draft.expiryDate);
        return draft.expiry === 'none' ? 'Reste dans l’application jusqu’à ce que vous la masquiez.'
          : end ? 'Retirée automatiquement de l’application le ' + new Date(end).toLocaleDateString('fr-FR', {weekday: 'long', day: 'numeric', month: 'long'}) + ' à 23 h 59.'
          : 'Choisissez la date de retrait.';
      })()}</p>
    </div>}
    <p className="rounded-2xl bg-app-primary-light px-4 py-3 text-[13px] text-app-primary">Apparaît dans l’application dès que vous cliquez sur « Publier les changements ».</p>
    <TwoStepDelete label="Supprimer le brouillon" confirm="Confirmer la suppression" onConfirm={onDelete}/>
  </div>;
}

// Managers choose who may send content by mail. An address belongs to one base only.
export function MailSenders({site, toast}) {
  const [items, setItems] = useState(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const path = '/sites/' + site + '/mail-senders';
  useEffect(() => { api(path).then(r => setItems(r.items)).catch(e => setError(e.message)); }, [path]);
  async function change(action, address, enabled) {
    setError('');
    try { setItems((await api(path, {action, address, enabled})).items); if (action === 'add') { setValue(''); toast('Adresse autorisée.'); } }
    catch (e) { setError(e.message); }
  }
  return <section className="space-y-3 rounded-3xl border border-app-border p-4">
    <div className="flex items-center gap-2 text-[15px] font-bold"><Icon name="Tray" size={18}/>Adresses autorisées par mail</div>
    <p className="text-[14px] text-app-text2">Un mail envoyé à n8n@mabase.app depuis l’une de ces adresses arrive ici, sous forme de proposition à valider. Les autres sont ignorés. Si la case est cochée, l’expéditeur reçoit la proposition par mail et peut la publier en répondant « OK », la corriger en répondant une consigne, ou l’abandonner en répondant « ANNULER ».</p>
    {items?.length ? <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
      {items.map(i => <li key={i.address} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[15px]">
        <div className="min-w-0">
          <div className="truncate">{i.address}</div>
          <label className="mt-1 flex cursor-pointer items-center gap-2 text-[13px] text-app-text2">
            <input type="checkbox" className="h-4 w-4 accent-[var(--color-app-primary,#1d4ed8)]" checked={!!i.canValidate} onChange={e => change('validate', i.address, e.target.checked)}/>
            Peut publier en répondant « OK » au mail de proposition
          </label>
        </div>
        <button type="button" onClick={() => change('remove', i.address)} aria-label={'Retirer ' + i.address} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-app-text3 hover:bg-red-50 hover:text-red-600"><Icon name="X" size={16}/></button>
      </li>)}</ul> : items && <p className="text-[14px] text-app-text3">Aucune adresse pour l’instant.</p>}
    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (value.trim()) change('add', value.trim()); }}>
      <input className={inputClass} type="email" value={value} onChange={e => setValue(e.target.value)} placeholder="prenom.nom@intradef.gouv.fr" aria-label="Adresse à autoriser"/>
      <Button type="submit" icon="Plus">Autoriser</Button>
    </form>
    {error && <p className="text-[14px] font-semibold text-red-600">{error}</p>}
  </section>;
}

// The n8n assistant inside the drawer: drop or paste, then « Voici ce que je vous propose ».
function Assistant({kind, proposals, start, decide, onUse, inbox = false}) {
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [steer, setSteer] = useState({});
  const mine = proposals.filter(p => p.kind === kind && (!inbox || p.status !== 'analyzing'));
  async function run(fn) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  // Each kind publishes directly from its proposal, except a flash info, which is reworked in its form first.
  const direct = kind !== 'notice';
  if (inbox && !mine.length) return null;
  return <div className="space-y-4 rounded-3xl border border-indigo-100 bg-gradient-to-b from-indigo-50/70 to-white p-4">
    <div className="flex items-center gap-2 text-[15px] font-bold text-indigo-700"><Icon name="Sparkle" fill size={18}/>{inbox ? {menu: 'Menus', notice: 'Flash infos', event: 'Événements'}[kind] : kind === 'menu' ? 'Analyser un menu' : 'Rédiger avec l’assistant'}</div>
    {!inbox && <>
    <textarea className={inputClass + ' min-h-24 bg-white'} value={text} onChange={e => setText(e.target.value)}
      placeholder={kind === 'menu' ? 'Collez le menu reçu du mess…' : 'Écrivez ou collez le flash info, même en vrac…'}/>
    {kind === 'menu' && <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-indigo-200 bg-white px-4 py-3 text-[14px] text-app-text2 hover:border-indigo-400">
      <Icon name="UploadSimple" size={20} className="text-indigo-600"/>{file ? file.name : 'Déposer une photo ou un PDF du menu'}
      <input type="file" className="hidden" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={e => setFile(e.target.files[0] || null)}/>
    </label>}
    <Button icon="Sparkle" busy={busy} onClick={() => run(async () => { await start(kind, text, file ? await readFile(file) : null); setText(''); setFile(null); })}>Analyser</Button>
    </>}
    {error && <p className="text-[14px] font-semibold text-red-600">{error}</p>}
    <AnimatePresence initial={false}>
      {mine.map(p => <motion.div key={p.id} layout initial={{opacity: 0, y: 8}} animate={{opacity: 1, y: 0}} exit={{opacity: 0, height: 0}} transition={spring}
        className="space-y-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-indigo-100">
        {p.status === 'analyzing' ? <div className="flex items-center gap-3 text-[14px] text-app-text2"><span className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-500 border-r-transparent"/>
          L’assistant prépare sa proposition{p.round ? ' (version ' + (p.round + 1) + ')' : ''}…</div> : <>
          <div className="text-[15px] font-bold">{p.status === 'failed' ? 'L’assistant n’a pas abouti' : 'Voici ce que je vous propose'}{p.round > 1 ? ' · version ' + p.round : ''}</div>
          {p.origin === 'mail' && <p className="flex items-center gap-1.5 text-[13px] text-app-text3"><Icon name="Tray" size={15}/>Reçu par mail{p.source ? ' · « ' + p.source + ' »' : ''}</p>}
          {p.note && <p className="rounded-xl bg-app-surface2 px-3 py-2 text-[13px] text-app-text2">{p.note}</p>}
          {p.status === 'proposed' && kind === 'menu' && p.proposal.items.map(item => <div key={item.date} className="text-[14px]">
            <div className="font-semibold first-letter:uppercase">{longDay(item.date)}</div><MenuPreview menu={item}/></div>)}
          {p.status === 'proposed' && kind === 'event' && <div className="text-[14px]"><div className="text-[15px] font-semibold">{p.proposal.name}</div>
            <div className="first-letter:uppercase text-app-text2">{longDay(p.proposal.date)}{p.proposal.time ? ' à ' + p.proposal.time.replace(/^0/, '').replace(':', ' h ') : ''}{p.proposal.location ? ' · ' + p.proposal.location : ''}{p.proposal.isRecurring ? ' · se répète' : ''}</div>
            {p.proposal.description && <p className="mt-1 whitespace-pre-line text-app-text2">{p.proposal.description}</p>}</div>}
          {p.status === 'proposed' && kind === 'notice' && <div><div className="text-[15px] font-semibold">{p.proposal.title}</div><p className="whitespace-pre-line text-[14px] text-app-text2">{p.proposal.body}</p></div>}
          <div className="flex flex-wrap gap-2">
            {p.status === 'proposed' && <Button icon="Check" onClick={() => run(() => direct ? decide(p, {action: 'approve'}) : onUse(p))}>{direct ? 'Valider et publier' : 'Reprendre dans le formulaire'}</Button>}
            <Button tone="soft" icon="X" onClick={() => run(() => decide(p, {action: 'abandon'}))}>Abandonner</Button>
          </div>
          <div className="flex gap-2">
            <input className={inputClass + ' bg-white py-2.5'} value={steer[p.id] || ''} onChange={e => setSteer({...steer, [p.id]: e.target.value})}
              placeholder={kind === 'menu' ? 'Réorienter : « commence lundi 8 »…' : kind === 'event' ? 'Réorienter : « c’est à 10 h »…' : 'Réorienter : « plus court »…'}/>
            <Button tone="ghost" icon="ArrowsClockwise" onClick={() => run(async () => { if (!steer[p.id]?.trim()) throw new Error('Écrivez votre consigne.'); await decide(p, {action: 'revise', instruction: steer[p.id].trim()}); setSteer({...steer, [p.id]: ''}); })}>Réorienter</Button>
          </div>
        </>}
      </motion.div>)}
    </AnimatePresence>
  </div>;
}

export function Drawer({panel, board, view, drafts, setDraft, removeDraft, setMenu, clearMenu, menuEditable, proposals, start, decide, review, onHide, onClose, toast, useNotice, teamPending = {joins: 0, editors: 0}, openTeam}) {
  const [busy, setBusy] = useState(false);
  if (!panel) return null;
  const notice = panel.key?.startsWith('n:') ? board.notices.find(n => 'n:' + n.id === panel.key) : null;
  const draft = panel.key?.startsWith('d:') ? drafts.notices[panel.key] : null;
  let body;
  if (draft) {
    const event = draft.kind === 'event';
    body = <>
      <Header title={event ? 'Nouvel événement' : 'Nouveau flash info'} subtitle="Les modifications apparaissent sur le téléphone à mesure que vous écrivez." onClose={onClose}/>
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <NoticeForm draft={draft} event={event} update={patch => setDraft(panel.key, patch)} onDelete={() => { removeDraft(panel.key); onClose(); toast('Brouillon supprimé.'); }}
          assist={!event && board.site.notices_enabled ? <Assistant kind="notice" proposals={proposals} start={start} decide={decide}
            onUse={p => { setDraft(panel.key, {title: p.proposal.title, body: p.proposal.body, eventDate: p.proposal.eventDate, showNotice: p.proposal.showNotice, sendPush: p.proposal.sendPush, proposalId: p.id}); toast('Proposition reprise. Ajustez-la, puis publiez.'); }}/> : null}/>
      </div>
    </>;
  } else if (notice) {
    const hidden = view.hiddenIds.has(notice.id);
    body = <>
      <Header title={notice.status === 'pending' ? 'Annonce en attente' : 'Annonce publiée'} subtitle={notice.status === 'pending' ? 'Préparée, pas encore publiée.' : hidden ? 'Masquée dans l’application.' : 'Visible dans l’application.'} onClose={onClose}/>
      <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <div className="rounded-2xl border border-app-border p-4"><div className="text-[17px] font-semibold">{notice.title}</div><p className="mt-1 whitespace-pre-line text-[15px] text-app-text2">{notice.body}</p></div>
        {notice.status === 'pending' && <div className="flex flex-wrap gap-2">
          <Button icon="Check" busy={busy} onClick={async () => { setBusy(true); try { await review(notice, 'publish'); onClose(); } finally { setBusy(false); } }}>Publier l’annonce</Button>
          <Button tone="danger" icon="X" onClick={async () => { await review(notice, 'reject'); onClose(); }}>Refuser</Button>
        </div>}
        {notice.status === 'published' && <>
          <div className="rounded-2xl border border-app-border px-4"><Toggle label="Visible dans l’application" hint="Masquer la retire aussitôt, sans nouvelle relecture" checked={!hidden} onChange={() => onHide({id: notice.id, hidden})}/></div>
          <p className="text-[14px] text-app-text3">Pour la corriger, créez une nouvelle version : à la publication, elle remplace celle-ci.</p>
          <Button tone="soft" icon="PencilSimple" onClick={() => panel.duplicate(notice)}>Créer une nouvelle version</Button>
        </>}
      </div>
    </>;
  } else if (panel.key?.startsWith('menu:')) {
    const date = panel.key.slice(5);
    const current = view.menus.find(m => m.date === date);
    const published = board.menus.find(m => m.date === date);
    body = <>
      <Header title={'Menu du ' + longDay(date)} subtitle="Le téléphone se met à jour à mesure que vous écrivez." onClose={onClose}/>
      <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <MenuForm value={menuEditable(date)} onChange={v => setMenu(date, v)}/>
        <p className="text-[13px] text-app-text3">Les valeurs nutritionnelles sont des estimations de l’assistant ; elles s’affichent sous chaque plat dans l’application.</p>
        {drafts.menus[date] !== undefined && <Button tone="soft" icon="ArrowsClockwise" onClick={() => clearMenu(date)}>{published ? 'Revenir au menu publié' : 'Annuler ce menu'}</Button>}
        <Assistant kind="menu" proposals={proposals} start={start} decide={decide}/>
      </div>
    </>;
  } else if (panel.key === 'assistant-inbox') {
    body = <>
      <Header title="Mails et propositions" subtitle="Préparées par l’assistant, à partir des mails reçus ou de vos demandes. Rien n’est publié sans vous." onClose={onClose}/>
      <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {[['joins', 'people', 'inscription à vérifier', 'inscriptions à vérifier', 'Adresses hors intradef.gouv.fr qui demandent à s’inscrire à la base.'],
          ['editors', 'team', 'demande de rédacteur', 'demandes de rédacteur', 'Inscrits qui demandent à modifier le contenu de la base.']].map(([key, tab, one, many, text]) => teamPending[key] > 0 &&
          <section key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-app-border p-4">
            <div><div className="text-[15px] font-bold">{teamPending[key]} {teamPending[key] > 1 ? many : one}</div><div className="text-[14px] text-app-text2">{text}</div></div>
            <Button icon="UsersThree" onClick={() => openTeam(tab)}>Voir</Button>
          </section>)}
        {['menu', 'event', 'notice'].map(kind => <Assistant key={kind} inbox kind={kind} proposals={proposals} start={start} decide={decide} onUse={useNotice}/>)}
        {!proposals.some(p => p.status !== 'analyzing') && !teamPending.joins && !teamPending.editors && <p className="text-[15px] text-app-text2">Aucune proposition en attente.</p>}
        {board.admin && <MailSenders site={board.site.code} toast={toast}/>}
      </div>
    </>;
  } else if (panel.key === 'assistant-menu') {
    body = <>
      <Header title="Analyser un menu" subtitle="Déposez la photo ou collez le texte : l’assistant propose les menus de la semaine." onClose={onClose}/>
      <div className="flex-1 overflow-y-auto px-6 py-5"><Assistant kind="menu" proposals={proposals} start={start} decide={decide}/></div>
    </>;
  }
  return body || null;
}

// ---------- Base administration: places, numbers, events, permanent information, unit equipment ----------

const Chips = ({options, value, onChange, multiple, id}) => <div className="flex flex-wrap gap-2">
  {options.map(([code, label]) => {
    const on = multiple ? value.includes(code) : value === code;
    return <button key={code} type="button" onClick={() => onChange(multiple ? (on ? value.filter(v => v !== code) : [...value, code]) : code)}
      className={'relative rounded-full px-3.5 py-2 text-[14px] font-semibold ' + (on ? 'text-app-primary' : 'text-app-text2 hover:bg-app-surface2')}>
      {on && <motion.span layoutId={multiple ? undefined : 'chip-' + id} transition={spring} className="absolute inset-0 rounded-full bg-app-primary-light ring-1 ring-app-primary/30"/>}
      <span className="relative">{label}</span></button>;
  })}
</div>;
const Stepper = ({value, onChange, min = 0, max = 9999, step = 1, unit}) => <div className="flex items-center gap-2">
  <button type="button" onClick={() => onChange(Math.max(min, (Number(value) || 0) - step))} className="grid h-10 w-10 place-items-center rounded-xl bg-app-surface2"><Icon name="Minus" size={16}/></button>
  <span className="min-w-20 text-center text-[16px] font-semibold">{value ?? '—'}{unit ? ' ' + unit : ''}</span>
  <button type="button" onClick={() => onChange(Math.min(max, (Number(value) || 0) + step))} className="grid h-10 w-10 place-items-center rounded-xl bg-app-surface2"><Icon name="Plus" size={16}/></button>
</div>;
const Section = ({title, children}) => <div className="space-y-3"><div className="text-[13px] font-bold uppercase tracking-[0.06em] text-app-text3">{title}</div>{children}</div>;

const titles = {infrastructures: ['Nouveau lieu', 'Lieu'], contacts: ['Nouveau numéro', 'Numéro utile'], events: ['Nouvel événement', 'Événement'],
  bulletins: ['Nouvelle information permanente', 'Information permanente'], equipment: ['Nouveau matériel', 'Matériel des unités']};
const weekdays = [[1, 'L'], [2, 'M'], [3, 'M'], [4, 'J'], [5, 'V'], [6, 'S'], [7, 'D']];

function PlaceForm({f, set, admin, placeId, blackout}) {
  const rules = f.bookingRules;
  const setRules = patch => set({bookingRules: {...rules, ...patch}});
  const [period, setPeriod] = useState({start: '', end: '', reason: ''});
  const existing = admin.infrastructures.find(p => p.id === placeId);
  return <div className="space-y-6">
    <Field label="Nom du lieu"><input autoFocus className={inputClass} value={f.name} onChange={e => set({name: e.target.value})} placeholder="Exemple : Salle de réunion"/></Field>
    <Section title="Type"><Chips id="type" options={[['salle', 'Salle'], ['terrain', 'Terrain'], ['équipement', 'Équipement'], ['autre', 'Autre']]} value={f.type} onChange={v => set({type: v})}/></Section>
    <div className="grid grid-cols-2 gap-3">
      <Field label="Emplacement"><input className={inputClass} value={f.location || ''} onChange={e => set({location: e.target.value})} placeholder="Bâtiment 12"/></Field>
      <Field label="Capacité"><input type="number" min="0" className={inputClass} value={f.capacity ?? ''} onChange={e => set({capacity: e.target.value === '' ? null : Number(e.target.value)})}/></Field>
    </div>
    <Field label="Description"><textarea className={inputClass + ' min-h-24'} value={f.description || ''} onChange={e => set({description: e.target.value})}/></Field>
    <Section title="Icône dans l’application"><div className="grid grid-cols-8 gap-1.5">
      {placeIcons.map(name => <button key={name} type="button" title={name} onClick={() => set({iconKey: name})}
        className={'grid aspect-square place-items-center rounded-xl ' + (f.iconKey === name ? 'bg-app-primary text-white' : 'bg-app-surface2 text-app-text2 hover:bg-slate-200')}><Icon name={name} fill size={18}/></button>)}
    </div></Section>
    <div className="divide-y divide-app-border rounded-2xl border border-app-border px-4">
      <Toggle label="Accès libre" hint="Sans réservation ni validation" checked={f.freeAccess} onChange={v => set({freeAccess: v})}/>
      <Toggle label="Ouvert aux personnels de passage" hint="Réservable par les personnes en déplacement" checked={f.openToVisitors} disabled={f.freeAccess} onChange={v => set({openToVisitors: v})}/>
      <Toggle label="Visible dans l’application" checked={f.isActive} onChange={v => set({isActive: v})}/>
    </div>
    <AnimatePresence initial={false}>{!f.freeAccess && <motion.div initial={{height: 0, opacity: 0}} animate={{height: 'auto', opacity: 1}} exit={{height: 0, opacity: 0}} transition={spring} className="space-y-6 overflow-hidden">
      <Section title="Jours d’ouverture"><div className="flex gap-1.5">{weekdays.map(([d, l]) => {
        const on = rules.openDays.includes(d);
        return <button key={d} type="button" onClick={() => setRules({openDays: on ? rules.openDays.filter(x => x !== d) : [...rules.openDays, d].sort()})}
          className={'h-10 flex-1 rounded-xl text-[14px] font-bold ' + (on ? 'bg-app-primary text-white' : 'bg-app-surface2 text-app-text3')}>{l}</button>;
      })}</div></Section>
      <Section title="Horaires">
        {rules.openHours.map((h, i) => <div key={i} className="flex items-center gap-2">
          <input type="time" className={inputClass} value={h.start} onChange={e => setRules({openHours: rules.openHours.map((x, j) => j === i ? {...x, start: e.target.value} : x)})}/>
          <span className="text-app-text3">à</span>
          <input type="time" className={inputClass} value={h.end} onChange={e => setRules({openHours: rules.openHours.map((x, j) => j === i ? {...x, end: e.target.value} : x)})}/>
          {rules.openHours.length > 1 && <button type="button" aria-label="Retirer la plage" onClick={() => setRules({openHours: rules.openHours.filter((_, j) => j !== i)})} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-red-500 hover:bg-red-50"><Icon name="X" size={16}/></button>}
        </div>)}
        <Button tone="ghost" icon="Plus" onClick={() => setRules({openHours: [...rules.openHours, {start: '14:00', end: '18:00'}]})}>Ajouter une plage</Button>
      </Section>
      <Section title="Créneaux"><div className="grid grid-cols-2 gap-4">
        <Field label="Durée minimale"><Stepper value={rules.minDurationMin} step={15} min={15} max={rules.maxDurationMin} unit="min" onChange={v => setRules({minDurationMin: v})}/></Field>
        <Field label="Durée maximale"><Stepper value={rules.maxDurationMin} step={15} min={rules.minDurationMin} max={1440} unit="min" onChange={v => setRules({maxDurationMin: v})}/></Field>
        <Field label="Préavis minimal"><Stepper value={rules.leadTimeMin} step={30} max={43200} unit="min" onChange={v => setRules({leadTimeMin: v})}/></Field>
        <Field label="Pause entre deux créneaux"><Stepper value={rules.cooldownMin} step={5} max={240} unit="min" onChange={v => setRules({cooldownMin: v})}/></Field>
      </div></Section>
      <Section title="Gestionnaires du lieu">
        <p className="text-[13px] text-app-text3">Ils valident les demandes de réservation depuis l’application.</p>
        {admin.people.length ? <Chips multiple options={admin.people.map(p => [p.id, p.name || p.email])} value={f.managers} onChange={v => set({managers: v})}/>
          : <p className="text-[14px] text-app-text3">Aucune personne affectée n’a encore de compte dans l’application.</p>}
      </Section>
      {existing && <Section title="Périodes d’indisponibilité">
        {existing.blackouts.map(b => <div key={b.id} className="flex items-center justify-between rounded-2xl bg-app-surface2 px-4 py-3 text-[14px]">
          <span><b>{b.reason}</b><br/><span className="text-app-text3">{new Date(b.start).toLocaleString('fr-FR', {dateStyle: 'short', timeStyle: 'short'})} → {new Date(b.end).toLocaleString('fr-FR', {dateStyle: 'short', timeStyle: 'short'})}</span></span>
          <button type="button" onClick={() => blackout({place: placeId, action: 'remove', id: b.id})} className="rounded-xl px-2 py-1 text-red-600 hover:bg-red-50">Retirer</button></div>)}
        <div className="grid grid-cols-2 gap-2">
          <input type="datetime-local" className={inputClass} value={period.start} onChange={e => setPeriod({...period, start: e.target.value})}/>
          <input type="datetime-local" className={inputClass} value={period.end} onChange={e => setPeriod({...period, end: e.target.value})}/>
        </div>
        <input className={inputClass} value={period.reason} onChange={e => setPeriod({...period, reason: e.target.value})} placeholder="Motif : travaux, exercice…"/>
        <Button tone="soft" icon="CalendarX" onClick={async () => { await blackout({place: placeId, start: new Date(period.start).toISOString(), end: new Date(period.end).toISOString(), reason: period.reason}); setPeriod({start: '', end: '', reason: ''}); }}
          disabled={!period.start || !period.end || !period.reason.trim()}>Ajouter la période</Button>
      </Section>}
    </motion.div>}</AnimatePresence>
  </div>;
}

function ContentForm({kind, f, set, admin, id, blackout}) {
  if (kind === 'infrastructures') return <PlaceForm f={f} set={set} admin={admin} placeId={id} blackout={blackout}/>;
  if (kind === 'contacts') return <div className="space-y-5">
    <Field label="Libellé"><input autoFocus className={inputClass} value={f.title} onChange={e => set({title: e.target.value})} placeholder="Exemple : Infirmerie"/></Field>
    <Field label="Numéro"><input className={inputClass} value={f.number} onChange={e => set({number: e.target.value})} placeholder="04 95 00 00 01" inputMode="tel"/></Field>
  </div>;
  if (kind === 'events') return <div className="space-y-5">
    <Field label="Nom"><input autoFocus className={inputClass} value={f.name} onChange={e => set({name: e.target.value})} placeholder="Exemple : Cérémonie des couleurs"/></Field>
    <div className="grid grid-cols-2 gap-3">
      <Field label="Date"><input type="date" className={inputClass} value={f.date || ''} onChange={e => set({date: e.target.value})}/></Field>
      <Field label="Heure"><input type="time" className={inputClass} value={f.time || ''} onChange={e => set({time: e.target.value})}/></Field>
    </div>
    <Field label="Lieu"><input className={inputClass} value={f.location || ''} onChange={e => set({location: e.target.value})} placeholder="Place d’armes"/></Field>
    <Field label="Description"><textarea className={inputClass + ' min-h-24'} value={f.description || ''} onChange={e => set({description: e.target.value})}/></Field>
    <div className="divide-y divide-app-border rounded-2xl border border-app-border px-4">
      <Toggle label="Événement récurrent" checked={f.isRecurring} onChange={v => set({isRecurring: v})}/>
      <Toggle label="Visible dans l’application" checked={f.isActive} onChange={v => set({isActive: v})}/>
    </div>
    <AnimatePresence initial={false}>{f.isRecurring && <motion.div initial={{height: 0, opacity: 0}} animate={{height: 'auto', opacity: 1}} exit={{height: 0, opacity: 0}} transition={spring} className="space-y-4 overflow-hidden">
      <Chips id="recurrence" options={[['daily', 'Chaque jour'], ['weekly', 'Chaque semaine'], ['monthly', 'Chaque mois']]} value={f.recurrencePattern || 'weekly'} onChange={v => set({recurrencePattern: v})}/>
      <Field label="Jusqu’au (facultatif)"><input type="date" className={inputClass} value={f.recurrenceEndDate || ''} onChange={e => set({recurrenceEndDate: e.target.value || null})}/></Field>
    </motion.div>}</AnimatePresence>
  </div>;
  if (kind === 'bulletins') return <div className="space-y-5">
    <Field label="Titre"><input autoFocus className={inputClass} value={f.title} onChange={e => set({title: e.target.value})}/></Field>
    <Field label="Texte"><textarea className={inputClass + ' min-h-28'} value={f.content} onChange={e => set({content: e.target.value})}/></Field>
    <Section title="Importance"><Chips id="priority" options={[['very high', 'Très haute'], ['high', 'Haute'], ['normal', 'Normale'], ['low', 'Basse']]} value={f.priority || 'normal'} onChange={v => set({priority: v})}/></Section>
    <div className="grid grid-cols-2 gap-3">
      <Field label="Afficher à partir du"><input type="datetime-local" className={inputClass} value={f.startDate ? f.startDate.slice(0, 16) : ''} onChange={e => set({startDate: e.target.value || null})}/></Field>
      <Field label="Jusqu’au"><input type="datetime-local" className={inputClass} value={f.displayUntil ? f.displayUntil.slice(0, 16) : ''} onChange={e => set({displayUntil: e.target.value || null})}/></Field>
    </div>
    <div className="rounded-2xl border border-app-border px-4"><Toggle label="Visible dans l’application" checked={f.isActive} onChange={v => set({isActive: v})}/></div>
    <div className="rounded-2xl border border-app-border px-4"><Toggle label="Envoyer une notification" checked={!!f.notify} onChange={v => set({notify: v})}
      hint={f.startDate && Date.parse(f.startDate) > Date.now() ? 'Aux personnes affectées à la base, au début de l’affichage' : 'Aux personnes affectées à la base, dès la publication'}/></div>
    <p className="rounded-2xl bg-app-primary-light px-4 py-3 text-[13px] text-app-primary">{f.notify
      ? 'Une notification partira sur les téléphones des personnes affectées à la base. Les personnels de passage ne la reçoivent pas.'
      : 'Aucune notification n’est envoyée : l’information apparaît seulement dans « Annonces importantes ».'} Une information permanente convient aux informations stables (horaires, consignes) ; pour une actualité, préférez un flash info.</p>
  </div>;
  return <div className="space-y-5">
    <Field label="Nom du matériel"><input autoFocus className={inputClass} value={f.name} onChange={e => set({name: e.target.value})} placeholder="Exemple : Vidéoprojecteur"/></Field>
    <Field label="Unité détentrice"><select className={inputClass} value={f.unit || ''} onChange={e => set({unit: e.target.value || null})}>
      <option value="">Choisir une unité</option>{admin.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
    <Section title="Proposé en"><Chips id="mode" options={[['pret', 'Prêt'], ['don', 'Don'], ['both', 'Prêt ou don']]} value={f.mode} onChange={v => set({mode: v})}/></Section>
    <Section title="État"><Chips id="condition" options={[['neuf', 'Neuf'], ['bon', 'Bon état'], ['usage', 'Usagé']]} value={f.condition} onChange={v => set({condition: v})}/></Section>
    <div className="grid grid-cols-2 gap-3">
      <Field label="Catégorie"><input className={inputClass} value={f.category || ''} onChange={e => set({category: e.target.value})} placeholder="Multimédia"/></Field>
      <Field label="Quantité"><Stepper value={f.quantity ?? 1} min={1} max={10000} onChange={v => set({quantity: v})}/></Field>
    </div>
    <Field label="Description"><textarea className={inputClass + ' min-h-24'} value={f.description || ''} onChange={e => set({description: e.target.value})}/></Field>
  </div>;
}

export function ContentDrawer({panel, admin, draft, setFields, archive, restore, isArchived, remove, discard, blackout, onClose}) {
  const [kind, , rawId] = panel.key.split(':');
  const id = rawId === 'new' ? null : Number(panel.key.split(':')[1]);
  const isNew = panel.key.includes(':new:');
  const f = draft.fields;
  return <>
    <Header title={titles[kind][isNew ? 0 : 1]} subtitle="Le téléphone se met à jour à mesure que vous modifiez. Publiez quand c’est prêt." onClose={onClose}/>
    <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
      <ContentForm kind={kind} f={f} set={setFields} admin={admin} id={isNew ? null : id} blackout={blackout}/>
      <div className="flex flex-wrap gap-2 border-t border-app-border pt-5">
        {draft.op !== 'create' && draft.touched && <Button tone="soft" icon="ArrowCounterClockwise" onClick={discard}>Annuler mes modifications</Button>}
        {isNew ? <TwoStepDelete label="Supprimer le brouillon" confirm="Confirmer la suppression" onConfirm={() => { discard(); onClose(); }}/>
          : isArchived ? <Button tone="primary" icon="ArrowCounterClockwise" onClick={() => { restore(); onClose(); }}>Rétablir à la publication</Button>
          : kind === 'contacts' ? <TwoStepDelete label="Supprimer ce numéro" confirm="Supprimer à la publication" onConfirm={() => { remove(); onClose(); }}/>
          : <TwoStepDelete label={kind === 'equipment' ? 'Archiver ce matériel' : 'Archiver'} confirm="Archiver à la publication" onConfirm={() => { archive(); onClose(); }}/>}
      </div>
    </div>
  </>;
}

// Posts of the people of the base: read, then withdraw or restore.
export function PostDrawer({kind, item, moderate, onClose}) {
  return <>
    <Header title={kind === 'carpools' ? 'Trajet' : 'Petite annonce'} subtitle="Publié par une personne de la base : vous pouvez le retirer ou le rétablir." onClose={onClose}/>
    <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
      <div className="rounded-2xl border border-app-border p-4 text-[15px]">
        {kind === 'carpools' ? <><div className="text-[17px] font-semibold">{item.from} → {item.to}</div>
          <div className="text-app-text3">{new Date(item.departure).toLocaleString('fr-FR', {dateStyle: 'full', timeStyle: 'short'})}</div>
          {item.meeting && <div className="mt-1">Rendez-vous : {item.meeting}</div>}</>
          : <><div className="text-[17px] font-semibold">{item.title} <span className="text-app-primary">{item.price}</span></div><div className="text-app-text3">{item.category}</div>
            {item.description && <p className="mt-2 whitespace-pre-line text-app-text2">{item.description}</p>}</>}
        {item.report === 'reported' && <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-[13px] font-semibold text-red-700">Signalé par une personne de la base</div>}
      </div>
      <Button tone={item.hidden ? 'primary' : 'danger'} icon={item.hidden ? 'ArrowCounterClockwise' : 'Prohibit'} onClick={async () => { await moderate(); onClose(); }}>
        {item.hidden ? 'Rétablir dans l’application' : 'Retirer de l’application'}</Button>
    </div>
  </>;
}

// Base-wide booking rules: how many current bookings per person, and whether place managers are exempt.
export function BookingSettingsDrawer({value, set, onClose}) {
  return <>
    <Header title="Règles de réservation de la base" subtitle="S’appliquent à tous les lieux. Publiez pour les mettre en service." onClose={onClose}/>
    <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
      <Field label="Nombre maximum de réservations à venir par personne" hint="Une réservation ne compte plus une fois son créneau passé : la personne peut alors en faire une nouvelle.">
        <div className="flex items-center gap-4">
          <Stepper value={value.limit} min={0} max={50} onChange={v => set({limit: v})}/>
          <span className="text-[15px] text-app-text2">{value.limit === 0 ? 'Aucune limite' : 'Chacun peut avoir jusqu’à ' + (value.limit === 1 ? 'une réservation' : value.limit + ' réservations') + ' à venir en même temps.'}</span>
        </div>
      </Field>
      <div className="rounded-2xl border border-app-border px-4">
        <Toggle label="Les gestionnaires des lieux n’ont pas de limite" hint="Pour les personnes désignées gestionnaires d’au moins un lieu de la base" checked={value.managersExempt} onChange={v => set({managersExempt: v})}/>
      </div>
      <p className="text-[13px] text-app-text3">Le responsable de la base n’est jamais limité. Mettez 0 pour ne fixer aucune limite.</p>
    </div>
  </>;
}
