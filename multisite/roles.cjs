// Tells a person when they gain or lose a role on a base: a note in the app's bell, and a mail sent by n8n once the change is saved.
const {emails} = require('./store.cjs');

const support = () => process.env.MBC_SITES_SUPPORT_EMAIL || 'chap@alt155.com';

// The mail goes through n8n (Brevo), on the same instance and with the same secret as the writing assistant.
function mailer(cfg) {
  if ('mailer' in cfg) return cfg.mailer;
  const assist = require('./assistant.cjs').config(process.env);
  if (!assist) return null;
  const url = process.env.MBC_SITES_ROLES_URL || new URL('/webhook/mbc-v2-roles', assist.origin).toString();
  return async message => {
    const response = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + assist.secret}, body: JSON.stringify(message)});
    if (!response.ok) throw new Error('Envoi du mail refusé (' + response.status + ').');
  };
}

const lowerBase = name => String(name || 'votre base').replace(/^Base aérienne/, 'base aérienne');

function compose(change, base, editorUrl) {
  const where = lowerBase(base);
  const help = 'Une question ? Écrivez à ' + support() + '.';
  const start = 'Pour commencer, ouvrez ' + editorUrl + ' sur un ordinateur ou une tablette et connectez-vous avec ProConnect. La double authentification vous est demandée.';
  const texts = {
    'manager-appointed': {
      title: 'Vous êtes responsable de la ' + where,
      lead: 'L’administration centrale de Ma Base Connectée vous a nommé responsable de la ' + where + '.',
      list: ['modifier et publier le contenu de la base dans l’application : menus, actualités, agenda, lieux, numéros utiles ;',
        'nommer des rédacteurs pour vous aider ;', 'suivre les inscrits et choisir les adresses qui peuvent envoyer du contenu par mail.'],
      intro: 'Dans l’éditeur de la base, vous pouvez :', end: start},
    'manager-removed': {
      title: 'Vous n’êtes plus responsable de la ' + where,
      lead: 'L’administration centrale de Ma Base Connectée vous a retiré le rôle de responsable de la ' + where + '. Votre compte et votre inscription à la base restent actifs.',
      end: 'Si vous pensez qu’il s’agit d’une erreur, écrivez à ' + support() + '.'},
    'editor-named': {
      title: 'Vous êtes rédacteur de la ' + where,
      lead: 'Le responsable de la ' + where + ' vous a nommé rédacteur sur Ma Base Connectée.',
      list: ['modifier et publier le contenu de la base dans l’application : menus, actualités, agenda, lieux, numéros utiles.'],
      intro: 'Dans l’éditeur de la base, vous pouvez :', end: start},
    'editor-removed': {
      title: 'Vous n’êtes plus rédacteur de la ' + where,
      lead: 'Le responsable de la ' + where + ' vous a retiré le rôle de rédacteur sur Ma Base Connectée. Votre compte et votre inscription à la base restent actifs.',
      end: 'Si vous pensez qu’il s’agit d’une erreur, adressez-vous au responsable de la base ou écrivez à ' + support() + '.'}
  };
  const t = texts[change];
  const text = ['Bonjour,', t.lead, ...(t.list ? [t.intro, ...t.list.map(l => '- ' + l)] : []), t.end, ...(t.list ? [help] : []), 'L’équipe Ma Base Connectée'].join('\n\n');
  const esc = v => v.replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const html = '<p>Bonjour,</p><p>' + esc(t.lead) + '</p>' + (t.list ? '<p>' + esc(t.intro) + '</p><ul>' + t.list.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul>' : '')
    + '<p>' + esc(t.end).replace(esc(editorUrl), '<a href="' + esc(editorUrl) + '">' + esc(editorUrl) + '</a>') + '</p>'
    + (t.list ? '<p>' + esc(help) + '</p>' : '') + '<p>L’équipe Ma Base Connectée</p>';
  return {title: t.title, detail: t.lead, subject: t.title + ' sur Ma Base Connectée', text, html};
}

// Records the note in the bell now; the mail leaves after the transaction commits (user.after).
async function announce(db, cfg, user, {site, subject, change}) {
  const {rows: [base]} = await db.query('SELECT name FROM mbc_sites.site WHERE code=$1', [site]);
  const message = compose(change, base?.name, cfg.origin + '/multisite/cms/');
  await db.query(`INSERT INTO mbc_sites.inbox(site,subject,kind,source,state,title,detail) VALUES ($1,$2,'role',$3,$4,$5,$6)
    ON CONFLICT DO NOTHING`, [site, subject, change, new Date().toISOString(), message.title, message.detail]);
  const to = (await emails(db, [subject]))[subject];
  const send = mailer(cfg);
  if (!to || !send) return;
  (user.after ||= []).push(() => send({to, replyTo: support(), subject: message.subject, text: message.text, html: message.html}));
}

module.exports = {announce, compose};
