'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { Policy } = require('../../src/common/policy/policy');
const { DOMAIN } = require('../../src/common/policy/domain');

let policy;
before(async () => {
  const source = await readFile(path.join(__dirname, '../../src/common/policy/chat.dl'), 'utf8');
  policy = await Policy.load(DOMAIN, source);
});
after(() => policy.close());

// --- petits constructeurs de faits ---
const group = (g) => ({ predicate: 'group', terms: [g] });
const member = (g, u) => ({ predicate: 'member', terms: [g, u] });
const role = (g, u, r) => ({ predicate: 'role', terms: [g, u, r] });
const muted = (g, u) => ({ predicate: 'muted', terms: [g, u] });
const banned = (g, u) => ({ predicate: 'banned', terms: [g, u] });
const invited = (g, u) => ({ predicate: 'invited', terms: [g, u] });
const setting = (g, k, v) => ({ predicate: 'setting', terms: [g, k, v] });
const blocked = (u, d) => ({ predicate: 'blocked', terms: [u, d] });

// atelier : alice owner, bob et carol membres. `overrides` remplace le rôle d'un utilisateur.
function atelier(overrides = {}, extra = []) {
  const roles = { alice: 'owner', bob: 'member', carol: 'member', ...overrides };
  const facts = [group('atelier')];
  for (const [u, r] of Object.entries(roles)) facts.push(member('atelier', u), role('atelier', u, r));
  return [...facts, ...extra];
}

// atelier2 : 2 membres seulement (alice owner, bob membre), carol est hors groupe.
function atelier2(extra = []) {
  return [
    group('atelier'),
    member('atelier', 'alice'), role('atelier', 'alice', 'owner'),
    member('atelier', 'bob'), role('atelier', 'bob', 'member'),
    ...extra,
  ];
}

const ask = (user, action, dest = '-') => ({ user, action, group: 'atelier', dest });
const allowed = (req, facts) => policy.decide(req, facts).allowed;

test('promote : owner promeut un membre, mais pas deux fois', () => {
  assert.equal(allowed(ask('alice', 'promote', 'bob'), atelier()), true);
  assert.equal(allowed(ask('alice', 'promote', 'bob'), atelier({ bob: 'admin' })), false);
});
test('promote : un admin ne peut pas promouvoir', () => {
  assert.equal(allowed(ask('bob', 'promote', 'carol'), atelier({ bob: 'admin' })), false);
});
test('demote : seulement un admin, jamais l\'owner ni un membre', () => {
  assert.equal(allowed(ask('alice', 'demote', 'bob'), atelier({ bob: 'admin' })), true);
  assert.equal(allowed(ask('alice', 'demote', 'alice'), atelier()), false);
  assert.equal(allowed(ask('alice', 'demote', 'carol'), atelier()), false);
});
test('mute : rang strictement supérieur', () => {
  const f = atelier({ bob: 'admin' });
  assert.equal(allowed(ask('bob', 'mute', 'carol'), f), true);
  assert.equal(allowed(ask('bob', 'mute', 'alice'), f), false);
  assert.equal(allowed(ask('bob', 'mute', 'carol'), atelier({ bob: 'admin' }, [muted('atelier', 'carol')])), false); // déjà muette
});
test('unmute : admin oui, simple membre non, sourdine inexistante non', () => {
  const f = atelier({ bob: 'admin' }, [muted('atelier', 'carol')]);
  assert.equal(allowed(ask('bob', 'unmute', 'carol'), f), true);
  assert.equal(allowed(ask('bob', 'unmute', 'carol'), atelier({ bob: 'admin' })), false);
  assert.equal(allowed(ask('carol', 'unmute', 'bob'), atelier({}, [muted('atelier', 'bob')])), false);
});
test('gbroadcast : muet refusé, mais un admin muet peut écrire', () => {
  assert.equal(allowed(ask('carol', 'gbroadcast'), atelier({}, [muted('atelier', 'carol'), setting('atelier', 'send', 'all')])), false);
  assert.equal(allowed(ask('carol', 'gbroadcast'), atelier({ carol: 'admin' }, [muted('atelier', 'carol')])), true);
});
test('kick : deux admins de même rang ne s\'excluent pas ; owner peut exclure un admin', () => {
  const f = atelier({ bob: 'admin', dave: 'admin' });
  assert.equal(allowed(ask('bob', 'kick', 'dave'), f), false);
  assert.equal(allowed(ask('dave', 'kick', 'bob'), f), false);
  assert.equal(allowed(ask('alice', 'kick', 'bob'), f), true);
});
test('ban : cible ni owner, ni admin, ni déjà bannie', () => {
  assert.equal(allowed(ask('alice', 'ban', 'carol'), atelier()), true);
  assert.equal(allowed(ask('alice', 'ban', 'bob'), atelier({ bob: 'admin' })), false);
  assert.equal(allowed(ask('alice', 'ban', 'dave'), atelier({}, [banned('atelier', 'dave')])), false);
});
test('unban : un admin peut lever un bannissement existant', () => {
  assert.equal(allowed(ask('bob', 'unban', 'dave'), atelier({ bob: 'admin' }, [banned('atelier', 'dave')])), true);
  assert.equal(allowed(ask('carol', 'unban', 'dave'), atelier({}, [banned('atelier', 'dave')])), false);
});
test('kick ne passe pas par les consultations (la règle de consult ne couvre que 3 actions)', () => {
  assert.equal(allowed(ask('carol', 'kick', 'bob'), atelier()), false);
});

