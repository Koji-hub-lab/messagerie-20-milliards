'use strict';
const { createConnection } = require('node:net');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startServer } = require('../src/server');
const { createFramer } = require('../src/client/framing');
const { createClientState } = require('../src/client/state');

// Démarre le serveur sur un port libre et retourne { server, policy, port }.
async function boot() {
  const { server, policy } = await startServer(0);
  const port = server.address().port;
  return { server, policy, port };
}

// Ferme le serveur et attend qu'il soit arrêté.
function shutdown(server) {
  return new Promise(resolve => server.close(resolve));
}

// Ouvre une connexion TCP et retourne un objet { send, waitFor, messages, socket }.
// waitFor(predicate) résout dès qu'un message reçu satisfait predicate.
function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const messages = [];
    const waiters = [];

    const framer = createFramer(msg => {
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          waiters.splice(i, 1)[0].resolve(msg);
        }
      }
    });

    socket.setEncoding('utf8');
    socket.on('data', chunk => framer.push(chunk));
    socket.on('error', reject);

    function send(msg) {
      socket.write(JSON.stringify(msg) + '\n');
    }

    function sendRaw(str) {
      socket.write(str);
    }

    function waitFor(pred) {
      return new Promise((res, rej) => {
        // Vérifie si un message déjà reçu satisfait la condition
        const existing = messages.find(pred);
        if (existing) { res(existing); return; }
        const timer = setTimeout(() => rej(new Error('timeout waitFor')), 3000);
        waiters.push({
          pred,
          resolve: msg => { clearTimeout(timer); res(msg); },
        });
      });
    }

    function close() {
      return new Promise(resolve => {
        socket.once('close', resolve);
        socket.destroy();
      });
    }

    socket.on('connect', () => resolve({ send, sendRaw, waitFor, messages, socket, close }));
  });
}

// Échange de base : client-hello -> server-hello -> policy -> policy-ok -> facts -> facts-ok
async function fullHandshake(conn, pseudo, group = 'atelier') {
  conn.send({ sender: pseudo, action: 'client-hello' });
  const hello = await conn.waitFor(m => m.action === 'server-hello');
  conn.send({ sender: pseudo, action: 'policy' });
  const pol = await conn.waitFor(m => m.action === 'policy-ok');
  conn.send({ sender: pseudo, action: 'facts', group });
  const facts = await conn.waitFor(m => m.action === 'facts-ok' && m.group === group);
  return { hello, pol, facts };
}

// --- Tests ---

test('séquence complète : refus avant hello, server-hello, policy-ok, facts-ok', async () => {
  const { server, port } = await boot();
  const conn = await connect(port);
  try {
    // Commande avant client-hello -> erreur
    conn.send({ sender: 'bob', action: 'policy' });
    const err = await conn.waitFor(m => m.action === 'error');
    assert.equal(err.code, 'hello-required');

    // Handshake complet
    const { hello, pol, facts } = await fullHandshake(conn, 'bob');
    assert.equal(hello.action, 'server-hello');
    assert.ok(hello.policy.id);
    assert.ok(hello.policy.fingerprint);
    assert.equal(pol.action, 'policy-ok');
    assert.ok(pol.source);
    assert.equal(facts.action, 'facts-ok');
    assert.equal(facts.group, 'atelier');
    assert.ok(facts.facts.length > 0);
  } finally {
    await conn.close();
    await shutdown(server);
  }
});

test('rejet d\'une commande avec sender usurpé', async () => {
  const { server, port } = await boot();
  const conn = await connect(port);
  try {
    conn.send({ sender: 'bob', action: 'client-hello' });
    await conn.waitFor(m => m.action === 'server-hello');

    // Envoie un message avec un sender différent
    conn.send({ sender: 'alice', action: 'policy' });
    const err = await conn.waitFor(m => m.action === 'error');
    assert.equal(err.code, 'sender-mismatch');
  } finally {
    await conn.close();
    await shutdown(server);
  }
});

