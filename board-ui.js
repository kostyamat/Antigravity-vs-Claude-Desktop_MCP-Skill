#!/usr/bin/env node
// ═════════════════════════════════════════════════════════════════════════════════════════
// 🖥️  AGENT-BRIDGE BOARD VIEWER — Local Web UI for Human & Cross-Agent Oversight
//
// Redesign in Google Gemini Web style (https://gemini.google.com):
//   • Two-level message card hierarchy (human message on top, technical muted below).
//   • Custom clear session names with inline rename ✏️ in the UI.
//   • P0 counter strictly for active unread messages for the user (hidden when 0).
//   • English UI with machine tokens wrapped in <code class="nt">,
//     allowing the browser's built-in translator to cleanly translate human text
//     without breaking system identifiers.
//   • Full backward compatibility: SQLite WAL (bridge-db), byte-for-byte format,
//     incremental rendering, preserving original on edit, wakeAntigravity.
//
// Run: node board-ui.js
// ═════════════════════════════════════════════════════════════════════════════════════════
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const bridgeDb = require('./bridge-db');
const cardsLib = require('./cards');
const archiver = require('./room-archive').createArchiver(bridgeDb, path.resolve(__dirname));
const { listening } = require('./listening');
const { wakeAntigravity } = require('./wake-antigravity');
const { inviteText } = require('./room-invite');
const router = require('./room-routing').createRouter(bridgeDb, cardsLib);
const rules = require('./board-rules').createRules(bridgeDb, cardsLib, router);
const { projectName } = require('./project-line');
const dbBackup = require('./db-backup');
const attachments = require('./attachments').createAttachments(bridgeDb, path.resolve(__dirname));
const supervisor = require('./supervisor').createSupervisor({
  bridgeDb, cardsLib, router, home: path.resolve(__dirname), wake: m => wakeAntigravity(m), launch: app => launchApp(app)
});
const ownerWaiting = require('./owner-waiting');
const people = require('./people');
const halt = require('./halt');
let stepBox = null;
const stepMailbox = () => (stepBox = stepBox || require('./mailbox').createMailbox(bridgeDb, router));
const stateDeps = () => ({ bridgeDb, mailbox: stepMailbox(), listening, inTurn: require('./listening').inTurn, nameOf: w => router.nameOf(w),
  windowsOf: card => { try { return [...bridgeDb.resolveSessionAliases(card)]; } catch (_) { return [card]; } }, activeMs: require('./delivery').activeMs() });
const roomSearch = require('./room-search').createRoomSearch({ bridgeDb, router, machineName: () => require('./peer-link').machineName() });
const agQuota = require('./antigravity-quota');
let quotaSeen = { at: 0, value: null };

// The Antigravity quota, from the application itself, kept a minute. Read by the board page AND by the Claude mod's status line
// (/api/mod/summary): before, only the page refreshed it, so with the page closed the status line showed the figure of the last
// time anybody looked (owner, 4.12.2026: 82 % shown, 31 % in Antigravity; the 82 belonged to a quota window that had reset hours before).
// A cached answer whose pools reset in the past is never served: it belongs to a window that is over.
const quotaStale = v => require('./mod-summary').staleQuota(v);
function freshQuota() {
  if (Date.now() - quotaSeen.at < 60000 && quotaSeen.value && !quotaStale(quotaSeen.value)) return Promise.resolve(quotaSeen.value);
  return agQuota.read().then(q => ({ account: q.account, pools: q.pools, unmetered: q.unmetered }), e => ({ error: e.message }))
    .then(v => { quotaSeen = { at: Date.now(), value: v }; return v; });
}
const updater = require('./updater').createUpdater({ home: path.resolve(__dirname), bridgeDb, dbBackup });
// The build this process was started from; the installer asks for it to know
// whether the running dashboard is the code on disk.
const BUILD = require('./build-print').modulesPrint(path.resolve(__dirname));

const SCRIPTS_DIR = path.resolve(__dirname);

// --log: this process writes its own log files. The hidden launcher used to
// redirect the output in the shell (>> board_ui_stdout.log), and the shell of a
// running board keeps that file open: a second launch then failed on "the file is
// being used by another process" before node even started. So the desktop
// shortcut, whose whole job is to replace the running board, replaced nothing -
// on every Windows machine, silently. Appending from here shares the file.
if (process.argv.includes('--log')) {
  const into = file => (chunk, enc, cb) => {
    try { fs.appendFileSync(path.join(SCRIPTS_DIR, file), chunk); } catch (_) {}
    const done = typeof enc === 'function' ? enc : cb;
    if (typeof done === 'function') done();
    return true;
  };
  process.stdout.write = into('board_ui_stdout.log');
  process.stderr.write = into('board_ui_stderr.log');
}
const LOG_FILE = path.join(SCRIPTS_DIR, 'board_ui_stderr.log');

process.on('uncaughtException', err => {
  if (err && (err.code === 'EPIPE' || err.code === 'EBADF')) return;
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} Uncaught: ${err && err.stack ? err.stack : err}\n`);
  } catch (_) {}
});
process.on('exit', code => {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} PROCESS EXIT code=${code}\n`);
  } catch (_) {}
});
process.on('beforeExit', code => {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} BEFORE EXIT code=${code}\n`);
  } catch (_) {}
});

const BRIDGE_FILE = path.join(SCRIPTS_DIR, 'agent_bridge.json');
const BODIES_DIR = path.join(SCRIPTS_DIR, 'agent_bridge_bodies');
const ATTACHMENTS_DIR = path.join(SCRIPTS_DIR, 'docs', 'attachments');
// Image types the board shows in place. Anything else is served as an opaque
// download, so nothing uploaded here can be executed by the browser in the
// board's own origin.
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};
// Two boards on one local network (peer-link.js). The board listens beyond this
// machine only when a neighbour is linked, and then lets in nothing but that
// neighbour, on /api/peer/ alone: every other route stays this machine's.
const peerLink = require('./peer-link');
const HOST = peerLink.listenHost();
// Where this machine itself reaches its board, whatever the board listens on. Asking
// the old board to leave at 0.0.0.0 reached nobody on Windows, so once a neighbour
// was linked a restart could not replace the running board and it never opened to the network.
const LOCAL = '127.0.0.1';
// The port is fixed so that a neighbour machine and every client know where the
// board is; the variable is for a second board on one machine, which only a test needs.
const PORT_FROM = Number(process.env.AGENT_BRIDGE_PORT) || 8787;
const INLINE_LIMIT = 4000;

// 'wake' is the owner's alone (the Wake button of the page): his message wakes a sleeping addressee, or every session
// of the room. It is not offered to agents (agent-bridge-mcp.js has no such priority) and starts no application.
const PRIORITIES = ['P0', 'normal', 'fyi', 'wake'];
const STATUSES = ['info', 'question', 'answer', 'working', 'done', 'blocked', 'ack'];

// ── Board (SQLite via bridge-db) ────────────────────────────────────────────────────────
function readBoard(options = {}) {
  try {
    return bridgeDb.readAllMessages(options);
  } catch (e) {
    console.error('Board cannot be read:', e.message);
    return [];
  }
}

const CONFIG_FILE = path.join(SCRIPTS_DIR, 'bridge_config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (e) { return {}; }
}

const BACKUP_DIR = path.join(SCRIPTS_DIR, 'agent_bridge_backups');
const BACKUP_KEEP = 40;

function validateBoard(board) {
  if (!Array.isArray(board)) return 'board must be an array';
  const ids = new Set();
  for (const m of board) {
    if (!m || typeof m !== 'object') return 'record is not an object';
    if (typeof m.id !== 'number') return 'record without numeric id';
    if (ids.has(m.id)) return `id #${m.id} duplicate`;
    ids.add(m.id);
  }
  return null;
}

function validateNew(rec) {
  if (!rec.from || typeof rec.from !== 'string') return 'missing author';
  if (typeof rec.message !== 'string' || !rec.message.trim()) return 'empty message text';
  if (rec.id !== undefined && typeof rec.id !== 'number') return 'invalid id';
  if (!PRIORITIES.includes(rec.priority)) return 'unknown priority';
  if (!STATUSES.includes(rec.status)) return 'unknown status';
  return null;
}

function backupBoard() {
  try {
    if (!fs.existsSync(BRIDGE_FILE)) return;
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(BRIDGE_FILE, path.join(BACKUP_DIR, `board_${stamp}.json`));
    const files = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith('board_')).sort();
    for (const f of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (_) {}
    }
  } catch (e) {
    console.error('Backup failed:', e.message);
  }
}

function isImageExt(file) {
  if (!file) return false;
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(file);
}

function bodyOf(m) {
  if (m.file && !isImageExt(m.file) && fs.existsSync(m.file)) {
    try { return fs.readFileSync(m.file, 'utf8'); } catch (_) {}
  }
  return m.message || '';
}

