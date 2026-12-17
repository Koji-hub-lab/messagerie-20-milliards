'use strict';
const { createServer } = require('node:http');
const { createConnection } = require('node:net');
const { readFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { join, extname, normalize } = require('node:path');
const { startServer } = require('./server');
const { createFramer } = require('./client/framing');
const { createSession } = require('./client/session');

const WEB_DIR = join(__dirname, '..', 'web');
const WEB_PORT = Number(process.env.WEB_PORT ?? 3636);
const TCP_PORT = Number(process.env.TCP_PORT ?? 7012);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
};

function wsSend(socket, obj) {
  if (socket.destroyed) return;
  const data = Buffer.from(JSON.stringify(obj), 'utf8');
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x81, data.length]);
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  socket.write(Buffer.concat([header, data]));
}

function attachWebSocket(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);

  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) break;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) break;

      let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const decoded = Buffer.alloc(len);
        for (let i = 0; i < len; i++) decoded[i] = payload[i] ^ mask[i % 4];
        payload = decoded;
      }

      buf = buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        socket.end(Buffer.from([0x88, 0x00]));
        onClose();
        return;
      }
      if (opcode === 0x9) {
        socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (opcode === 0x1) {
        try {
          onMessage(JSON.parse(payload.toString('utf8')));
        } catch {
          wsSend(socket, { event: 'error.json', msg: 'JSON invalide.' });
        }
      }
    }
  });

  socket.on('close', onClose);
  socket.on('error', onClose);
}

