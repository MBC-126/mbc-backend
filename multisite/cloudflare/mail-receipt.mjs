// Call only after the existing Worker has authenticated and allowlisted the sender.
export async function signMailReceipt({ site, sender, messageId }, privateJwk, now = Date.now()) {
  const timestamp = Math.floor(now / 1000);
  const payload = JSON.stringify(['mbc-menu-v1', site, sender, messageId, timestamp]);
  const key = await crypto.subtle.importKey('jwk', privateJwk, 'Ed25519', false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(payload)));
  const signature = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return {timestamp, signature};
}

// Use the normalized subject and plain text sent to n8n. The signature binds both to this site.
export async function signPublicationReceipt({site,sender,messageId,title,body},privateJwk,now=Date.now()) {
  const timestamp=Math.floor(now/1000);
  const payload=JSON.stringify(['mbc-publication-v1',site,sender.trim().toLowerCase(),messageId.trim(),timestamp,title.trim(),body.trim()]);
  const key=await crypto.subtle.importKey('jwk',privateJwk,'Ed25519',false,['sign']);
  const signature=await crypto.subtle.sign('Ed25519',key,new TextEncoder().encode(payload));
  return {timestamp,signature:btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')};
}
