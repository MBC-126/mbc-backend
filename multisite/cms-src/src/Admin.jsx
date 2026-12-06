import {useCallback, useEffect, useState} from 'react';
import {motion} from 'motion/react';
import {Icon, Field, inputClass, spring} from './ui.jsx';
import {api} from './api.js';
import {Header, Button, TwoStepDelete, MailSenders} from './Drawer.jsx';

const roleNames = {manager: 'Responsable', editor: 'Rédacteur', member: 'Membre'};

// Settings behind the cog: the base's team and its sign-ups for its manager, and every base for the central administration.
export function AdminDrawer({site, siteName, central, tab: initialTab, toast, onClose, onTeamChange, onSitesChange}) {
  const tabs = [['team', 'Équipe de gestion'], ['people', 'Inscrits'], ['mail', 'Mails'], ...(central ? [['bases', 'Toutes les bases']] : [])];
  const [tab, setTab] = useState(tabs.some(([k]) => k === initialTab) ? initialTab : 'team');
  return <>
    <Header title="Réglages de la base" subtitle={siteName} onClose={onClose}/>
    <div className="flex flex-wrap gap-1 border-b border-app-border px-6 py-2" role="tablist">
      {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
        className={'relative rounded-full px-3.5 py-2 text-[14px] font-semibold ' + (tab === key ? 'text-app-primary' : 'text-app-text2 hover:bg-app-surface2')}>
        {tab === key && <motion.span layoutId="admin-tab" transition={spring} className="absolute inset-0 rounded-full bg-app-primary-light"/>}
        <span className="relative">{label}</span></button>)}
    </div>
    <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
      {tab === 'team' && <Team site={site} toast={toast} onChange={onTeamChange}/>}
      {tab === 'people' && <People site={site} toast={toast} onChange={onTeamChange}/>}
      {tab === 'mail' && <MailSenders site={site} toast={toast}/>}
      {tab === 'bases' && central && <Bases toast={toast} onChange={onSitesChange}/>}
    </div>
  </>;
}

