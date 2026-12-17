'use strict';

const DOMAIN = {
  name: 'chat',
  predicates: [
    ['request', 4, 'edb'],
    ['member', 2, 'edb'],
    ['role', 3, 'edb'],
    ['muted', 2, 'edb'],
    ['blocked', 2, 'edb'],
    ['can_moderate', 3, 'idb'],
    ['allow', 4, 'query'],
    ['deliver', 1, 'query'],
  ],
  atoms: ['-', 'owner', 'admin', 'gbroadcast', 'kick', 'mute', 'facts'],
};

module.exports = { DOMAIN };