// ---------- Tests étape 5 ----------

test('send : Bob suit le réglage all -> admins -> all', () => {
  assert.equal(allowed(ask('bob', 'gbroadcast'), atelier({}, [setting('atelier', 'send', 'all')])), true);
  assert.equal(allowed(ask('bob', 'gbroadcast'), atelier({}, [setting('atelier', 'send', 'admins')])), false);
  assert.equal(allowed(ask('bob', 'gbroadcast'), atelier({}, [setting('atelier', 'send', 'all')])), true);
});

test('set : Bob membre refusé, Alice owner autorisée', () => {
  assert.equal(allowed(ask('bob', 'set'), atelier()), false);
  assert.equal(allowed(ask('alice', 'set'), atelier()), true);
});

test('invite : Bob membre peut inviter Carol en mode all, mais pas en mode admins', () => {
  assert.equal(allowed(ask('bob', 'invite', 'carol'), atelier2([setting('atelier', 'invite', 'all')])), true);
  assert.equal(allowed(ask('bob', 'invite', 'carol'), atelier2([setting('atelier', 'invite', 'admins')])), false);
});

test('réglages indépendants entre groupes : atelier en admins, projet en all', () => {
  const f = [
    ...atelier({}, [setting('atelier', 'send', 'admins')]),
    group('projet'), member('projet', 'bob'), role('projet', 'bob', 'member'), setting('projet', 'send', 'all'),
  ];
  assert.equal(allowed({ user: 'bob', action: 'gbroadcast', group: 'atelier', dest: '-' }, f), false);
  assert.equal(allowed({ user: 'bob', action: 'gbroadcast', group: 'projet', dest: '-' }, f), true);
});

test('capacité : 2 membres + Carol invitée acceptée, 3 membres + Dave invité refusé', () => {
  const f2 = atelier2([invited('atelier', 'carol'), setting('atelier', 'join', 'invite')]);
  assert.equal(allowed(ask('carol', 'join'), f2), true);

  const f3 = atelier({}, [invited('atelier', 'dave'), setting('atelier', 'join', 'invite')]);
  assert.equal(allowed(ask('dave', 'join'), f3), false);
});

test('join mode open : sans invitation autorisé, banni refusé, déjà membre refusé', () => {
  assert.equal(allowed(ask('carol', 'join'), atelier2([setting('atelier', 'join', 'open')])), true);
  assert.equal(allowed(ask('carol', 'join'), atelier2([setting('atelier', 'join', 'open'), banned('atelier', 'carol')])), false);
  assert.equal(allowed(ask('bob', 'join'), atelier2([setting('atelier', 'join', 'open')])), false);
});

test('join mode invite : avec invitation autorisé, sans invitation refusé, invité + banni refusé', () => {
  assert.equal(allowed(ask('carol', 'join'), atelier2([setting('atelier', 'join', 'invite'), invited('atelier', 'carol')])), true);
  assert.equal(allowed(ask('carol', 'join'), atelier2([setting('atelier', 'join', 'invite')])), false);
  assert.equal(allowed(ask('carol', 'join'), atelier2([setting('atelier', 'join', 'invite'), invited('atelier', 'carol'), banned('atelier', 'carol')])), false);
});

test('block : Bob ne reçoit plus les messages d\'Alice', () => {
  const fSans = atelier({}, [setting('atelier', 'send', 'all')]);
  const vSans = policy.decide(ask('alice', 'gbroadcast'), fSans);
  assert.equal(vSans.allowed, true);
  assert.deepEqual(vSans.recipients.sort(), ['bob', 'carol']);

  const fAvec = atelier({}, [setting('atelier', 'send', 'all'), blocked('bob', 'alice')]);
  const vAvec = policy.decide(ask('alice', 'gbroadcast'), fAvec);
  assert.equal(vAvec.allowed, true);
  assert.deepEqual(vAvec.recipients.sort(), ['carol']);
});

test('sens du blocage : blocked(bob, alice) n\'empêche pas Alice de recevoir les messages de Bob', () => {
  const f = atelier({}, [setting('atelier', 'send', 'all'), blocked('bob', 'alice')]);
  const v = policy.decide(ask('bob', 'gbroadcast'), f);
  assert.equal(v.allowed, true);
  assert.deepEqual(v.recipients.sort(), ['alice', 'carol']);
});

test('block / unblock : Bob -> Alice autorisé, Bob -> Bob refusé', () => {
  assert.equal(allowed({ user: 'bob', action: 'block', group: '-', dest: 'alice' }, []), true);
  assert.equal(allowed({ user: 'bob', action: 'block', group: '-', dest: 'bob' }, []), false);
  assert.equal(allowed({ user: 'bob', action: 'unblock', group: '-', dest: 'alice' }, []), true);
  assert.equal(allowed({ user: 'bob', action: 'unblock', group: '-', dest: 'bob' }, []), false);
});