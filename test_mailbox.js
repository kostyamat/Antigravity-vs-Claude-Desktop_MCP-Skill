'use strict';
// What touches a window (mailbox.js): only mail addressed to it. Run: node test_mailbox.js
//
// The board is faked: the rule is about addresses, senders and statuses, and a
// real database would only add ways for the test to pass by accident.

const assert = require('assert');
const { createMailbox } = require('./mailbox');

const WIN = 'local_win-a';
const SIBLING = 'local_win-b';          // another window of the same project
const LINE = 'c:/proj';
const LEAD = 'local_lead-x';            // the member the owner ticked in a room WIN is in

function board(messages, cursors) {
  const db = {
    resolveSessionAliases: (sid, opts) => sid !== WIN ? new Set([sid])
      : (opts && opts.lines === false) ? new Set([sid]) : new Set([sid, SIBLING, LINE]),
    getCursor: () => 0,
    leadsOver: () => [{ room: 'pair-room', card: LEAD, agent: 'Claude' }],
    readAllMessages: ({ since } = {}) => messages.filter(m => m.id > (since || 0)),
    getMessageById: n => messages.find(m => m.id === n) || null,
    getDb: () => ({ prepare: () => ({ get: (...keys) => {
      const hits = keys.filter(k => k in (cursors || {})).map(k => cursors[k]);
      return { n: hits.length ? Math.max(...hits) : null };
    }, all: () => [] }) })
  };
  const router = { roomAdmits: m => !m.room || m.room !== 'foreign-room' };
  return createMailbox(db, router);
}

let id = 100;
const msg = over => Object.assign({ id: ++id, ts: new Date().toISOString(), from: 'Gemini', fromSession: 'gem-1',
  to: 'all', toSession: '', priority: 'normal', status: 'info', room: 'pair-room', message: 'x' }, over);

const urgent = m => board([m]).urgentFor('Claude', WIN, WIN, 0).length === 1;
const OWNER = { from: 'Kostiantyn', fromSession: 'human/web' };

// Addressed to the window, or to its project.
assert.ok(urgent(msg({ to: 'Claude', toSession: WIN })), 'sent to this window');
assert.ok(urgent(msg({ to: 'Claude', toSession: LINE })), 'sent to the project (one window of it answers: bridge-hook.js toWake)');
assert.ok(!urgent(msg({ to: 'Claude', toSession: WIN, status: 'working' })), 'an agent taking the task wakes nobody');
assert.ok(urgent(msg({ to: 'Claude', toSession: WIN, status: 'working', priority: 'P0' })), 'unless it is a P0 addressed to it');
assert.ok(urgent(msg(Object.assign({ to: 'Claude', toSession: WIN, status: 'working' }, OWNER))), 'or the owner, addressing it');
assert.ok(!urgent(msg({ to: 'Claude', toSession: 'local_somebody-else' })), 'sent to a window of another project');
assert.ok(!urgent(msg({ to: 'Claude', toSession: WIN, status: 'ack' })), 'a receipt never wakes');
assert.ok(!urgent(msg({ to: 'Claude', toSession: WIN, priority: 'fyi' })), 'fyi is read whenever, it never wakes');

// Mail for the other agent is not ours, whoever wrote it and however urgent.
assert.ok(!urgent(msg(Object.assign({ to: 'Gemini', toSession: WIN }, OWNER))), 'the owner writing to Gemini');

// NOTHING that is not addressed to it (owner, 06.12.2026), whoever says it and however loudly.
assert.ok(!urgent(msg(OWNER)), 'the owner to a room');
assert.ok(!urgent(msg(Object.assign({ status: 'question' }, OWNER))), 'the owner asking a room');
assert.ok(!urgent(msg({ priority: 'P0' })), 'a P0 to a room');
assert.ok(!urgent(msg({ priority: 'P0', room: '', toSession: 'all' })), 'a P0 to all');
assert.ok(!urgent(msg({ status: 'question' })), 'a question to the room');
assert.ok(!urgent(msg({ status: 'blocked' })), '"blocked" to the room');
assert.ok(!urgent(msg({ status: 'done' })), '"done" to everyone');
assert.ok(!urgent(msg({ to: 'Claude', status: 'done' })), '"done" naming the agent but no window');
assert.ok(!urgent(msg(Object.assign({ room: '' }, OWNER))), 'the owner on the square');
assert.ok(!urgent(msg({ to: 'Claude', toSession: 'all', status: 'question' })), 'to: all');

