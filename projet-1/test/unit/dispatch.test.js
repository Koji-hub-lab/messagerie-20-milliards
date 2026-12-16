'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Policy } = require('../../src/common/policy/policy');
const { DOMAIN } = require('../../src/common/policy/domain');
const { initializeGroup, dispatch } = require('../../src/server/server');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../src/common/policy/chat.dl'), 'utf8');
const OK = { status: 'ok' };
const INVALID = { status: 'invalid-request' };

function assertDenied(reply, policy, expectedReasonCodes = []) {
  assert.equal(reply.status, 'denied');
  assert.equal(reply.code, 'not-allowed');
  assert.equal(reply.policy, String(policy.fingerprint));
  assert.deepEqual((reply.reasons ?? []).map(r => r.code), expectedReasonCodes);
}

describe('dispatch : de la commande à l’effet', function () {
  let policy;
  let groups;

  before(async function () { policy = await Policy.load(DOMAIN, SOURCE); });
  after(function () { policy.close(); });
  beforeEach(function () { groups = initializeGroup(); }); // état neuf avant chaque test

  // Envoie une commande au nom de `user` ; le champ sender est ajouté automatiquement.
  const run = (user, command) => dispatch(user, { sender: user, ...command }, policy, groups);

  describe('validation de la forme', function () {
    it('refuse un sender qui n’est pas celui de la connexion', function () {
      const reply = dispatch('bob', { sender: 'alice', action: 'members', group: 'atelier' }, policy, groups);
      assert.deepEqual(reply, INVALID);
    });
    it('refuse une action inconnue ou piégée', function () {
      assert.deepEqual(run('bob', { action: 'teleport', group: 'atelier' }), INVALID);
      assert.deepEqual(run('bob', { action: 'constructor', group: 'atelier' }), INVALID);
    });
    it('refuse un groupe manquant', function () {
      assert.deepEqual(run('bob', { action: 'members' }), INVALID);
    });
    it('refuse kick sans dest ou sans reason, ou avec un compte inconnu', function () {
      assert.deepEqual(run('alice', { action: 'kick', group: 'atelier', reason: 'x' }), INVALID);
      assert.deepEqual(run('alice', { action: 'kick', group: 'atelier', dest: 'bob' }), INVALID);
      assert.deepEqual(run('alice', { action: 'kick', group: 'atelier', dest: 'zoe', reason: 'x' }), INVALID);
    });
    it('refuse gbroadcast sans msg', function () {
      assert.deepEqual(run('alice', { action: 'gbroadcast', group: 'atelier' }), INVALID);
    });
  });

  describe('refus : aucun effet', function () {
    it('un refus de la politique ne change rien', function () {
      const before = structuredClone(groups);
      assertDenied(run('bob', { action: 'kick', group: 'atelier', dest: 'alice', reason: 'x' }), policy, ['rank-required']);
      assertDenied(run('carol', { action: 'gbroadcast', group: 'atelier', msg: 'coucou' }), policy, []);
      assert.deepEqual(groups, before);
    });
  });

  describe('groupes indépendants', function () {
    it('cgroupe : crée un groupe, refuse un doublon sans le modifier', function () {
      assert.deepEqual(run('bob', { action: 'cgroupe', group: 'projet' }), OK);
      assert.deepEqual([...groups.get('projet').members], [['bob', 'owner']]);
      assertDenied(run('bob', { action: 'cgroupe', group: 'projet' }), policy, []);
      assert.deepEqual([...groups.get('projet').members], [['bob', 'owner']]);
    });

    it('la même commande donne des décisions différentes selon le groupe', function () {
      run('bob', { action: 'cgroupe', group: 'projet' });
      const inAtelier = run('alice', { action: 'gbroadcast', group: 'atelier', msg: 'Bonjour' });
      const inProjet = run('alice', { action: 'gbroadcast', group: 'projet', msg: 'Bonjour' });
      assert.deepEqual(inAtelier, { status: 'delivered' });
      assertDenied(inProjet, policy, []);
    });

    it('chaque groupe garde ses propres messages', function () {
      run('bob', { action: 'cgroupe', group: 'projet' });
      run('alice', { action: 'gbroadcast', group: 'atelier', msg: 'Bonjour' });
      assert.equal(groups.get('atelier').messages.length, 1);
      assert.equal(groups.get('projet').messages.length, 0);
    });
  });

  describe('consultations', function () {
    it('members, msgs et states renvoient les données du groupe', function () {
      run('alice', { action: 'gbroadcast', group: 'atelier', msg: 'Bonjour' });
      assert.deepEqual(run('bob', { action: 'members', group: 'atelier' }), {
        status: 'ok',
        members: [
          { name: 'alice', role: 'owner' },
          { name: 'bob', role: 'member' },
        ],
      });
      assert.deepEqual(run('bob', { action: 'msgs', group: 'atelier' }),
        { status: 'ok', messages: [{ sender: 'alice', msg: 'Bonjour' }] });
      assert.equal(run('bob', { action: 'states', group: 'atelier' }).status, 'ok');
    });
    it('sont refusées à un extérieur', function () {
      assertDenied(run('carol', { action: 'members', group: 'atelier' }), policy, []);
    });
  });

  describe('invitation puis entrée', function () {
    it('suit la séquence refus, invitation, entrée, invitation consommée', function () {
      const join = { action: 'join', group: 'atelier' };
      const invite = { action: 'invite', group: 'atelier', dest: 'carol' };
      const atelier = groups.get('atelier');

      assertDenied(run('carol', join), policy, ['invitation-required']); // pas invitée
      assert.deepEqual(run('bob', invite), OK);
      assert.equal(atelier.members.has('carol'), false);                 // invitée, pas membre
      assertDenied(run('bob', invite), policy, ['already-invited']);     // déjà invitée
      assert.deepEqual(run('carol', join), OK);
      assert.equal(atelier.invited.has('carol'), false);                 // invitation consommée
      assert.equal(atelier.members.get('carol'), 'member');
      assert.deepEqual(run('carol', { action: 'leave', group: 'atelier' }), OK);
      assertDenied(run('carol', join), policy, ['invitation-required']); // il faut une nouvelle invitation
    });
  });

  describe('modération', function () {
    it('leave : le propriétaire ne peut pas partir', function () {
      assertDenied(run('alice', { action: 'leave', group: 'atelier' }), policy, []);
      assert.equal(groups.get('atelier').members.has('alice'), true);
    });

    it('kick : retire le membre, l’inscrit dans states, ne le bannit pas', function () {
      const kick = { action: 'kick', group: 'atelier', dest: 'bob', reason: 'Hors sujet' };
      assert.deepEqual(run('alice', kick), OK);
      assert.deepEqual(run('alice', { action: 'members', group: 'atelier' }), {
        status: 'ok',
        members: [{ name: 'alice', role: 'owner' }],
      });
      const { events } = run('alice', { action: 'states', group: 'atelier' });
      assert.deepEqual(events.at(-1), {
        type: 'kicked',
        user: 'bob',
        by: 'alice',
        reason: 'Hors sujet',
        policy: String(policy.fingerprint),
      });
      assert.equal(groups.get('atelier').banned.has('bob'), false);
    });

    it('ban : retire des membres et des invités, bloque join, unban ne rétablit rien', function () {
      const atelier = groups.get('atelier');
      atelier.invited.add('bob');
      assert.deepEqual(run('alice', { action: 'ban', group: 'atelier', dest: 'bob', reason: 'Règle enfreinte' }), OK);
      assert.equal(atelier.members.has('bob'), false);
      assert.equal(atelier.invited.has('bob'), false);
      assert.equal(atelier.banned.has('bob'), true);

      atelier.invited.add('bob');                                        // invitation artificielle
      assertDenied(run('bob', { action: 'join', group: 'atelier' }), policy, []); // le ban prime
      atelier.invited.delete('bob');
//npm run client -- alice '{"action":"promote","group":"atelier","dest":"bob"}'
//npm run client -- bob '{"action":"kick","group":"atelier","dest":"alice","reason":"test"}'
//npm run client -- bob '{"action":"block","dest":"alice"}'
      assert.deepEqual(run('alice', { action: 'unban', group: 'atelier', dest: 'bob' }), OK);
      assert.equal(atelier.banned.has('bob'), false);
      assert.equal(atelier.members.has('bob'), false);                   // pas réintégré
      assert.equal(atelier.invited.has('bob'), false);                   // pas réinvité
//npm run client -- alice '{"action":"can","what":"kick","group":"atelier","dest":"bob","reason":"test"}'
//npm run client -- alice '{"action":"members","group":"atelier"}'
      assertDenied(run('bob', { action: 'join', group: 'atelier' }), policy, ['invitation-required']);
    });
  });
});