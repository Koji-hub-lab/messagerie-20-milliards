'use strict';
const { createServer } = require('node:net');
const { createInterface } = require('node:readline');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { Policy } = require('../common/policy/policy');
const { DOMAIN } = require('../common/policy/domain');
const { reasonsFor } = require('../common/policy/reasons');

const PARTICIPANTS = ['alice', 'bob', 'carol', 'dave'];
const blocks = new Map();

/* ========== L'état : une Map de groupes (étape 1) ========== */

const addEvent = (g, policy, event) =>
  g.events.push({ ...event, ...(policy ? { policy: String(policy.fingerprint) } : {}) });

function makeGroup(owner) {
  return {
    owner,
    members: new Map([[owner, 'owner']]), // utilisateur -> rôle
    invited: new Set(),
    banned: new Set(),
    messages: [],
    events: [],
    muted: new Set(),
    settings: new Map([['join', 'invite'], ['send', 'all'], ['invite', 'all']]),
  };
}

function blockFactsAgainst(user, blocksMap) {
  const facts = [];
  for (const [blocker, targets] of blocksMap) {
    if (targets.has(user)) facts.push({ predicate: 'blocked', terms: [blocker, user] });
  }
  return facts;
}

function initializeGroup(policy) {
  const groups = new Map();
  const atelier = makeGroup('alice');
  atelier.members.set('bob', 'member');
  addEvent(atelier, policy, { type: 'created', user: 'alice' });
  addEvent(atelier, policy, { type: 'joined', user: 'bob' });
  groups.set('atelier', atelier);
  return groups;
}

function factsFor(name, groups) {
  const g = groups.get(name);
  if (!g) return [];

  const facts = [{ predicate: 'group', terms: [name] }];
  for (const [user, role] of g.members) {
    facts.push({ predicate: 'member', terms: [name, user] });
    facts.push({ predicate: 'role', terms: [name, user, role] });
  }
  for (const user of g.invited) facts.push({ predicate: 'invited', terms: [name, user] });
  for (const user of g.banned) facts.push({ predicate: 'banned', terms: [name, user] });
  for (const user of g.muted) facts.push({ predicate: 'muted', terms: [name, user] });
  for (const [key, value] of g.settings) facts.push({ predicate: 'setting', terms: [name, key, value] });
  return facts;
}

function visibleTo(user, facts) {
  const isMember = facts.some(f => f.predicate === 'member' && f.terms[1] === user);
  return facts.filter(f => {
    if (f.predicate === 'blocked') return false;                                          // jamais
    if (['muted', 'invited', 'banned'].includes(f.predicate)) return f.terms[1] === user; // seulement les siens
    return isMember;                                                                      // group/member/role/setting : réservés aux membres
  });
}

/* ========== Question 1 : la demande est-elle bien formée ? ========== */

// Champs obligatoires de chaque action, en plus de `sender` et `group`.
const SHAPES = {
  cgroupe: [], join: [], leave: [],
  members: [], msgs: [], states: [],
  gbroadcast: ['msg'],
  invite: ['dest'], kick: ['dest', 'reason'], ban: ['dest', 'reason'], unban: ['dest'],
  promote: ['dest'], demote: ['dest'], mute: ['dest'], unmute: ['dest'],
  set: ['key', 'value'],
  block: ['dest'], unblock: ['dest'],
};

const PERSONAL = new Set(['block', 'unblock']); // pas de champ group

const SETTINGS = new Map([
  ['join',   ['open', 'invite']],
  ['send',   ['all', 'admins']],
  ['invite', ['all', 'admins']],
]);

const isText = value => typeof value === 'string' && value.trim() !== '';

