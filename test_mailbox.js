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

function board(messages, cursors, leads) {
  const db = {
    resolveSessionAliases: (sid, opts) => sid !== WIN ? new Set([sid])
      : (opts && opts.lines === false) ? new Set([sid]) : new Set([sid, SIBLING, LINE]),
    getCursor: () => 0,
    leadsOver: () => leads || [{ room: 'pair-room', card: LEAD, agent: 'Claude' }],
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

// Room mail: a word to a room it is in, to nobody in particular, from somebody whose word counts.
assert.ok(urgent(msg(OWNER)), 'the owner to its room');
assert.ok(urgent(msg({ from: 'Claude', fromSession: LEAD, status: 'info' })), 'the lead of the room to the room');
assert.ok(!urgent(msg({ from: 'Claude', fromSession: LEAD, status: 'working' })), 'but not the lead\'s "working"');
assert.ok(urgent(msg({ status: 'question' })), 'a member asking the room: somebody waits');
assert.ok(urgent(msg({ status: 'blocked' })), 'a member blocked');
assert.ok(urgent(msg({ priority: 'P0' })), 'a P0 to the room');
// And what is nobody's mail: notes, notices, the Square, other rooms.
assert.ok(!urgent(msg({ status: 'info' })), 'a member\'s status note to the room');
assert.ok(!urgent(msg({ status: 'done' })), '"done" to the room');
assert.ok(!urgent(msg({ status: 'answer' })), 'an answer to the room');
assert.ok(!urgent(msg({ to: 'Claude', status: 'done' })), '"done" naming the agent but no window');
assert.ok(!urgent(msg({ priority: 'fyi', status: 'question' })), 'an fyi');
assert.ok(!urgent(msg(Object.assign({ room: '' }, OWNER))), 'the owner on the Square, to nobody');
assert.ok(!urgent(msg({ priority: 'P0', room: '', toSession: 'all' })), 'an agent\'s P0 to all on the Square');
// The owner's call to everyone at work (13.12.2026): his P0 on the Square, or the supervisor's carrying it, is every window's mail.
assert.ok(urgent(msg(Object.assign({ priority: 'P0', room: '' }, OWNER))), 'the owner\'s P0 on the Square reaches every window at work');
assert.ok(urgent(msg({ from: 'Supervisor', fromSession: 'supervisor/board', priority: 'P0', room: '', topic: 'supervisor' })), 'and the supervisor\'s, carrying his order');
assert.ok(!urgent(msg(Object.assign({ priority: 'P0', room: '', to: 'Gemini' }, OWNER))), 'not when he called only the other agent');
assert.ok(!urgent(msg(Object.assign({ priority: 'P0', room: '', toSession: 'local_somebody-else' }, OWNER))), 'nor when he named another window');
assert.ok(!board([msg(Object.assign({ priority: 'P0', room: '' }, OWNER))]).open('Claude', WIN, WIN).wakesDormant(msg(Object.assign({ priority: 'P0', room: '' }, OWNER))), 'it never wakes a sleeping one: only his Wake does');
assert.ok(!urgent(msg(Object.assign({ room: 'foreign-room' }, OWNER))), 'the owner in a room it is not in');
assert.ok(!urgent(msg({ priority: 'P0', room: 'foreign-room' })), 'a P0 in a room it is not in');

// Eight lines in one folder (CoD StatusBar, 13.12.2026): mail said to the project or to a room is the window's that leads, not every
// window's. Here SIBLING leads a room: what is said to the project, or to a room, is its mail; this window keeps only what names it.
{
  const sib = [{ room: 'pair-room', card: SIBLING, agent: 'Claude' }];
  const mine = m => board([m], {}, sib).urgentFor('Claude', WIN, WIN, 0).length === 1;
  assert.ok(!mine(msg({ to: 'Claude', toSession: LINE })), 'sent to the project: the leading window answers, not this one');
  assert.ok(!mine(msg({ status: 'question' })), 'a question to the room: the same');
  assert.ok(mine(msg({ to: 'Claude', toSession: WIN })), 'named by its own id: still this window');
  // (the leading window receiving it is checked on the real board: the fake resolves a line only for WIN)
}

// A reply addressed to somebody else, in a thread of its room: not its mail.
{
  const q = msg(Object.assign({ status: 'question', id: 90 }, OWNER));
  const other = msg({ from: 'Claude', fromSession: LEAD, to: 'Kostiantyn', toSession: 'human/web', replyTo: q.id, status: 'answer' });
  assert.deepStrictEqual(board([other]).urgentFor('Claude', WIN, WIN, 0), [], 'a reply to the owner wakes nobody else');
}

// The supervisor never pokes a session; its one exception is the quota stop to the lead of a line.
assert.ok(!urgent(msg({ from: 'Supervisor', fromSession: 'supervisor/board', to: 'Claude', toSession: LINE, status: 'question', topic: 'supervisor' })), 'a supervisor reminder');
assert.ok(urgent(msg({ from: 'Supervisor', fromSession: 'supervisor/board', to: 'Claude', toSession: LINE, status: 'blocked', topic: 'quota' })), 'the quota stop');

// Our own post, and old mail.
assert.ok(!urgent(msg({ from: 'Claude', fromSession: WIN, to: 'Claude', toSession: LINE })), 'our own post');
assert.ok(urgent(msg({ from: 'Claude', fromSession: SIBLING, to: 'Claude', toSession: LINE })), 'a sibling window is somebody else');
assert.ok(!urgent(msg({ to: 'Claude', toSession: WIN, ts: new Date(Date.now() - 25 * 3600e3).toISOString() })), 'a day old');

// Who may wake a SLEEPING session: the owner's Wake, the direct mail of a lead of a room it is in, the courier's relay.
{
  const box = board([]).open('Claude', WIN, WIN);
  assert.ok(box.wakesDormant(msg(Object.assign({ toSession: WIN, priority: 'wake' }, OWNER))), 'the owner\'s Wake, to it');
  assert.ok(box.wakesDormant(msg(Object.assign({ priority: 'wake' }, OWNER))), 'the owner\'s Wake everyone, to its room');
  assert.ok(!box.wakesDormant(msg(Object.assign({ toSession: WIN }, OWNER))), 'not the owner\'s Deliver');
  assert.ok(!box.wakesDormant(msg(OWNER)), 'not the owner\'s word to the room');
  assert.ok(box.wakesDormant(msg({ toSession: WIN, from: 'Claude', fromSession: LEAD })), 'the lead, addressing it');
  assert.ok(!box.wakesDormant(msg({ from: 'Claude', fromSession: LEAD })), 'not the lead\'s word to the room');
  assert.ok(box.wakesDormant(msg({ toSession: WIN, from: 'Board', fromSession: 'board/courier' })), 'the courier\'s relay');
  assert.ok(!box.wakesDormant(msg({ toSession: WIN, from: 'Claude', fromSession: 'local_ordinary' })), 'not an ordinary session');
  assert.ok(!box.wakesDormant(msg({ toSession: WIN, priority: 'P0' })), 'not a helper, even with a P0');
  assert.ok(box.isExact(msg({ toSession: WIN })) && !box.isExact(msg({ toSession: LINE })), 'by its own id, or by its project');
}

// The session-start count: its mail is counted, the rest of the rooms' talk is a figure apart.
const mine = msg({ to: 'Claude', toSession: WIN, status: 'question' });
const noise = [msg({ room: 'foreign-room' }), msg({ to: 'Gemini' }), msg({ to: 'Claude', toSession: 'local_somebody-else' })];
const note = msg({ status: 'working' });       // a member's note in its room: counted apart, never its mail

let b = board([...noise, mine, note], { ['Claude/' + WIN]: 100 }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent, b.rooms], [false, 1, 1, 1], 'counts only what is addressed to this window');
assert.ok(b.last.length === 1 && b.last[0].startsWith('#' + mine.id), 'shows the urgent one');

b = board([...noise, mine, note], { ['Claude/' + WIN]: note.id }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent], [false, 0, 0], 'nothing past its own cursor');

