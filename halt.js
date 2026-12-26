'use strict';
// The owner's P0: heard now, not when the turn ends (owner, 23.12.2026).
//
// A session in the middle of a turn heard the board only when the turn was over, an hour later as easily as a minute. Claude Code asks a
// local address before every action of a session (an http hook, claude-plugin.js; no process is started, a few milliseconds). The board
// answers "go on" - unless a P0 of the owner waits for that window: then the action is refused with the reason, the session reads
// the board, and after that goes on or not, as he said. A command already running is not broken off.
//   - to a session: it stops before its next action; asleep, it is woken (mailbox.js wakesDormant); deaf since its client
//     restarted, another session that hears is asked to ring it (courier.js);
//   - to a room (or the Square): everybody there who is at work; the sleeping are left alone.
// Only the owner's word stops work: his own, that of a person he gave it to in that room (people.js), or his order carried by the
// supervisor on the Square. An agent's P0 stays mail.

const people = require('./people');

const HALT_HOURS = 6;
const MAX_REFUSALS = 6;          // a session that cannot reach the board is not held for ever
const FREE = /agent[-_]bridge|^ToolSearch$/i;

const ready = new WeakSet();
function table(bridgeDb) {
  const db = bridgeDb.getDb();
  if (!ready.has(db)) {
    db.exec('CREATE TABLE IF NOT EXISTS p0_told (msg INTEGER NOT NULL, win TEXT NOT NULL, at TEXT, how TEXT, times INTEGER DEFAULT 0, PRIMARY KEY (msg, win));' +
            'CREATE TABLE IF NOT EXISTS session_steps (win TEXT PRIMARY KEY, at INTEGER)');
    ready.add(db);
  }
  return db;
}

const ownersP0 = (m, bridgeDb) => m.priority === 'P0' &&
  (people.hasOwnersWord(m, bridgeDb) || (/^supervisor\//.test(String(m.fromSession || '')) && !m.room && !m.toSession));

// The owner's P0s of the last hours. Asked before every action of every session: once a second is enough. step-door.js refreshes them
// aside (refresh) and then an answer never waits for the reading: kept = true.
let cache = { at: 0, list: [], db: null, kept: false };
function current(bridgeDb) {
  const db = bridgeDb.getDb();
  if (cache.db === db && (cache.kept || Date.now() - cache.at < 1000)) return cache.list;
  return read(bridgeDb, false);
}
const refresh = bridgeDb => read(bridgeDb, true);
const waits = () => cache.list.length > 0;
function read(bridgeDb, kept) {
  const db = bridgeDb.getDb();
  const since = new Date(Date.now() - HALT_HOURS * 3600e3).toISOString();
  const list = db.prepare("SELECT id FROM messages WHERE priority = 'P0' AND ts > ? ORDER BY id").all(since)
    .map(r => bridgeDb.getMessageById(r.id)).filter(m => m && ownersP0(m, bridgeDb));
  cache = { at: Date.now(), list, db, kept };
  return list;
}

const answered = (db, id, box) => db.prepare('SELECT from_session f FROM messages WHERE reply_to = ?').all(id).some(r => box.myWindow.has(r.f));

// The P0s this window has neither read nor answered.
function waitingFor(deps, win) {
  const list = current(deps.bridgeDb);
  if (!list.length) return [];
  const db = table(deps.bridgeDb), box = deps.mailbox.open('Claude', win, win);
  let read = 0;
  try { read = Number(deps.mailbox.ownCursor('Claude', win)) || 0; } catch (_) {}
  return list.filter(m => m.id > read && box.isMail(m) && !answered(db, m.id, box));
}

function tell(db, id, win, how) {
  db.prepare('INSERT INTO p0_told (msg, win, at, how, times) VALUES (?, ?, ?, ?, 1) ON CONFLICT(msg, win) DO UPDATE SET times = times + 1').run(id, win, new Date().toISOString(), how);
}
const timesTold = (db, id, win) => (db.prepare('SELECT times FROM p0_told WHERE msg = ? AND win = ?').get(id, win) || { times: 0 }).times;

function words(list, win, sub) {
  const m = list[list.length - 1], text = String(m.message || '').replace(/\s+/g, ' ').slice(0, 700);
  if (sub) return `STOP: the owner sent an urgent message (P0 #${m.id}) to the session you work for. This action was not run. End now and return what you have; the main session reads it.`;
  return `STOP: an urgent message of the owner waits for you on the board (P0 ${list.map(x => '#' + x.id).join(', ')}): "${text}"\n` +
    'This action was not run. Before anything else read it: ' + `get_messages({reader: "Claude", sessionId: "${win}"}) (agent-bridge), and answer in one line with replyTo: ${m.id}. ` +
    'Then do what it says. If it does not say to go on with your work, end your turn and wait for the owner\'s word.';
}

// Before an action of a session: null to go on, or the reason it may not. input: what the hook sent. deps.note: who writes down that
// the window acts, when it is not to be done here.
function step(deps, win, input) {
  const db = table(deps.bridgeDb), now = Date.now();
  (deps.note || ((w, at) => noteStep(db, w, at)))(win, now);
  if (!current(deps.bridgeDb).length || FREE.test(String((input || {}).tool_name || ''))) return null;
  const list = waitingFor(deps, win).filter(m => timesTold(db, m.id, win) < MAX_REFUSALS);
  if (!list.length) return null;
  const sub = Boolean(input && input.agent_id);
  try { if (!sub) for (const m of list) tell(db, m.id, win, 'stopped'); } catch (_) {}   // a busy database does not undo the stop
  return words(list, win, sub);
}
// The same as Claude Code's hook wants to hear it.
const refusal = why => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });

