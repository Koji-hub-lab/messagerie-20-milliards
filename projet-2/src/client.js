'use strict';
const { createConnection } = require('node:net');
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');
const { createFramer } = require('./client/framing');
const { createSession } = require('./client/session');

function sender(writable) {
  return (msg) => writable.write(JSON.stringify(msg) + '\n');
}

function log(line) {
  process.stdout.write(line + '\n');
}

async function replayFile(filePath, pseudo, whyCmd) {
  const session = createSession(pseudo || 'replay', () => {}, log);
  let queue = Promise.resolve();
  const framer = createFramer(
    (msg) => { queue = queue.then(() => session.handleMessage(msg)); },
    (err, line) => { log(`JSON invalide : ${line}`); }
  );

  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath, { encoding: 'utf8' });
    stream.on('data', chunk => framer.push(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });

  await queue;

  if (whyCmd) {
    session.handleInput('why;' + whyCmd);
  }

  session.close();
}

function runTcp(pseudo) {
  const port = Number(process.env.PORT ?? 7012);
  const socket = createConnection({ host: '127.0.0.1', port });

  const send = sender(socket);
  const session = createSession(pseudo, send, log);
  let queue = Promise.resolve();

  const framer = createFramer(
    (msg) => { queue = queue.then(() => session.handleMessage(msg)); },
    (err, line) => { log(`JSON invalide : ${line}`); }
  );

  socket.setEncoding('utf8');
  socket.on('data', chunk => framer.push(chunk));
  socket.on('end', () => {
    queue.then(() => { log('connexion fermée'); session.close(); });
  });
  socket.on('error', err => { log(`erreur socket : ${err.message}`); session.close(); });

  socket.on('connect', () => {
    send({ sender: pseudo, action: 'client-hello' });
  });

  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', line => session.handleInput(line));
  rl.on('close', () => socket.end());
}

const args = process.argv.slice(2);
const replayIdx = args.indexOf('--replay');

if (replayIdx !== -1) {
  const filePath = args[replayIdx + 1];
  const whyIdx = args.indexOf('--why');
  const whyCmd = whyIdx !== -1 ? args[whyIdx + 1] : null;
  const pseudo = args.find((a, i) =>
    i !== replayIdx && i !== replayIdx + 1 && i !== whyIdx && i !== whyIdx + 1 && !a.startsWith('-')
  );
  if (!filePath) {
    console.error('usage : node src/client.js --replay <fichier.ndjson>');
    process.exitCode = 1;
  } else {
    replayFile(filePath, pseudo, whyCmd).catch(err => {
      console.error(err.message);
      process.exitCode = 1;
    });
  }
} else if (args[0]) {
  runTcp(args[0]);
} else {
  console.error('usage : node src/client.js <pseudo>  |  node src/client.js --replay <fichier.ndjson>');
  process.exitCode = 1;
}
