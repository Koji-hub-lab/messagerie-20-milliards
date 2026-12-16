'use strict';
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { join, extname, normalize } = require('node:path');
const { Policy } = require('./common/policy/policy');
const { DOMAIN } = require('./common/policy/domain');
const { PARTICIPANTS, initializeGroup, dispatch } = require('./server/server');

const WEB_DIR = join(__dirname, '..', 'web');
const PORT = Number(process.env.WEB_PORT ?? 3636);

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
  const source = await readFile(join(__dirname, 'common/policy/chat.dl'), 'utf8');
  const policy = await Policy.load(DOMAIN, source);
  const groups = initializeGroup(policy);
  const clients = new Map(); // user -> socket

  function broadcastAll(msg, exceptUser = null) {
    for (const [u, sock] of clients) {
      if (u !== exceptUser) wsSend(sock, msg);
    }
  }

  function groupListFor(user) {
    const list = [];
    for (const [name, g] of groups) {
      const joinMode = g.settings.get('join') === 'open' ? 'public' : 'private';
      list.push({
        name,
        type: joinMode,
        members: g.members.size,
        member: g.members.has(user),
      });
    }
    return list;
  }

  function sendGroupLists() {
    for (const [u, sock] of clients) {
      wsSend(sock, { sender: 'server', groups: groupListFor(u), event: 'group.list' });
    }
  }

  function sendDenied(socket, res) {
    const msg = res.reasons?.length
      ? res.reasons.map(r => r.message).join(' ')
      : 'Action refusée par la politique Datalog.';
    wsSend(socket, { sender: 'server', event: 'error.notAllowed', msg });
  }

  function handleSlashCommand(socket, user, groupName, text) {
    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = parts[0];

    let input = null;
    if (cmd === 'members' || cmd === 'states') {
      input = { sender: user, action: cmd, group: groupName };
    } else if (cmd === 'mute' || cmd === 'unmute' || cmd === 'promote' || cmd === 'demote' || cmd === 'unban') {
      input = { sender: user, action: cmd, group: groupName, dest: parts[1] };
    } else if (cmd === 'kick' || cmd === 'ban') {
      input = { sender: user, action: cmd, group: groupName, dest: parts[1], reason: parts.slice(2).join(' ') || 'Modération' };
    } else if (cmd === 'set') {
      input = { sender: user, action: 'set', group: groupName, key: parts[1], value: parts[2] };
    } else if (cmd === 'join') {
      input = { sender: user, action: 'join', group: parts[1] || groupName };
    } else if (cmd === 'block' || cmd === 'unblock') {
      input = { sender: user, action: cmd, dest: parts[1] };
    } else if (cmd === 'can') {
      const what = parts[1];
      const dest = parts[2];
      const reason = parts.slice(3).join(' ') || 'test';
      input = { sender: user, action: 'can', what, group: groupName, dest, reason, msg: 'test' };
    } else {
      wsSend(socket, { event: 'error.cmd', msg: `Commande /${cmd} inconnue.` });
      return;
    }

    const res = dispatch(user, input, policy, groups);
    if (res.status === 'invalid-request') {
      wsSend(socket, { event: 'error.invalid', msg: 'Commande mal formée.' });
      return;
    }
    if (res.status === 'denied') {
      sendDenied(socket, res);
      return;
    }

    if (cmd === 'members') {
      const txt = res.members.map(m => `${m.name} (${m.role})`).join(', ');
      wsSend(socket, { event: 'notice', msg: `Membres : ${txt}` });
    } else if (cmd === 'states') {
      const txt = res.events.map(ev => `${ev.type}(${ev.user || ev.key || ''})`).join(' · ');
      wsSend(socket, { event: 'notice', msg: `Événements : ${txt || 'aucun'}` });
    } else if (cmd === 'can') {
      const motif = res.reasons?.length ? ` (${res.reasons.map(r => r.message).join(' ')})` : '';
      wsSend(socket, { event: 'notice', msg: `can(${res.what}) -> ${res.allowed ? 'AUTORISÉ' : 'REFUSÉ'}${motif}` });
    } else if (cmd === 'kick' || cmd === 'ban') {
      const g = groups.get(groupName);
      if (g) {
        for (const m of g.members.keys()) {
          if (clients.has(m)) wsSend(clients.get(m), { sender: 'server', group: groupName, user: parts[1], event: 'group.userLeft' });
        }
      }
      if (clients.has(parts[1])) {
        wsSend(clients.get(parts[1]), { sender: 'server', group: groupName, user: parts[1], event: 'group.userLeft' });
      }
      sendGroupLists();
    } else if (cmd === 'join') {
      const targetGroup = parts[1] || groupName;
      const g = groups.get(targetGroup);
      if (g) {
        for (const m of g.members.keys()) {
          if (clients.has(m)) wsSend(clients.get(m), { sender: 'server', group: targetGroup, user, event: 'group.userJoined' });
        }
      }
      sendGroupLists();
    } else {
      wsSend(socket, { event: 'notice', msg: `Commande ${cmd} appliquée.` });
    }
  }

  function handleWsMessage(socket, state, data) {
    if (!data || typeof data !== 'object') return;

    if (!state.user) {
      if (data.action !== 'connection' || !PARTICIPANTS.includes(data.sender) || clients.has(data.sender)) {
        const msg = !PARTICIPANTS.includes(data.sender)
          ? `Pseudo refusé. Comptes autorisés : ${PARTICIPANTS.join(', ')}.`
          : 'Pseudo déjà connecté.';
        wsSend(socket, { sender: 'server', msg, event: 'user.connectionFailed' });
        socket.end();
        return;
      }
      state.user = data.sender;
      clients.set(state.user, socket);
      wsSend(socket, { sender: 'server', msg: `Bienvenue ${state.user}`, event: 'user.connected' });
      broadcastAll({ sender: 'server', user: state.user, event: 'user.new' }, state.user);
      return;
    }

    const user = state.user;

    switch (data.action) {
      case 'list':
        wsSend(socket, { sender: 'server', users: [...clients.keys()], event: 'user.list' });
        break;

      case 'group.list':
        wsSend(socket, { sender: 'server', groups: groupListFor(user), event: 'group.list' });
        break;

      case 'quit':
        socket.end();
        break;

      case 'group.create': {
        const res = dispatch(user, { sender: user, action: 'cgroupe', group: data.group }, policy, groups);
        if (res.status === 'denied') return sendDenied(socket, res);
        if (res.status === 'invalid-request') return wsSend(socket, { event: 'error.invalid', msg: 'Nom de groupe invalide.' });
        if (data.type === 'public') {
          dispatch(user, { sender: user, action: 'set', group: data.group, key: 'join', value: 'open' }, policy, groups);
        }
        wsSend(socket, { sender: 'server', group: data.group, msg: `Groupe ${data.group} créé`, event: 'group.created' });
        sendGroupLists();
        break;
      }

      case 'group.invite': {
        const res = dispatch(user, { sender: user, action: 'invite', group: data.group, dest: data.dest }, policy, groups);
        if (res.status === 'denied') return sendDenied(socket, res);
        if (res.status === 'invalid-request') return wsSend(socket, { event: 'error.invalid', msg: 'Destinataire invalide.' });
        if (clients.has(data.dest)) {
          wsSend(clients.get(data.dest), {
            sender: user, group: data.group,
            msg: `${user} t'invite dans ${data.group}`, event: 'group.invited',
          });
        }
        wsSend(socket, { sender: 'server', group: data.group, msg: `Invitation envoyée à ${data.dest}`, event: 'group.inviteSent' });
        break;
      }

      case 'group.join': {
        const res = dispatch(user, { sender: user, action: 'join', group: data.group }, policy, groups);
        if (res.status === 'denied') return sendDenied(socket, res);
        const g = groups.get(data.group);
        if (g) {
          for (const m of g.members.keys()) {
            if (clients.has(m)) wsSend(clients.get(m), { sender: 'server', group: data.group, user, event: 'group.userJoined' });
          }
        }
        sendGroupLists();
        break;
      }

      case 'group.leave': {
        const g = groups.get(data.group);
        const membersBefore = g ? [...g.members.keys()] : [];
        const res = dispatch(user, { sender: user, action: 'leave', group: data.group }, policy, groups);
        if (res.status === 'denied') return sendDenied(socket, res);
        for (const m of membersBefore) {
          if (clients.has(m)) wsSend(clients.get(m), { sender: 'server', group: data.group, user, event: 'group.userLeft' });
        }
        sendGroupLists();
        break;
      }

      case 'group.message': {
        if (typeof data.msg === 'string' && data.msg.startsWith('/')) {
          handleSlashCommand(socket, user, data.group, data.msg);
          return;
        }
        const res = dispatch(user, { sender: user, action: 'gbroadcast', group: data.group, msg: data.msg }, policy, groups);
        if (res.status === 'denied') return sendDenied(socket, res);
        const g = groups.get(data.group);
        const lastMsg = g?.messages.at(-1);
        for (const destUser of lastMsg?.recipients ?? []) {
          if (clients.has(destUser)) {
            wsSend(clients.get(destUser), { sender: user, group: data.group, msg: data.msg, event: 'group.message' });
          }
        }
        break;
      }

      case 'broadcast':
      case 'private':
        wsSend(socket, {
          event: 'error.unsupported',
          msg: 'chat.dl gère uniquement les groupes (ex. atelier). Utilise un groupe ou /block, /mute, etc.',
        });
        break;

      default:
        wsSend(socket, { event: 'error.action', msg: `Action ${data.action} non supportée.` });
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
      res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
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

    const state = { user: null };
    attachWebSocket(
      socket,
      msg => handleWsMessage(socket, state, msg),
      () => {
        if (state.user && clients.get(state.user) === socket) {
          clients.delete(state.user);
          broadcastAll({ sender: 'server', user: state.user, event: 'user.quit' });
        }
      }
    );
  });

  httpServer.on('close', () => policy.close());
  httpServer.listen(PORT, '127.0.0.1', () => {
    console.log(`Interface web + pont Datalog sur http://127.0.0.1:${PORT}`);
  });
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });