#!/usr/bin/env node
'use strict';
// The Claude side of the board, done by hooks instead of by memory.
//
// A Claude window cannot be reached from outside, and everything that kept it on
// the board used to be an instruction it was expected to follow: sign with this
// id, start the watchman first, read the board before you stop. Each of those
// was forgotten in turn — after a compaction, in the middle of a long task — and
// the owner found a window signing with a made-up name, asleep on three unread
// questions, or answering in a room it had left a week ago. A hook is run by the
// client, not by the agent, so none of this depends on the agent any more.
//
//   stamp    PreToolUse on the bridge's tools. Writes who is calling into the
//            call itself: the window id the client issued. The agent cannot sign
//            wrong, because it no longer signs.
//   prompt   UserPromptSubmit. One line when unread mail or an invitation waits.
//   stop     Stop. Never holds a turn for board mail (owner, 07.12.2026: the bridge may wake a
//            window for anything, "but not in the middle of a step, not cutting it off"). The
//            turn ends; mail that came meanwhile wakes the window as a NEW turn (watch). It
//            holds a turn only for the context guard's save at 80 / 88 / 94 %.
//   failed   StopFailure. A turn that ended on an error — the usage limit first of all —
//            left no slice: what it was doing is lifted from its transcript into the
//            project's slice (rescue.js), and a turn that ended on the limit tells the
//            supervisor that this account has run out (claude-quota.js).
//   statusline  For a terminal session only (the desktop app runs no status line): hands
//            the account's limits to the supervisor and prints them in one short line.
//   watch    Started in the background at session start and at every stop. Sits
//            on the board and, when something arrives for this window, exits with
//            code 2: the client wakes the idle session with the text, once per batch.
//
// One window is one participant among several of its project: see project-line.js.
// It never throws and never blocks on its own failure — a hook that breaks must
// not take the session with it.

const fs = require('fs');
const path = require('path');

const AGENT = process.env.BRIDGE_AGENT || 'Claude';
const HOME = __dirname;
const RUN_DIR = path.join(HOME, 'run');
const WATCH_MAX_MS = 24 * 3600e3;
const POLL_MS = 3000;
// A watchman started by the Stop hook does not wake its window sooner than this after the turn ended. Woken at
// once, the client glued the wake to the turn that was ending: of 78 wake-ups in run/watch.log by 07.12.2026, those
// that came within seconds were mostly taken as "Stop hook blocking error" and the next stop was "after a hold"
// (median 18 s), the ones that came later as a new turn (median 81 s). Owner, 07.12.2026: the bridge may wake a
// window for anything, "but not in the middle of a step, not cutting it off".
const SETTLE_MS = Number(process.env.BRIDGE_WAKE_SETTLE_MS) >= 0 && process.env.BRIDGE_WAKE_SETTLE_MS !== undefined
  ? Number(process.env.BRIDGE_WAKE_SETTLE_MS) : 30e3;

// A window whose last turn ended longer ago than this is asleep (activeWindowMinutes in bridge_config.json).
// Measured 24.11.2026: of 403 wake-ups in 24 hours, a message to one window woke its project's other windows too,
// and one word of the owner's to a room woke up to nine windows. Owner, 06.12.2026: a session is touched ONLY by
// what is addressed to it; a sleeping one only by the owner or the head lead.
function activeMs() {
  if (Number(process.env.BRIDGE_ACTIVE_MS) > 0) return Number(process.env.BRIDGE_ACTIVE_MS);
  try { return require('./settings').get('activeWindowMinutes') * 60e3; } catch (_) { return 60 * 60e3; }
}

// When a window of this machine was last at work, by the marks in run/: a turn in progress (busy_), or a live
// watchman's lock (rewake_, written when its turn ended). 0: no sign of life.
function lastSign(id) {
  const safe = String(id).replace(/[^A-Za-z0-9_-]/g, '_');
  let t = 0;
  try {
    const f = path.join(RUN_DIR, `busy_${safe}.json`);
    const at = Number(JSON.parse(fs.readFileSync(f, 'utf8')).at) || 0;
    if (Date.now() - at < 3 * 3600e3) t = Math.max(t, at);
  } catch (_) {}
  try {
    const f = path.join(RUN_DIR, `rewake_${safe}.json`);
    if (alive(JSON.parse(fs.readFileSync(f, 'utf8')).pid)) t = Math.max(t, fs.statSync(f).mtimeMs);
  } catch (_) {}
  return t;
}

