'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Policy } = require('../../src/common/policy/policy');
const { DOMAIN } = require('../../src/common/policy/domain');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../src/common/policy/chat.dl'), 'utf8');
const fact = (predicate, ...terms) => ({ predicate, terms });

// État de départ : atelier, Alice propriétaire, Bob membre, Carol extérieure.
const ATELIER = [
  fact('group', 'atelier'),
  fact('member', 'atelier', 'alice'), fact('role', 'atelier', 'alice', 'owner'),
  fact('member', 'atelier', 'bob'),   fact('role', 'atelier', 'bob', 'member'),
];

describe('Politique : commandes de groupe', function () {
  let policy;
  before(async function () { policy = await Policy.load(DOMAIN, SOURCE); });
  after(function () { policy.close(); });

  // ---------- A. créer, entrer, sortir ----------

  describe('cgroupe', function () {
    it('accepte un nom libre', function () {
      const v = policy.decide({ user: 'bob', action: 'cgroupe', group: 'projet' }, []);
      assert.equal(v.allowed, true);
    });
    it('refuse un nom déjà pris', function () {
      const v = policy.decide({ user: 'bob', action: 'cgroupe', group: 'atelier' }, ATELIER);
      assert.equal(v.allowed, false);
    });
  });

  describe('join', function () {
    it('accepte une personne invitée', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'join', 'invite'), fact('invited', 'atelier', 'carol')];
      const v = policy.decide({ user: 'carol', action: 'join', group: 'atelier' }, facts);
      assert.equal(v.allowed, true);
    });
    it('refuse sans invitation', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'join', 'invite')];
      const v = policy.decide({ user: 'carol', action: 'join', group: 'atelier' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse un membre, même invité', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'join', 'invite'), fact('invited', 'atelier', 'bob')];
      const v = policy.decide({ user: 'bob', action: 'join', group: 'atelier' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse un banni, même invité', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'join', 'invite'), fact('invited', 'atelier', 'carol'), fact('banned', 'atelier', 'carol')];
      const v = policy.decide({ user: 'carol', action: 'join', group: 'atelier' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse un groupe absent', function () {
      const v = policy.decide({ user: 'carol', action: 'join', group: 'fantome' }, []);
      assert.equal(v.allowed, false);
    });
  });

  describe('leave', function () {
    it('accepte un simple membre', function () {
      const v = policy.decide({ user: 'bob', action: 'leave', group: 'atelier' }, ATELIER);
      assert.equal(v.allowed, true);
    });
    it('refuse à quelqu’un qui n’est pas dans le groupe', function () {
      const v = policy.decide({ user: 'carol', action: 'leave', group: 'atelier' }, ATELIER);
      assert.equal(v.allowed, false);
    });
    it('refuse au propriétaire', function () {
      const v = policy.decide({ user: 'alice', action: 'leave', group: 'atelier' }, ATELIER);
      assert.equal(v.allowed, false);
    });
  });

  // ---------- B. consulter et publier ----------

  describe('members, msgs, states', function () {
    for (const action of ['members', 'msgs', 'states']) {
      it(`${action} : autorisé pour un membre`, function () {
        const v = policy.decide({ user: 'bob', action, group: 'atelier' }, ATELIER);
        assert.equal(v.allowed, true);
      });
      it(`${action} : refusé à un non-membre`, function () {
        const v = policy.decide({ user: 'carol', action, group: 'atelier' }, ATELIER);
        assert.equal(v.allowed, false);
      });
    }
    it('la règle de consultation ne couvre pas kick', function () {
      const v = policy.decide({ user: 'bob', action: 'kick', group: 'atelier' }, ATELIER);
      assert.equal(v.allowed, false);
    });
  });

  describe('gbroadcast', function () {
    it('autorise un membre et livre à Bob', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'send', 'all')];
      const v = policy.decide({ user: 'alice', action: 'gbroadcast', group: 'atelier' }, facts);
      assert.equal(v.allowed, true);
    });
    it('refuse à un non-membre', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'send', 'all')];
      const v = policy.decide({ user: 'carol', action: 'gbroadcast', group: 'atelier' }, facts);
      assert.equal(v.allowed, false);
    });
  });

  // ---------- C. inviter et modérer ----------

  describe('invite', function () {
    it('un membre invite un extérieur', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'invite', 'all')];
      const v = policy.decide({ user: 'bob', action: 'invite', group: 'atelier', dest: 'carol' }, facts);
      assert.equal(v.allowed, true);
    });
    it('refuse si la cible est déjà invitée', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'invite', 'all'), fact('invited', 'atelier', 'carol')];
      const v = policy.decide({ user: 'bob', action: 'invite', group: 'atelier', dest: 'carol' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse si la cible est bannie', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'invite', 'all'), fact('banned', 'atelier', 'carol')];
      const v = policy.decide({ user: 'bob', action: 'invite', group: 'atelier', dest: 'carol' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse si la cible est déjà membre', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'invite', 'all')];
      const v = policy.decide({ user: 'bob', action: 'invite', group: 'atelier', dest: 'alice' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse à un extérieur', function () {
      const facts = [...ATELIER, fact('setting', 'atelier', 'invite', 'all')];
      const v = policy.decide({ user: 'carol', action: 'invite', group: 'atelier', dest: 'dave' }, facts);
      assert.equal(v.allowed, false);
    });
  });

  describe('kick', function () {
    it('le propriétaire exclut un autre membre', function () {
      const v = policy.decide({ user: 'alice', action: 'kick', group: 'atelier', dest: 'bob' }, ATELIER);
      assert.equal(v.allowed, true);
    });
    it('refuse à un simple membre', function () {
      const v = policy.decide({ user: 'bob', action: 'kick', group: 'atelier', dest: 'alice' }, ATELIER);
      assert.equal(v.allowed, false);
    });
    it('refuse une cible qui n’est pas membre', function () {
      const v = policy.decide({ user: 'alice', action: 'kick', group: 'atelier', dest: 'carol' }, ATELIER);
      assert.equal(v.allowed, false);
    });
    it('refuse de s’exclure soi-même', function () {
      const v = policy.decide({ user: 'alice', action: 'kick', group: 'atelier', dest: 'alice' }, ATELIER);
      assert.equal(v.allowed, false);
    });
  });

  describe('ban', function () {
    it('le propriétaire bannit un membre ou un extérieur', function () {
      const v = policy.decide({ user: 'alice', action: 'ban', group: 'atelier', dest: 'bob' }, ATELIER);
      assert.equal(v.allowed, true);
      const s = policy.decide({ user: 'alice', action: 'ban', group: 'atelier', dest: 'carol' }, ATELIER);
      assert.equal(s.allowed, true);
    });
    it('refuse si la cible est déjà bannie', function () {
      const facts = [...ATELIER, fact('banned', 'atelier', 'bob')];
      const v = policy.decide({ user: 'alice', action: 'ban', group: 'atelier', dest: 'bob' }, facts);
      assert.equal(v.allowed, false);
    });
    it('refuse à un simple membre', function () {
      const v = policy.decide({ user: 'bob', action: 'ban', group: 'atelier', dest: 'carol' }, ATELIER);
      assert.equal(v.allowed, false);
    });
    it('refuse de se bannir soi-même', function () {
      const v = policy.decide({ user: 'alice', action: 'ban', group: 'atelier', dest: 'alice' }, ATELIER);
      assert.equal(v.allowed, false);
    });
  });

  describe('unban', function () {
    it('le propriétaire lève un bannissement existant', function () {
      const facts = [...ATELIER, fact('banned', 'atelier', 'carol')];
      const v = policy.decide({ user: 'alice', action: 'unban', group: 'atelier', dest: 'carol' }, facts);
      assert.equal(v.allowed, true);
    });
    it('refuse si la cible n’est pas bannie', function () {
      const v = policy.decide({ user: 'alice', action: 'unban', group: 'atelier', dest: 'carol' }, ATELIER);
      assert.equal(v.allowed, false);
    });
    it('refuse à un simple membre', function () {
      const facts = [...ATELIER, fact('banned', 'atelier', 'carol')];
      const v = policy.decide({ user: 'bob', action: 'unban', group: 'atelier', dest: 'carol' }, facts);
      assert.equal(v.allowed, false);
    });
  });
});