// ── API ──────────────────────────────────────────────────────────────────────────────────
function apiBoard(options = {}) {
  const rows = readBoard(options);
  if (rows === null) return { error: 'Failed to read board' };
  let cursors = {};
  try { cursors = bridgeDb.readCursors(); } catch (_) {}
  // Which database the numbers below belong to (bridge-db.js boardId): the page keeps numbers, and drops them when it changes.
  let board = '';
  try { board = bridgeDb.boardId(); } catch (_) {}
  return {
    cursors,
    board,
    messages: rows.map(m => ({
      id: m.id, ts: m.ts, from: m.from, fromSession: m.fromSession || '',
      to: m.to || 'all', toSession: m.toSession || '', room: m.room || '', replyTo: m.replyTo || null,
      topic: m.topic || '', priority: m.priority || 'normal', status: m.status || 'info',
      progress: m.progress || '', text: bodyOf(m),
      file: m.file ? path.basename(m.file) : null,
      hasFile: !!m.file,
      editedAt: m.editedAt || null, editedBy: m.editedBy || null
    }))
  };
}

// What the page sends always comes from the owner. His name is written into the
// page when it is served; a page served while the config could not be read, or
// restored by the browser with the field empty, sent no author, and the owner
// was refused his own board with "Author is required".
function ownerName() {
  return (readConfig().adminName || '').trim() || 'Owner';
}

function apiPost(data) {
  const fromPage = !data.fromSession || /^human/i.test(String(data.fromSession));
  const from = (data.from || '').trim() || (fromPage ? ownerName() : '');
  const text = (data.text || '').trim();
  if (!from) return { error: 'Author is required' };
  if (!text) return { error: 'Message text is empty' };

  const priority = PRIORITIES.includes(data.priority) ? data.priority : 'normal';
  const status = STATUSES.includes(data.status) ? data.status : 'info';
  let to = (data.to || '').trim();
  let toSession = (data.toSession || '').trim();
  let topic = (data.topic || '').trim();
  const replyTo = data.replyTo ? Number(data.replyTo) : null;
  const room = (data.room || '').trim();

  // 🧵 Preserve conversation thread context when replying from UI
  // toRoom: the owner quoted several agents and the answer is for all of them — it stays
  // addressed to the room and is not narrowed to the author of the message replied to.
  if (replyTo) {
    const parent = bridgeDb.getMessageById(replyTo);
    if (parent) {
      if ((!to || to === 'all') && !data.toRoom) to = parent.from;
      if (!toSession && to === parent.from) toSession = parent.fromSession || '';
      if (!topic && parent.topic) topic = parent.topic;
    }
  }
  if (!to) to = 'all';
  if (people.isRemote(toSession)) to = people.nameOf(bridgeDb, toSession);

  // If toSession belongs to a different agent, clear it to prevent cross-agent routing defects
  if (to && to !== 'all' && toSession) {
    try {
      const sRow = bridgeDb.getDb().prepare('SELECT agent FROM sessions WHERE session_id = ?').get(toSession);
      if (sRow && sRow.agent && sRow.agent.toLowerCase() !== to.toLowerCase()) {
        toSession = '';
      }
    } catch (_) {}
  }

  const attachedFile = (data.file && typeof data.file === 'string') ? data.file.trim() : null;

  // A window on a linked machine (peer-link.js). The message is kept here in
  // that machine's room, where the window is a member the owner can pick again;
  // this board hands it over and the other board wakes the window.
  const peerAddr = peerLink.parseAddress(toSession);
  let postRoom = room;
  if (peerAddr) {
    const parentRoom = replyTo ? ((bridgeDb.getMessageById(replyTo) || {}).room || '') : '';
    postRoom = parentRoom || peerLink.sharedRoom(bridgeDb, room, peerAddr.machine) ||
      peerLink.roomFor(bridgeDb, peerAddr.machine, toSession, to === 'all' ? '' : to);
  }

  const rec = {
    ts: new Date().toISOString(),
    from,
    room: postRoom,
    fromSession: data.fromSession || 'human/web',
    to,
    toSession,
    replyTo,
    topic,
    priority: people.isPerson(toSession) && priority === 'wake' ? 'normal' : priority,
    status,
    progress: '',
    message: text.length > INLINE_LIMIT ? (text.slice(0, INLINE_LIMIT) + '\n…') : text,
    file: attachedFile,
    readBy: []
  };

  const bad = validateNew(rec);
  if (bad) return { error: 'Message rejected: ' + bad };

  // 🛡️ Guard against duplicate posts within 60 seconds (Claude #119)
  // …unless it is the same words sent on purpose to another addressee (several agents quoted).
  const dup = bridgeDb.findRecentDuplicate(from, rec.message, 60);
  if (dup && !(data.toRoom && (dup.toSession || '') !== (rec.toSession || ''))) return { ok: true, id: dup.id, duplicate: true };

  const saved = bridgeDb.addMessage(rec);
  const nextId = saved.id;
  rec.id = nextId;

  if (!rec.file && text.length > INLINE_LIMIT) {
    if (!fs.existsSync(BODIES_DIR)) fs.mkdirSync(BODIES_DIR, { recursive: true });
    const file = path.join(BODIES_DIR, `msg_${String(nextId).padStart(4, '0')}.md`);
    fs.writeFileSync(file, text, 'utf8');
    bridgeDb.updateMessage(nextId, { file });
    rec.file = file;
  }

  // The owner's order in the supervisor's room goes to Haiku when the switch says so (supervisor.js order); else the waker.
  if (!peerAddr && !supervisor.order(rec)) wakeAntigravity(rec);
  return { ok: true, id: nextId };
}

// A window put in a room is told so at once, in the room, addressed to it: the
// message wakes it (Antigravity through the waker, Claude through its watchman)
// and carries the calls that bring it in. Adding a member and saying nothing
// left the owner to carry the room id to the window by hand.
function inviteFromOwner(owner, room, card, known) {
  // A person of another machine is told, not asked to join: the room is on his board already.
  if (people.isRemote(card)) return apiPost({
    from: String(owner || '').trim() || ownerName(), room: room.id, to: people.nameOf(bridgeDb, card), toSession: card, status: 'info',
    text: `You are in the room "${room.name}" now. It is on your board under the same name: read and write here, no session of yours is needed. ` +
      (people.roleOf(bridgeDb, room.id, card) === 'owner' ? 'The agents of this machine take your word here as the owner\'s.'
        : 'You are a guest here: the agents of this machine hear and answer you; what needs the owner\'s word they ask the owner.')
  });
  const agent = (known && known.agent) || (/^local_/.test(card) ? 'Claude' : 'Gemini');
  return apiPost({
    from: String(owner || '').trim() || ownerName(),
    room: room.id, to: agent, toSession: card, status: 'question',
    text: inviteText(room, { name: (known && known.name) || '', card })
  });
}

// The owner adds a window to a room of this board, or sends one out — from the page, or from a
// neighbour's board whose copy of the room he changed there (peer-link.js, room-member).
// told: its own board has already told the window (it was added there while this machine was off).
async function ownerRoomMember(action, id, card, agentHint, from, told) {
  const known = new Map(cardsLib.allCards({ allAccounts: true }).map(c => [c.id, c]));
  const by = from || ownerName();
  if (people.isPerson(card)) {
    if (!people.isRemote(card)) throw new Error('the owner of this machine is in every room of his board already');
    if (!peerLink.parseAddress(card)) throw new Error(`no machine "${people.machineOf(card)}" is linked here`);
  }
  if (action === 'add') {
    const out = bridgeDb.addRoomMember(id, card, people.isPerson(card) ? 'human' : (known.get(card) || {}).agent || agentHint || '', { owner: true });
    const room = bridgeDb.getRoom(id);
    // A window of another machine gets the room there first, then the invitation in it.
    if (room && peerLink.parseAddress(card)) { try { await peerLink.syncRooms(peerDeps); } catch (_) {} }
    if (room && !told) inviteFromOwner(from, room, card, known.get(card));
    return out;
  }
  // Sent out: remembered, so neither an agent's invite nor its own post brings it back, and
  // the window is told in the room, addressed to it.
  const room = bridgeDb.getRoom(id);
  const was = room && (room.members || []).find(m => m.card === card);
  const out = bridgeDb.removeRoomMember(id, card, { by });
  if (told) return out;
  if (room && was && people.isPerson(card)) {
    apiPost({ from: 'Board', fromSession: 'board/rooms', room: room.id, to: people.nameOf(bridgeDb, card), toSession: card, status: 'info',
      text: `The owner took you out of the room "${room.name}". What you write in it is no longer delivered here.` });
  } else if (room && was) {
    const agent = was.agent || ((known.get(card) || {}).agent) || (/^local_/.test(card) ? 'Claude' : 'Gemini');
    // Told by the board, not in the owner's name: a notice, not a question he waits on.
    apiPost({ from: 'Board', fromSession: 'board/rooms', room: room.id, to: agent, toSession: card, status: 'info',
      text: `The owner removed you from room "${room.name}" [${room.id}]. Stop work for this room and do not ` +
        'write in it; only the owner can invite you back. Your own project and other rooms are unchanged.' });
  }
  return out;
}