async function main() {
  // Démarre le serveur TCP du projet 2 (sauf si EXTERNAL_TCP=1).
  let tcpSrv = null;
  if (!process.env.EXTERNAL_TCP) {
    tcpSrv = await startServer(TCP_PORT);
    console.log(`Serveur TCP projet 2 sur 127.0.0.1:${TCP_PORT}`);
  }

  // pseudo -> { ws, tcp, session }
  const clients = new Map();

  function broadcastWs(msg, exceptUser = null) {
    for (const [u, c] of clients) {
      if (u !== exceptUser) wsSend(c.ws, msg);
    }
  }

  function groupListFor(user, session) {
    const g = session.getState().getGroup('atelier');
    if (!g) {
      return [{ name: 'atelier', type: 'private', members: '?', member: false }];
    }
    const members = g.facts.filter(f => f.predicate === 'member' && f.terms[0] === 'atelier');
    const isMember = members.some(f => f.terms[1] === user);
    return [{ name: 'atelier', type: 'private', members: members.length, member: isMember }];
  }

  function openClientBridge(ws, user) {
    const tcp = createConnection({ host: '127.0.0.1', port: TCP_PORT });
    const tcpSend = msg => {
      if (!tcp.destroyed) tcp.write(JSON.stringify(msg) + '\n');
    };

    const session = createSession(user, tcpSend, line => {
      wsSend(ws, { event: 'notice', msg: line });
    });

    const entry = { ws, tcp, session };
    clients.set(user, entry);

    let queue = Promise.resolve();
    let welcomed = false;

    const framer = createFramer(msg => {
      queue = queue.then(async () => {
        await session.handleMessage(msg);

        if (msg.action === 'policy-ok' && !welcomed) {
          if (session.getState().getPolicy()) {
            welcomed = true;
            wsSend(ws, { sender: 'server', msg: `Bienvenue ${user}`, event: 'user.connected' });
            broadcastWs({ sender: 'server', user, event: 'user.new' }, user);
            tcpSend({ sender: user, action: 'facts', group: 'atelier' });
          } else {
            wsSend(ws, { sender: 'server', msg: 'Vérification de la politique échouée.', event: 'user.connectionFailed' });
            ws.end();
          }
          return;
        }

        if (msg.action === 'facts-ok') {
          wsSend(ws, { sender: 'server', groups: groupListFor(user, session), event: 'group.list' });
          return;
        }

        if (msg.action === 'facts-denied') {
          wsSend(ws, { event: 'error.notAllowed', msg: 'Consultation des faits refusée (non membre).' });
          wsSend(ws, { sender: 'server', groups: groupListFor(user, session), event: 'group.list' });
          return;
        }

        if (msg.action === 'denied') {
          wsSend(ws, { event: 'error.notAllowed', msg: `Action ${msg.request} refusée par le serveur.` });
          return;
        }

        if (msg.action === 'error') {
          wsSend(ws, { event: 'error.server', msg: `Erreur serveur : ${msg.code}` });
          return;
        }

        if (msg.action === 'gbroadcast') {
          if (msg.sender !== user) {
            wsSend(ws, { sender: msg.sender, group: msg.group, msg: msg.msg, event: 'group.message' });
          }
          return;
        }

        if (msg.action === 'event') {
          wsSend(ws, { sender: 'server', groups: groupListFor(user, session), event: 'group.list' });
          if (msg.type === 'joined') {
            wsSend(ws, { sender: 'server', group: msg.group, user: msg.by, event: 'group.userJoined' });
          } else if (msg.type === 'left') {
            wsSend(ws, { sender: 'server', group: msg.group, user: msg.by, event: 'group.userLeft' });
          } else if (msg.type === 'kicked') {
            const g = session.getState().getGroup(msg.group);
            if (g && g.synced) {
              wsSend(ws, { sender: 'server', group: msg.group, user: msg.dest, event: 'group.userLeft' });
            }
          }
        }
      });
    });

    tcp.setEncoding('utf8');
    tcp.on('connect', () => tcpSend({ sender: user, action: 'client-hello' }));
    tcp.on('data', chunk => framer.push(chunk));
    tcp.on('error', err => wsSend(ws, { event: 'error.tcp', msg: `Erreur TCP : ${err.message}` }));
    tcp.on('end', () => session.close());

    return entry;
  }

  function handleSlash(entry, user, groupName, text) {
    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = parts[0];

    if (cmd === 'why') {
      const action = parts[1];
      const dest = parts[2] || '-';
      if (!action) {
        wsSend(entry.ws, { event: 'notice', msg: 'Usage : /why <action> [dest]' });
        return;
      }
      const res = entry.session.getState().why(action, groupName, dest);
      wsSend(entry.ws, { event: res.available && !res.allowed ? 'error.why' : 'notice', msg: `[local] ${res.text}` });
      return;
    }

    if (cmd === 'facts') {
      entry.session.handleInput(`facts;${parts[1] || groupName}`);
      return;
    }

    if (cmd === 'members') {
      const g = entry.session.getState().getGroup(groupName);
      if (!g || !g.synced) {
        wsSend(entry.ws, { event: 'notice', msg: 'Copie locale indisponible (fais /facts).' });
        return;
      }
      const names = g.facts
        .filter(f => f.predicate === 'member' && f.terms[0] === groupName)
        .map(f => {
          const r = g.facts.find(x => x.predicate === 'role' && x.terms[0] === groupName && x.terms[1] === f.terms[1]);
          return r ? `${f.terms[1]} (${r.terms[2]})` : f.terms[1];
        });
      wsSend(entry.ws, { event: 'notice', msg: `Membres (rév. ${g.revision}) : ${names.join(', ')}` });
      return;
    }

    if (['mute', 'unmute', 'kick', 'invite', 'ban', 'unban', 'promote', 'demote'].includes(cmd)) {
      if (!parts[1]) {
        wsSend(entry.ws, { event: 'notice', msg: `Usage : /${cmd} <pseudo>` });
        return;
      }
      entry.tcp.write(JSON.stringify({ sender: user, action: cmd, group: groupName, dest: parts[1] }) + '\n');
      return;
    }

    if (cmd === 'join' || cmd === 'leave') {
      entry.tcp.write(JSON.stringify({ sender: user, action: cmd, group: parts[1] || groupName }) + '\n');
      return;
    }

    wsSend(entry.ws, { event: 'error.cmd', msg: `Commande /${cmd} inconnue.` });
  }

  function handleWsMessage(ws, state, data) {
    if (!data || typeof data !== 'object') return;

    if (!state.user) {
      const nick = typeof data.sender === 'string' ? data.sender.trim() : '';
      if (data.action !== 'connection' || !nick || clients.has(nick)) {
        wsSend(ws, {
          sender: 'server',
          msg: !nick ? 'Pseudo invalide.' : 'Pseudo déjà connecté.',
          event: 'user.connectionFailed',
        });
        ws.end();
        return;
      }
      state.user = nick;
      state.entry = openClientBridge(ws, nick);
      return;
    }

    const user = state.user;
    const entry = state.entry;

    switch (data.action) {
      case 'list':
        wsSend(ws, { sender: 'server', users: [...clients.keys()], event: 'user.list' });
        break;

      case 'group.list':
        wsSend(ws, { sender: 'server', groups: groupListFor(user, entry.session), event: 'group.list' });
        break;

      case 'quit':
        ws.end();
        break;

      case 'group.message':
        if (typeof data.msg === 'string' && data.msg.startsWith('/')) {
          handleSlash(entry, user, data.group, data.msg);
        } else {
          entry.tcp.write(JSON.stringify({ sender: user, action: 'gbroadcast', group: data.group, msg: data.msg }) + '\n');
        }
        break;

      case 'group.invite':
        entry.tcp.write(JSON.stringify({ sender: user, action: 'invite', group: data.group, dest: data.dest }) + '\n');
        break;

      case 'group.join':
        entry.tcp.write(JSON.stringify({ sender: user, action: 'join', group: data.group }) + '\n');
        break;

      case 'group.leave':
        entry.tcp.write(JSON.stringify({ sender: user, action: 'leave', group: data.group }) + '\n');
        break;

      case 'group.create':
      case 'broadcast':
      case 'private':
        wsSend(ws, {
          event: 'error.unsupported',
          msg: 'chat.dl du projet 2 gère le groupe atelier (messages, /why, /facts, /mute, /kick).',
        });
        break;

      default:
        wsSend(ws, { event: 'error.action', msg: `Action ${data.action} non supportée.` });
    }
  }

  const httpServer = createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const filePath = normalize(join(WEB_DIR, rel));
    if (!filePath.startsWith(WEB_DIR)) {
      res.writeHead(403).end('Interdit');
      return;
    }
    try {
      const content = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(content);
    } catch {
      res.writeHead(404).end('Introuvable');
    }
  });

  httpServer.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const state = { user: null, entry: null };
    attachWebSocket(
      socket,
      msg => handleWsMessage(socket, state, msg),
      () => {
        if (state.user && clients.get(state.user)?.ws === socket) {
          const { tcp, session } = clients.get(state.user);
          clients.delete(state.user);
          if (!tcp.destroyed) tcp.end();
          session.close();
          broadcastWs({ sender: 'server', user: state.user, event: 'user.quit' });
        }
      }
    );
  });

  httpServer.on('close', () => {
    if (tcpSrv) {
      tcpSrv.policy.close();
      tcpSrv.server.close();
    }
  });

  httpServer.listen(WEB_PORT, '127.0.0.1', () => {
    console.log(`Interface web projet 2 sur http://127.0.0.1:${WEB_PORT}`);
  });
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
