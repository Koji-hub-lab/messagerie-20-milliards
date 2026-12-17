'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scenario } = require('../scenario');
const { createClientState } = require('../src/client/state');

// Charge l'état complet jusqu'après facts-ok (user = bob, groupe atelier, révision 1).
async function setupWithSnapshot() {
  const [hello, publication, snapshot] = await scenario();
  const state = createClientState();
  state.handleServerHello(hello);
  await state.handlePolicyOk(publication);
  state.handleFactsOk(snapshot);
  return { state, snapshot };
}

test('why gbroadcast à la révision 1 -> Autorisé', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const r = state.why('gbroadcast', snapshot.group);
    assert.equal(r.available, true);
    assert.equal(r.allowed, true);
    assert.equal(r.revision, snapshot.revision);
    assert.equal(r.text, `Autorisé (révision ${snapshot.revision})`);
  } finally { state.close(); }
});

test('why gbroadcast après muted à la révision 2 -> Refusé sourdine', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    // bob (l'utilisateur connecté) est sourdine par alice
    state.handleEvent({
      action: 'event', group, revision: snapshot.revision + 1,
      policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob',
    });
    const rev = snapshot.revision + 1;
    const r = state.why('gbroadcast', group);
    assert.equal(r.available, true);
    assert.equal(r.allowed, false);
    assert.equal(r.revision, rev);
    assert.equal(r.reason, 'vous êtes en sourdine dans ce groupe.');
    assert.equal(r.text, `Refusé (révision ${rev}) : vous êtes en sourdine dans ce groupe.`);
  } finally { state.close(); }
});

test('why avant facts-ok -> décision indisponible', async () => {
  const [hello, publication] = await scenario();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    await state.handlePolicyOk(publication);
    // facts-ok non reçu : le groupe n'existe pas
    const r = state.why('gbroadcast', 'atelier');
    assert.equal(r.available, false);
    assert.equal(r.text, 'décision indisponible');
  } finally { state.close(); }
});

test('why après un trou de révision -> décision indisponible', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    // Trou : on saute directement à revision + 2
    state.handleEvent({
      action: 'event', group, revision: snapshot.revision + 2,
      policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob',
    });
    // groupe.synced est maintenant false
    const r = state.why('gbroadcast', group);
    assert.equal(r.available, false);
    assert.equal(r.text, 'décision indisponible');
  } finally { state.close(); }
});

test('why deliver (données privées) -> décision indisponible', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    // deliver dépend de blocked(dest, user), information privée absente
    const r = state.why('deliver', snapshot.group);
    assert.equal(r.available, false);
    assert.equal(r.text, 'décision indisponible');
  } finally { state.close(); }
});