function apiEdit(data) {
  const id = Number(data.id);
  const text = (data.text || '').trim();
  if (!id || !text) return { error: 'id and text are required' };
  const m = bridgeDb.getMessageById(id);
  if (!m) return { error: `#${id} does not exist on board` };

  const updates = {
    editedAt: new Date().toISOString(),
    editedBy: (data.editedBy || 'human').trim()
  };
  if (!m.originalMessage) updates.originalMessage = m.message;

  if (m.file && fs.existsSync(m.file)) {
    try { fs.writeFileSync(m.file, text, 'utf8'); } catch (_) {}
    updates.message = text.slice(0, INLINE_LIMIT) + (text.length > INLINE_LIMIT ? '\n…' : '');
  } else if (text.length > INLINE_LIMIT) {
    if (!fs.existsSync(BODIES_DIR)) fs.mkdirSync(BODIES_DIR, { recursive: true });
    const file = path.join(BODIES_DIR, `msg_${String(id).padStart(4, '0')}.md`);
    fs.writeFileSync(file, text, 'utf8');
    updates.file = file;
    updates.message = text.slice(0, INLINE_LIMIT) + '\n…';
  } else {
    updates.message = text;
  }

  bridgeDb.updateMessage(id, updates);
  return { ok: true, id };
}

// ── Sessions ────────────────────────────────────────────────────────────────────────────

// What the board calls a window, so a card with no title of its own still shows
// the name a human or an agent gave it here.
function boardCardNames() {
  const names = {};
  try {
    const sessions = bridgeDb.readSessions();
    for (const s of Object.values(sessions || {})) {
      if (!s) continue;
      const label = s.customName || s.title || '';
      if (!label) continue;
      if (s.canonicalId) names[s.canonicalId] = label;
      if (s.sessionId) names[s.sessionId] = label;
    }
  } catch (_) {}
  return names;
}

function apiCards(hours) {
  const names = boardCardNames();
  const here = cardsLib.currentAccount() || '';

  // Every account at once, each window marked with the one it belongs to. The
  // other account used to sit behind a checkbox, so after a switch the owner
  // opened the list, found no Claude windows in it, and read that as the board
  // having lost them. A window that is not open now still reads the board when
  // it comes back, which is exactly how a room waits for it — so it belongs in
  // the list, marked, rather than hidden.
  //
  // Marked, not separated: every account passes the same age filter, or the
  // other one would pour its whole history in beside a day of this one.
  const helpers = bridgeDb.readHelpers();
  const list = cardsLib.allCards({ sinceHours: hours || 48, names, allAccounts: true })
    .map(c => {
      const out = (c.agent === 'Claude' && here && c.account && c.account !== here)
        ? Object.assign({}, c, { elsewhere: true })
        : Object.assign({}, c);
      // The participant behind the window: its project. Shown first, because the
      // window's own name is whatever the client made of its first sentence.
      let line = '';
      try { line = c.agent === 'Claude' ? (router.addressOf(c.id) || '') : (bridgeDb.lineOf(c.id) || ''); } catch (_) {}
      if (line && line !== c.id) { out.line = line; out.projectName = projectName(line) || line; }
      const boss = helpers.find(h => h.helper === c.id);
      if (boss) out.helperOf = router.nameOf(boss.lead);
      // A Claude window with no watchman hears nothing until it is opened or rung (listening.js).
      if (c.agent === 'Claude' && !c.busy) { const l = listening(c.id); if (l === false) out.deaf = true; }
      return out;
    })
    // The windows of a linked machine, as last heard from it: addressed as <id>@<machine>.
    .concat(peerLink.neighbourCards());

  return {
    account: here,
    accounts: cardsLib.claudeAccounts(),
    emails: cardsLib.accountEmails(),
    problem: cardsLib.claudeProblem(),
    lines: [...bridgeDb.readLines().keys()].map(l => ({ id: l, name: projectName(l) || l })),
    stands: bridgeDb.readStands().map(s => Object.assign({}, s, { holderName: router.nameOf(s.holder) })),
    cards: list
  };
}

function apiRooms() {
  const account = cardsLib.currentAccount() || '';
  // Each room carries the line it is found by (room-search.js): the page filters on it.
  let rooms = roomSearch.withFind(bridgeDb.readRooms()).map(r => (account && r.account && r.account !== account)
    ? Object.assign({}, r, { elsewhere: true })
    : r);
  // The supervisor's room stays on top whatever was said last elsewhere: it is where the
  // owner is warned and where he gives the board its orders.
  let top = '';
  try { top = supervisor.view().room || ''; } catch (_) {}
  // Shared across machines: made on another one (origin), or with windows of other machines in it.
  rooms = rooms.map(r => {
    const origin = bridgeDb.roomOrigin(r.id);
    const shared = [...peerLink.machinesOf(r)];
    if (!origin && !shared.length) return r;
    const machines = [...new Set(shared.concat(origin || []))];
    return Object.assign({}, r, { origin, sharedWith: shared, people: people.inRoom(bridgeDb, r, machines) });
  });
  // Pinned by the owner: the order readRooms gave, under the supervisor's room.
  rooms = rooms.map(r => r.pinned_at ? Object.assign({}, r, { pinned: true, ownerPinned: true }) : r);
  if (top) rooms = rooms.filter(r => r.id === top).map(r => Object.assign({}, r, { pinned: true, fixed: true })).concat(rooms.filter(r => r.id !== top));
  return { account, emails: cardsLib.accountEmails(), rooms };
}

function apiSessions() {
  let reg = {};
  try { reg = bridgeDb.readSessions(); } catch (_) {}
  let stats = {};
  try { stats = bridgeDb.readSenderStats(); } catch (_) {}
  let snapshot;
  try { snapshot = bridgeDb.aliasSnapshot(); } catch (_) {}
  const out = Object.keys(reg).map(k => {
    const s = reg[k];
    const mine = stats[s.sessionId || ''] || { n: 0, last: '' };
    const line = lineFor(s, snapshot);
    return {
      key: k,
      agent: s.agent,
      sessionId: s.sessionId,
      customName: s.customName || '',
      canonicalId: s.canonicalId || '',
      client: s.client || '',
      cwd: s.cwd || '',
      title: s.title || '',
      line,
      lineMembers: lineRoster(s, line),
      topics: (s.topics || []).slice(0, 14),
      summary: s.summary || '',
      project: s.project || '',
      lastSeen: s.lastSeen || mine.last,
      messages: mine.n
    };
  });
  out.sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)));
  return { sessions: groupByWindow(out) };
}

// One window, one row. A client issues a fresh session label every time the
// session starts, so a conversation that has been reopened three times appeared
// here as three sessions — which is what made deliberate forks and ordinary
// restarts look the same. The id the client issued does not change, so rows
// that share it are the same window, and its earlier labels are history rather
// than separate participants.
//
// Rows without that id cannot be grouped: they predate it or come from a client
// that has none to give. They stay exactly as they were.
// The line a session belongs to, found through its window: a label issued this
// morning is not a member itself, but the window it belongs to is.
function lineFor(s, snapshot) {
  try {
    for (const name of bridgeDb.resolveSessionAliases(s.sessionId, { agent: s.agent, lines: false, snapshot })) {
      const line = bridgeDb.lineOf(name);
      if (line) return line;
    }
  } catch (_) {}
  return '';
}

// The whole roster of a line, so the dashboard can filter by it even when some
// members have never posted and therefore have no card of their own.
function lineRoster(s, line) {
  if (arguments.length < 2) line = lineFor(s);
  return line ? bridgeDb.lineMembers(line).map(m => m.member) : [];
}

function groupByWindow(rows) {
  const groups = new Map();
  const out = [];
  for (const r of rows) {
    if (!r.canonicalId) { out.push(r); continue; }
    const key = r.agent + '|' + r.canonicalId;
    const head = groups.get(key);
    if (!head) {
      groups.set(key, r);
      r.aliases = [];
      out.push(r);
      continue;
    }
    // rows arrive newest first, so the first one seen is the current label
    head.aliases.push({ sessionId: r.sessionId, lastSeen: r.lastSeen, messages: r.messages });
    head.messages += r.messages;
    for (const t of r.topics || []) {
      if (head.topics.length < 14 && !head.topics.includes(t)) head.topics.push(t);
    }
    for (const field of ['customName', 'client', 'cwd', 'title', 'summary', 'project', 'line']) {
      if (!head[field] && r[field]) head[field] = r[field];
    }
    if (!(head.lineMembers || []).length && (r.lineMembers || []).length) head.lineMembers = r.lineMembers;
  }
  return out;
}

function apiDocs() {
  try {
    const docs = bridgeDb.readDocsIndex();
    return { docs };
  } catch (e) {
    return { docs: [] };
  }
}

