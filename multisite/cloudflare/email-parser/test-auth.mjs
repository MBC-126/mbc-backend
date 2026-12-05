// Unit check of the worker's acceptance rule, with Cloudflare-style headers.
import worker from './worker.js';
const calls = [];
globalThis.fetch = async (url, o) => { calls.push(url); return {status: 200}; };
const make = (from, hdrFrom, auth) => ({from, to: 'n8n@mabase.app',
  headers: new Headers({from: hdrFrom, subject: '[V2] test', ...(auth ? {'authentication-results': auth} : {})}),
  raw: new Response('Content-Type: text/plain\r\n\r\nbonjour').body});
const ctx = {waitUntil: p => p};
const good = 'mx.cloudflare.net; dkim=pass header.i=@intradef.gouv.fr; dmarc=pass header.from=intradef.gouv.fr policy.dmarc=none; spf=pass smtp.mailfrom=kevin.chapoulie@intradef.gouv.fr';
const cases = [
  ['vrai mail', make('kevin.chapoulie@intradef.gouv.fr', '"CHAPOULIE Kevin" <kevin.chapoulie@intradef.gouv.fr>', good), 1],
  ['DMARC échoué', make('kevin.chapoulie@intradef.gouv.fr', 'kevin.chapoulie@intradef.gouv.fr', good.replace('dmarc=pass', 'dmarc=fail')), 0],
  ['sans en-tête', make('kevin.chapoulie@intradef.gouv.fr', 'kevin.chapoulie@intradef.gouv.fr', null), 0],
  ['DMARC d’un autre domaine', make('kevin.chapoulie@intradef.gouv.fr', 'kevin.chapoulie@intradef.gouv.fr', good.replace('header.from=intradef.gouv.fr', 'header.from=pirate.fr')), 0],
  ['adresse affichée différente', make('kevin.chapoulie@intradef.gouv.fr', 'autre@pirate.fr', good), 0],
  ['faux en-tête ajouté après', make('kevin.chapoulie@intradef.gouv.fr', 'kevin.chapoulie@intradef.gouv.fr', 'mx.cloudflare.net; dmarc=fail header.from=intradef.gouv.fr, mx.cloudflare.net; dmarc=pass header.from=intradef.gouv.fr'), 0],
  ['non autorisé', make('x@intradef.gouv.fr', 'x@intradef.gouv.fr', good.replace(/kevin.chapoulie/g, 'x')), 0],
];
const log = console.log; console.log = () => {};
for (const [name, msg, expected] of cases) { calls.length = 0; await worker.email(msg, {}, ctx); await new Promise(r => setTimeout(r, 5)); log((calls.length >= expected && (expected ? calls.length : !calls.length)) ? 'ok ' : 'ÉCHEC ', name, calls.length); }
