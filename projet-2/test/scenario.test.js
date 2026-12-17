'use strict';
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Policy } = require('../src/common/policy/policy');
const { scenario } = require('../scenario');

test('la politique publiée et les deux événements fournissent des cas opposés', async () => {
  const [hello, publication, snapshot, mute, kick] = await scenario();
  const { id, source, sha256, fingerprint, domain } = publication;
  assert.equal(hello.sender, 'bob');
  assert.equal(hello.action, 'server-hello');
  assert.deepEqual(hello.policy, { id, fingerprint });
  assert.equal(sha256, createHash('sha256').update(source).digest('hex'));
  const policy = await Policy.load(domain, source, id);
  try {
    assert.equal(policy.fingerprint, fingerprint);
    const { group, facts } = snapshot;
    assert.equal(policy.decide({ user: mute.by, action: 'mute', group, dest: mute.dest }, facts).allowed, true);
    const updated = [...facts, { predicate: 'muted', terms: [group, mute.dest] }];
    assert.equal(policy.decide({ user: 'bob', action: 'gbroadcast', group }, updated).allowed, false);
    assert.equal(policy.decide({ user: kick.by, action: 'kick', group, dest: kick.dest }, updated).allowed, false);
  } finally { policy.close(); }
});