// Renvoie la demande à transmettre au moteur, ou null si la commande est mal formée.
function parseCommand(user, input) {
  if (!input || typeof input !== 'object' || input.sender !== user) return null;

  let action = input.action;
  const isCan = action === 'can';
  if (isCan) {
    action = input.what;
    if (typeof action !== 'string' || PERSONAL.has(action)) return null;
  }

  if (typeof action !== 'string' || !Object.hasOwn(SHAPES, action)) return null;

  const personal = PERSONAL.has(action);
  if (!personal && (!isText(input.group) || input.group === '-')) return null;

  const required = SHAPES[action];
  if (!isCan) {
    if (action === 'set' && !SETTINGS.get(input.key)?.includes(input.value)) return null;
    if (!required.every(field => isText(input[field]))) return null;
  }

  if (required.includes('dest')) {
    if (!isText(input.dest) || !PARTICIPANTS.includes(input.dest)) return null;
  }

  return {
    user, // pris sur la connexion
    action,
    group: personal ? '-' : input.group,
    dest: required.includes('dest') ? input.dest : '-',
  };
}

/* ========== Question 3 : les effets d'une commande autorisée ========== */

// Chaque fonction reçoit : user, input (le JSON), request, verdict, groups, blocks, policy,
// et g (le groupe visé ; absent pour cgroupe, block et unblock).
const HANDLERS = {
  cgroupe({ user, request, groups, policy }) {
    const g = makeGroup(user);
    addEvent(g, policy, { type: 'created', user });
    groups.set(request.group, g);
    return { status: 'ok' };
  },

  join({ user, g, policy }) {
    g.invited.delete(user); // l'invitation est consommée
    g.members.set(user, 'member');
    addEvent(g, policy, { type: 'joined', user });
    return { status: 'ok' };
  },

  leave({ user, g, policy }) {
    g.members.delete(user);
    addEvent(g, policy, { type: 'left', user });
    g.muted.delete(user);
    return { status: 'ok' };
  },

  members({ g }) {
    return { status: 'ok', members: [...g.members].map(([name, role]) => ({ name, role })) };
  },

  msgs({ g }) {
    return { status: 'ok', messages: g.messages.map(({ sender, msg }) => ({ sender, msg })) };
  },

  states({ g }) {
    return { status: 'ok', events: [...g.events] };
  },

  gbroadcast({ user, input, g, verdict }) {
    g.messages.push({ sender: user, msg: input.msg, recipients: verdict.recipients });
    return { status: 'delivered' };
  },

  invite({ user, request, g, policy }) {
    g.invited.add(request.dest);
    addEvent(g, policy, { type: 'invited', user: request.dest, by: user });
    return { status: 'ok' };
  },

  kick({ user, input, request, g, policy }) {
    g.members.delete(request.dest);
    addEvent(g, policy, { type: 'kicked', user: request.dest, by: user, reason: input.reason });
    g.muted.delete(request.dest);
    return { status: 'ok' };
  },

  ban({ user, input, request, g, policy }) {
    g.members.delete(request.dest);
    g.invited.delete(request.dest);
    g.banned.add(request.dest);
    addEvent(g, policy, { type: 'banned', user: request.dest, by: user, reason: input.reason });
    g.muted.delete(request.dest);
    return { status: 'ok' };
  },

  unban({ user, request, g, policy }) {
    g.banned.delete(request.dest);
    addEvent(g, policy, { type: 'unbanned', user: request.dest, by: user });
    return { status: 'ok' };
  },

  promote({ user, request, g, policy }) {
    g.members.set(request.dest, 'admin');
    addEvent(g, policy, { type: 'promoted', user: request.dest, by: user });
    return { status: 'ok' };
  },

  demote({ user, request, g, policy }) {
    g.members.set(request.dest, 'member');
    addEvent(g, policy, { type: 'demoted', user: request.dest, by: user });
    return { status: 'ok' };
  },

  mute({ user, request, g, policy }) {
    g.muted.add(request.dest);
    addEvent(g, policy, { type: 'muted', user: request.dest, by: user });
    return { status: 'ok' };
  },

  unmute({ user, request, g, policy }) {
    g.muted.delete(request.dest);
    addEvent(g, policy, { type: 'unmuted', user: request.dest, by: user });
    return { status: 'ok' };
  },

  set({ user, input, g, policy }) {
    g.settings.set(input.key, input.value);
    addEvent(g, policy, { type: 'setting', by: user, key: input.key, value: input.value });
    return { status: 'ok' };
  },

  block({ user, request, blocks: blocksMap }) {
    if (!blocksMap.has(user)) blocksMap.set(user, new Set());
    blocksMap.get(user).add(request.dest); // Set : répéter ne change rien
    return { status: 'ok' };
  },

  unblock({ user, request, blocks: blocksMap }) {
    blocksMap.get(user)?.delete(request.dest);
    return { status: 'ok' };
  },
};

