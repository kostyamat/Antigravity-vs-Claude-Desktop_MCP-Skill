'use strict';
// Who receives a board message (delivery.js, the one rule) and what that makes of it for each reader (mailbox.js, p0.js),
// on a real board in a temporary folder. Every past regression of delivery is a case here, with its date.
// Run: node test_mailbox.js
process.env.AGENT_BRIDGE_NO_WAKE = '1';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-delivery-'));
for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const db = require(path.join(dir, 'bridge-db.js'));
const delivery = require(path.join(dir, 'delivery.js'));
const router = require(path.join(dir, 'room-routing.js')).createRouter(db, require(path.join(dir, 'cards.js')));
const mailbox = require(path.join(dir, 'mailbox.js')).createMailbox(db, router);
const { pendingP0 } = require(path.join(dir, 'p0.js'));

const win = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const W1 = win('a', '1'), W2 = win('b', '2'), Q1 = win('c', '3');          // W1, W2: two windows of project P; Q1: project Q
const H = ['0f0e0d0c', '1111', '4222', '8333', '944455556666'].join('-');                         // W1's Antigravity helper
const P = 'c:/work/p', Q = 'c:/work/q', OWNER = 'human/web';
db.linkSessions(P, [W1, W2]);
db.linkSessions(Q, [Q1]);
const R = db.createRoom('work', [W1, W2, Q1].map(card => ({ card, agent: 'Claude' })), '').id;
const RL = db.createRoom('led', [W1, Q1].map(card => ({ card, agent: 'Claude' })), '').id;
db.setRoomLead(RL, Q1);
const HR = db.createRoom('p helper', [{ card: W1, agent: 'Claude' }, { card: H, agent: 'Gemini' }], '').id;
db.setHelper(H, P, HR);

let n = 0;
const post = m => db.addMessage(Object.assign({ ts: new Date(Date.now() + (++n)).toISOString(), from: 'Claude', fromSession: W2, to: 'all',
  toSession: '', room: R, replyTo: null, priority: 'normal', status: 'info', progress: '', topic: '', file: null, readBy: [], message: 'x' }, m));
const who = m => delivery.of(m).map(r => r.card).sort();
const box = (card, agent) => mailbox.open(agent || (delivery.isUuid(card) ? 'Gemini' : 'Claude'), card, card);
const mail = (m, card) => box(card).isMail(m);

// Stored once, when posted.
const direct = post({ toSession: W1, fromSession: Q1 });
assert.ok(Array.isArray(db.getMessageById(direct.id).recipients), 'the recipients are stored with the message');

// 1. A window named by its id: that one.
assert.deepStrictEqual(who(direct), [W1]);
assert.ok(mail(direct, W1) && !mail(direct, W2), 'its sibling in the same folder does not get it (CoD StatusBar, 13.12.2026)');

// 2. A project: ONE window of it - the ticked lead, else the one active last.
const toP = post({ toSession: P, fromSession: Q1, room: '' });
assert.strictEqual(who(toP).length, 1, 'one window of the project, not all of its windows');
const toPinRL = post({ toSession: P, fromSession: Q1, room: RL });
assert.strictEqual(who(toPinRL).length, 1);

// 3. A word to the whole room counts only from the owner, the room's lead, in a helper's own room, or when somebody waits.
const note = { room: R, fromSession: W2, status: 'info' };
assert.deepStrictEqual(delivery.recipients(note), [], 'a member\'s note to the whole room reaches nobody...');
assert.ok(/name who should act/.test(delivery.nobody(note)), '...and post_message refuses it, saying what to do (13.12.2026: #17351 an answer to the owner\'s question was lost so)');
assert.strictEqual(delivery.nobody(Object.assign({}, note, { priority: 'fyi' })), null, 'unless it is an fyi: stored, read on demand');
const ask = post({ room: R, fromSession: W2, status: 'question' });
assert.deepStrictEqual(who(ask), [W1, Q1].sort(), 'a question to the room: every other member');
const owner = post({ room: R, from: 'Kostiantyn', fromSession: OWNER, status: 'info' });
assert.deepStrictEqual(who(owner), [W1, W2, Q1].sort(), 'the owner to the room: every member');
const lead = post({ room: RL, fromSession: Q1, status: 'info' });
assert.deepStrictEqual(who(lead), [W1], 'the room\'s lead to the room: every other member');
// The helper's own room (13.12.2026: RokoAi's task to its helper, #17484, reached nobody).
const task = post({ room: HR, fromSession: W1, status: 'info', message: 'step 1' });
assert.deepStrictEqual(who(task), [H], 'the lead\'s word to all in its helper\'s room reaches the helper');
assert.ok(mail(task, H));
const back = post({ room: HR, from: 'Gemini', fromSession: H, status: 'done' });
assert.deepStrictEqual(who(back), [W1], 'and the helper\'s back to the lead');

