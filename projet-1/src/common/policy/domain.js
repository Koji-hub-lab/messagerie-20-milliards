'use strict';
// Le vocabulaire de la politique : à compléter au fil du projet 1.
// Chaque prédicat est décrit par [nom, nombre de termes, sorte] ; les sortes sont
// 'edb', 'policy-fact', 'idb' et 'query' (voir policy.js).
const DOMAIN = {
  name: 'chat',
  predicates: [
    // Le contrat avec policy.js : ces trois lignes ne changent pas.
    ['request', 4, 'edb'],   // request(utilisateur, action, groupe, cible)
    ['allow', 4, 'query'],   // allow(utilisateur, action, groupe, cible)
    ['deliver', 1, 'query'], // deliver(destinataire)

    // Les faits que votre serveur fournit. Ajoutez les vôtres.
    ['group', 1, 'edb'],
    ['member', 2, 'edb'],
    ['role', 3, 'edb'],
    ['invited', 2, 'edb'],
    ['banned', 2, 'edb'],
    ['muted', 2, 'edb'],
    ['rank', 2, 'policy-fact'],
    ['outranks', 3, 'idb'],
    ['group_admin', 2, 'idb'],
    ['consult', 1, 'policy-fact'],
    ['setting', 3, 'edb'],   // setting(groupe, clé, valeur)
    ['invite_target_ok', 3, 'idb'],
    ['capacity', 1, 'policy-fact'],
    ['group_size', 2, 'idb'],
    ['has_room', 1, 'idb'],
    ['can_enter', 2, 'idb'],
    ['blocked', 2, 'edb'],
  ],
  // Tous les symboles écrits entre guillemets dans chat.dl doivent figurer ici.
  atoms: [
    '-', 'gbroadcast', 'cgroupe', 'join', 'leave',
    'members', 'msgs', 'states',
    'invite', 'kick', 'ban', 'unban',
    'owner', 'admin', 'member',
    'promote', 'demote', 'mute', 'unmute',
    'set', 'send', 'open', 'all', 'admins',
    'block', 'unblock',
  ],
};

module.exports = { DOMAIN };