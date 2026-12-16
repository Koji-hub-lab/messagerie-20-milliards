// Create a server socket and listen on port 3636
const socketio = require('socket.io');
const io = socketio.listen(3636);
const db = require('./db');
const ready = db.init().then(() => console.log('Base prête'));

let users = {};

let groups = {};

function roomName(group) {
    return 'group:' + group;
}

function sendError(socket, event, msg) {
    socket.emit('message', { sender: 'server', msg:msg, event:event});
}

// Handle event 'send' from client
io.on('connection', function(socket) {
    socket.on('send', async function(data) {
    try {
        await ready;
        console.log('Reçu :', data);
        if (!data.sender || (users[data.sender] === undefined && data.action !== 'connection')) {
            handleDisconnectedUser(socket, data);
            return;
        }
        switch (data.action) {
            case 'connection':    await handleConnectionAction(socket, data);  break;
            case 'broadcast':     await handleBroadcastAction(socket, data);   break;
            case 'private':       await handlePrivateAction(socket, data);     break;
            case 'list':          handleListAction(socket);                    break;
            case 'quit':          handleQuitAction(socket, data);              break;
            case 'group.create':  await handleGroupCreate(socket, data);       break;
            case 'group.invite':  await handleGroupInvite(socket, data);       break;
            case 'group.join':    await handleGroupJoin(socket, data);         break;
            case 'group.leave':   await handleGroupLeave(socket, data);        break;
            case 'group.message': await handleGroupMessage(socket, data);      break;
            case 'group.list':    await handleGroupList(socket, data);         break;
            default:              handleNotSupportedAction(socket, data);      break;
        }
    } catch (err) {
        console.error('Erreur serveur :', err);
        sendError(socket, 'error.server', 'Internal server error');
    }
    });

    // Handle event disconnect by program
    socket.on('disconnect', function() {
        disconnectUser(socket).catch(err => console.error('Erreur disconnect :', err));
    });
});

function handleDisconnectedUser(socket, data) {
    socket.emit('message', { sender: 'server', msg: `Sender ${data.sender} is not existed or disconnected`, event: 'error.user.notConnected' });
    socket.disconnect();
}

function handleNotSupportedAction(socket, data) {
    socket.emit('message', { sender: 'server', msg: `Action ${data.action} is not supported`, event: 'error.action.notSupported' });
}

async function handleConnectionAction(socket, data) {
    let username = data.sender;
    if (users[username] !== undefined) {
        socket.emit('message', { sender: 'server', msg: `Connection failed, nickname has already been taken `, event: 'user.connectionFailed' });
        socket.disconnect();
        return;
    }
    users[username] = socket.id;
    const user = await db.getOrCreateUser(username);
    const rows = await db.getMemberGroupNames(user.id);
    for (const r of rows) {
        socket.join(roomName(r.name));
    }
    socket.emit('message', { sender: 'server', msg: `Hello ${username}`, event: 'user.connected' });
    sendBroadcastMessage(socket, { sender: 'server', user: username, event: 'user.new' });
}

async function handleBroadcastAction(socket, data) {
    const sender = await db.getUser(data.sender);
    await db.saveMessage('broadcast', sender.id, data.msg);
    sendBroadcastMessage(socket, { sender: data.sender, msg: data.msg, event: 'user.broadcast' });
}

function handleListAction(socket) {
    socket.emit('message', { sender: 'server', users: Object.keys(users), event: 'user.list' });
}

function handleQuitAction(socket) {
    socket.disconnect();
}

async function disconnectUser(socket) {
    let disconnectedUser = null;
    for (let user in users) {
        if (users[user] === socket.id) {
            disconnectedUser = user;
            break;
        }
    }
    if (disconnectedUser) {
        delete users[disconnectedUser];
        sendBroadcastMessage(socket, { sender: 'server', user: disconnectedUser, event: 'user.quit' });
        await db.markSeen(disconnectedUser);
    }
}

function sendBroadcastMessage(socket, data) {
    socket.broadcast.emit('message', data);
}

async function handlePrivateAction(socket, data) {
    const sender = await db.getUser(data.sender);
    const dest = await db.getUser(data.dest);
    if (dest === undefined) {
        return sendError(socket, 'error.user.notFound', `User ${data.dest} not found`);
    }
    await db.saveMessage('private', sender.id, data.msg, dest.id);
    if (users[data.dest] !== undefined) {
        io.to(users[data.dest]).emit('message', { sender: data.sender, msg: data.msg, event: 'user.private' });
    } else {
        socket.emit('message', { sender: 'server', msg: `${data.dest} is offline, message saved`, event: 'user.privateSaved' });
    }
}

