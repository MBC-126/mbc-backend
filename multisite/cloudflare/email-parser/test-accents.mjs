import worker from './worker.js';
let sent = null;
globalThis.fetch = async (url, o) => { if (url.includes('mbc-v2')) sent = JSON.parse(o.body); return {status: 200}; };
const auth = 'mx.cloudflare.net; dkim=pass; dmarc=pass header.from=intradef.gouv.fr policy.dmarc=none';
const mail = (raw, subject) => ({from: 'kevin.chapoulie@intradef.gouv.fr', to: 'n8n@mabase.app',
  headers: new Headers({from: 'kevin.chapoulie@intradef.gouv.fr', subject, 'authentication-results': auth}), raw: new Response(raw).body});
const log = console.log; console.log = () => {};
const cases = [
  ['QP UTF-8', 'Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nEnvoy=C3=A9 depuis mon appareil, carottes r=C3=A2p=C3=A9es', '[V2] Menu', 'Envoyé depuis mon appareil, carottes râpées', '[V2] Menu'],
  ['base64 UTF-8', 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from('Poulet rôti, crème brûlée').toString('base64'), '=?UTF-8?Q?[V2]_Menu_de_d=C3=A9cembre?=', 'Poulet rôti, crème brûlée', '[V2] Menu de décembre'],
  ['QP Latin-1', 'Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nG=E2teau =E0 la cr=E8me', '=?UTF-8?B?' + Buffer.from('[V2] Fête').toString('base64') + '?=', 'Gâteau à la crème', '[V2] Fête'],
];
for (const [name, raw, subject, text, title] of cases) {
  sent = null; await worker.email(mail(raw, subject), {}, {waitUntil: p => p}); await new Promise(r => setTimeout(r, 5));
  log(sent?.textPlain === text && sent?.subject === title ? 'ok ' : 'ÉCHEC ', name, JSON.stringify([sent?.subject, sent?.textPlain]));
}