function apiDocText(name) {
  try {
    const docs = bridgeDb.readDocsIndex();
    const d = docs.find(x => x.name === name);
    if (!d) return { error: 'Document not found' };
    const fullPath = d.file && fs.existsSync(d.file) ? d.file : path.join(SCRIPTS_DIR, 'docs', name);
    if (!fs.existsSync(fullPath)) return { error: 'File not found on disk' };
    return { name: d.name, title: d.title, topic: d.topic, from: d.from, to: d.to, created: d.created, text: fs.readFileSync(fullPath, 'utf8') };
  } catch (e) {
    return { error: e.message };
  }
}

// ── page ──────────────────────────────────────────────────────────────────────
// The page lives in ui/ as ordinary files, so each is checked by the tool made
// for it. As a template string inside this file, broken client code still
// passed `node --check` and only showed up as a blank board.
const UI_DIR = path.join(SCRIPTS_DIR, 'ui');
const UI_TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function uiPage() {
  const admin = (readConfig().adminName || '').trim();
  return fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8')
    .replace('__ADMIN_NAME__', admin.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'));
}

function uiFile(url) {
  const name = path.basename(url.split('?')[0]);
  const type = UI_TYPES[path.extname(name)];
  const file = path.join(UI_DIR, name);
  if (!type || !fs.existsSync(file)) return null;
  return { type, body: fs.readFileSync(file) };
}

// ── Server ───────────────────────────────────────────────────────────────────────────────
function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (!peerLink.admits(req)) return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
  if (req.url.startsWith('/api/peer/')) return void peerLink.handle(req, res, peerDeps);
  if (req.url.startsWith('/api/machines')) return void peerLink.localApi(req, res);
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    return send(res, 200, 'text/html; charset=utf-8', uiPage());
  }
  if (req.method === 'GET' && req.url.startsWith('/ui/')) {
    const f = uiFile(req.url);
    return f ? send(res, 200, f.type, f.body) : send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  }
  if (req.method === 'GET' && (req.url === '/api/board' || req.url.startsWith('/api/board?'))) {
    const q = new URL(req.url, 'http://127.0.0.1').searchParams;
    const sinceParam = q.get('since');
    const opts = {};
    if (sinceParam !== null) {
      opts.since = Number(sinceParam) || 0;
    }
    // A page of history instead of the whole table (10 000 messages were 14 MB, parsed and drawn at every start of the page):
    // limit = the last N (at most 2000), before = only older than that id, room / square = one room, the Square being the
    // messages with no room. Nothing is removed: what the page does not ask for stays in the database, and delivery does not
    // depend on the page.
    const lim = Number(q.get('limit'));
    if (lim > 0) opts.limit = Math.min(2000, Math.floor(lim));
    const bef = Number(q.get('before'));
    if (bef > 0) opts.before = Math.floor(bef);
    if (q.get('square') === '1') opts.room = '';
    else if (q.get('room')) opts.room = String(q.get('room'));
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(apiBoard(opts)));
  }
  // What became of each message the owner wrote in the last day: read, answered, how fast.
  // The signed-in Antigravity account's quota, asked at most once a minute.
  // The Settings tab (settings.js): every setting with its value; one changed at a time.
  // The Claude mod "agent-bridge-board" (mod-summary.js): a few hundred bytes about this window and the board.
  if (req.method === 'GET' && req.url.startsWith('/api/mod/summary')) {
    let win = '';
    try { win = new URL(req.url, 'http://x').searchParams.get('window') || ''; } catch (_) {}
    // The quota is asked for, not only read from what the page happened to cache: a status line must not show a stale figure.
    // A slow or silent application costs the status line its quota entry, never the whole summary.
    const quotaOrNull = Promise.race([freshQuota(), new Promise(r => setTimeout(() => r(null), 4000))]).catch(() => null);
    quotaOrNull.then(quota => {
      let body;
      try {
        body = require('./mod-summary').summary({ bridgeDb, router, mailbox: require('./mailbox').createMailbox(bridgeDb, router),
          listening: require('./listening').listening, settings: require('./settings'), quota: quota && !quota.error && !quotaStale(quota) ? quota : null }, win);
      } catch (e) { return send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: e.message })); }
      return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(body));
    });
    return;
  }
  // The page's language (ui-locale.js): the translation as a script the page loads before its own code, and its state for the Settings tab.
  if (req.method === 'GET' && req.url.split('?')[0] === '/api/ui-locale.js') {
    let body = 'window.UI_LOCALE = { lang: "en", strings: {} };\n';
    try { body = require('./ui-locale').script(String(require('./settings').get('uiLanguage') || 'en')); } catch (_) {}
    return send(res, 200, 'text/javascript; charset=utf-8', body);
  }
  if (req.method === 'GET' && req.url === '/api/ui-language') {
    let st = { lang: 'en' };
    try { st = Object.assign(require('./ui-locale').state(String(require('./settings').get('uiLanguage') || 'en')), { error: pageTranslation.error }); } catch (e) { st.error = e.message; }
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(st));
  }
  if (req.url === '/api/settings' && req.method === 'GET') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(require('./settings').list()));
  if (req.url === '/api/settings' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 10000) req.destroy(); });
    req.on('end', () => {
      let out;
      try { const d = JSON.parse(raw || '{}'); out = require('./settings').set(String(d.key || ''), d.value); }
      catch (e) { out = { error: e.message }; }
      if (!out.error && /^dictation(KeepLoaded|Engine)$/.test(String(out.key || ''))) applyDictationKeep();
      // The local engine chosen on a machine without it: install it now, in the background (choosing it is the consent).
      if (!out.error && out.key === 'dictationEngine' && String(out.value) === 'whisper' && !require('./dictation').python()) {
        try { require('./dictation-install').startBackground(); } catch (_) {}
      }
      if (!out.error && out.key === 'uiLanguage') translatePage(String(out.value || 'en'));
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // What is left of each Claude account's limits, as Claude itself last reported it (claude-quota.js): for the page's short panel.
  if (req.url === '/api/claude-quota' && req.method === 'GET') {
    let list = [];
    try {
      list = require('./claude-quota').read().map(a => ({ account: String(a.account || '').slice(0, 8), plan: a.plan || '', stale: !!a.stale, ageMin: a.ageMin,
        exhausted: !!a.exhausted, windows: (a.windows || []).map(w => ({ label: w.label, left: w.left, resetsAt: w.resetsAt })) }));
    } catch (_) {}
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(list));
  }
  // Per account: the plan and the quota stop thresholds (quota-plans.js), edited as sliders on the Settings tab.
  if (req.url === '/api/quota-plans' && req.method === 'GET') {
    const known = [];
    try { for (const a of require('./claude-quota').read()) if (a.account) known.push({ kind: 'claude', account: a.account, note: a.plan || '' }); } catch (_) {}
    try {
      const sv = (JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, 'bridge_config.json'), 'utf8')).supervisor || {});
      for (const acc of Object.keys(sv.quotaKnown || {})) known.push({ kind: 'antigravity', account: acc });
    } catch (_) {}
    if (quotaSeen.value && quotaSeen.value.account) known.push({ kind: 'antigravity', account: quotaSeen.value.account });
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(require('./quota-plans').list(known)));
  }
  if (req.url === '/api/quota-plans' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 10000) req.destroy(); });
    req.on('end', () => {
      let out;
      try { const d = JSON.parse(raw || '{}'); out = require('./quota-plans').set(String(d.kind || ''), String(d.account || ''), d); }
      catch (e) { out = { error: e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // Local dictation (dictation.js): the page posts the recording, the model on this machine returns the text.
  if (req.url === '/api/dictate' && req.method === 'GET') {
    require('./dictation').state().then(s => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(s)),
      e => send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: e.message })));
    return;
  }
  if (req.url === '/api/dictate' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size > 60 * 1048576) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      const settings = require('./settings');
      require('./dictation').transcribe(Buffer.concat(chunks), { language: settings.get('dictationLanguage'), glossary: settings.get('dictationGlossary') })
        .then(r => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(r)),
          e => send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: e.message })));
    });
    return;
  }
  // Files between machines (file-transfer.js): what was sent and received, with who sent it and whom it was for; the
  // inbox folder of each linked machine; deleting a received file.
  if (req.url === '/api/files' && req.method === 'GET') {
    const ft = require('./file-transfer');
    const cfg = peerLink.readConfig();
    const machines = (cfg.peers || []).map(p => String(p.name || '')).filter(Boolean).map(m => ({ machine: ft.cleanName(m), folder: ft.inboxDir(m, cfg), set: !!((cfg.fileInbox || {})[ft.cleanName(m)]) }));
    const rows = ft.all(bridgeDb, 100).map(r => Object.assign(r, { toName: r.dir === 'in' ? (r.target === 'human/web' ? ownerName() : router.nameOf(r.target)) : r.target + '@' + r.machine }));
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ machines, files: rows }));
  }
  if (req.url === '/api/files' && req.method === 'POST') {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 10000) req.destroy(); });
    req.on('end', () => {
      let out;
      try {
        const d = JSON.parse(raw || '{}');
        const ft = require('./file-transfer');
        if (d.delete) out = ft.finish(bridgeDb, d.delete, null, 'deleted by the owner');
        else if (d.machine) out = ft.setInbox(String(d.machine), d.folder);
        else out = { error: 'nothing asked' };
      } catch (e) { out = { error: e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/quota') {
    freshQuota().then(v => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(v)));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/receipts') {
    let out = {};
    // Receipts look at the owner's messages of the last day and what answered them: the last two days of the table, not all of it.
    try { out = ownerWaiting.receipts(bridgeDb.readAllMessages({ brief: true, sinceTs: new Date(Date.now() - 48 * 3600e3).toISOString() })); } catch (e) { out = { error: e.message }; }
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
  }
  if (req.method === 'GET' && req.url.startsWith('/api/cards')) {
    const q = new URL(req.url, 'http://x').searchParams;
    return send(res, 200, 'application/json; charset=utf-8',
      JSON.stringify(apiCards(Number(q.get('hours')) || 48)));
  }
  if (req.method === 'GET' && req.url === '/api/rooms') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(apiRooms()));
  }
  if (req.method === 'POST' && req.url.startsWith('/api/room/')) {
    const what = req.url.slice('/api/room/'.length).split('?')[0];
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let out;
      try {
        const d = JSON.parse(body || '{}');
        if (what === 'create') {
          const cards = (d.cards || []).map(x => String(x).trim()).filter(Boolean);
          const known = new Map(cardsLib.allCards({ allAccounts: true }).map(c => [c.id, c]));
          if (cards.some(c => people.isPerson(c) && !peerLink.parseAddress(c))) throw new Error('that machine is not linked');
          const members = cards.map(c => ({ card: c, agent: people.isPerson(c) ? 'human' : (known.get(c) || {}).agent || '' }));
          out = bridgeDb.createRoom(d.name || 'room', members, cardsLib.currentAccount() || '', { fresh: true });
          if (out && out.id) {
            if (members.some(m => peerLink.parseAddress(m.card))) { try { await peerLink.syncRooms(peerDeps); } catch (_) {} }
            for (const m of members) inviteFromOwner(d.from, out, m.card, known.get(m.card));
          }
        } else if (what === 'add' || what === 'remove') {
          // A room another machine shares with this one is that machine's to change: asked there.
          if (bridgeDb.roomOrigin(String(d.id || ''))) {
            const card = String(d.card || ''), by = String(d.from || '').trim() || ownerName();
            out = await peerLink.changeMember(bridgeDb, String(d.id), card, d.agent || '', what, by);
            if (out && out.later) out = Object.assign({}, await ownerRoomMember(what, String(d.id), card, d.agent || '', by), { later: out.later });
          } else {
            out = await ownerRoomMember(what, String(d.id || ''), String(d.card || ''), d.agent || '', String(d.from || '').trim());
          }
        } else if (what === 'role') {
          // What the word of a person of another machine weighs for the agents HERE: this board's own decision, also in a room made there.
          const role = people.setRole(bridgeDb, String(d.id || ''), String(d.card || ''), String(d.role || ''), ownerName());
          apiPost({ from: 'Board', fromSession: 'board/rooms', room: String(d.id), to: people.nameOf(bridgeDb, d.card), toSession: d.card, status: 'info',
            text: role === 'owner' ? 'In this room the agents of this machine now take your word as the owner\'s.' : 'In this room you are a guest now: the agents of this machine hear and answer you; what needs the owner\'s word they ask the owner.' });
          out = { ok: true, role };
        } else if (what === 'temporary') {
          // The owner marks a room as one for a single talk (or takes the mark off): its members may then close it for good.
          out = bridgeDb.setRoomTemporary(String(d.id || ''), d.on !== false);
        } else if (what === 'lead') {
          // The owner ticks the lead of the room (or unticks: card ''). Any member, Claude or Antigravity.
          out = bridgeDb.setRoomLead(String(d.id || ''), String(d.card || ''));
        } else if (what === 'pin') {
          out = bridgeDb.pinRoom(d.id, d.pinned !== false);
        } else if (what === 'rename') {
          out = bridgeDb.renameRoom(d.id, d.name);
        } else if (what === 'describe') {
          out = archiver.describe(d.id);
        } else if (what === 'archive') {
          // The conversation, documents and images go into one zip; the room
          // leaves the board. Nothing is removed unless the zip was written.
          out = Object.assign({ ok: true }, archiver.archiveRoom(d.id));
        } else if (what === 'delete') {
          // For good: messages, documents and files. The page asked first.
          out = Object.assign({ ok: true }, archiver.deleteRoomForever(d.id));
        } else {
          out = { error: 'unknown room action: ' + what };
        }
      } catch (e) {
        out = { error: e.message };
      }
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // The owner gives (or takes back) leave for another lead to use a helper — the same
  // record set_helper allow makes — and the room is told, so both leads and the helper see it.
  // Asked for the open room only: working it out for every room made /api/rooms take 17 s.
  if (req.method === 'GET' && req.url.startsWith('/api/leave?')) {
    const id = new URL(req.url, 'http://x').searchParams.get('room') || '';
    let leave = [];
    try { const r = bridgeDb.getRoom(id); if (r) leave = rules.leaveIn(r); } catch (_) {}
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ room: id, leave }));
  }
  if (req.method === 'POST' && req.url === '/api/leave') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      let out;
      try {
        const d = JSON.parse(body || '{}');
        const helper = String(d.helper || '').trim(), grantee = String(d.grantee || '').trim();
        if (!router.leadOf(helper)) throw new Error('that window is nobody\'s helper');
        if (!grantee) throw new Error('nobody to give the leave to');
        if (d.revoke) bridgeDb.revokeGrant(helper, grantee);
        else bridgeDb.grantHelper(helper, grantee, 'the owner (board)', '');
        const text = d.revoke
          ? `Leave taken back: "${router.nameOf(grantee)}" no longer consults "${router.nameOf(helper)}" or gives it tasks.`
          : `Leave from the owner: "${router.nameOf(grantee)}" may consult "${router.nameOf(helper)}" or give it a task, ` +
            `until taken back. "${router.nameOf(helper)}": your own lead's task comes first; tell your lead before you take one, ` +
            'and answer in the room you were asked in.';
        if (d.room) apiPost({ room: String(d.room), to: 'all', text, topic: 'helper' });
        out = { ok: true };
      } catch (e) { out = { error: e.message }; }
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/stand/release') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      let out;
      try { out = { ok: bridgeDb.releaseStand(String(JSON.parse(body || '{}').stand || '')) }; }
      catch (e) { out = { error: e.message }; }
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/sessions') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(apiSessions()));
  }
  if (req.method === 'POST' && req.url === '/api/session/rename') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const { key, customName } = JSON.parse(body || '{}');
        if (!key) return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Session key is required' }));
        bridgeDb.renameSession(key, customName);
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
      } catch (e) {
        return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/session/link') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const { line, members, agent, remove } = JSON.parse(body || '{}');
        const result = remove
          ? bridgeDb.unlinkSessions(line, members)
          : bridgeDb.linkSessions(line, members, agent);
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, result }));
      } catch (e) {
        return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/cursor') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const { reader, lastReadId } = JSON.parse(body || '{}');
        if (reader && lastReadId !== undefined) {
          bridgeDb.writeCursor(reader, lastReadId);
        }
        return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
      } catch (e) {
        return send(res, 400, 'application/json; charset=utf-8', JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/docs') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(apiDocs()));
  }
  if (req.method === 'GET' && req.url.startsWith('/api/doc')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const out = apiDocText(q.get('name') || '');
    return send(res, out.error ? 404 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
  }
  if (req.method === 'POST' && req.url === '/api/upload') {
    // Any file. The board keeps the original, writes a text copy an agent can
    // read cheaply, and says in the message where both are (attachments.js).
    const parts = [];
    let size = 0;
    req.on('data', c => { parts.push(c); size += c.length; if (size > 60e6) req.destroy(); });
    req.on('end', async () => {
      let out;
      try {
        const { filename, data, room, from } = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
        out = data ? await attachments.store({ filename, data, room, from: from || ownerName() }) : { error: 'Data is required' };
        if (out.ok) out.line = attachments.line(out);
        // A picture: if the supervisor's model will not describe it, Haiku on API credits does (supervisor.js sweepDescriptions).
        if (out.ok && out.needsDescription) { try { supervisor.sweepSoon(); } catch (_) {} }
      } catch (e) { out = { error: e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/attachment/')) {
    let safeName = '';
    try { safeName = path.basename(decodeURIComponent(req.url.slice('/api/attachment/'.length).split('?')[0])); } catch (_) {}
    const fullPath = path.join(ATTACHMENTS_DIR, safeName);
    if (!safeName || !fs.existsSync(fullPath)) return send(res, 404, 'text/plain; charset=utf-8', 'Attachment not found');
    const ext = path.extname(safeName).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    try {
      const head = {
        'Content-Type': mime || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400',
        // Never let the browser second-guess the type of a stored file.
        'X-Content-Type-Options': 'nosniff'
      };
      // Only the image types above are shown in place; the rest is a download,
      // never a page in this origin.
      if (!mime) head['Content-Disposition'] = 'attachment; filename="' + safeName.replace(/[^\w.\-]/g, '_') + '"';
      res.writeHead(200, head);
      return res.end(fs.readFileSync(fullPath));
    } catch (e) {
      return send(res, 500, 'text/plain; charset=utf-8', e.message);
    }
  }
  // Before every action of a Claude session (claude-plugin.js "step"): go on, or stop for the owner's P0 (halt.js). Answered at once,
  // and with "go on" whatever goes wrong: the board is never the reason a session cannot work.
  // Sessions opened since 3.1.6 ask step-door.js, on a thread of its own; this is for those opened before.
  if (req.url === '/api/hook/step' && req.method === 'POST') {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size < 4e6) chunks.push(c); });
    req.on('end', () => {
      let out = {};
      try {
        const raw = size < 4e6 ? Buffer.concat(chunks).toString('utf8') : '{}';
        let j = {}; try { j = JSON.parse(raw); } catch (_) {}
        let win = String(req.headers['x-bridge-window'] || '').trim();
        if (!/^local_[\w-]+$/.test(win)) { const w = j.session_id ? cardsLib.claudeWindowOfCli(j.session_id) : null; win = w ? w.id : ''; }
        if (win && !bridgeDb.boardPaused()) {
          const why = halt.step({ bridgeDb, mailbox: stepMailbox() }, win, j);
          if (why) out = halt.refusal(why);
        }
      } catch (_) { out = {}; }
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // What became of a P0: who stopped, who read it, who could not be reached.
  if (req.method === 'GET' && req.url.startsWith('/api/p0?')) {
    let list = [];
    try { list = halt.status(stateDeps(), new URL(req.url, 'http://x').searchParams.get('id')); } catch (_) {}
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ list }));
  }
  // Who in a room works, waits or sleeps.
  if (req.method === 'GET' && req.url.startsWith('/api/states?')) {
    const states = {};
    try {
      const r = bridgeDb.getRoom(new URL(req.url, 'http://x').searchParams.get('room') || ''), d = stateDeps();
      for (const m of (r && r.members) || []) if (!people.isPerson(m.card) && !/@/.test(m.card)) states[m.card] = halt.stateOf(d, m.card);
    } catch (_) {}
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ states }));
  }
  // Stop work: one switch that silences every hook, watchman, waker and the supervisor.
  if (req.url === '/api/pause' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'GET') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ paused: bridgeDb.boardPaused() }));
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      let out;
      try {
        const d = JSON.parse(body || '{}');
        out = { paused: bridgeDb.setBoardPaused(!!d.on, String(d.from || '').trim() || ownerName()) };
      } catch (e) { out = { error: e.message }; }
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.url === '/api/supervisor' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'GET') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(supervisor.view()));
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      let out;
      try {
        const data = JSON.parse(body || '{}');
        if (data.dryRun) out = { digest: supervisor.digest() };
        else if (data.repair) out = { repair: supervisor.repairDatabase(), database: supervisor.checkDatabase() };
        else if (data.check) out = { database: supervisor.checkDatabase() };
        else if (data.resume) out = { resumed: supervisor.resume(data.resume), view: supervisor.view() };
        else if (data.quotaNow) out = { quota: await supervisor.quotaTick(true) };
        else if (data.archiveRoom) {
          // The supervisor's way to close a room on the owner's order (SUPERVISOR.md, "Closing a room"): the same archive the
          // owner's own button makes. The conversation, documents and images go into one zip and the room leaves the board;
          // nothing is removed unless the zip was written. Deleting for good stays the owner's button.
          // One id, or a list of them: each room by itself, so one that fails does not stop the rest.
          const one = raw => {
            const id = String(raw).trim();
            const room = bridgeDb.getRoom(id);
            if (!room) return { room: id, error: 'no room with this id: take the exact id from list_rooms' };
            if (id === supervisor.view().room) return { room: id, error: 'the supervisor\'s own room is not archived' };
            try { return Object.assign({ ok: true, room: id, name: room.name }, archiver.archiveRoom(id)); }
            catch (e) { return { room: id, error: e.message }; }
          };
          if (Array.isArray(data.archiveRoom)) {
            const rooms = data.archiveRoom.slice(0, 200).map(one);
            out = { archived: rooms.filter(r => r.ok).length, failed: rooms.filter(r => r.error).length, rooms };
          } else out = one(data.archiveRoom);
        }
        else {
          supervisor.configure(data);
          if (data.tickNow) await supervisor.tick(true);
          out = supervisor.view();
        }
      } catch (e) { out = { error: e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // One board per machine: a new instance started with --replace asks the old
  // one to leave. The header cannot be sent by a foreign web page (it would need
  // a CORS preflight this server never grants), so only local tools can do this.
  if (req.method === 'POST' && req.url === '/api/shutdown') {
    if (req.headers['x-board-control'] !== 'replace') return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, pid: process.pid }));
    setTimeout(() => process.exit(0), 150);
    return;
  }
  if (req.method === 'POST' && (req.url === '/api/post' || req.url === '/api/edit')) {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      let out;
      try {
        const data = JSON.parse(body || '{}');
        out = req.url === '/api/post' ? apiPost(data) : apiEdit(data);
      } catch (e) { out = { error: 'Malformed request: ' + e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  // A new release: what GET shows is the offer; installing it is the owner's click. The
  // header keeps a foreign web page from starting an install, as with /api/shutdown.
  if (req.url === '/api/update' && req.method === 'GET') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(updater.view()));
  }
  if (req.url === '/api/update' && req.method === 'POST') {
    if (req.headers['x-board-control'] !== 'update') return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', async () => {
      let out;
      try { out = JSON.parse(body || '{}').install === true ? await updater.install() : await updater.check(); }
      catch (e) { out = { error: e.message }; }
      send(res, out.error ? 400 : 200, 'application/json; charset=utf-8', JSON.stringify(out));
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/version') {
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ build: BUILD }));
  }
  if (req.method === 'GET' && req.url === '/api/agents') {
    presence.fresh().then(st => send(res, 200, 'application/json; charset=utf-8',
      JSON.stringify({ antigravity: st.antigravity, claude: st.claude })))
      .catch(e => send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: e.message })));
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/api/agents/launch')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const app = (q.get('app') || 'all').toLowerCase();
    launchApp(app);
    return send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
  }
  send(res, 404, 'text/plain; charset=utf-8', 'Not found');
});