// Shared loading of the base's people and pending requests.
function useBasePeople(site) {
  const base = '/sites/' + site;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const [members, requests, editors] = await Promise.all([api(base + '/members'), api(base + '/requests'), api(base + '/editor-requests').catch(() => [])]);
    setData({members, requests, editors});
  }, [base]);
  useEffect(() => { setData(null); load().catch(e => setError(e.message)); }, [load]);
  return {base, data, error, setError, load};
}
function useAct(base, load, setError, toast, onChange) {
  const [busy, setBusy] = useState('');
  async function act(key, path, body, message) {
    setError(''); setBusy(key);
    try { await api(base + path, body); toast(message); await load(); onChange?.(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(''); }
  }
  return [busy, act];
}

// Who runs the base in the editor: its managers, appointed centrally, and the editors the manager names.
function Team({site, toast, onChange}) {
  const {base, data, error, setError, load} = useBasePeople(site);
  const [busy, act] = useAct(base, load, setError, toast, onChange);
  const [email, setEmail] = useState('');
  if (!data) return error ? <Alert text={error}/> : <Spinner/>;
  const managers = data.members.filter(m => m.role === 'manager'), editors = data.members.filter(m => m.role === 'editor');
  return <>
    <p className="text-[15px] text-app-text2">Les personnes qui gèrent la base dans cet éditeur. Les autres inscrits utilisent seulement l’application.</p>
    {error && <Alert text={error}/>}
    {data.editors.length > 0 && <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Demandent à devenir rédacteur</h3>
      <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {data.editors.map(r => <Row key={r.subject} title={r.email || 'Adresse inconnue'} detail="Demande en attente">
          <Button tone="soft" busy={busy === 'er' + r.subject} onClick={() => act('er' + r.subject, '/editor-requests', {action: 'refuse', subject: r.subject}, 'Demande refusée.')}>Refuser</Button>
          <Button busy={busy === 'ea' + r.subject} onClick={() => act('ea' + r.subject, '/editor-requests', {action: 'accept', subject: r.subject}, 'Rédacteur nommé.')}>Nommer rédacteur</Button>
        </Row>)}
      </ul>
    </section>}
    <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Responsables de la base</h3>
      <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {managers.map(m => <Row key={m.subject} title={m.email || 'Compte sans adresse'} detail="Gère la base, son équipe et ses réglages"/>)}
        {!managers.length && <li className="px-4 py-3 text-[14px] text-app-text2">Aucun responsable nommé.</li>}
      </ul>
      <p className="text-[13px] text-app-text3">Les responsables sont nommés par l’administration centrale.</p>
    </section>
    <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Rédacteurs <span className="font-semibold text-app-text3">{editors.length}</span></h3>
      <p className="text-[14px] text-app-text2">Un rédacteur modifie et publie le contenu de la base dans cet éditeur : menus, actualités, agenda, lieux, numéros utiles. Il n’a pas accès à ces réglages.</p>
      {editors.length > 0 && <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {editors.map(m => <Row key={m.subject} title={m.email || 'Compte sans adresse'} detail="Rédacteur">
          <TwoStepDelete label="Retirer le rôle" confirm="Retirer le rôle de rédacteur ?" onConfirm={() => act('d' + m.subject, '/members', {subject: m.subject, role: 'member'}, 'Rôle de rédacteur retiré.')}/>
        </Row>)}
      </ul>}
      <form className="space-y-3 rounded-3xl border border-app-border p-4" onSubmit={async e => { e.preventDefault(); if (await act('add', '/members', {email: email.trim(), role: 'editor'}, 'Rédacteur nommé.')) setEmail(''); }}>
        <Field label="Nommer un rédacteur" hint="Son adresse ProConnect. La personne doit s’être déjà connectée une fois à l’application ; elle est inscrite à la base si elle ne l’était pas.">
          <input id="team-email" type="email" required autoComplete="off" className={inputClass} value={email} onChange={e => setEmail(e.target.value)} placeholder="prenom.nom@intradef.gouv.fr"/>
        </Field>
        <Button type="submit" icon="UserPlus" busy={busy === 'add'} disabled={!email.trim()}>Nommer rédacteur</Button>
      </form>
    </section>
  </>;
}

const dayMs = 86400000;
const shortDate = d => new Date(d).toLocaleDateString('fr-FR', {day: 'numeric', month: 'short', year: 'numeric'});

// Everyone signed up to the base: how many, how it grows, and who. Military addresses join without approval.
function People({site, toast, onChange}) {
  const {base, data, error, setError, load} = useBasePeople(site);
  const [busy, act] = useAct(base, load, setError, toast, onChange);
  const [query, setQuery] = useState('');
  if (!data) return error ? <Alert text={error}/> : <Spinner/>;
  const now = Date.now(), all = data.members;
  const since = days => all.filter(m => m.joined_at && now - new Date(m.joined_at).getTime() < days * dayMs).length;
  const weeks = Array.from({length: 12}, (_, i) => {
    const end = now - (11 - i) * 7 * dayMs, start = end - 7 * dayMs;
    return {end, count: all.filter(m => m.joined_at && new Date(m.joined_at).getTime() >= start && new Date(m.joined_at).getTime() < end).length};
  });
  const top = Math.max(1, ...weeks.map(w => w.count));
  const undated = all.filter(m => !m.joined_at).length;
  const q = query.trim().toLowerCase();
  const shown = all.filter(m => !q || String(m.email || '').toLowerCase().includes(q));
  return <>
    {error && <Alert text={error}/>}
    <div className="grid grid-cols-3 gap-3">
      {[[all.length, 'inscrits'], ['+' + since(7), 'cette semaine'], ['+' + since(30), 'sur 30 jours']].map(([n, l]) =>
        <div key={l} className="rounded-2xl bg-app-surface2 px-4 py-3"><div className="text-[26px] font-bold tabular-nums">{n}</div><div className="text-[13px] text-app-text3">{l}</div></div>)}
    </div>
    <section className="space-y-2">
      <h3 className="text-[16px] font-bold">Nouvelles inscriptions par semaine</h3>
      <div className="flex h-28 items-end gap-1.5" role="img" aria-label={'Inscriptions des 12 dernières semaines : ' + weeks.map(w => w.count).join(', ')}>
        {weeks.map(w => <div key={w.end} className="flex flex-1 flex-col items-center justify-end gap-1">
          <span className="text-[11px] font-semibold tabular-nums text-app-text3">{w.count || ''}</span>
          <div className="w-full rounded-t-md bg-app-primary" style={{height: Math.max(2, w.count / top * 80) + 'px', opacity: w.count ? 1 : .25}}/>
        </div>)}
      </div>
      <div className="flex justify-between text-[12px] text-app-text3"><span>il y a 12 semaines</span><span>cette semaine</span></div>
      {undated > 0 && <p className="text-[13px] text-app-text3">{undated} inscription{undated > 1 ? 's' : ''} antérieure{undated > 1 ? 's' : ''} à la V2, sans date.</p>}
    </section>
    {data.requests.length > 0 && <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Inscriptions à vérifier</h3>
      <p className="text-[14px] text-app-text2">Les adresses en intradef.gouv.fr sont inscrites directement. Ces personnes utilisent une autre adresse : vérifiez qu’elles sont bien affectées à la base.</p>
      <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {data.requests.map(r => <Row key={r.subject} title={r.email || 'Adresse inconnue'} detail="Demande à s’inscrire">
          <Button tone="soft" busy={busy === 'r' + r.subject} onClick={() => act('r' + r.subject, '/requests', {action: 'refuse', subject: r.subject}, 'Inscription refusée.')}>Refuser</Button>
          <Button busy={busy === 'a' + r.subject} onClick={() => act('a' + r.subject, '/requests', {action: 'accept', subject: r.subject}, 'Personne inscrite.')}>Inscrire</Button>
        </Row>)}
      </ul>
    </section>}
    <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Liste des inscrits</h3>
      <input type="search" aria-label="Rechercher un inscrit" className={inputClass} value={query} onChange={e => setQuery(e.target.value)} placeholder="Rechercher une adresse"/>
      {shown.length ? <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {shown.slice(0, 200).map(m => <Row key={m.subject} title={m.email || 'Compte sans adresse'}
          detail={(m.role === 'member' ? 'Inscrit' : roleNames[m.role]) + (m.joined_at ? ', depuis le ' + shortDate(m.joined_at) : '')}>
          {m.role !== 'manager' && <TwoStepDelete label="Retirer" confirm="Retirer de la base ?" onConfirm={() => act('x' + m.subject, '/members', {subject: m.subject, role: 'revoke'}, 'Personne retirée de la base.')}/>}
        </Row>)}
      </ul> : <p className="text-[15px] text-app-text2">{q ? 'Aucun inscrit ne correspond.' : 'Personne n’est encore inscrit à cette base.'}</p>}
      {shown.length > 200 && <p className="text-[13px] text-app-text3">Seuls les 200 premiers sont affichés : précisez la recherche.</p>}
      <p className="text-[13px] text-app-text3">Retirer une personne la désinscrit de la base ; son compte reste actif et elle peut se réinscrire depuis l’application.</p>
    </section>
  </>;
}

const Alert = ({text}) => <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-[14px] font-semibold text-red-700">{text}</p>;

// Central administration: create and open bases, appoint and remove their managers.
function Bases({toast, onChange}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [draft, setDraft] = useState({code: '', name: ''});
  const [emails, setEmails] = useState({});
  const load = useCallback(async () => setData(await api('/directory')), []);
  useEffect(() => { load().catch(e => setError(e.message)); }, [load]);
  async function act(key, body, message) {
    setError(''); setBusy(key);
    try { await api('/directory', body); toast(message); await load(); onChange?.(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(''); }
  }
  if (!data) return error ? <p className="text-[15px] font-semibold text-red-600">{error}</p> : <Spinner/>;
  return <>
    {error && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-[14px] font-semibold text-red-700">{error}</p>}
    {data.sites.map(s => {
      const managers = data.managers.filter(m => m.site === s.code), candidates = data.candidates.filter(c => c.site === s.code);
      return <section key={s.code} className="space-y-3 rounded-3xl border border-app-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="text-[16px] font-bold">{s.name}</h3><span className="text-[13px] text-app-text3">Code {s.code}</span></div>
          <div className="flex items-center gap-2">
            <span className={'rounded-full px-2.5 py-1 text-[12px] font-bold ' + (s.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-app-text2')}>{s.active ? 'Ouverte' : 'En préparation'}</span>
            <Button tone="soft" busy={busy === 'o' + s.code} onClick={() => act('o' + s.code, {action: s.active ? 'suspend' : 'open', code: s.code}, s.active ? 'Base suspendue : elle n’apparaît plus dans l’application.' : 'Base ouverte dans l’application.')}>{s.active ? 'Suspendre' : 'Ouvrir'}</Button>
          </div>
        </div>
        <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
          {managers.map(m => <Row key={m.subject} title={m.email || 'Compte sans adresse'} detail="Responsable">
            <TwoStepDelete label="Retirer" confirm="Retirer ce responsable ?" onConfirm={() => act('m' + m.subject, {action: 'remove-manager', code: s.code, subject: m.subject}, 'Responsable retiré.')}/>
          </Row>)}
          {candidates.map(c => <Row key={'c' + c.subject} title={c.email || 'Adresse inconnue'} detail="Demande à gérer la base">
            <Button tone="soft" busy={busy === 'd' + c.subject} onClick={() => act('d' + c.subject, {action: 'decline-manager', code: s.code, subject: c.subject}, 'Demande refusée.')}>Refuser</Button>
            <Button busy={busy === 'a' + c.subject} onClick={() => act('a' + c.subject, {action: 'appoint', code: s.code, subject: c.subject}, 'Responsable nommé.')}>Nommer</Button>
          </Row>)}
          {!managers.length && !candidates.length && <li className="px-4 py-3 text-[14px] text-app-text2">Aucun responsable nommé.</li>}
        </ul>
        <form className="flex flex-wrap gap-2" onSubmit={async e => { e.preventDefault(); if (await act('n' + s.code, {action: 'appoint-email', code: s.code, email: emails[s.code] || ''}, 'Responsable nommé.')) setEmails(v => ({...v, [s.code]: ''})); }}>
          <input type="email" required aria-label={'Adresse du responsable à nommer pour ' + s.name} className={inputClass + ' min-w-0 flex-1'} placeholder="Adresse ProConnect du responsable"
            value={emails[s.code] || ''} onChange={e => setEmails(v => ({...v, [s.code]: e.target.value}))}/>
          <Button type="submit" icon="UserPlus" busy={busy === 'n' + s.code} disabled={!(emails[s.code] || '').trim()}>Nommer</Button>
        </form>
      </section>;
    })}
    <form className="space-y-3 rounded-3xl border border-dashed border-app-border p-4" onSubmit={async e => { e.preventDefault(); if (await act('create', {action: 'create', code: draft.code.trim(), name: draft.name.trim()}, 'Base créée en préparation.')) setDraft({code: '', name: ''}); }}>
      <h3 className="text-[16px] font-bold">Créer une base</h3>
      <p className="text-[14px] text-app-text2">Elle reste en préparation, invisible dans l’application, jusqu’à ce que vous l’ouvriez.</p>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
        <Field label="Code" hint="Minuscules, chiffres et tirets"><input required pattern="[a-z0-9-]{1,48}" className={inputClass} value={draft.code} onChange={e => setDraft(d => ({...d, code: e.target.value.toLowerCase()}))} placeholder="ba709"/></Field>
        <Field label="Nom"><input required className={inputClass} value={draft.name} onChange={e => setDraft(d => ({...d, name: e.target.value}))} placeholder="Base aérienne 709 · Cognac-Châteaubernard"/></Field>
      </div>
      <Button type="submit" icon="Plus" busy={busy === 'create'} disabled={!draft.code.trim() || !draft.name.trim()}>Créer en préparation</Button>
    </form>
  </>;
}

function Row({title, detail, children}) {
  return <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <div className="min-w-0"><div className="truncate text-[15px] font-semibold">{title}</div><div className="text-[13px] text-app-text3">{detail}</div></div>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </li>;
}

const Spinner = () => <div className="grid place-items-center py-10"><span className="h-6 w-6 animate-spin rounded-full border-2 border-app-primary border-r-transparent"/></div>;
