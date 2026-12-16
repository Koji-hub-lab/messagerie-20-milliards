const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(path.join(__dirname, 'tchat.db'));

function run(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function get(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
    });
}

function all(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
    });
}

async function init() {
    await run('PRAGMA foreign_keys = ON');
    await run(`CREATE TABLE IF NOT EXISTS users (id           INTEGER PRIMARY KEY AUTOINCREMENT,
                                                nickname     TEXT NOT NULL UNIQUE,
                                                created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                                last_seen_at TEXT)`);

    await run(`CREATE TABLE IF NOT EXISTS chat_groups (id         INTEGER PRIMARY KEY AUTOINCREMENT,
                                                        name       TEXT NOT NULL UNIQUE,
                                                        type       TEXT NOT NULL CHECK (type IN ('public', 'private')),
                                                        owner_id   INTEGER NOT NULL REFERENCES users(id),
                                                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

    await run(`CREATE TABLE IF NOT EXISTS group_members(group_id  INTEGER NOT NULL REFERENCES chat_groups(id),
                                                        user_id   INTEGER NOT NULL REFERENCES users(id),
                                                        joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                                        PRIMARY KEY (group_id, user_id))`);

    await run(`CREATE TABLE IF NOT EXISTS group_invitations(group_id   INTEGER NOT NULL REFERENCES chat_groups(id),
                                                            invitee_id INTEGER NOT NULL REFERENCES users(id),
                                                            inviter_id INTEGER NOT NULL REFERENCES users(id),
                                                            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                                            PRIMARY KEY (group_id, invitee_id))`);

    await run(`CREATE TABLE IF NOT EXISTS messages(id         INTEGER PRIMARY KEY AUTOINCREMENT,
                                                    kind       TEXT NOT NULL CHECK (kind IN ('broadcast', 'private', 'group')),
                                                    sender_id  INTEGER NOT NULL REFERENCES users(id),
                                                    dest_id    INTEGER REFERENCES users(id),
                                                    group_id   INTEGER REFERENCES chat_groups(id),
                                                    content    TEXT NOT NULL,
                                                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

    
    await run(`CREATE TABLE IF NOT EXISTS group_events(id         INTEGER PRIMARY KEY AUTOINCREMENT,
                                                        group_id   INTEGER NOT NULL REFERENCES chat_groups(id),
                                                        user_id    INTEGER NOT NULL REFERENCES users(id),
                                                        type       TEXT NOT NULL CHECK (type IN ('created', 'invited', 'joined', 'left')),
                                                        details    TEXT,
                                                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
}

async function getOrCreateUser(nickname) {
    await run('INSERT OR IGNORE INTO users (nickname) VALUES (?)', [nickname]);
    return get('SELECT * FROM users WHERE nickname = ?', [nickname]);
}

function getUser(nickname) {
    return get('SELECT * FROM users WHERE nickname = ?', [nickname]);
}

function markSeen(nickname) {
    return run('UPDATE users SET last_seen_at = CURRENT_TIMESTAMP WHERE nickname = ?', [nickname]);
}

function getGroup(name) {
    return get('SELECT * FROM chat_groups WHERE name = ?', [name]);
}

async function isMember(groupId, userId) {
    const row = await get('SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?', [groupId, userId]);
    return row !== undefined;
}

async function hasInvitation(groupId, userId) {
    const row = await get('SELECT 1 AS ok FROM group_invitations WHERE group_id = ? AND invitee_id = ?', [groupId, userId]);
    return row !== undefined;
}

function logEvent(groupId, userId, type, details = null) {
    return run('INSERT INTO group_events (group_id, user_id, type, details) VALUES (?, ?, ?, ?)',
               [groupId, userId, type, details]);
}

function saveMessage(kind, senderId, content, destId = null, groupId = null) {
    return run('INSERT INTO messages (kind, sender_id, dest_id, group_id, content) VALUES (?, ?, ?, ?, ?)',
               [kind, senderId, destId, groupId, content]);
}

function getMemberGroupNames(userId) {
    return all(`SELECT g.name FROM chat_groups g
                JOIN group_members m ON m.group_id = g.id
                WHERE m.user_id = ?`, [userId]);
}

function listVisibleGroups(userId) {
    return all(`SELECT g.name, g.type,
                       (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS members,
                       EXISTS (SELECT 1 FROM group_members WHERE group_id = g.id AND user_id = ?) AS member
                FROM chat_groups g
                WHERE g.type = 'public'
                   OR g.id IN (SELECT group_id FROM group_members WHERE user_id = ?)`,
               [userId, userId]);
}

module.exports = {
    run, get, all, init,
    getOrCreateUser, getUser, markSeen,
    getGroup, isMember, hasInvitation,
    logEvent, saveMessage,
    getMemberGroupNames, listVisibleGroups
};