// A window that never read: the agent-wide cursor is not borrowed, history is not counted.
b = board([...noise, mine, note], { Claude: 5 }).briefFor('Claude', WIN, WIN);
assert.deepStrictEqual([b.fresh, b.unread, b.urgent], [true, 0, 1], 'a new window');

// A helper's own room (set_helper): a word of the other side to "all" is mail, though nobody is ticked lead there (13.12.2026: a lead's
// task said there never reached its helper).
{
  const helperBoard = msgs => { const b = board(msgs, {}, []); return b; };
  const m = msg({ room: 'helper-room', from: 'Claude', fromSession: 'local_lead-of-helper', status: 'info' });
  const plain = helperBoard([m]).urgentFor('Claude', WIN, WIN, 0).length;
  assert.strictEqual(plain, 0, 'without a helper row the status note to a room is nobody\'s mail');
  const withHelper = (msgs) => {
    const db = { resolveSessionAliases: sid => new Set([sid]), getCursor: () => 0, leadsOver: () => [],
      readHelpers: () => [{ helper: 'gem-helper', lead: 'c:/lead', room: 'helper-room' }],
      readAllMessages: () => msgs, getMessageById: n => msgs.find(x => x.id === n) || null,
      getDb: () => ({ prepare: () => ({ get: () => ({ n: null }), all: () => [] }) }) };
    return createMailbox(db, { roomAdmits: () => true });
  };
  assert.strictEqual(withHelper([m]).urgentFor('Gemini', 'gem-helper', 'gem-helper', 0).length, 1, 'the helper gets its lead\'s word');
  const back = msg({ room: 'helper-room', from: 'Gemini', fromSession: 'gem-helper', status: 'info' });
  assert.strictEqual(withHelper([back]).urgentFor('Claude', 'local_lead-of-helper', 'local_lead-of-helper', 0).length, 1, 'and the lead gets its helper\'s');
  assert.strictEqual(withHelper([msg({ room: 'helper-room', fromSession: 'local_lead-of-helper', status: 'working' })]).urgentFor('Gemini', 'gem-helper', 'gem-helper', 0).length, 0, 'a "working" note wakes nobody');
}
console.log('mailbox: all checks passed');
