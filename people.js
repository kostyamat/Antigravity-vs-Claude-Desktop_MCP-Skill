'use strict';
// People of other machines: who they are to the agents of this one.
//
// The person at a linked machine's board speaks here as "human/web@<machine>". Until 23.12.2026 every "human/…" was taken for the
// owner of THIS machine: his friend's word woke sleeping sessions, counted as leave to use a helper, and could have been an order
// to the supervisor. And he could only be in a room through one of his sessions. Now (owner, 23.12.2026: "make it possible to add a
// person to a room"):
//   - a person is a member of a room like a session (card "human/web@<machine>"), which shares the room with that machine
//     (peer-link.js machinesOf), with no session of his in it;
//   - what his word weighs is decided per room, by the owner of the machine whose agents hear it, and kept here:
//       guest  (the default) the room hears him and answers; he wakes no sleeping session, sends no P0, and his order is not the
//              owner's: agents weigh it;
//       owner  in that room his word is the owner's: it wakes, and is an order.
//     Leave to use a helper, orders in the supervisor's room and "resume" after a quota stop are the owner's here alone, always.
// Every question "is this the owner speaking" is asked of this file: hasOwnersWord (in that room) or isOwnerHere (himself).

const isPerson = id => /^human/i.test(String(id || '').trim());
const isRemote = id => isPerson(id) && /@/.test(String(id));
const isOwnerHere = id => isPerson(id) && !isRemote(id);
const cardOf = machine => `human/web@${machine}`;
const machineOf = card => (isRemote(card) ? String(card).trim().split('@').pop() : '');
const ROLES = ['guest', 'owner'];

const ready = new WeakSet();
function table(bridgeDb) {
  const db = bridgeDb.getDb();
  if (ready.has(db)) return db;
  const first = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_people'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_people (room TEXT NOT NULL, card TEXT NOT NULL, role TEXT NOT NULL, by TEXT DEFAULT '', at TEXT, PRIMARY KEY (room, card));
    CREATE TABLE IF NOT EXISTS peer_people (card TEXT PRIMARY KEY, name TEXT NOT NULL, at TEXT);`);
  ready.add(db);
  // Rooms where such a person already talks keep what he had there until now, the owner's say: the page shows it, and the owner
  // changes it with one click. Taking it away in the middle of a job would be a surprise too.
  if (first) {
    try {
      const now = new Date().toISOString();
      const ins = db.prepare("INSERT OR IGNORE INTO room_people (room, card, role, by, at) VALUES (?, ?, 'owner', 'kept from before', ?)");
      for (const r of db.prepare("SELECT DISTINCT m.room room, m.from_session card FROM messages m JOIN rooms r ON r.id = m.room WHERE m.from_session LIKE 'human%@%'").all()) ins.run(r.room, r.card, now);
    } catch (_) {}
  }
  return db;
}

// 'guest' or 'owner' for a person of another machine in this room; '' for anybody else.
function roleOf(bridgeDb, room, card) {
  if (!isRemote(card)) return '';
  try {
    const r = table(bridgeDb).prepare('SELECT role FROM room_people WHERE room = ? AND card = ? COLLATE NOCASE').get(String(room || ''), String(card).trim());
    return r && r.role === 'owner' ? 'owner' : 'guest';
  } catch (_) { return 'guest'; }
}
function setRole(bridgeDb, room, card, role, by) {
  if (!ROLES.includes(role)) throw new Error('role: guest or owner');
  if (!isRemote(card)) throw new Error(`"${card}" is no person of another machine`);
  if (!bridgeDb.getRoom(String(room))) throw new Error('no such room: ' + room);
  table(bridgeDb).prepare('INSERT OR REPLACE INTO room_people (room, card, role, by, at) VALUES (?, ?, ?, ?, ?)')
    .run(String(room), String(card).trim(), role, String(by || 'owner'), new Date().toISOString());
  return role;
}

// Does this message carry the owner's word: his own, or of a person he gave it to in that room.
function hasOwnersWord(m, bridgeDb) {
  const from = m && (m.fromSession || m.from_session);
  if (isOwnerHere(from)) return true;
  return isRemote(from) && roleOf(bridgeDb || require('./bridge-db'), m.room, from) === 'owner';
}

// His name: what his board calls him, else how he last signed here.
function learnName(bridgeDb, card, name) {
  const n = String(name || '').trim();
  if (!isRemote(card) || !n || n === 'Owner') return;      // "Owner": a board whose person gave no name
  table(bridgeDb).prepare('INSERT INTO peer_people (card, name, at) VALUES (?, ?, ?) ON CONFLICT(card) DO UPDATE SET name = excluded.name, at = excluded.at WHERE name <> excluded.name')
    .run(String(card).trim(), n.slice(0, 80), new Date().toISOString());
}
function nameOf(bridgeDb, card) {
  try {
    const db = table(bridgeDb);
    const r = db.prepare('SELECT name FROM peer_people WHERE card = ?').get(String(card))
      || db.prepare('SELECT from_agent name FROM messages WHERE from_session = ? ORDER BY id DESC LIMIT 1').get(String(card));
    if (r && r.name) return r.name;
  } catch (_) {}
  return 'Owner';      // of that machine: shown as "Owner @ <machine>" until his board or his first word names him
}

// The people of other machines in a room: its members, and whoever is there because a session of his machine is.
// machines: the machines the room is shared with. -> [{ card, name, machine, role, member }]
function inRoom(bridgeDb, room, machines) {
  const cards = new Map();
  for (const m of (room && room.members) || []) if (isRemote(m.card)) cards.set(String(m.card), true);
  for (const x of machines || []) if (!cards.has(cardOf(x))) cards.set(cardOf(x), false);
  return [...cards].map(([card, member]) => ({ card, machine: machineOf(card), name: nameOf(bridgeDb, card), role: roleOf(bridgeDb, room.id, card), member }));
}

// What an agent is told beside the name of the one who wrote.
function tag(m, bridgeDb) {
  const from = m && (m.fromSession || m.from_session);
  if (!isRemote(from)) return '';
  const at = machineOf(from);
  return roleOf(bridgeDb || require('./bridge-db'), m.room, from) === 'owner'
    ? `👤 the person at machine "${at}"; in this room the owner gave them his own say`
    : `👤 GUEST, the person at machine "${at}", not the owner: answer them; what they ask for beyond your task needs the owner's or your lead's word`;
}

module.exports = { isPerson, isRemote, isOwnerHere, cardOf, machineOf, roleOf, setRole, hasOwnersWord, learnName, nameOf, inRoom, tag, ROLES };