async function handleGroupCreate(socket, data) {
    if (!data.group || (data.type !== 'public' && data.type !== 'private')) {
        return sendError(socket, 'error.group.invalid', 'Group name or type is invalid');
    }
    if ((await db.getGroup(data.group)) !== undefined) {
        return sendError(socket, 'error.group.exists', `Group ${data.group} already exists`);
    }
    const owner = await db.getUser(data.sender);
    const res = await db.run('INSERT INTO chat_groups (name, type, owner_id) VALUES (?, ?, ?)',
                             [data.group, data.type, owner.id]);
    await db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [res.lastID, owner.id]);
    await db.logEvent(res.lastID, owner.id, 'created', data.type);
    socket.join(roomName(data.group));
    socket.emit('message', { sender: 'server', group: data.group, msg: `Group ${data.group} created`, event: 'group.created' });
}

async function handleGroupInvite(socket, data) {
    const g = await db.getGroup(data.group);
    if (g === undefined) {
        return sendError(socket, 'error.group.notFound', `Group ${data.group} not found`);
    }
    const inviter = await db.getUser(data.sender);
    if (!(await db.isMember(g.id, inviter.id))) {
        return sendError(socket, 'error.group.notMember', `You are not a member of ${data.group}`);
    }
    const invitee = await db.getUser(data.dest);
    if (invitee === undefined) {
        return sendError(socket, 'error.user.notFound', `User ${data.dest} not found`);
    }
    if (await db.isMember(g.id, invitee.id)) {
        return sendError(socket, 'error.group.alreadyMember', `${data.dest} is already a member`);
    }
    await db.run('INSERT OR IGNORE INTO group_invitations (group_id, invitee_id, inviter_id) VALUES (?, ?, ?)',
                 [g.id, invitee.id, inviter.id]);
    await db.logEvent(g.id, inviter.id, 'invited', data.dest);
    if (users[data.dest] !== undefined) {
        io.to(users[data.dest]).emit('message', {
            sender: data.sender, group: data.group,
            msg: `${data.sender} invited you to group ${data.group}`, event: 'group.invited'
        });
    }
    socket.emit('message', { sender: 'server', group: data.group, msg: `Invitation sent to ${data.dest}`, event: 'group.inviteSent' });
}

async function handleGroupJoin(socket, data) {
    const g = await db.getGroup(data.group);
    if (g === undefined) {
        return sendError(socket, 'error.group.notFound', `Group ${data.group} not found`);
    }
    const user = await db.getUser(data.sender);
    if (await db.isMember(g.id, user.id)) {
        return sendError(socket, 'error.group.alreadyMember', `You are already in ${data.group}`);
    }
    if (!(await db.hasInvitation(g.id, user.id))) {
        return sendError(socket, 'error.group.notInvited', `You are not invited to ${data.group}`);
    }
    await db.run('DELETE FROM group_invitations WHERE group_id = ? AND invitee_id = ?', [g.id, user.id]);
    await db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [g.id, user.id]);
    await db.logEvent(g.id, user.id, 'joined');
    socket.join(roomName(data.group));
    io.to(roomName(data.group)).emit('message', { sender: 'server', group: data.group, user: data.sender, event: 'group.userJoined' });
}

async function handleGroupLeave(socket, data) {
    const g = await db.getGroup(data.group);
    if (g === undefined) {
        return sendError(socket, 'error.group.notFound', `Group ${data.group} not found`);
    }
    const user = await db.getUser(data.sender);
    if (!(await db.isMember(g.id, user.id))) {
        return sendError(socket, 'error.group.notMember', `You are not a member of ${data.group}`);
    }
    await db.run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [g.id, user.id]);
    await db.logEvent(g.id, user.id, 'left');
    io.to(roomName(data.group)).emit('message', { sender: 'server', group: data.group, user: data.sender, event: 'group.userLeft' });
    socket.leave(roomName(data.group));
}

async function handleGroupMessage(socket, data) {
    const g = await db.getGroup(data.group);
    if (g === undefined) {
        return sendError(socket, 'error.group.notFound', `Group ${data.group} not found`);
    }
    const user = await db.getUser(data.sender);
    if (!(await db.isMember(g.id, user.id))) {
        return sendError(socket, 'error.group.notMember', `You are not a member of ${data.group}`);
    }
    await db.saveMessage('group', user.id, data.msg, null, g.id);
    socket.to(roomName(data.group)).emit('message', { sender: data.sender, group: data.group, msg: data.msg, event: 'group.message' });
}

async function handleGroupList(socket, data) {
    const user = await db.getUser(data.sender);
    const rows = await db.listVisibleGroups(user.id);
    const groups = rows.map(g => ({
        name: g.name,
        type: g.type,
        members: g.members,
        member: g.member === 1
    }));
    socket.emit('message', { sender: 'server', groups: groups, event: 'group.list' });
}