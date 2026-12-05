import {signPublicationReceipt} from './mail-receipt.mjs';

// Adapter for the Worker branch that has already authenticated the sender and parsed the plain-text mail.
// Routes and secrets are Worker bindings. The email never supplies a site, a URL or a credential.
export async function forwardPublication(mail,routes,privateJwk,send=fetch) {
  const sender=mail.authenticatedSender?.trim().toLowerCase();
  const recipient=mail.recipient?.trim().toLowerCase();
  if (!sender || !recipient) throw new Error('Expéditeur authentifié et destinataire requis.');
  const route=routes.find(entry=>entry.recipient===recipient && entry.sender===sender);
  if (!route) return {handled:false};
  const url=new URL(route.webhook);
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash ||
      !route.headerSecret || !/^[a-z0-9-]{1,48}$/.test(route.site)) throw new Error('Route de dépôt invalide.');
  const messageId=mail.messageId?.trim(),title=mail.subject?.trim(),body=mail.textPlain?.trim();
  if (!messageId || messageId.length>320 || !title || title.length>160 || !body || body.length>4000)
    throw new Error('Le titre ou le texte dépasse les limites du brouillon ou est vide.');
  const receipt=await signPublicationReceipt({site:route.site,sender,messageId,title,body},privateJwk);
  const response=await send(url.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+route.headerSecret},
    body:JSON.stringify({sender,messageId,title,body,receipt})});
  if (!response.ok) throw new Error('Dépôt éditorial indisponible ('+response.status+').');
  const answer=await response.json();
  if (!answer || typeof answer.id!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(answer.id))
    throw new Error('Le dépôt du brouillon n’a pas été confirmé.');
  return {handled:true,id:answer.id};
}
