'use strict';
const { createConnection } = require('node:net');
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');
const { createFramer } = require('./src/client/framing');
const { createSession } = require('./src/client/session');

// Sérialise et envoie un objet JSON sur un Writable (ou socket).
function sender(writable) {
  return (msg) => writable.write(JSON.stringify(msg) + '\n');
}

// Affiche une ligne sur stdout.
function log(line) {
  process.stdout.write(line + '\n');
}

// Mode rejeu fichier : lit un fichier .ndjson et rejoue chaque message.
async function replayFile(path, pseudo) {
  const pseudo_ = pseudo || 'replay';
  const session = createSession(pseudo_, () => {}, log);
  const framer = createFramer(
    async (msg) => { await session.handleMessage(msg); },
    (err, line) => { log(`JSON invalide : ${line}`); }
  );

  await new Promise((resolve, reject) => {
    const stream = createReadStream(path, { encoding: 'utf8' });
    stream.on('data', chunk => framer.push(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });

  // Si une commande why est passée en argument après --replay <fichier>
  const whyIdx = process.argv.indexOf('--why');
  if (whyIdx !== -1) {
    const cmd = process.argv[whyIdx + 1];
    if (cmd) session.handleInput('why;' + cmd);
  }

  session.close();
}

// Mode TCP interactif.
function runTcp(pseudo) {
  const port = Number(process.env.PORT ?? 7012);
  const socket = createConnection({ host: '127.0.0.1', port });

  const send = sender(socket);
  const session = createSession(pseudo, send, log);

  const framer = createFramer(
    async (msg) => { await session.handleMessage(msg); },
    (err, line) => { log(`JSON invalide : ${line}`); }
  );

  socket.setEncoding('utf8');
  socket.on('data', chunk => framer.push(chunk));
  socket.on('end', () => { log('connexion fermée'); session.close(); });
  socket.on('error', err => { log(`erreur socket : ${err.message}`); session.close(); });

  socket.on('connect', () => {
    send({ sender: pseudo, action: 'client-hello' });
  });

  // Lecture stdin pour les commandes interactives
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', line => session.handleInput(line));
  rl.on('close', () => socket.end());
}

// Point d'entrée
const args = process.argv.slice(2);
const replayIdx = args.indexOf('--replay');

if (replayIdx !== -1) {
  const path = args[replayIdx + 1];
  if (!path) { console.error('usage : node src/client.js --replay <fichier.ndjson>'); process.exitCode = 1; }
  else replayFile(path, args.find((a, i) => i !== replayIdx && i !== replayIdx + 1 && !a.startsWith('-'))).catch(err => { console.error(err.message); process.exitCode = 1; });
} else if (args[0]) {
  runTcp(args[0]);
} else {
  console.error('usage : node src/client.js <pseudo>  |  node src/client.js --replay <fichier.ndjson>');
  process.exitCode = 1;
}