/* ========== Le point d'entrée d'une commande ========== */

function dispatch(user, input, policy, groups) {
  // 1. Bien formée ?
  const request = parseCommand(user, input);
  if (!request) return { status: 'invalid-request' };

  // 2. Autorisée ? C'est le seul endroit où l'on interroge le moteur.
  const facts = [...factsFor(request.group, groups), ...blockFactsAgainst(user, blocks)];
  const verdict = policy.decide(request, facts);
  const { action, group } = request;
  const { allowed } = verdict;

  console.log(JSON.stringify({
    action,
    user,
    group,
    decision: allowed ? 'allow' : 'deny',
    policy: policy.id,
    fingerprint: String(policy.fingerprint),
  }));

  if (!allowed && process.env.DEBUG === '1') {
    console.error('DEBUG obstacles:', verdict.obstacles);
  }

  const reasons = allowed
    ? []
    : reasonsFor(request, verdict.obstacles, visibleTo(user, facts));

  if (input.action === 'can') {
    return {
      status: 'ok',
      what: request.action,
      allowed,
      reasons,
    };
  }

  if (!allowed) {
    return {
      status: 'denied',
      code: 'not-allowed',
      policy: String(policy.fingerprint),
      ...(reasons.length ? { reasons } : {}),
    };
  }

  // 3. Appliquer l'effet.
  return HANDLERS[request.action]({
    user, input, request, verdict, groups, blocks, policy,
    g: groups.get(request.group),
  });
}

/* ========== Le serveur TCP ========== */

async function main() {
  const source = await readFile(join(__dirname, '../common/policy/chat.dl'), 'utf8');
  const policy = await Policy.load(DOMAIN, source);
  const groups = initializeGroup(policy);

  const server = createServer(socket => {
    socket.on('error', () => socket.destroy());
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    const reply = value => socket.write(`${JSON.stringify(value)}\n`);
    let user;
    lines.on('line', line => {
      let input;
      try { input = JSON.parse(line); } catch { reply({ status: 'invalid-json' }); return; }
      if (!user) {
        // Le banc associe à la connexion un nom parmi les comptes fictifs.
        if (input?.action !== 'client-hello' || !PARTICIPANTS.includes(input.sender)) {
          reply({ status: 'invalid-request' });
          return;
        }
        user = input.sender;
        reply({
          sender: user,
          action: 'server-hello',
          msg: `Bienvenue ${user}`,
          policy: { id: policy.id, fingerprint: String(policy.fingerprint) },
        });
        return;
      }
      try { reply(dispatch(user, input, policy, groups)); } catch (error) {
        console.error(error); // l'erreur reste visible côté serveur
        reply({ status: 'policy-error' });
      }
    });
  });
  server.on('close', () => policy.close());
  server.listen(Number(process.env.PORT ?? 7011), '127.0.0.1', () => {
    console.log(`Banc TCP local sur le port ${server.address().port}`);
  });
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = {
  PARTICIPANTS,
  makeGroup,
  initializeGroup,
  factsFor,
  visibleTo,
  parseCommand,
  dispatch,
};