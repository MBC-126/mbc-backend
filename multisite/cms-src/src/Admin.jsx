import {useCallback, useEffect, useState} from 'react';
import {motion} from 'motion/react';
import {Icon, Field, inputClass, spring} from './ui.jsx';
import {api} from './api.js';
import {Header, Button, TwoStepDelete, MailSenders} from './Drawer.jsx';

const roleNames = {manager: 'Responsable', editor: 'Rédacteur', member: 'Membre'};

// Settings behind the cog: the base's team and mail senders for its manager, and every base for the central administration.
export function AdminDrawer({site, siteName, central, tab: initialTab, toast, onClose, onTeamChange, onSitesChange}) {
  const tabs = [['team', 'Équipe'], ['mail', 'Mails'], ...(central ? [['bases', 'Toutes les bases']] : [])];
  const [tab, setTab] = useState(tabs.some(([k]) => k === initialTab) ? initialTab : 'team');
  return <>
    <Header title="Réglages de la base" subtitle={siteName} onClose={onClose}/>
    <div className="flex gap-1 border-b border-app-border px-6 py-2" role="tablist">
      {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
        className={'relative rounded-full px-3.5 py-2 text-[14px] font-semibold ' + (tab === key ? 'text-app-primary' : 'text-app-text2 hover:bg-app-surface2')}>
        {tab === key && <motion.span layoutId="admin-tab" transition={spring} className="absolute inset-0 rounded-full bg-app-primary-light"/>}
        <span className="relative">{label}</span></button>)}
    </div>
    <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
      {tab === 'team' && <Team site={site} toast={toast} onChange={onTeamChange}/>}
      {tab === 'mail' && <MailSenders site={site} toast={toast}/>}
      {tab === 'bases' && central && <Bases toast={toast} onChange={onSitesChange}/>}
    </div>
  </>;
}

// Requests to join the base, editor requests, and the people of the base with their role.
function Team({site, toast, onChange}) {
  const base = '/sites/' + site;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    const [members, requests, editors] = await Promise.all([api(base + '/members'), api(base + '/requests'), api(base + '/editor-requests').catch(() => [])]);
    setData({members, requests, editors});
  }, [base]);
  useEffect(() => { setData(null); load().catch(e => setError(e.message)); }, [load]);
  async function act(key, path, body, message) {
    setError(''); setBusy(key);
    try { await api(base + path, body); toast(message); await load(); onChange?.(); }
    catch (e) { setError(e.message); }
    finally { setBusy(''); }
  }
  async function add(e) {
    e.preventDefault();
    await act('add', '/members', {email: email.trim(), role}, role === 'editor' ? 'Rédacteur ajouté.' : 'Membre ajouté.');
    setEmail('');
  }
  if (!data) return error ? <p className="text-[15px] font-semibold text-red-600">{error}</p> : <Spinner/>;
  const waiting = data.requests.length + data.editors.length;
  return <>
    {error && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-[14px] font-semibold text-red-700">{error}</p>}
    {waiting > 0 && <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Demandes à traiter</h3>
      <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {data.requests.map(r => <Row key={'a' + r.subject} title={r.email || 'Adresse inconnue'} detail="Demande à rejoindre la base">
          <Button tone="soft" busy={busy === 'r' + r.subject} onClick={() => act('r' + r.subject, '/requests', {action: 'refuse', subject: r.subject}, 'Demande refusée.')}>Refuser</Button>
          <Button busy={busy === 'a' + r.subject} onClick={() => act('a' + r.subject, '/requests', {action: 'accept', subject: r.subject}, 'Personne ajoutée à la base.')}>Accepter</Button>
        </Row>)}
        {data.editors.map(r => <Row key={'e' + r.subject} title={r.email || 'Adresse inconnue'} detail="Demande le rôle de rédacteur">
          <Button tone="soft" busy={busy === 'er' + r.subject} onClick={() => act('er' + r.subject, '/editor-requests', {action: 'refuse', subject: r.subject}, 'Demande refusée.')}>Refuser</Button>
          <Button busy={busy === 'ea' + r.subject} onClick={() => act('ea' + r.subject, '/editor-requests', {action: 'accept', subject: r.subject}, 'Rôle de rédacteur donné.')}>Accepter</Button>
        </Row>)}
      </ul>
    </section>}
    <form onSubmit={add} className="space-y-3 rounded-3xl border border-app-border p-4">
      <h3 className="text-[16px] font-bold">Ajouter une personne</h3>
      <p className="text-[14px] text-app-text2">La personne doit s’être connectée au moins une fois à l’application avec ProConnect. Un rédacteur modifie et publie le contenu de la base ; un membre utilise l’application comme affecté de la base.</p>
      <Field label="Adresse de son compte ProConnect"><input id="team-email" type="email" required autoComplete="off" className={inputClass} value={email} onChange={e => setEmail(e.target.value)} placeholder="prenom.nom@intradef.gouv.fr"/></Field>
      <div className="flex flex-wrap items-center gap-3">
        <select id="team-role" aria-label="Rôle" value={role} onChange={e => setRole(e.target.value)} className={inputClass + ' w-auto'}>
          <option value="editor">Rédacteur</option><option value="member">Membre</option>
        </select>
        <Button type="submit" icon="UserPlus" busy={busy === 'add'} disabled={!email.trim()}>Ajouter</Button>
      </div>
    </form>
    <section className="space-y-3">
      <h3 className="text-[16px] font-bold">Personnes de la base <span className="font-semibold text-app-text3">{data.members.length}</span></h3>
      {data.members.length ? <ul className="divide-y divide-app-border rounded-2xl border border-app-border">
        {data.members.map(m => <Row key={m.subject} title={m.email || 'Compte sans adresse'} detail={roleNames[m.role]}>
          {m.role === 'member' && <Button tone="soft" busy={busy === 'p' + m.subject} onClick={() => act('p' + m.subject, '/members', {subject: m.subject, role: 'editor'}, 'Rôle de rédacteur donné.')}>Rendre rédacteur</Button>}
          {m.role === 'editor' && <Button tone="soft" busy={busy === 'd' + m.subject} onClick={() => act('d' + m.subject, '/members', {subject: m.subject, role: 'member'}, 'Rôle de rédacteur retiré.')}>Retirer le rôle</Button>}
          {m.role !== 'manager' && <TwoStepDelete label="Retirer" confirm="Retirer de la base ?" onConfirm={() => act('x' + m.subject, '/members', {subject: m.subject, role: 'revoke'}, 'Personne retirée de la base.')}/>}
        </Row>)}
      </ul> : <p className="text-[15px] text-app-text2">Personne n’est encore affecté à cette base.</p>}
      <p className="text-[13px] text-app-text3">Les responsables sont nommés par l’administration centrale.</p>
    </section>
  </>;
}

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