// Whether an application is open, and starting it: app-presence.js, shared with the MCP server.
const presence = require('./app-presence');
presence.refresh();
function launchApp(app) {
  return presence.launch(app, msg => console.log('📡 ' + msg + ' (addressed on the board)'));
}

// A closed environment is usually closed on purpose. Starting both of them
// whenever the board is opened undoes that decision several times a day, so the
// bridge waits until something is actually addressed to the one that is down —
// then, and only then, it brings it up.
//
// Broadcast does not count. "To everyone" is how routine notices are written,
// and the protocol already says an ordinary broadcast must not interrupt a
// window; it must not resurrect a closed one either. A P0 does, because P0
// means drop everything, and nobody can drop anything while shut down.
function raiseTargetEnvironment(m) {
  try {
    const to = String(m.to || m.to_agent || '').trim().toLowerCase();
    const toSession = String(m.toSession || m.to_session || '').trim();
    const directed = to === 'claude' || to === 'gemini';
    if (!directed && !toSession) {
      // What the owner says in a room is for its members: whichever of their applications is
      // closed is brought up. Agents talking to the room at large raise nobody.
      if (m.room && people.hasOwnersWord(m, bridgeDb)) {
        const started = [];
        const members = ((bridgeDb.getRoom(m.room) || {}).members || []).map(x => String(x.agent || '').toLowerCase());
        if (members.includes('gemini')) started.push(...launchApp('antigravity'));
        if (members.includes('claude')) started.push(...launchApp('claude'));
        return started;
      }
      if (String(m.priority || '').toUpperCase() !== 'P0') return [];
    }

    let agent = directed ? to : '';
    if (!agent && toSession) {
      try {
        const row = bridgeDb.getDb().prepare(
          'SELECT agent FROM sessions WHERE session_id = ? OR canonical_id = ? OR key = ?'
        ).get(toSession, toSession, toSession);
        if (row && row.agent) agent = String(row.agent).trim().toLowerCase();
      } catch (_) {}
    }

    if (!agent && toSession) {
      try {
        const known = bridgeDb.lineMembers(toSession).find(x => x.agent);
        if (known) agent = String(known.agent).trim().toLowerCase();
      } catch (_) {}
    }

    if (agent === 'gemini') return launchApp('antigravity');
    if (agent === 'claude') return launchApp('claude');
    if (String(m.priority || '').toUpperCase() === 'P0') return launchApp('all');
  } catch (_) {}
}

