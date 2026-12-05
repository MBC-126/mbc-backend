const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const workflow = require('../n8n/menus-pilote.json');
const reference = require('../n8n/flux-mail-reference.json');
const { ingest, hash } = require('../store.cjs');

const sample = {type:'MENU', data:{date:'2026-11-26', entree:'Carottes', plat:'Ravioles', dessert:'Poire'}};
const envelope = {subject:'Menu du jeudi', textPlain:'Ravioles pour le déjeuner', from:'mess@intradef.gouv.fr',
  messageId:'<test-fictif>', receipt:{timestamp:Math.floor(Date.now()/1000), signature:'a'.repeat(86)}};
const gemini = (value) => ({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(value)}]}}]});

// Execute the pilot's exported Code nodes. Both Gemini calls and network delivery are simulated.
function extract(body, intent, menus) {
  let items = [{json:{body}}];
  const outputs = new Map();
  for (const node of workflow.nodes) {
    if (node.type === 'n8n-nodes-base.code') {
      const run = new Function('$input', '$', node.parameters.jsCode);
      items = run({first:()=>items[0],all:()=>items}, name=>({first:()=>outputs.get(name)[0]}));
    } else if (node.name === 'Envoi vers Gemini1') {
      const parts = items[0].json.geminiBody_IA1.contents[0].parts;
      assert.ok(parts.some(part=>part.text?.includes(body.textPlain)));
      items = [{json:{data:JSON.stringify(gemini(intent))}}];
    } else if (node.name === 'Appel IA 2') {
      items = [{json:gemini(menus)}];
    }
    outputs.set(node.name, structuredClone(items));
  }
  return items.map(i=>i.json);
}

test('Exports inactifs, sans données épinglées ni référence de credential de production', () => {
  for (const w of [workflow,reference]) {
    assert.equal(w.active,false);
    assert.deepEqual(w.pinData,{});
    assert.ok(w.nodes.every(n=>!n.credentials && !n.webhookId));
    assert.ok(!JSON.stringify(w).includes('api.mabase.app'));
  }
  assert.equal(reference.nodes.length,47);
  workflow.nodes.slice(0,-1).forEach((node,i)=>{
    assert.deepEqual(workflow.connections[node.name].main,[[{node:workflow.nodes[i+1].name,type:'main',index:0}]]);
  });
  assert.equal(workflow.nodes[0].parameters.authentication,'headerAuth');
  assert.equal(workflow.nodes.at(-1).parameters.url,'https://preproduction.invalid/multisite/mail/menus');
});

test('Le flux refuse les modifications, suppressions, événements, lots mixtes et enveloppes incomplètes', () => {
  for (const intent of [{operation:'DELETE',category:'MENU'},{operation:'UPDATE',category:'MENU'},
    {operation:'CREATE',category:'EVENT'},{operation:'CREATE',category:'ANNOUNCEMENT'}]) {
    assert.throws(()=>extract(envelope,intent,[sample]),/hors périmètre/);
  }
  const create = {operation:'CREATE',category:'MENU'};
  assert.throws(()=>extract(envelope,create,[sample,{type:'EVENT'}]),/hors périmètre/);
  assert.throws(()=>extract(envelope,create,[sample,sample]),/répétée/);
  assert.throws(()=>extract({...envelope,messageId:undefined},create,[sample]),/Enveloppe/);
});

test('Mail signé → code n8n exporté → deux brouillons PostgreSQL, même après rejeu', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { signMailReceipt } = await import('../cloudflare/mail-receipt.mjs');
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const bearer = randomBytes(32).toString('base64url');
  const receipt = await signMailReceipt({site:'a',sender:envelope.from,messageId:envelope.messageId},privateKey.export({format:'jwk'}));
  const second = {type:'MENU',data:{...sample.data,date:'2026-11-27',sender:'autre@example.invalid',site:'b'}};
  const batch = extract({...envelope,receipt},{operation:'CREATE',category:'MENU'},[sample,second]);
  const db = new PGlite();
  try {
    await db.exec(readFileSync(join(__dirname,'../schema.sql'),'utf8'));
    await db.query("INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base fictive')");
    await db.query("INSERT INTO mbc_sites.mail_source VALUES ($1,'a',$2,$3,true)",[hash(bearer),envelope.from,publicKey.export({format:'jwk'}).x]);
    for (const draft of [...batch,...batch]) {
      assert.deepEqual(Object.keys(draft).sort(), ['courses','date','meal','messageId','receipt','sender']);
      await db.transaction(tx=>ingest(tx,'Bearer '+bearer,draft));
    }
    const {rows} = await db.query('SELECT site,meal,status FROM mbc_sites.draft ORDER BY menu_date');
    assert.deepEqual(rows,Array(2).fill({site:'a',meal:'Carottes\nRavioles\nPoire',status:'pending'}));
    // The structure goes with the text, so the app shows starter, main course and dessert apart.
    const {rows:[structured]} = await db.query('SELECT courses FROM mbc_sites.draft ORDER BY menu_date LIMIT 1');
    assert.deepEqual([structured.courses.entree,structured.courses.plat,structured.courses.dessert],['Carottes','Ravioles','Poire']);
    assert.deepEqual((await db.query('SELECT * FROM mbc_sites.menu')).rows,[]);
  } finally { await db.close(); }
});
