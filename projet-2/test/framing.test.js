'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scenario } = require('../scenario');
const { createClientState } = require('../src/client/state');
const { createFramer } = require('../src/client/framing');

// Applique la liste de messages dans l'ordre sur un état client neuf.
// Retourne le groupe 'atelier' après traitement.
async function replayMessages(msgs) {
  const state = createClientState();
  for (const msg of msgs) {
    switch (msg.action) {
      case 'server-hello': state.handleServerHello(msg); break;
      case 'policy-ok':   await state.handlePolicyOk(msg); break;
      case 'facts-ok':    state.handleFactsOk(msg); break;
      case 'event':       state.handleEvent(msg); break;
    }
  }
  const group = state.getGroup('atelier');
  state.close();
  return group;
}

// Collecte les messages émis par un framer à partir d'une liste de chunks.
async function collectViaFramer(chunks) {
  const received = [];
  const framer = createFramer(msg => received.push(msg));
  for (const chunk of chunks) framer.push(chunk);
  return received;
}

test('ligne JSON coupée en deux paquets TCP -> même état que rejeu ligne par ligne', async () => {
  const msgs = await scenario();
  const groupRef = await replayMessages(msgs);

  // Sérialise toutes les lignes du scénario en une seule chaîne NDJSON
  const ndjson = msgs.map(m => JSON.stringify(m)).join('\n') + '\n';

  // Coupe au milieu de la première ligne JSON (simule un paquet TCP tronqué)
  const milieu = Math.floor(ndjson.indexOf('\n') / 2);
  const chunks = [ndjson.slice(0, milieu), ndjson.slice(milieu)];

  const parsed = await collectViaFramer(chunks);
  const groupFragmente = await replayMessages(parsed);

  // Les deux états doivent être identiques
  assert.equal(parsed.length, msgs.length, 'tous les messages doivent être parsés');
  assert.deepEqual(groupFragmente.revision, groupRef.revision);
  assert.deepEqual(groupFragmente.facts, groupRef.facts);
  assert.deepEqual(groupFragmente.synced, groupRef.synced);
});

test('deux lignes JSON dans un seul paquet TCP -> même état que rejeu ligne par ligne', async () => {
  const msgs = await scenario();
  const groupRef = await replayMessages(msgs);

  // Envoie toutes les lignes d'un coup dans un seul chunk
  const toutEnUn = msgs.map(m => JSON.stringify(m)).join('\n') + '\n';
  const parsed = await collectViaFramer([toutEnUn]);
  const groupFusionné = await replayMessages(parsed);

  assert.equal(parsed.length, msgs.length, 'tous les messages doivent être parsés');
  assert.deepEqual(groupFusionné.revision, groupRef.revision);
  assert.deepEqual(groupFusionné.facts, groupRef.facts);
  assert.deepEqual(groupFusionné.synced, groupRef.synced);
});

test('ligne JSON coupée après le { -> reconstituée correctement', async () => {
  // Cas extrême : on coupe au 3e caractère de la première ligne
  const msgs = await scenario();
  const ndjson = msgs.map(m => JSON.stringify(m)).join('\n') + '\n';
  const chunks = [ndjson.slice(0, 3), ndjson.slice(3)];
  const parsed = await collectViaFramer(chunks);
  assert.equal(parsed.length, msgs.length);
  assert.deepEqual(parsed[0], msgs[0]);
});
