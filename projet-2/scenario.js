'use strict';
const { createServer } = require('node:net');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { Policy } = require('./src/common/policy/policy');
const { DOMAIN } = require('./src/common/policy/domain');

const GROUP = 'atelier';
const fact = (predicate, ...terms) => ({ predicate, terms });

async function scenario() {
  const source = await readFile(join(__dirname, 'src/common/policy/chat.dl'), 'utf8');
  const policy = await Policy.load(DOMAIN, source);
  try {
    const { id, fingerprint, sha256 } = policy;
    const facts = [fact('member', GROUP, 'alice'), fact('member', GROUP, 'bob'), fact('member', GROUP, 'carol'), fact('role', GROUP, 'alice', 'owner')];
    const mute = { user: 'alice', action: 'mute', group: GROUP, dest: 'bob' };
    const kick = { user: 'bob', action: 'kick', group: GROUP, dest: 'carol' };
    if (!policy.decide(mute, facts).allowed) throw new Error('Le banc attend que la propriétaire puisse modérer.');
    return [
      { sender: 'bob', action: 'server-hello', msg: 'Bienvenue bob', policy: { id, fingerprint } },
      { action: 'policy-ok', id, fingerprint, sha256, source, domain: DOMAIN },
      { action: 'facts-ok', group: GROUP, revision: 1, policy: fingerprint, facts },
      { action: 'event', group: GROUP, revision: 2, policy: fingerprint, type: 'muted', by: mute.user, dest: mute.dest },
      // Événement fictif prévu par l'exercice. La politique de référence refuse cette exclusion.
      { action: 'event', group: GROUP, revision: 3, policy: fingerprint, type: 'kicked', by: kick.user, dest: kick.dest },
    ];
  } finally { policy.close(); }
}

async function main() {
  const lines = (await scenario()).map(message => JSON.stringify(message)).join('\n') + '\n';
  if (process.argv.includes('--serve')) {
    const server = createServer(socket => {
      socket.on('error', () => socket.destroy());
      socket.end(lines);
    });
    server.listen(Number(process.env.PORT ?? 7012), '127.0.0.1', () => {
      console.log(`Banc TCP local sur le port ${server.address().port}`);
    });
  } else {
    process.stdout.write(lines);
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { scenario };