// The turn ends with the P0 unread: it is heard here, not half a minute later. Once per P0.
function atStop(deps, win) {
  const db = table(deps.bridgeDb);
  const list = waitingFor(deps, win).filter(m => !timesTold(db, m.id, win));
  if (!list.length) return null;
  for (const m of list) tell(db, m.id, win, 'stopped');
  return words(list, win, false);
}

// A window that acts is at work, whether or not it touches the board (delivery.js lastActive reads sessions.last_seen).
const noted = new Map();
function noteStep(db, win, now) {
  if (now - (noted.get(win) || 0) < 60000) return;
  noted.set(win, now);
  try {
    db.prepare('INSERT INTO session_steps (win, at) VALUES (?, ?) ON CONFLICT(win) DO UPDATE SET at = excluded.at').run(win, now);
    db.prepare('UPDATE sessions SET last_seen = ? WHERE session_id = ? OR canonical_id = ?').run(new Date(now).toISOString(), win, win);
  } catch (_) {}
}
// In a turn: its mark says so, or it acted a moment ago.
const works = (deps, db, win) => deps.inTurn(win) || Date.now() - Number((db.prepare('SELECT at FROM session_steps WHERE win = ?').get(win) || {}).at || 0) < 2 * 60000;
const stopsAtOnce = (db, win) => Boolean(db.prepare('SELECT 1 FROM session_steps WHERE win = ?').get(win));

// What became of a P0, addressee by addressee, for the page: [{ win, name, state, text }].
// deps also: listening (true / false), inTurn(win), activeMs.
function status(deps, id) {
  const { bridgeDb, mailbox, listening, nameOf, activeMs } = deps;
  const m = bridgeDb.getMessageById(Number(id));
  if (!m || m.priority !== 'P0') return [];
  const delivery = require('./delivery'), db = table(bridgeDb), out = [];
  for (const r of delivery.of(m, { bridgeDb })) {
    const win = r.card;
    if (people.isPerson(win)) continue;
    if (/@/.test(win)) { out.push({ win, name: nameOf(win), state: 'sent', text: 'sent to its machine' }); continue; }
    const agent = delivery.isUuid(win) ? 'Gemini' : 'Claude';
    const box = mailbox.open(agent, win, win);
    let read = 0; try { read = Number(mailbox.ownCursor(agent, win)) || 0; } catch (_) {}
    const told = db.prepare('SELECT at FROM p0_told WHERE msg = ? AND win = ?').get(m.id, win);
    const direct = Boolean(m.toSession && m.toSession !== 'all');
    const asleep = Date.now() - delivery.lastActive(db, win) > activeMs && !(agent === 'Claude' && works(deps, db, win));
    let state, text;
    if (answered(db, m.id, box)) { state = 'answered'; text = 'answered'; }
    else if (read >= m.id) { state = 'read'; text = 'has read it'; }
    else if (told) { state = 'stopped'; text = 'stopped, has your words before it'; }
    else if (agent === 'Gemini') { state = asleep && !direct ? 'asleep' : 'sent'; text = asleep && !direct ? 'asleep, left alone' : 'sent into its conversation'; }
    else if (works(deps, db, win)) {
      const now = stopsAtOnce(db, win);
      state = 'working'; text = now ? 'working: stops before its next action (a running command is not broken off)' : 'working: hears it when its turn ends (restart that session once, then it stops at once)';
    } else if (listening(win)) { state = asleep && !direct ? 'asleep' : 'waking'; text = asleep && !direct ? 'asleep, left alone' : 'being woken'; }
    else if (!direct) { state = 'asleep'; text = 'asleep, left alone'; }
    else {
      const ring = (() => { try { return db.prepare('SELECT result FROM courier_rings WHERE msg_id = ? AND window = ?').get(m.id, win); } catch (_) { return null; } })();
      const by = ring && /^asked (\S+)/.exec(ring.result);
      state = by ? 'ringing' : 'deaf';
      text = by ? `does not hear the board since its client restarted: "${nameOf(by[1])}" was asked to wake it` : 'does not hear the board since its client restarted, and no other session can wake it yet: open it yourself';
    }
    out.push({ win, name: nameOf(win), state, text });
  }
  return out;
}

// A member of a room, for the page: 'working' (in a turn), 'ready' (idle, hears), 'asleep' (idle for long: only his Wake or a P0 to it
// wakes it), 'deaf' (asleep, and hears nothing until it is opened or rung). A project is as awake as its most awake window.
const RANK = ['working', 'ready', 'asleep', 'deaf'];
function stateOf(deps, card) {
  const delivery = require('./delivery'), db = table(deps.bridgeDb);
  const wins = /^local_/.test(card) || delivery.isUuid(card) ? [card] : deps.windowsOf(card).filter(delivery.isWindow);
  let best = 'deaf', at = 0;
  for (const w of wins.length ? wins : [card]) {
    const last = delivery.lastActive(db, w), idle = Date.now() - last > deps.activeMs;
    at = Math.max(at, last);
    const s = delivery.isUuid(w) ? (idle ? 'asleep' : 'ready') : works(deps, db, w) ? 'working' : deps.listening(w) ? (idle ? 'asleep' : 'ready') : 'deaf';
    if (RANK.indexOf(s) < RANK.indexOf(best)) best = s;
  }
  return { state: best, at: at > 1e12 ? new Date(at).toISOString() : '' };
}

module.exports = { step, refresh, waits, refusal, acts: (bridgeDb, win, at) => noteStep(table(bridgeDb), win, at), stateOf, atStop, status, waitingFor, ownersP0, HALT_HOURS, MAX_REFUSALS, forget: () => { cache = { at: 0, list: [], db: null, kept: false }; } };
