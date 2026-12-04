'use strict';
// node test_board_pages.js — the board's history comes in pages (owner, 4.12.2026: 10 000 messages, 14 MB, were fetched, parsed and drawn
// at every start of the page): the last N, those before an id, those of one room, those since a moment. Nothing is removed, and the
// mailbox still reaches a window that wakes after a week. Runs on a copy of bridge-db.js in a temporary folder.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-pages-'));
for (const f of ['bridge-db.js', 'sqlite.js']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const db = require(path.join(dir, 'bridge-db.js'));

const day = n => new Date(Date.now() - n * 24 * 3600e3).toISOString();
const add = (room, n, daysAgo) => db.addMessage({ ts: day(daysAgo), from: 'Claude', fromSession: 'local_a1', room, to: 'all', toSession: '', replyTo: null,
  topic: 't', priority: 'normal', status: 'info', progress: '', file: null, readBy: [], message: 'm' + n });

// 30 in the square, 40 in room r1, over ten days, oldest first
for (let i = 0; i < 70; i++) add(i % 7 < 3 ? '' : 'r1', i, 10 - Math.floor(i / 7));

const all = db.readAllMessages();
assert.strictEqual(all.length, 70, 'nothing is lost: all of them are in the table');

const last = db.readAllMessages({ limit: 10 });
assert.deepStrictEqual(last.map(m => m.id), all.slice(-10).map(m => m.id), 'the last N, oldest first');

const older = db.readAllMessages({ limit: 10, before: last[0].id });
assert.strictEqual(older.length, 10);
assert.ok(older[older.length - 1].id < last[0].id, 'a page before an id ends where the last one began');
assert.strictEqual(new Set([...last, ...older].map(m => m.id)).size, 20, 'pages do not overlap');

const room = db.readAllMessages({ room: 'r1', limit: 15 });
assert.ok(room.length === 15 && room.every(m => m.room === 'r1'), 'one room');
const square = db.readAllMessages({ room: '' });
assert.ok(square.length > 0 && square.every(m => !m.room), 'the Square is the messages with no room');
assert.strictEqual(square.length + db.readAllMessages({ room: 'r1' }).length, 70, 'the room and the Square together are everything');

const recent = db.readAllMessages({ sinceTs: day(2) });
assert.ok(recent.length > 0 && recent.length < 70 && recent.every(m => Date.parse(m.ts) > Date.now() - 2 * 24 * 3600e3), 'only the last two days');

// What a window that wakes after a week reads: by its cursor, never through a page.
const after = db.readAllMessages({ since: all[4].id });
assert.strictEqual(after.length, 65, 'mail after the cursor is all there, however old it is');

// The Windows tab's counts come from one query, not from a pass over the table for every session.
const stats = db.readSenderStats();
assert.strictEqual(stats['local_a1'].n, 70);
assert.strictEqual(stats['local_a1'].last, all[all.length - 1].ts);

console.log('ok board pages');
try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
