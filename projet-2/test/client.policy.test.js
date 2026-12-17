'use strict';
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scenario } = require('../scenario');
const { createClientState } = require('../src/client/state');

// Récupère les messages réels une seule fois pour tous les tests.
async function getMsgs() {
  const [hello, publication] = await scenario();
  return { hello, publication };
}

test('politique intacte acceptée', async () => {
  const { hello, publication } = await getMsgs();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    const result = await state.handlePolicyOk(publication);
    assert.equal(result.ok, true);
    assert.ok(state.getPolicy(), 'la politique doit être chargée');
    assert.equal(state.getPolicyError(), null);
  } finally { state.close(); }
});

test('source modifié sans mettre à jour sha256 -> refusé (sha256-mismatch)', async () => {
  const { hello, publication } = await getMsgs();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    // On change un caractère dans le source sans recalculer sha256
    const tampered = { ...publication, source: publication.source.replace('allow', 'Allow') };
    const result = await state.handlePolicyOk(tampered);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'sha256-mismatch');
    assert.equal(state.getPolicy(), null);
  } finally { state.close(); }
});

test('source valide avec sha256 recalculé mais annonce server-hello inchangée -> refusé (version-mismatch)', async () => {
  const { hello, publication } = await getMsgs();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    // Texte différent avec son propre sha256 cohérent, mais fingerprint inchangée dans l'annonce
    const altSource = publication.source + '\n';
    const altSha256 = createHash('sha256').update(altSource, 'utf8').digest('hex');
    // La fingerprint du moteur sur ce texte sera différente de celle annoncée dans server-hello,
    // mais ici on force aussi une fingerprint différente dans le message pour déclencher version-mismatch.
    const tampered = { ...publication, source: altSource, sha256: altSha256, fingerprint: 'fausse-empreinte' };
    const result = await state.handlePolicyOk(tampered);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'version-mismatch');
    assert.equal(state.getPolicy(), null);
  } finally { state.close(); }
});

test('domain incomplet (prédicat manquant) -> refusé (load-error)', async () => {
  const { hello, publication } = await getMsgs();
  const state = createClientState();
  try {
    state.handleServerHello(hello);
    // On retire un prédicat du domain pour provoquer une erreur au chargement
    const badDomain = {
      ...publication.domain,
      predicates: publication.domain.predicates.filter(([name]) => name !== 'allow'),
    };
    // Il faut que sha256 et fingerprint restent cohérentes avec l'annonce
    // donc on repart d'une publication intacte et on ne change que domain
    const tampered = { ...publication, domain: badDomain };
    const result = await state.handlePolicyOk(tampered);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'load-error');
    assert.equal(state.getPolicy(), null);
  } finally { state.close(); }
});