// A thread it did not start, and one it took part in: replies addressed to somebody else are not its mail.
{
  const q = msg(Object.assign({ status: 'question' }, OWNER));
  const mineIn = msg({ from: 'Claude', fromSession: WIN, to: 'Kostiantyn', toSession: 'human/web', replyTo: q.id, status: 'working' });
  const other = msg({ from: 'Claude', fromSession: LEAD, to: 'Kostiantyn', toSession: 'human/web', replyTo: q.id, status: 'answer' });
  assert.deepStrictEqual(board([q, mineIn, other]).urgentFor('Claude', WIN, WIN, 0), [], 'replies in a room thread wake nobody');
}

// The supervisor never pokes a session; its one exception is the quota stop to the lead of a line.
assert.ok(!urgent(msg({ from: 'Supervisor', fromSession: 'supervisor/board', to: 'Claude', toSession: LINE, status: 'question', topic: 'supervisor' })), 'a supervisor reminder');
assert.ok(urgent(msg({ from: 'Supervisor', fromSession: 'supervisor/board', to: 'Claude', toSession: LINE, status: 'blocked', topic: 'quota' })), 'the quota stop');

// Our own post, and old mail.
assert.ok(!urgent(msg({ from: 'Claude', fromSession: WIN, to: 'Claude', toSession: LINE })), 'our own post');
assert.ok(urgent(msg({ from: 'Claude', fromSession: SIBLING, to: 'Claude', toSession: LINE })), 'a sibling window is somebody else');
assert.ok(!urgent(msg({ to: 'Claude', toSession: WIN, ts: new Date(Date.now() - 25 * 3600e3).toISOString() })), 'a day old');

// Who may wake a SLEEPING session: the owner, the lead of a room it is in, the courier relaying one of those.
{
  const box = board([]).open('Claude', WIN, WIN);
  assert.ok(box.wakesDormant(msg(Object.assign({ toSession: WIN }, OWNER))), 'the owner');
  assert.ok(box.wakesDormant(msg({ toSession: WIN, from: 'Claude', fromSession: LEAD })), 'the lead the owner ticked');
  assert.ok(box.wakesDormant(msg({ toSession: WIN, from: 'Board', fromSession: 'board/courier' })), 'the courier\'s relay');
  assert.ok(!box.wakesDormant(msg({ toSession: WIN, from: 'Claude', fromSession: 'local_ordinary' })), 'not an ordinary session');
  assert.ok(!box.wakesDormant(msg({ toSession: WIN })), 'not a helper');
  assert.ok(box.isExact(msg({ toSession: WIN })) && !box.isExact(msg({ toSession: LINE })), 'by its own id, or by its project');
}

// The session-start count: direct mail is counted, the rooms' talk is a figure apart.
const mine = msg({ to: 'Claude', toSession: WIN, status: 'question' });
const noise = [msg({ room: 'foreign-room' }), msg({ to: 'Gemini' }), msg({ to: 'Claude', toSession: 'local_somebody-else' })];
const note = msg({ status: 'working' });

let b = board([...noise, mine, note], { ['Claude/' + WIN]: 100 }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent, b.rooms], [false, 1, 1, 1], 'counts only what is addressed to this window');
assert.ok(b.last.length === 1 && b.last[0].startsWith('#' + mine.id), 'shows the urgent one');

b = board([...noise, mine, note], { ['Claude/' + WIN]: note.id }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent], [false, 0, 0], 'nothing past its own cursor');

// A window that never read: the agent-wide cursor is not borrowed, history is not counted.
b = board([...noise, mine, note], { Claude: 5 }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent], [true, 0, 1], 'a new window');

console.log('mailbox: all checks passed');