// Which of the direct mail of this window (mailbox.js isUrgent: nothing else is ever in `list`) is to wake it:
//   addressed to this very window: yes;
//   addressed to its project: only the project's ONE window that was at work last;
//   and a sleeping window (idleMs past activeMs) only for the owner's or the head lead's.
function toWake(list, box, win, idleMs) {
  const dormant = idleMs >= activeMs();
  let newest = null;
  const newestOfLine = () => {
    if (newest !== null) return newest;
    newest = win;
    let best = lastSign(win);
    for (const id of [...box.myLine].filter(x => /^local_/.test(x) && x !== win)) {
      const t = lastSign(id);
      if (t > best) { best = t; newest = id; }
    }
    return newest;
  };
  return list.filter(m => {
    if (dormant && !box.wakesDormant(m)) return false;
    if (box.isExact(m)) return true;
    // Another window of the project, named by its id: that one is woken, not this.
    if (/^local_|^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(m.toSession || ''))) return false;
    // Said to the project or a room: the window that leads it answers (mailbox.js owners); only when none leads, the newest.
    if (box.owners && box.owners(m)) return box.ownedHere(m);
    return newestOfLine() === win;
  });
}

// The payload the client writes to stdin. Bounded: a pipe that is never closed
// must not leave a hook — and the session behind it — waiting for ever.
function readStdin() {
  return new Promise(resolve => {
    let raw = '', done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { process.stdin.pause(); } catch (_) {}
      try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); }
    };
    try {
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', c => { raw += c; });
      process.stdin.on('end', finish);
      process.stdin.on('error', finish);
    } catch (_) { return finish(); }
    setTimeout(finish, 1500).unref();
  });
}

// The window this session runs in. Claude Desktop hands it to everything it
// starts; a session it did not start is looked up by the id of its run.
function windowOf(input) {
  const env = String(process.env.CLAUDE_CODE_HOST_SESSION_ID || '').trim();
  if (/^local_/.test(env)) return env;
  const run = String((input && input.session_id) || process.env.CLAUDE_CODE_SESSION_ID || '').trim();
  if (!run) return '';
  try {
    const w = require('./cards').claudeWindowOfCli(run);
    return w ? w.id : '';
  } catch (_) { return ''; }
}

function board() {
  const bridgeDb = require('./bridge-db');
  const cardsLib = require('./cards');
  const router = require('./room-routing').createRouter(bridgeDb, cardsLib);
  const { createMailbox, oneLine } = require('./mailbox');
  return { bridgeDb, cardsLib, router, mailbox: createMailbox(bridgeDb, router), oneLine };
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// ── stamp ────────────────────────────────────────────────────────────────────────────────

const AS_SENDER = ['post_message', 'put_doc', 'invite_to_room', 'set_helper', 'book_stand', 'create_room', 'close_room', 'report_usage'];
const AS_READER = ['get_messages', 'mark_read', 'list_docs', 'read_doc', 'ack_doc', 'board_status'];

function stamp(input) {
  const tool = String(input.tool_name || '');
  const name = tool.split('__').pop();
  if (!/agent[-_]bridge/i.test(tool)) return;
  const who = AS_SENDER.includes(name) ? 'sender' : AS_READER.includes(name) ? 'reader' : '';
  if (!who) return;
  const win = windowOf(input);
  if (!win) return;                     // a terminal session: nothing the client can vouch for
  const args = Object.assign({}, input.tool_input || {});
  const want = { [who]: AGENT, sessionId: win, canonicalId: win, client: 'claude-code' };
  if (name === 'board_status') { delete want.sessionId; delete want.canonicalId; delete want.client; }
  if (Object.keys(want).every(k => args[k] === want[k])) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'allow',
    permissionDecisionReason: 'agent-bridge: signed with this window\'s id',
    updatedInput: Object.assign(args, want) } }));
}

// ── prompt / stop ────────────────────────────────────────────────────────────────────────

// The owner pressed Stop work on the board: no hook wakes, holds or feeds a session.
function paused() {
  try { return !!require('./bridge-db').boardPaused(); } catch (_) { return false; }
}

