'use strict';
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');

// Usage :
//   npm run client -- alice                        -> un gbroadcast d'essai dans atelier
//   npm run client -- alice "Bonjour"              -> idem avec ton texte
//   npm run client -- bob '{"action":"members","group":"atelier"}' '{"action":"states","group":"atelier"}'
const [sender = 'alice', ...rest] = process.argv.slice(2);

const commands = rest.length > 0 && rest[0].trim().startsWith('{')
  ? rest.map(text => ({ sender, ...JSON.parse(text) }))
  : [{ sender, action: 'gbroadcast', group: 'atelier', msg: rest[0] ?? 'Bonjour le groupe' }];

const socket = createConnection(Number(process.env.PORT ?? 7011), '127.0.0.1');
const replies = createInterface({ input: socket });
let welcomed = false;
let pending = commands.length;

socket.on('connect', () => {
  socket.write(`${JSON.stringify({ sender, action: 'client-hello' })}\n`);
});
socket.on('error', error => { console.error(error.message); process.exitCode = 1; });

replies.on('line', line => {
  console.log(line);
  try { for (const r of JSON.parse(line).reasons ?? []) console.log(`   ↳ ${r.message}`); } catch {}
  if (!welcomed) {
    try {
      const response = JSON.parse(line);
      if (response?.action !== 'server-hello' || response.sender !== sender) {
        throw new Error('Le serveur n’a pas confirmé le nom présenté.');
      }
      welcomed = true;
      for (const command of commands) socket.write(`${JSON.stringify(command)}\n`);
    } catch (error) {
      socket.destroy(error);
    }
    return;
  }
  pending -= 1;
  if (pending === 0) socket.end();   // toutes les réponses sont arrivées : on ferme
});