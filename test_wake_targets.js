'use strict';
// node test_wake_targets.js - which Antigravity conversations a message wakes (wake-antigravity.js targets).
// Owner 13.12.2026: no tool wakes a session on its own, only the lead's or the owner's command. A conversation at work
// gets any mail of its own; a sleeping one only the owner's word to it by its id, the word of the lead it helps, or the
// owner's Wake / a room lead's direct word (mailbox wakesDormant).
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-wake-targets-'));
for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
process.env.AGENT_BRIDGE_NO_WAKE = '1';
const db = require(path.join(dir, 'bridge-db.js'));
const wa = require(path.join(dir, 'wake-antigravity.js'));

const conv = d => [d.repeat(8), d.repeat(4), '4' + d.repeat(3), '8' + d.repeat(3), d.repeat(12)].join('-');
const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const HELPER = conv('a'), SLEEPER = conv('b');
const LEAD = id('1', 'c'), OTHER = id('2', 'd');
const long = new Date(Date.now() - 5 * 3600e3).toISOString();
const room = db.createRoom('work', [{ card: LEAD, agent: 'Claude' }, { card: OTHER, agent: 'Claude' }, { card: HELPER, agent: 'Gemini' }, { card: SLEEPER, agent: 'Gemini' }], '');
db.setHelper(HELPER, LEAD, room.id);
const post = m => db.addMessage(Object.assign({ ts: new Date().toISOString(), from: 'Claude', fromSession: OTHER, to: 'Gemini', toSession: '', room: room.id,
  replyTo: null, priority: 'normal', status: 'question', progress: '', topic: '', file: null, readBy: [] }, m));
// Both conversations spoke long ago: asleep.
post({ from: 'Gemini', fromSession: HELPER, to: 'Claude', toSession: LEAD, ts: long, status: 'answer', message: 'old' });
post({ from: 'Gemini', fromSession: SLEEPER, to: 'Claude', toSession: LEAD, ts: long, status: 'answer', message: 'old' });

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
const t = rec => wa.targets(rec, { bridgeDb: db });
try {
  assert.deepStrictEqual(t(post({ toSession: SLEEPER, message: 'another session names it' })), [], 'a sleeping conversation is not woken by any session');
  ok('a session that is not its lead naming a sleeping conversation by its id: not woken');

  assert.deepStrictEqual(t(post({ toSession: HELPER, message: 'not its lead' })), [], 'a helper is not woken by a session it does not help');
  ok('a helper is not woken by a session it does not help');

  assert.deepStrictEqual(t(post({ fromSession: LEAD, toSession: HELPER, message: 'work for you' })), [HELPER]);
  ok('a helper is woken by the lead it helps');

  // A helper of a project: every window of that project is its own session.
  const PROJ = 'c:/work/radio', W1 = id('5', 'e'), W2 = id('6', 'f'), PH = conv('c');
  db.linkSessions(PROJ, [W1, W2], 'Claude');
  db.setHelper(PH, PROJ, '');
  post({ from: 'Gemini', fromSession: PH, to: 'Claude', toSession: W1, ts: long, status: 'answer', message: 'old' });
  assert.deepStrictEqual(t(post({ fromSession: W2, toSession: PH, room: '', message: 'from another window of its project' })), [PH]);
  assert.deepStrictEqual(t(post({ fromSession: OTHER, toSession: PH, room: '', message: 'from a stranger' })), []);
  ok('a helper of a project is woken by any window of that project, and by no stranger');

  assert.deepStrictEqual(t(post({ from: 'Owner', fromSession: 'human/web', toSession: SLEEPER, message: 'the owner to it' })), [SLEEPER]);
  ok('the owner\'s word to a conversation by its id wakes it');

  post({ from: 'Gemini', fromSession: SLEEPER, to: 'Claude', toSession: OTHER, status: 'answer', message: 'at work now' });
  assert.deepStrictEqual(t(post({ toSession: SLEEPER, message: 'to one at work' })), [SLEEPER]);
  ok('a conversation at work gets any mail of its own');
  console.log(n + '/6 passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally {
  try { db.getDb().close(); } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}