function openAppWindow(url) {
  if (process.argv.includes('--app')) {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    for (const p of edgePaths) {
      try {
        if (fs.existsSync(p)) {
          spawn(p, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
          return;
        }
      } catch (_) {}
    }
  }
  try {
    spawn('cmd.exe', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {
    console.log('   (Browser did not open automatically — open link manually: ' + url + ')');
  }
}

// The board database is the only store of everything said here; see db-backup.js.
dbBackup.start(bridgeDb, path.resolve(__dirname));

// --replace: the instance already on the port is asked to leave, and killed if it
// does not answer (a build older than /api/shutdown). Only the process that
// LISTENS on this port is touched, and only when it is a node running board-ui.js.
const REPLACE = process.argv.includes('--replace');
let replaceTried = false;

function askOldBoardToLeave(port, done) {
  const rq = http.request({ host: LOCAL, port, path: '/api/shutdown', method: 'POST', timeout: 1500,
                            headers: { 'X-Board-Control': 'replace', 'Content-Length': 0 } }, res => {
    res.resume();
    res.on('end', () => done(res.statusCode === 200));
  });
  rq.on('timeout', () => rq.destroy());
  rq.on('error', () => done(false));
  rq.end();
}

function killOldBoard(port) {
  const { spawnSync } = require('child_process');
  try {
    // netstat, not Get-NetTCPConnection: that one comes back empty in some shells.
    const net = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    const row = String(net.stdout || '').split(/\r?\n/).find(l => /LISTENING/.test(l) && new RegExp('[:.]' + Number(port) + '\\s').test(l));
    let pid = row ? parseInt(row.trim().split(/\s+/).pop(), 10) : 0;
    const ask = filter => String(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { [string]$_.ProcessId + '|' + $_.Name + '|' + $_.CommandLine }`],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }).stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const mine = path.join(SCRIPTS_DIR, 'board-ui.js').split(path.sep).join('/').toLowerCase();
    if (!pid) {
      // The port lookup is empty in some shells; then the old board is the other
      // node that runs THIS folder's board-ui.js by its full path, nothing looser.
      const hit = ask("Name='node.exe'").map(l => l.split('|')).find(f =>
        Number(f[0]) !== process.pid && f.slice(2).join('|').split('\\').join('/').toLowerCase().includes(mine));
      pid = hit ? Number(hit[0]) : 0;
    }
    if (!pid) return 'no old board found';
    if (pid === process.pid) return 'it is this process';
    const line = ask('ProcessId=' + pid)[0] || '';
    if (!/^\d+\|node\.exe\|/i.test(line) || !/board-ui\.js/i.test(line)) return 'pid ' + pid + ' is not a board, left alone';
    spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    return 'killed pid ' + pid;
  } catch (e) { return 'error ' + e.message; }
}

// A board told to replace the running one makes it leave BEFORE it binds. Waiting
// for "address in use" is not enough: on Windows a board that listens for linked
// machines (0.0.0.0) binds happily beside an old one on 127.0.0.1, and then two
// boards run on one database - the old one still answering this machine's page.
let askedFirst = false;
function listen(port, retries = 30) {
  if (REPLACE && !askedFirst) {
    askedFirst = true;
    return askOldBoardToLeave(port, left => {
      if (left) console.log('📡 Old board left; taking the port.');
      else {
        const how = killOldBoard(port);
        if (/^killed/.test(how)) console.log('📡 Old board did not leave by itself: ' + how);
      }
      replaceTried = true;
      setTimeout(() => listen(port, retries), left ? 600 : 300);
    });
  }
  const onError = err => {
    if (err.code === 'EADDRINUSE') {
      if (REPLACE && !replaceTried) {
        replaceTried = true;
        return askOldBoardToLeave(port, left => {
          if (!left) console.log('📡 Old board did not leave by itself: ' + killOldBoard(port));
          else console.log('📡 Old board left; taking the port.');
          setTimeout(() => listen(port, retries), left ? 600 : 1200);
        });
      }
      if (REPLACE) {
        if (retries > 0) return void setTimeout(() => listen(port, retries - 1), 500);
        console.log('📡 Port ' + port + ' is still busy; the old board could not be replaced.');
        process.exit(1);
      }
      const req = http.get(`http://${LOCAL}:${port}/api/board?limit=1`, res => {
        console.log('📡 Visualizer already active on port ' + port + '.');
        process.exit(0);
      });
      req.on('error', () => {
        if (retries > 0) {
          setTimeout(() => {
            listen(port, retries - 1);
          }, 1000);
        } else {
          console.log('📡 Port ' + port + ' busy (exhausted TIME_WAIT retry budget).');
          process.exit(0);
        }
      });
      req.setTimeout(500, () => {
        req.destroy();
      });
      return;
    }
    console.error('Failed to bind port:', err.message);
    process.exit(1);
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    const url = `http://${LOCAL}:${port}/`;
    console.log('📡 Board visualizer: ' + url);
    if (HOST !== LOCAL) console.log('   Other boards of this network can find it on port ' + port + '; linked: ' + (peerLink.peers().map(p => p.name).join(', ') || 'none') + '.');
    console.log('   Ctrl+C to stop.');
    if (!process.argv.includes('--no-open')) {
      openAppWindow(url);
    }
    try {
      const door = require('./step-door');
      door.start({ port: door.portOf(port, peerLink.readConfig()), note: (win, at) => halt.acts(bridgeDb, win, at),
        windowOf: run => { const w = cardsLib.claudeWindowOfCli(run); return w ? w.id : ''; }, onSay: text => tellOwner('blocked', 'Board: ' + text) });
    } catch (e) { console.error('The P0 door did not start: ' + e.message); }
    try { supervisor.start(); } catch (e) { console.error('Supervisor did not start: ' + e.message); }
    try { updater.start(); } catch (e) { console.error('Update check did not start: ' + e.message); }
  });
}

