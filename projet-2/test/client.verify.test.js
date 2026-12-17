'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scenario } = require('../scenario');
const { createClientState } = require('../src/client/state');

// Charge l'état jusqu'après facts-ok à partir des messages du scénario réel.
async function setupWithSnapshot() {
  const [hello, publication, snapshot] = await scenario();
  const state = createClientState();
  state.handleServerHello(hello);
  await state.handlePolicyOk(publication);
  state.handleFactsOk(snapshot);
  return { state, snapshot };
}

test('scénario complet : muted(alice) accepté rév.2, kicked(bob) incohérent rév.3', async () => {
  // Rejoue exactement les deux événements du scénario fourni.
  const [hello, publication, snapshot, muteMsg, kickMsg] = await scenario();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    await state.handlePolicyOk(publication);
    state.handleFactsOk(snapshot);
    const group = snapshot.group;

    // Révision 2 : alice sourdine bob -> alice est owner, autorisé.
    const r1 = state.handleEvent(muteMsg);
    assert.equal(r1.applied, true, 'muted par alice doit être accepté');
    assert.equal(state.getGroup(group).revision, 2);

    // Révision 3 : bob expulse carol -> bob n'a pas de rôle, refusé.
    const r2 = state.handleEvent(kickMsg);
    assert.equal(r2.applied, false);
    assert.equal(r2.reason, 'inconsistent-event');
    assert.equal(r2.needFacts, true);

    // La révision et les faits ne doivent pas avoir avancé.
    const g = state.getGroup(group);
    assert.equal(g.revision, 2, 'la révision doit rester à 2');
    assert.equal(g.synced, false, 'le groupe doit être marqué desynced');
    const carolMember = g.facts.some(f => f.predicate === 'member' && f.terms[1] === 'carol');
    assert.equal(carolMember, true, 'carol doit rester membre');
  } finally { state.close(); }
});

test('kicked par alice (owner) à la révision 3 -> accepté, carol retirée', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    let rev = snapshot.revision;

    // Révision 2 : alice sourdine bob (nécessaire pour garder les révisions consécutives)
    state.handleEvent({ action: 'event', group, revision: ++rev, policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob' });

    // Révision 3 : alice expulse carol -> autorisé (owner)
    const r = state.handleEvent({ action: 'event', group, revision: ++rev, policy: snapshot.policy, type: 'kicked', by: 'alice', dest: 'carol' });
    assert.equal(r.applied, true);
    assert.equal(state.getGroup(group).revision, rev);
    const carolMember = state.getGroup(group).facts.some(f => f.predicate === 'member' && f.terms[1] === 'carol');
    assert.equal(carolMember, false, 'carol doit avoir été retirée');
  } finally { state.close(); }
});

test('événement avec mauvaise empreinte -> rejeté, dernier état valide préservé', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    const rev = snapshot.revision;

    // Empreinte incorrecte
    const r = state.handleEvent({
      action: 'event', group, revision: rev + 1,
      policy: 'empreinte-invalide',
      type: 'muted', by: 'alice', dest: 'bob',
    });
    assert.equal(r.applied, false);
    assert.equal(r.reason, 'policy-mismatch');

    // La révision et les faits ne changent pas
    const g = state.getGroup(group);
    assert.equal(g.revision, rev);
    const members = g.facts.filter(f => f.predicate === 'member').map(f => f.terms[1]);
    assert.deepEqual(members.sort(), ['alice', 'bob', 'carol']);
  } finally { state.close(); }
});

test('événement avec révision incorrecte (trou) -> rejeté, dernier état valide préservé', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    const rev = snapshot.revision;

    // Trou : on saute rev+1 et on envoie rev+2
    const r = state.handleEvent({
      action: 'event', group, revision: rev + 2,
      policy: snapshot.policy,
      type: 'muted', by: 'alice', dest: 'bob',
    });
    assert.equal(r.applied, false);
    assert.equal(r.reason, 'revision-gap');
    assert.equal(r.needFacts, true);

    // La révision ne change pas et les faits sont intacts
    const g = state.getGroup(group);
    assert.equal(g.revision, rev);
    const members = g.facts.filter(f => f.predicate === 'member').map(f => f.terms[1]);
    assert.deepEqual(members.sort(), ['alice', 'bob', 'carol']);
  } finally { state.close(); }
});