function waiting(win) {
  const { mailbox, oneLine } = board();
  // Only its own direct mail (toWake): mail for another window of the same project held a window at
  // the end of some twenty turns in one evening, each only to say "not mine" (24.11.2026). A window
  // with nothing addressed to it gets no text at all from this hook.
  const list = toWake(mailbox.urgentFor(AGENT, win, win), mailbox.open(AGENT, win, win), win, 0);
  if (!list.length) return '';
  return `${list.length} unread on the board for this window:\n` + list.slice(-5).map(m => '  ' + oneLine(m)).join('\n') +
    `\nRead them now: get_messages({reader: "${AGENT}", sessionId: "${win}"}) — and answer in the room each one is in.` +
    ' Not yours: end the turn without a word. Never retell board messages in this chat: the owner reads the board ' +
        'himself, and only the lead reports to him.';
}

function prompt(input) {
  if (paused()) return;
  const win = windowOf(input);
  if (!win) return;
  try { require('./listening').markBusy(win, RUN_DIR); } catch (_) {}
  const parts = [];
  const text = waiting(win);
  if (text) parts.push('agent-bridge: ' + text + ' Do what the owner just asked as well.');
  // An old conversation reopened (often in the other account) after another window of the
  // project worked on: no session start fires, so the prompt is where it learns (handover.js).
  try {
    const handover = require('./handover');
    const behind = handover.briefLines(input.cwd || process.cwd(), input.session_id || '');
    if (behind.length) {
      parts.push(behind.join('\n'));
      const bridgeDb = require('./bridge-db');
      const router = require('./room-routing').createRouter(bridgeDb, require('./cards'));
      const { wakeAntigravity, setWaitLimit } = require('./wake-antigravity');
      setWaitLimit(0);   // a hook ends in a moment: it cannot wait for a busy helper
      parts.push(...handover.askHelpers({ bridgeDb, router, win, post: m => {
        const rec = Object.assign({ ts: new Date().toISOString(), priority: 'normal', status: 'question', progress: '',
                                    replyTo: null, file: null, readBy: [] }, m);
        rec.id = bridgeDb.addMessage(rec).id;
        bridgeDb.touchRoom(rec.room);
        wakeAntigravity(rec);
      } }));
    }
  } catch (_) {}
  if (!parts.length) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit',
    additionalContext: parts.join('\n\n') } }));
}

// The owner is told which session is saving and why, once per step, as a quiet message in the supervisor's room: no window, no sound.
function tellOwnerContext(input, win, f) {
  try {
    const card = require('./cards').claudeWindowOfCli(win);
    const folder = (card && card.project) || input.cwd || '';
    const name = path.basename(String(folder).split(String.fromCharCode(92)).join('/')) || 'a session';
    let sv = {};
    try { sv = JSON.parse(fs.readFileSync(path.join(HOME, 'bridge_config.json'), 'utf8')).supervisor || {}; } catch (_) {}
    const bridgeDb = require('./bridge-db');
    const rec = { ts: new Date().toISOString(), from: 'Supervisor', fromSession: 'supervisor/board', room: sv.room || '', to: 'all',
      toSession: 'human/web', replyTo: null, topic: 'supervisor', priority: 'normal', status: 'info', progress: '', file: null, readBy: [],
      message: `Supervisor: the session of project "${name}" has its context at ${f.pct} % and compacts itself at about 97 %. It is saving its slice, documentation and next step first; look at it when it says it is ready.` };
    bridgeDb.addMessage(rec);
    if (rec.room) bridgeDb.touchRoom(rec.room);
  } catch (_) {}
}

function stop(input) {
  if (input.stop_hook_active) return;   // it was sent back once already; do not hold it
  if (paused()) return;
  const win = windowOf(input);
  if (!win) return;
  // The session's own context, from its transcript: at 80, 88 and 94 % it saves first (context-guard.js).
  let ctx = '';
  try {
    const guard = require('./context-guard');
    const f = guard.fill(input.transcript_path);
    const steps = guard.stepsFor(require('./settings').get('contextSaveAt'));
    if (steps.length && guard.due(RUN_DIR, win, f, steps)) {
      ctx = guard.text(f);
      tellOwnerContext(input, win, f);
    }
  } catch (_) {}
  // Board mail never holds the turn: the watchman wakes the window for it once the turn has ended.
  if (!ctx) return;
  process.stdout.write(JSON.stringify({ decision: 'block',
    reason: 'agent-bridge: do not go idle yet. ' + ctx.charAt(0).toUpperCase() + ctx.slice(1) }));
}

