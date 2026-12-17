'use strict';
const { createServer } = require('node:net');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { Policy } = require('./common/policy/policy');
const { DOMAIN } = require('./common/policy/domain');
const { createFramer } = require('./client/framing');

// Faits de départ du groupe atelier (révision 1, identique à scenario.js).
const INITIAL_FACTS = [
  { predicate: 'member', terms: ['atelier', 'alice'] },
  { predicate: 'member', terms: ['atelier', 'bob'] },
  { predicate: 'member', terms: ['atelier', 'carol'] },
  { predicate: 'role',   terms: ['atelier', 'alice', 'owner'] },
];

// Correspondance action -> type d'événement émis.
const ACTION_TO_EVENT = {
  mute:    'muted',
  unmute:  'unmuted',
  kick:    'kicked',
  invite:  'invited',
  join:    'joined',
  leave:   'left',
  ban:     'banned',
  unban:   'unbanned',
  promote: 'promoted',
  demote:  'demoted',
  set:     'setting',
};

// Actions dont l'autorisation est vérifiée via Datalog avant application.
const CHECKED_ACTIONS = new Set(['mute', 'unmute', 'kick', 'facts', 'gbroadcast']);

// Charge la politique et démarre le serveur TCP.
// Retourne une Promise résolue avec l'objet server une fois en écoute.
async function startServer(port = Number(process.env.PORT ?? 7012)) {
  const source = await readFile(join(__dirname, 'common/policy/chat.dl'), 'utf8');
  const policy = await Policy.load(DOMAIN, source);
  const { id, fingerprint, sha256 } = policy;

  // Etat partagé entre toutes les connexions.
  const groups = new Map();
  groups.set('atelier', {
    revision: 1,
    facts: INITIAL_FACTS.map(f => ({ predicate: f.predicate, terms: f.terms.slice() })),
    // blocked est un fait privé : jamais inclus dans facts-ok.
    blocked: [],
  });

  // pseudo -> socket
  const connections = new Map();

  function send(socket, msg) {
    if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n');
  }

  // Renvoie les faits publics d'un groupe (sans blocked).
  function publicFacts(g) {
    return g.facts.filter(f => f.predicate !== 'blocked');
  }

  // Renvoie les membres connectés d'un groupe.
  function connectedMembers(groupName) {
    const g = groups.get(groupName);
    if (!g) return [];
    return g.facts
      .filter(f => f.predicate === 'member' && f.terms[0] === groupName)
      .map(f => f.terms[1])
      .filter(u => connections.has(u));
  }

  // Diffuse un event à tous les membres connectés d'un groupe.
  function broadcast(groupName, event) {
    for (const pseudo of connectedMembers(groupName)) {
      send(connections.get(pseudo), event);
    }
  }

  // Applique la transition d'état sur le groupe (même logique que state.js côté client).
  function applyTransition(g, groupName, action, by, dest) {
    const facts = g.facts;
    const add = (pred, terms) => {
      if (!facts.some(f => f.predicate === pred && termsEqual(f.terms, terms))) {
        facts.push({ predicate: pred, terms });
      }
    };
    const remove = (pred, terms) => {
      g.facts = g.facts.filter(f => !(f.predicate === pred && termsEqual(f.terms, terms)));
    };
    const removePrefix = (pred, prefix) => {
      g.facts = g.facts.filter(f => {
        if (f.predicate !== pred) return true;
        return !prefix.every((t, i) => f.terms[i] === t);
      });
    };

    switch (action) {
      case 'mute':    add('muted', [groupName, dest]); break;
      case 'unmute':  remove('muted', [groupName, dest]); break;
      case 'kick':
        remove('member', [groupName, dest]);
        removePrefix('role', [groupName, dest]);
        remove('muted', [groupName, dest]);
        break;
      case 'invite':  add('invited', [groupName, dest]); break;
      case 'join': {
        add('member', [groupName, by]);
        remove('invited', [groupName, by]);
        const hasRole = g.facts.some(f => f.predicate === 'role' && f.terms[0] === groupName && f.terms[1] === by);
        if (!hasRole) add('role', [groupName, by, 'member']);
        break;
      }
      case 'leave':
        remove('member', [groupName, by]);
        removePrefix('role', [groupName, by]);
        remove('muted', [groupName, by]);
        break;
      case 'ban':
        add('banned', [groupName, dest]);
        remove('member', [groupName, dest]);
        removePrefix('role', [groupName, dest]);
        remove('muted', [groupName, dest]);
        remove('invited', [groupName, dest]);
        break;
      case 'unban':   remove('banned', [groupName, dest]); break;
      case 'promote':
        removePrefix('role', [groupName, dest]);
        add('role', [groupName, dest, 'admin']);
        break;
      case 'demote':
        removePrefix('role', [groupName, dest]);
        add('role', [groupName, dest, 'member']);
        break;
    }
  }

  function handleCommand(socket, user, msg) {
    const action = msg.action;
    const groupName = msg.group;
    const dest = msg.dest ?? '-';
    const g = groups.get(groupName);

    // Vérification d'autorisation Datalog pour les actions couvertes.
    if (CHECKED_ACTIONS.has(action)) {
      if (!g) {
        send(socket, { action: 'error', code: 'unknown-group' });
        return;
      }
      const verdict = policy.decide({ user, action, group: groupName, dest }, publicFacts(g));
      if (!verdict.allowed) {
        if (action === 'facts') {
          send(socket, { action: 'facts-denied', status: 'denied', code: 'not-allowed' });
        } else {
          send(socket, { action: 'denied', code: 'not-allowed', request: action });
        }
        return;
      }
      // facts : on renvoie l'instantané et on s'arrête
      if (action === 'facts') {
        send(socket, {
          action: 'facts-ok',
          group: groupName,
          revision: g.revision,
          policy: fingerprint,
          facts: publicFacts(g),
        });
        return;
      }

      if (action === 'gbroadcast') {
  for (const destUser of verdict.recipients) {
    if (connections.has(destUser)) {
      send(connections.get(destUser), { action: 'gbroadcast', group: groupName, sender: user, msg: msg.msg });
    }
  }
  send(socket, { action: 'delivered' });
  return;
}
    }

    // Actions de mutation d'état
    if (ACTION_TO_EVENT[action]) {
      if (!g) { send(socket, { action: 'error', code: 'unknown-group' }); return; }
      applyTransition(g, groupName, action, user, dest);
      g.revision++;
      const event = {
        action: 'event',
        group: groupName,
        revision: g.revision,
        policy: fingerprint,
        type: ACTION_TO_EVENT[action],
        by: user,
        dest: dest === '-' ? undefined : dest,
      };
      // Nettoie dest si absent
      if (event.dest === undefined) delete event.dest;
      broadcast(groupName, event);
      return;
    }

    send(socket, { action: 'error', code: 'unknown-action' });
  }

  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let user = null; // pseudo confirmé après client-hello

    const framer = createFramer(msg => {
      // Avant client-hello : seul client-hello est accepté
      if (!user) {
        if (msg.action === 'client-hello' && msg.sender) {
          user = msg.sender;
          connections.set(user, socket);
          send(socket, {
            sender: user,
            action: 'server-hello',
            msg: `Bienvenue ${user}`,
            policy: { id, fingerprint },
          });
        } else {
          send(socket, { action: 'error', code: 'hello-required' });
        }
        return;
      }

      // Après client-hello : rejette tout message avec sender différent
      if (msg.sender !== user) {
        send(socket, { action: 'error', code: 'sender-mismatch' });
        return;
      }

      if (msg.action === 'policy') {
        send(socket, { action: 'policy-ok', id, fingerprint, sha256, source, domain: DOMAIN });
        return;
      }

      handleCommand(socket, user, msg);
    });

    socket.on('data', chunk => framer.push(chunk));
    socket.on('end', () => {
      if (user) connections.delete(user);
      socket.destroy();
    });
    socket.on('error', () => {
      if (user) connections.delete(user);
      socket.destroy();
    });
  });

  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  return { server, policy };
}

function termsEqual(a, b) {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

module.exports = { startServer };

// Point d'entrée CLI
if (require.main === module) {
  startServer().then(({ server }) => {
    console.log(`Serveur TCP sur le port ${server.address().port}`);
  }).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
