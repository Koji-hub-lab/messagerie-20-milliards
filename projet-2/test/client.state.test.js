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
  const result = state.handleFactsOk(snapshot);
  return { state, hello, publication, snapshot, result };
}

test('après facts-ok, la copie contient les 3 membres', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = state.getGroup(snapshot.group);
    assert.ok(group, 'le groupe doit exister');
    assert.equal(group.synced, true);
    assert.equal(group.revision, snapshot.revision);

    const members = group.facts.filter(f => f.predicate === 'member').map(f => f.terms[1]);
    assert.deepEqual(members.sort(), ['alice', 'bob', 'carol']);
  } finally { state.close(); }
});

test('transition muted ajoute la sourdine ; doublon ignoré', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    const muteEvent = { action: 'event', group, revision: snapshot.revision + 1, policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob' };

    const r1 = state.handleEvent(muteEvent);
    assert.equal(r1.applied, true);

    const g = state.getGroup(group);
    const muted = g.facts.filter(f => f.predicate === 'muted');
    assert.equal(muted.length, 1);
    assert.deepEqual(muted[0].terms, [group, 'bob']);

    // Rejouer le même événement (doublon de révision)
    const r2 = state.handleEvent(muteEvent);
    assert.equal(r2.applied, false);
    assert.equal(r2.reason, 'duplicate');

    // Les faits ne changent pas
    assert.equal(g.facts.filter(f => f.predicate === 'muted').length, 1);
  } finally { state.close(); }
});

test('transition kicked retire member, role et muted de la cible', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    let rev = snapshot.revision;

    // On sourdine carol d'abord pour vérifier que kicked la retire
    const muteCarol = { action: 'event', group, revision: ++rev, policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'carol' };
    assert.equal(state.handleEvent(muteCarol).applied, true);

    const kickCarol = { action: 'event', group, revision: ++rev, policy: snapshot.policy, type: 'kicked', by: 'alice', dest: 'carol' };
    assert.equal(state.handleEvent(kickCarol).applied, true);

    const g = state.getGroup(group);
    const carolMember = g.facts.some(f => f.predicate === 'member' && f.terms[1] === 'carol');
    const carolRole   = g.facts.some(f => f.predicate === 'role'   && f.terms[1] === 'carol');
    const carolMuted  = g.facts.some(f => f.predicate === 'muted'  && f.terms[1] === 'carol');
    assert.equal(carolMember, false, 'carol ne doit plus être membre');
    assert.equal(carolRole,   false, 'carol ne doit plus avoir de rôle');
    assert.equal(carolMuted,  false, 'carol ne doit plus être sourdine');
  } finally { state.close(); }
});

test('trou de révision passe le groupe en desynced', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const group = snapshot.group;
    // On saute la révision suivante
    const gapEvent = { action: 'event', group, revision: snapshot.revision + 2, policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob' };
    const result = state.handleEvent(gapEvent);
    assert.equal(result.applied, false);
    assert.equal(result.reason, 'revision-gap');
    assert.equal(result.needFacts, true);
    assert.equal(state.getGroup(group).synced, false);
  } finally { state.close(); }
});

test('modifier atelier laisse intacte la copie du groupe projet', async () => {
  const { state, snapshot } = await setupWithSnapshot();
  try {
    const atelierGroup = snapshot.group; // 'atelier'
    const projetGroup  = 'projet';

    // On crée un instantané minimal pour le groupe projet
    const projetFacts = [
      { predicate: 'member', terms: [projetGroup, 'alice'] },
      { predicate: 'member', terms: [projetGroup, 'carol'] },
    ];
    state.handleFactsOk({ group: projetGroup, revision: 1, policy: snapshot.policy, facts: projetFacts });

    // On applique un événement sur atelier
    const muteEvent = { action: 'event', group: atelierGroup, revision: snapshot.revision + 1, policy: snapshot.policy, type: 'muted', by: 'alice', dest: 'bob' };
    assert.equal(state.handleEvent(muteEvent).applied, true);

    // Le groupe projet ne doit pas avoir changé
    const projet = state.getGroup(projetGroup);
    assert.equal(projet.synced, true);
    assert.equal(projet.revision, 1);
    const membres = projet.facts.filter(f => f.predicate === 'member').map(f => f.terms[1]);
    assert.deepEqual(membres.sort(), ['alice', 'carol']);
    // Aucun fait muted dans projet
    assert.equal(projet.facts.some(f => f.predicate === 'muted'), false);
  } finally { state.close(); }
});