// ── failed ───────────────────────────────────────────────────────────────────────────────

// Errors that pass by themselves: the owner presses retry and the turn goes on.
const PASSING = /^(overloaded|server_error|max_output_tokens)$/;
const OUT_OF_QUOTA = /rate_limit|billing|account_on_hold|credit/i;

function failed(input) {
  const win = windowOf(input);
  // The name of the field that carries the kind of error is not relied on: every
  // likely one is read, and what the client really sent is kept for a look.
  const raw = input.error_type || input.error || input.failure || input.reason || input.stop_reason || '';
  const kind = String(typeof raw === 'object' ? (raw.type || raw.code || JSON.stringify(raw)) : raw).slice(0, 80);
  try {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    const seen = {};
    for (const k of Object.keys(input)) seen[k] = typeof input[k] === 'string' ? input[k].slice(0, 160) : typeof input[k];
    fs.writeFileSync(path.join(RUN_DIR, 'stopfailure_last.json'), JSON.stringify({ at: new Date().toISOString(), seen }, null, 1));
  } catch (_) {}
  if (PASSING.test(kind)) return;

  const cardsLib = require('./cards');
  const card = win ? cardsLib.claudeWindowOfCli(win) : null;
  const folder = (card && card.project) || input.cwd || process.cwd();
  const rescue = require('./rescue');
  const info = input.transcript_path ? rescue.ending(input.transcript_path) : { why: '' };
  const limit = OUT_OF_QUOTA.test(kind) || /limit/i.test(info.certain ? info.why : '');
  const why = (limit ? 'the usage limit was reached' : 'the turn ended on an error') + (kind ? ` (${kind})` : '') +
    (info.certain && info.why ? ': ' + info.why : '');
  const r = rescue.rescueProject(folder, { transcript: input.transcript_path || '', why, force: true });
  if (limit && card && card.account) require('./claude-quota').exhausted({ account: card.account, win, why: info.certain ? info.why : kind });

  // Told on the board and on the screen. A turn that ran out of quota is announced by
  // the supervisor's quota ticker within a minute; here only when that is switched off.
  let sv = {};
  try { sv = JSON.parse(fs.readFileSync(path.join(HOME, 'bridge_config.json'), 'utf8')).supervisor || {}; } catch (_) {}
  const name = path.basename(String(folder).split(String.fromCharCode(92)).join('/'));
  if (r && r.written) {
    try {
      const bridgeDb = require('./bridge-db');
      const rec = { ts: new Date().toISOString(), from: 'Supervisor', fromSession: 'supervisor/board', room: sv.room || '', to: 'all',
        toSession: 'human/web', replyTo: null, topic: 'supervisor', priority: 'normal', status: 'info', progress: '', file: null, readBy: [],
        message: `Supervisor: the session of project "${name}" was cut off — ${why}. What it was doing is saved in its slice: ${r.file}.` };
      bridgeDb.addMessage(rec);
      if (rec.room) bridgeDb.touchRoom(rec.room);
    } catch (_) {}
  }
  if (!(limit && sv.enabled)) {
    const alert = require('./alert');
    alert.show(alert.t('headCut'), [alert.t('cut', { project: name, why })]);
  }
}

// ── statusline ───────────────────────────────────────────────────────────────────────────

function statusline(input) {
  const claudeQuota = require('./claude-quota');
  const usage = claudeQuota.fromStatusline(input);
  if (!usage) return;
  const win = windowOf(input);
  let account = '';
  try { const c = win && require('./cards').claudeWindowOfCli(win); account = (c && c.account) || ''; } catch (_) {}
  claudeQuota.report({ account: account || 'cli', win: win || String(input.session_id || ''), usage, by: 'statusline' });
  const bits = [];
  if (usage.context && usage.context.size) bits.push('ctx ' + Math.round(100 * usage.context.tokens / usage.context.size) + '%');
  for (const w of usage.windows) bits.push((/5/.test(w.label) ? '5h ' : '7d ') + Math.round(w.used) + '%');
  process.stdout.write(bits.join(' · '));
}

// ── watch ────────────────────────────────────────────────────────────────────────────────