// 4. The Square: an agent's word reaches nobody and is refused; only the owner and the supervisor carrying his word reach those at work.
const sq = { room: '', fromSession: W1, status: 'info' };
assert.deepStrictEqual(delivery.recipients(sq), []);
assert.ok(/Square reaches nobody/.test(delivery.nobody(sq)), 'an agent on the Square is refused (13.12.2026: 66 of 66 reached nobody)');

// 5. To the owner: the owner.
const toOwner = post({ toSession: OWNER, to: 'Kostiantyn', fromSession: W1, room: R, status: 'answer' });
assert.deepStrictEqual(who(toOwner), [OWNER]);
assert.strictEqual(delivery.nobody(toOwner), null);

// Quiet notes: nobody's mail - except a P0, and except ack / working that name the recipient's own window id (owner 20.12.2026:
// a window that gave a task must hear the "working" reports addressed to it). fyi stays quiet even then.
assert.ok(!mail(post({ toSession: W1, fromSession: Q1, priority: 'fyi' }), W1), 'fyi to the window by id is not mail');
for (const q of [{ status: 'ack' }, { status: 'working', progress: 'step 2 of 5' }]) {
  assert.ok(mail(post(Object.assign({ toSession: W1, fromSession: Q1 }, q)), W1), JSON.stringify(q) + ' to the window by its own id is mail');
  assert.ok(!mail(post(Object.assign({ room: R, fromSession: Q1 }, q)), W1), JSON.stringify(q) + ' to the room is not mail');
}
const p0w = post({ toSession: W1, fromSession: Q1, status: 'working', priority: 'P0' });
assert.ok(mail(p0w, W1), 'a P0 is never quiet');

// Never your own.
const own = post({ toSession: W1, fromSession: W1 });
assert.ok(!who(own).includes(W1) && !mail(own, W1), 'the sender never receives its own message');

// Urgent = mail of the last day; the supervisor's notes never poke a session.
assert.ok(box(W1).isUrgent(direct));
const sup = post({ toSession: W1, from: 'Supervisor', fromSession: 'supervisor/board', topic: 'context' });
assert.ok(box(W1).isMail(sup) && !box(W1).isUrgent(sup), 'a supervisor note is mail, never an interruption');

// A P0 answered is no longer pending, whatever the cursor (13.12.2026: #17298, answered by #17316, still showed a day later).
const p0 = post({ toSession: W1, fromSession: Q1, priority: 'P0', status: 'question' });
const reply = post({ toSession: Q1, fromSession: W1, replyTo: p0.id, status: 'answer' });
const board = db.readAllMessages();
const pending = l => pendingP0({ board: l, agent: 'Claude', myWindow: new Set([W1]), cursor: 0 }).map(m => m.id);
assert.ok(pending(board.filter(m => m.id !== reply.id)).includes(p0.id), 'pending before the answer');
assert.ok(!pending(board).includes(p0.id), 'answered: not pending');
assert.ok(!pendingP0({ board, agent: 'Claude', myWindow: new Set([W2]), cursor: 0 }).some(m => m.id === p0.id), 'and never pending for a window it was not sent to');

// A message stored before the rule (no recipients column value) is resolved by the same rule.
const old = Object.assign({}, db.getMessageById(task.id), { id: 0, recipients: null });
assert.deepStrictEqual(delivery.of(old).map(r => r.card), [H]);

console.log('delivery and mailbox: all checks passed');
