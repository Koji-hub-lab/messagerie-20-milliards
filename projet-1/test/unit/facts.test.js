'use strict';
const assert = require('node:assert/strict');
const { initializeGroup, makeGroup, factsFor } = require('../../src/server/server');

const fact = (predicate, ...terms) => ({ predicate, terms });

describe('factsFor : ce que le serveur sait d’un groupe', function () {
  it('décrit atelier : le groupe, les membres et leurs rôles', function () {
    const groups = initializeGroup();
    assert.deepEqual(factsFor('atelier', groups), [
      fact('group', 'atelier'),
      fact('member', 'atelier', 'alice'), fact('role', 'atelier', 'alice', 'owner'),
      fact('member', 'atelier', 'bob'),   fact('role', 'atelier', 'bob', 'member'),
      fact('setting', 'atelier', 'join', 'invite'),
      fact('setting', 'atelier', 'send', 'all'),
      fact('setting', 'atelier', 'invite', 'all'),
    ]);
  });

  it('renvoie [] pour un groupe inconnu', function () {
    assert.deepEqual(factsFor('fantome', initializeGroup()), []);
  });

  it('décrit chaque groupe avec ses propres données', function () {
    const groups = initializeGroup();
    groups.set('projet', makeGroup('bob'));
    assert.deepEqual(factsFor('projet', groups), [
      fact('group', 'projet'),
      fact('member', 'projet', 'bob'), fact('role', 'projet', 'bob', 'owner'),
      fact('setting', 'projet', 'join', 'invite'),
      fact('setting', 'projet', 'send', 'all'),
      fact('setting', 'projet', 'invite', 'all'),
    ]);
    assert.equal(factsFor('atelier', groups).length, 8); // atelier n'a pas changé
  });

  it('retire les faits d’un membre qui quitte, sans toucher l’autre groupe', function () {
    const groups = initializeGroup();
    groups.set('projet', makeGroup('bob'));
    groups.get('atelier').members.delete('bob');
    assert.equal(factsFor('atelier', groups).some(f => f.terms.includes('bob')), false);
    assert.equal(factsFor('projet', groups).some(f => f.terms.includes('bob')), true);
  });

  it('inclut les invitations et les bannissements', function () {
    const groups = initializeGroup();
    groups.get('atelier').invited.add('carol');
    groups.get('atelier').banned.add('dave');
    const modFacts = factsFor('atelier', groups).filter(
      f => f.predicate === 'invited' || f.predicate === 'banned'
    );
    assert.deepEqual(modFacts, [
      fact('invited', 'atelier', 'carol'),
      fact('banned', 'atelier', 'dave'),
    ]);
  });
});