let lastSeenId = 0;
try {
  lastSeenId = Number(bridgeDb.getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n) || 0;
} catch (_) {}

setInterval(() => {
  try {
    // One indexed question; the messages themselves only when there are new ones (13 000 were read and parsed here every time).
    const top = Number(bridgeDb.getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n) || 0;
    if (top <= lastSeenId) return;
    const board = readBoard({ since: lastSeenId });
    if (!Array.isArray(board)) return;
    // Stopped by the owner: mail neither starts an application nor wakes a window, now or after.
    if (top > lastSeenId && bridgeDb.boardPaused()) { lastSeenId = top; return; }
    if (top > lastSeenId) {
      for (const m of board) {
        if ((m.id || 0) <= lastSeenId) continue;
        // Mail for a window on a neighbour machine: that machine's board wakes it.
        if (peerLink.parseAddress(m.toSession)) continue;
        if (supervisor.order(m)) continue;                   // taken by the supervisor on Haiku: Antigravity is not started or woken for it
        const started = raiseTargetEnvironment(m) || [];
        if (started.includes('antigravity')) wakeWhenUp.push({ m, until: Date.now() + 4 * 60000 });
        else wakeAntigravity(m);
      }
      lastSeenId = top;
    }
  } catch (_) {}
}, 3000);

// A message that started Antigravity cannot be delivered into a conversation until the
// application listens: it waits here and is delivered then. Four minutes, then it is left
// to the agent's next get_messages.
const wakeWhenUp = [];
let upRounds = 0;
setInterval(() => {
  if (!wakeWhenUp.length) return;
  let up = false;
  try { require('./antigravity-api').locate(); up = true; } catch (_) {}
  // The language server answers a moment before its conversations are loaded: deliver on
  // the second round it is up, five seconds later, not the first.
  if (!up) upRounds = 0;
  else if (++upRounds >= 2) { upRounds = 0; for (const p of wakeWhenUp.splice(0)) { try { wakeAntigravity(p.m); } catch (_) {} } return; }
  while (wakeWhenUp.length && wakeWhenUp[0].until < Date.now()) wakeWhenUp.shift();
}, 5000).unref();

// A stand held by an Antigravity conversation that has been idle for five minutes is freed, and
// whoever waits for it is told (stands.js); a Claude window frees its own when its turn ends.
const standIdle = new Map();
setInterval(async () => {
  try {
    const st = require('./stands').createStands(bridgeDb, router, rec => wakeAntigravity(rec));
    const api = require('./antigravity-api');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const row of bridgeDb.readStands()) {
      if (!uuid.test(row.holder)) continue;
      let state = '';
      try { state = await api.runState(row.holder); } catch (_) {}
      if (state !== 'idle') { standIdle.delete(row.stand); continue; }
      if (!standIdle.has(row.stand)) standIdle.set(row.stand, Date.now());
      if (Date.now() - standIdle.get(row.stand) >= 5 * 60e3) {
        standIdle.delete(row.stand);
        st.free(row.stand, `"${router.nameOf(row.holder)}" has been idle for five minutes`);
      }
    }
  } catch (_) {}
}, 60e3).unref();