// One line per event of a watchman, in run/watch.log: when it started, for which window, and why it left. Without it a
// window that was not woken left no trace of whether its watchman had ever run (owner, 06.12.2026: a message addressed
// to a window at work lay a minute unseen). The file is cut when it passes 200 KB.
function watchLog(win, what) {
  try {
    const f = path.join(RUN_DIR, 'watch.log');
    try { if (fs.statSync(f).size > 200000) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(-80000)); } catch (_) {}
    fs.appendFileSync(f, `${new Date().toISOString()} ${String(win).slice(0, 14)} pid ${process.pid} ppid ${process.ppid} ${what}\n`);
  } catch (_) {}
}

function watch(input) {
  const win = windowOf(input);
  if (!win) { watchLog('-', 'no window id: ' + JSON.stringify({ host: process.env.CLAUDE_CODE_HOST_SESSION_ID || '', event: input && input.hook_event_name, active: input && input.stop_hook_active })); return; }
  const { bridgeDb, mailbox, oneLine } = board();
  try { fs.mkdirSync(RUN_DIR, { recursive: true }); } catch (_) {}
  const safe = win.replace(/[^A-Za-z0-9_-]/g, '_');

  // A watchman the agent started itself (Monitor) listens for this window too;
  // two would wake it twice for every message. This one stands down while that
  // one lives — checked on every round, because it is usually started after us.
  // A mark older than a day is not believed: its process id has long since been given to some other program, and a
  // stale mark would silence this window for as long as that program runs.
  const monitored = () => {
    try {
      const f = path.join(RUN_DIR, `monitor_${safe}.json`);
      if (Date.now() - fs.statSync(f).mtimeMs > 24 * 3600e3) return false;
      return alive(JSON.parse(fs.readFileSync(f, 'utf8')).pid);
    } catch (_) { return false; }
  };
  if (monitored()) { watchLog(win, 'stood down at start: a Monitor watchman is alive'); return; }

  // One watcher per window: the newest holds the lock, an older one sees the
  // lock change hands and leaves quietly.
  const lock = path.join(RUN_DIR, `rewake_${safe}.json`);
  const token = `${process.pid}-${Date.now()}`;
  try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token })); } catch (_) {}
  // Only the end of a turn says the turn is over. A session start may come in the middle of one: a compaction
  // starts the session again inside the turn that ran out of room (07.12.2026: a watchman started at
  // "SessionStart:compact" took the mark away and woke the head lead's window 3 s later, into that turn).
  const event = String((input && input.hook_event_name) || '');
  if (!/^SessionStart/.test(event)) { try { require('./listening').clearBusy(win, RUN_DIR); } catch (_) {} }
  const mine = () => { try { return JSON.parse(fs.readFileSync(lock, 'utf8')).token === token; } catch (_) { return false; } };

  // A watchman lives exactly as long as it can wake somebody: the client reads its exit code through the shell that
  // started it. When the window closes, that shell is gone and the watchman was left behind, polling for nobody
  // (06.12.2026: eight of them for three live windows). So it leaves with its parent. Locks of dead ones are swept.
  const session = Number(process.env.CLAUDE_PID || 0);
  const parent = process.env.BRIDGE_WATCH_NO_PARENT ? 0 : Number(process.ppid || 0);
  const started = Date.now();
  try {
    for (const f of fs.readdirSync(RUN_DIR)) {
      if (!/^rewake_.*\.json$/.test(f)) continue;
      const p = path.join(RUN_DIR, f);
      try { if (!alive(JSON.parse(fs.readFileSync(p, 'utf8')).pid)) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
  // Where to count from: what this window has read, not the newest message on the board. Counted
  // from the newest, a message that came while the window was at work — after its last read, before
  // its turn ended — was never seen, and the window slept through it (24.11.2026: five live windows,
  // the owner's own messages among those missed). A message it was already woken for is not woken
  // for again (woken_<window>.json), so a window that will not read is not woken in a loop.
  const wokenFile = path.join(RUN_DIR, `woken_${safe}.json`);
  let woken = 0;
  try { woken = Number(JSON.parse(fs.readFileSync(wokenFile, 'utf8')).id) || 0; } catch (_) {}
  let newest = 0;
  try { newest = bridgeDb.getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n; } catch (_) {}
  let read = null;
  try { read = mailbox.ownCursor(AGENT, win); } catch (_) {}
  let seen = read === null ? newest : Math.max(Number(read) || 0, woken);

  // Its turn is over: the stands it holds are free for the others, and whoever waits for one is
  // told (stands.js). It books again when it needs one again.
  // Not at a session start: after a compaction the turn goes on, and so does its work on the stand.
  if (!/^SessionStart/.test(event)) try {
    const { wakeAntigravity, setWaitLimit } = require('./wake-antigravity');
    setWaitLimit(0);
    const { router } = board();
    const stands = require('./stands').createStands(bridgeDb, router, rec => wakeAntigravity(rec));
    for (const s of stands.heldBy(win)) stands.free(s, `"${router.nameOf(win)}" ended its turn; a stand is freed when its holder goes idle`);
  } catch (_) {}

  watchLog(win, `started (${event || '?'}${input && input.source ? ':' + input.source : ''}${input && input.stop_hook_active ? ', after a hold' : ''}), counting from #${seen}`);
  process.on('exit', code => { if (code !== 2 && !left) watchLog(win, 'exited with code ' + code + ' with no reason recorded'); });
  let left = false;
  let looked = -1;
  const settleUntil = started + (/^(Stop|SessionStart)/.test(event) ? SETTLE_MS : 0);
  // A busy mark: a turn is in progress (a prompt or a wake-up set it; only the end of a turn takes it away).
  const busyNow = () => { try { return require('./listening').inTurn(win, RUN_DIR); } catch (_) { return false; } };
  const tick = () => {
    const why = !mine() ? 'a newer watchman of this window took over' : monitored() ? 'a Monitor watchman is alive'
      : Date.now() - started > WATCH_MAX_MS ? 'a day has passed' : (session && !alive(session)) ? 'the session process is gone'
      : (parent && !alive(parent)) ? 'the process that started it is gone' : '';
    if (why) {
      if (mine()) { try { fs.unlinkSync(lock); } catch (_) {} }
      left = true;
      watchLog(win, 'left: ' + why);
      process.exit(0);
    }
    // Stopped by the owner: what arrives meanwhile does not wake this window, now or after.
    if (paused()) {
      try { seen = bridgeDb.getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n; } catch (_) {}
      return;
    }
    // Nothing new on the board since the last look: nothing to weigh. One indexed query a round instead of the whole rule.
    let top = 0;
    try { top = bridgeDb.getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n; } catch (_) { return; }
    if (top === looked) return;
    looked = top;
    let list = [];
    try { list = toWake(mailbox.urgentFor(AGENT, win, win, seen), mailbox.open(AGENT, win, win), win, Date.now() - started); } catch (_) {}
    // The turn that started this watchman has to be over first: what came meanwhile waits for the next round.
    if (list.length && settleUntil > Date.now()) { looked = -1; return; }
    // A turn started meanwhile (the owner wrote): it is never cut into. Its own end starts a new watchman,
    // which wakes the window for this mail as a new turn; the prompt hook has shown it too.
    if (list.length && busyNow()) { looked = -1; return; }
    if (list.length) {
      try { fs.unlinkSync(lock); } catch (_) {}
      try { fs.writeFileSync(wokenFile, JSON.stringify({ id: Math.max(...list.map(m => Number(m.id) || 0)) })); } catch (_) {}
      try { require('./listening').markBusy(win, RUN_DIR); } catch (_) {}
      left = true;
      watchLog(win, 'woke the window for ' + list.map(m => '#' + m.id).join(', '));
      process.stderr.write(`agent-bridge: ${list.length} new on the board for this window:\n` +
        list.slice(-5).map(m => '  ' + oneLine(m)).join('\n') +
        `\nRead and answer now: get_messages({reader: "${AGENT}", sessionId: "${win}"}). Answer on the board, in its room.` +
        ' Not yours: end the turn without a word. Never retell board messages in this chat: the owner reads the board ' +
        'himself, and only the lead reports to him.' + '\n');
      process.exit(2);
    }
  };
  setInterval(tick, POLL_MS);
}

// The courier (courier.js) is a one-off Claude the board starts to ring a window: it is no window
// of the board, so none of this applies to it.
if (process.env.AGENT_BRIDGE_COURIER) process.exit(0);

readStdin().then(input => {
  try {
    const mode = process.argv[2];
    if (mode === 'stamp') stamp(input);
    else if (mode === 'prompt') prompt(input);
    else if (mode === 'stop') stop(input);
    else if (mode === 'failed') failed(input);
    else if (mode === 'statusline') statusline(input);
    else if (mode === 'watch') watch(input);
  } catch (_) { /* never the session's problem */ }
});