test('facts-denied pour un non-membre, puis facts-ok après join', async () => {
  const { server, port } = await boot();
  const connDave = await connect(port);
  const connAlice = await connect(port);
  try {
    // dave se connecte mais n'est pas dans atelier
    connDave.send({ sender: 'dave', action: 'client-hello' });
    await connDave.waitFor(m => m.action === 'server-hello');
    connDave.send({ sender: 'dave', action: 'policy' });
    await connDave.waitFor(m => m.action === 'policy-ok');

    // dave demande les faits -> refusé
    connDave.send({ sender: 'dave', action: 'facts', group: 'atelier' });
    const denied = await connDave.waitFor(m => m.action === 'facts-denied');
    assert.equal(denied.code, 'not-allowed');

    // alice invite dave
    await fullHandshake(connAlice, 'alice');
    connAlice.send({ sender: 'alice', action: 'invite', group: 'atelier', dest: 'dave' });
    // dave rejoint
    connDave.send({ sender: 'dave', action: 'join', group: 'atelier' });
    // dave demande maintenant les faits -> autorisé
    connDave.send({ sender: 'dave', action: 'facts', group: 'atelier' });
    const factsOk = await connDave.waitFor(m => m.action === 'facts-ok' && m.group === 'atelier');
    assert.equal(factsOk.action, 'facts-ok');
    // les faits ne contiennent pas de blocked
    assert.ok(!factsOk.facts.some(f => f.predicate === 'blocked'));
    // dave est maintenant membre
    assert.ok(factsOk.facts.some(f => f.predicate === 'member' && f.terms[1] === 'dave'));
  } finally {
    await connDave.close();
    await connAlice.close();
    await shutdown(server);
  }
});

test('mute alice->bob : bob reçoit l\'event et why passe de Autorisé à Refusé', async () => {
  const { server, port } = await boot();
  const connAlice = await connect(port);
  const connBob   = await connect(port);
  try {
    const { pol: polBob, facts: factsBob } = await fullHandshake(connBob, 'bob');
    await fullHandshake(connAlice, 'alice');

    // bob construit son état local
    const stateBob = createClientState();
    stateBob.handleServerHello({ sender: 'bob', action: 'server-hello', policy: polBob.policy ?? { id: polBob.id, fingerprint: polBob.fingerprint } });
    // server-hello du serveur a la forme { sender, action, policy: { id, fingerprint } }
    // on relit le vrai server-hello reçu
    const helloMsg = connBob.messages.find(m => m.action === 'server-hello');
    // Recrée un state bob propre à partir des vrais messages reçus
    const stateBob2 = createClientState();
    stateBob2.handleServerHello(helloMsg);
    await stateBob2.handlePolicyOk(polBob);
    stateBob2.handleFactsOk(factsBob);

    // before mute : why gbroadcast doit être autorisé
    const before = stateBob2.why('gbroadcast', 'atelier');
    assert.equal(before.allowed, true, `attendu autorisé, obtenu: ${before.text}`);
    assert.equal(before.revision, 1);

    // alice sourdine bob
    connAlice.send({ sender: 'alice', action: 'mute', group: 'atelier', dest: 'bob' });

    // bob attend l'event
    const event = await connBob.waitFor(m => m.action === 'event' && m.type === 'muted');
    assert.equal(event.revision, 2);
    assert.equal(event.by, 'alice');
    assert.equal(event.dest, 'bob');

    // bob applique l'event sur son état local
    stateBob2.handleEvent(event);

    // after mute : why gbroadcast doit être refusé
    const after = stateBob2.why('gbroadcast', 'atelier');
    assert.equal(after.allowed, false);
    assert.equal(after.revision, 2);
    assert.ok(after.text.includes('sourdine'), `attendu sourdine, obtenu: ${after.text}`);

    stateBob2.close();
  } finally {
    await connAlice.close();
    await connBob.close();
    await shutdown(server);
  }
});

test('ligne TCP coupée en deux + deux lignes dans un seul write', async () => {
  const { server, port } = await boot();
  const conn = await connect(port);
  try {
    // Ligne client-hello coupée en deux morceaux
    const helloJson = JSON.stringify({ sender: 'bob', action: 'client-hello' }) + '\n';
    const mid = Math.floor(helloJson.length / 2);
    conn.sendRaw(helloJson.slice(0, mid));
    await new Promise(r => setTimeout(r, 10));
    conn.sendRaw(helloJson.slice(mid));
    await conn.waitFor(m => m.action === 'server-hello');

    // Deux messages dans un seul write : policy + facts collés
    const policyJson = JSON.stringify({ sender: 'bob', action: 'policy' }) + '\n';
    const factsJson  = JSON.stringify({ sender: 'bob', action: 'facts', group: 'atelier' }) + '\n';
    conn.sendRaw(policyJson + factsJson);

    await conn.waitFor(m => m.action === 'policy-ok');
    const facts = await conn.waitFor(m => m.action === 'facts-ok');
    assert.equal(facts.group, 'atelier');
  } finally {
    await conn.close();
    await shutdown(server);
  }
});