// The courier (courier.js): rings a Claude window that cannot hear the board, for mail that is its own.
setInterval(() => {
  try {
    if (bridgeDb.boardPaused && bridgeDb.boardPaused()) return;
    require('./courier').tick({ bridgeDb, router, mailbox: require('./mailbox').createMailbox(bridgeDb, router),
      listening: require('./listening').listening, settings: require('./settings'), say: fileSay }).catch(() => {});
  } catch (_) {}
}, 30e3).unref();

// The dictation model kept loaded, when the owner ticked it and chose the local engine (dictation.js keepLoaded): applied
// when the board starts and whenever either setting changes.
// The page's language was chosen: make its translation if this machine does not have it yet (ui-locale.js), in the
// background, with the person's own cheap model. The Settings tab asks /api/ui-language how it goes.
const pageTranslation = { error: '', told: '' };
function translatePage(lang) {
  let ui;
  try { ui = require('./ui-locale'); } catch (_) { return; }
  if (lang === 'en' || !ui.valid(lang) || !ui.status(lang).missing.length) { pageTranslation.error = ''; return; }
  const now = ui.state(lang).running;
  if (now && !now.error) return;                       // one translation at a time
  ui.translate(lang, { log: l => console.error('[ui-locale]' + l) })
    .then(r => {
      pageTranslation.error = ''; pageTranslation.told = '';
      tellOwner('info', `Board: the page is now in ${ui.NAMES[lang]} (${r.have} of ${r.total} texts). Reload the page.`);
    })
    .catch(e => {
      pageTranslation.error = e.message; console.error('[ui-locale] ' + e.message);
      // Retried by itself (below), so the same failure is told once, not every few minutes.
      if (pageTranslation.told !== e.message) {
        pageTranslation.told = e.message;
        tellOwner('blocked', `Board: the page could not be translated into ${ui.NAMES[lang]}. ${e.message}`);
      }
    });
}
// The owner chooses, the board applies (owner, 10.12.2026: "the idea was that a person chooses and the board applies it"):
// a translation that failed (Claude Code not signed in, no network) is tried again every 5 minutes while that language is
// chosen, so once the cause is gone the page is translated with nobody choosing the language again.
setInterval(() => {
  try {
    const lang = String(require('./settings').get('uiLanguage') || 'en');
    if (lang !== 'en' && pageTranslation.error) translatePage(lang);
  } catch (_) {}
}, 5 * 60e3).unref();
// The end of a job the owner started on the Settings tab and then left (a translation, the dictation install) is said on
// the board, where he looks, not only in a note on a tab he may have closed (owner, 10.12.2026: "it never showed whether
// it installed it or not").
function tellOwner(status, text) {
  try { apiPost({ from: 'Board', fromSession: 'board/settings', to: 'all', toSession: 'human/web', status, priority: 'fyi', text }); } catch (_) {}
}
let dictationWatched = false;   // an install was seen running in this board: its end is told once
setInterval(() => {
  try {
    const st = require('./dictation-install').status();
    if (st.state === 'installing') { dictationWatched = true; return; }
    if (!dictationWatched || !st.state) return;
    dictationWatched = false;
    if (st.state === 'failed') tellOwner('blocked', 'Board: local dictation (Whisper) could not be installed: ' + (st.message || st.last || 'no reason given') +
      '. Choose "whisper" on the Settings tab again to retry; meanwhile the microphone uses the browser engine.');
    else tellOwner('info', 'Board: local dictation (Whisper) is installed. ' + String(st.message || '').replace(/^✅\s*Local dictation installed\.\s*/, ''));
  } catch (_) {}
}, 15e3).unref();
function applyDictationKeep() {
  try {
    const settings = require('./settings');
    const on = settings.get('dictationEngine') === 'whisper' && settings.get('dictationKeepLoaded') === true;
    require('./dictation').keepLoaded(on).catch(() => {});
  } catch (_) {}
}
setTimeout(applyDictationKeep, 20e3).unref();
// A language chosen whose translation is not complete (it failed, or the board stopped midway): try once more when the
// board starts, so a restart is not where the request is forgotten. The Settings tab shows how it goes.
setTimeout(() => {
  try { const lang = String(require('./settings').get('uiLanguage') || 'en'); if (lang !== 'en') translatePage(lang); } catch (_) {}
}, 25e3).unref();
// The local engine was chosen before the board could install it (or before an update brought this): install it once when
// the board starts. A failed install is not retried by itself: the owner retries by choosing "whisper" again.
setTimeout(() => {
  try {
    if (require('./settings').get('dictationEngine') !== 'whisper' || require('./dictation').python()) return;
    const inst = require('./dictation-install');
    if (!inst.status().state) inst.startBackground();
  } catch (_) {}
}, 30e3).unref();

// Worked-out material does not pile up (owner, 06.12.2026): received files nobody touched for fileKeepDays and room
// archives nobody opened for archiveKeepDays are deleted. The term is counted from the day this rule first ran on
// this machine (bridge_config.json retentionSince), so what was already lying here gets the whole term first.
function retentionSweep() {
  try {
    const settings = require('./settings');
    const file = path.join(SCRIPTS_DIR, 'bridge_config.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return; }
    if (!cfg.retentionSince) {
      cfg.retentionSince = new Date().toISOString();
      require('./config-file').patch(file, { retentionSince: cfg.retentionSince });
    }
    const floor = Date.parse(cfg.retentionSince) || Date.now();
    const files = require('./file-transfer').sweep(bridgeDb, settings.get('fileKeepDays', cfg), Date.now(), floor);
    const zips = archiver.sweep(settings.get('archiveKeepDays', cfg), Date.now(), floor);
    if (files.length || zips.length) {
      try { fs.appendFileSync(path.join(SCRIPTS_DIR, 'bridge_mcp.log'), `${new Date().toISOString()} retention: files ${JSON.stringify(files)}, archives ${JSON.stringify(zips)}\n`); } catch (_) {}
    }
  } catch (_) {}
}
setTimeout(retentionSweep, 90e3).unref();
setInterval(retentionSweep, 6 * 3600e3).unref();

// A window the owner archives leaves the board within the hour, not at the next install.
setInterval(() => { try { require('./project-line').dropArchived(bridgeDb, cardsLib); } catch (_) {} }, 3600e3).unref();

// What the neighbour's door and the outgoing mail need from this board.
const peerDeps = { bridgeDb, cardsLib, router, projectSlice: require('./project-slice'), skillReader: require('./skill-reader'),
                   roomMember: (action, id, card, agent, by, told) => ownerRoomMember(action, id, card, agent, by, told) };
setInterval(() => { peerLink.pump(peerDeps); }, 5000).unref();
// Files to and from the windows of a linked machine (file-transfer.js): what arrives is announced to
// its window in a message that wakes it, and so is what was delivered, to the window that sent it.
const fileTransfer = require('./file-transfer');
const fileSay = m => {
  try {
    const rec = Object.assign({ ts: new Date().toISOString(), replyTo: null, progress: '', file: null, readBy: [] }, m);
    rec.id = bridgeDb.addMessage(rec).id;
    if (rec.room) bridgeDb.touchRoom(rec.room);
    wakeAntigravity(rec);
  } catch (_) {}
};
peerDeps.files = (req, res, machine) => fileTransfer.handle(req, res, { bridgeDb, router, say: fileSay, cfg: peerLink.readConfig() }, machine)
  .catch(e => { try { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } catch (_) {} });
setInterval(() => {
  if (!peerLink.enabled()) return;
  fileTransfer.pump({ bridgeDb, peerByName: n => peerLink.peerByName(n), machineName: () => peerLink.machineName(), say: fileSay });
}, 5000).unref();
// Antigravity conversations deleted (by a lead, or by the owner in the application): off the board
// within a minute — pair ended, rooms left, a room left to one participant archived (antigravity-gone.js).
let goneTold = '';
setInterval(() => {
  try {
    const out = require('./antigravity-gone').sweep({ bridgeDb, archiveRoom: id => archiver.archiveRoom(id),
      say: m => apiPost({ from: 'Board', fromSession: 'board/antigravity', to: m.to, toSession: m.toSession, status: m.status,
        priority: m.priority, text: m.text }) });
    if (out.refused && out.refused !== goneTold) {
      goneTold = out.refused;
      apiPost({ from: 'Board', fromSession: 'board/antigravity', to: 'all', toSession: 'human/web', status: 'blocked', text: 'Board: ' + out.refused +
        '. Is ~/.gemini/antigravity/brain where it was? Nothing is taken off the board until that is clear.' });
    }
  } catch (_) {}
}, 60000).unref();
peerLink.refreshCards();
setInterval(() => { peerLink.refreshCards(); }, 30000).unref();

listen(PORT_FROM);
