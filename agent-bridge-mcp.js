// ─────────────────────────────────────────────────────────────────────────────────────────
// 📡 AGENT BRIDGE v2 — Cross-Agent & Human Collaborative Message Board
//
// Connected to both AI clients on this machine:
//   Claude      — %APPDATA%\Claude\claude_desktop_config.json
//   Antigravity — %USERPROFILE%\.gemini\config\mcp_config.json
//
// Protocol features:
//   - Unique message IDs, directed routing (from/fromSession -> to/toSession)
//   - Structured reply threading (replyTo) and topic filtering
//   - Priority levels (P0, normal, fyi) and execution statuses (working, done, blocked)
//   - Per-session read cursors in SQLite WAL mode
//   - External file backing for long messages (>4000 chars)
//   - Document exchange; a project's slice read from its folder
// ─────────────────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');
const bridgeDb = require('./bridge-db');
const projectSlice = require('./project-slice');
const peerLink = require('./peer-link');
const cardsLib = require('./cards');
const router = require('./room-routing').createRouter(bridgeDb, cardsLib);
const { workflowHint } = require('./workflow-hint');
const { pendingP0 } = require('./p0');
const { RULE: OWNER_RULE } = require('./owner-waiting');
const { wakeAntigravity } = require('./wake-antigravity');
const { inviteText } = require('./room-invite');
const { isHuman } = require('./room-routing');
const rules = require('./board-rules').createRules(bridgeDb, cardsLib, router);
const stands = require('./stands').createStands(bridgeDb, router, rec => wakeAntigravity(rec));
const claudeQuota = require('./claude-quota');
const brief = require('./window-brief').createBrief(bridgeDb, cardsLib, router, rules, stands);
const claudeHome = require('./claude-home');
const mailbox = require('./mailbox').createMailbox(bridgeDb, router);
const { checkQuotes } = require('./reply-quotes');
const releaseNotes = require('./release-notes');

const SCRIPTS_DIR  = path.resolve(__dirname);
const CURSOR_FILE  = path.join(SCRIPTS_DIR, 'agent_bridge_cursors.json');
const ARCHIVE_DIR  = path.join(SCRIPTS_DIR, 'agent_bridge_archive');
const BODIES_DIR   = path.join(SCRIPTS_DIR, 'agent_bridge_bodies');
const LOG_FILE     = path.join(SCRIPTS_DIR, 'bridge_mcp.log');
const PROTOCOL_DOC = path.join(SCRIPTS_DIR, 'AGENT_BRIDGE_PROTOCOL.md');

//
const DOCS_DIR     = path.join(SCRIPTS_DIR, 'docs');
const DOCS_ARCHIVE = path.join(SCRIPTS_DIR, 'docs', 'archive');

// ═════════════════════════════════════════════════════════════════════════════════════════
//
//
//
// ═════════════════════════════════════════════════════════════════════════════════════════
// Statuses that never justify P0, and statuses that are worth waking someone for.
const AGENT_NAMES = ['Claude', 'Gemini'];
const QUIET_P0_STATUSES = ['ack', 'answer', 'done'];
const WAKING_STATUSES = ['question', 'blocked', 'done', 'answer'];

// ═════════════════════════════════════════════════════════════════════════════════════════
//
//
// ═════════════════════════════════════════════════════════════════════════════════════════
const CONFIG_FILE  = path.join(SCRIPTS_DIR, 'bridge_config.json');
const CONFIG_DEFAULTS = {
  adminName: '',                       // Human administrator name
  agents: ['Claude', 'Gemini'],        // Agents on the board
  ringOnP0: true,
  uiPort: 8787,
  language: 'en'
};

function readConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return Object.assign({}, CONFIG_DEFAULTS, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
    }
  } catch (e) { logError(`readConfig: ${e.message}`); }
  return Object.assign({}, CONFIG_DEFAULTS);
}

// bridge_setup's own keys and no others: the file has other writers (config-file.js).
function writeConfig(cfg) {
  require('./config-file').patch(CONFIG_FILE, Object.fromEntries(Object.keys(CONFIG_DEFAULTS).map(k => [k, cfg[k]])));
}

/**
 *
 */
/**
 *
 *
 *
 *
 */
function setupBanner() {
  try {
    const cfg = readConfig();
    if (cfg.adminName) return '';
    return '👋 Bridge not configured yet: the administrator\'s name is unknown.\n'
      + '   Ask the human what to call them, then call:\n'
      + '   bridge_setup({adminName:"<name>"})\n'
      + '   Done ONCE per machine; the bridge stops mentioning it afterwards.\n'
      + '──────────────────────────────────────────────\n';
  } catch (e) { return ''; }
}

// Who is calling right now. One server process serves every window of its
// client — Claude Desktop starts one for all its windows, Antigravity one for all
// its conversations — so "who am I" is a property of the call, never of the
// process. It used to be remembered from the first call the process ever saw:
// every later window was then shown the first window's urgent messages, and its
// own post came back to it as somebody else's unread P0.
let myAgent = null;
let mySession = null;
let myCanonical = null;
function rememberAgent(who, session, canonical) {
  myAgent = who || null;
  mySession = session ? String(session).trim() : null;
  myCanonical = canonical ? String(canonical).trim() : null;
}

function ringBell(rec) {
  try {
    const who = rec.from || '?';
    const topic = (rec.topic || '').replace(/["'`$]/g, '');
    const head = (rec.message || '').replace(/\s+/g, ' ').slice(0, 120).replace(/["'`$]/g, '');
    const title = `P0 from ${who}${topic ? ' · ' + topic : ''}`;

    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
      "try{(New-Object Media.SoundPlayer 'C:\\Windows\\Media\\Alarm02.wav').PlaySync()}catch{[console]::beep(880,250);[console]::beep(660,250)};",
      "$n=New-Object System.Windows.Forms.NotifyIcon;",
      "$n.Icon=[System.Drawing.SystemIcons]::Exclamation;$n.Visible=$true;",
      `$n.BalloonTipTitle='${title}';$n.BalloonTipText='${head}';`,
      "$n.ShowBalloonTip(15000);Start-Sleep -Seconds 12;$n.Dispose()"
    ].join(' ');

    const child = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    logError(`🔔 bell alert on P0 #${rec.id} from ${who}`);
  } catch (e) {
    try { logError(`bell alert failed (non-critical): ${e.message}`); } catch (_) {}
  }
}

//
let lastSeenId = null;
function startWatch() {
  try {
    const scan = () => {
      try {
        const board = readBoard();
        const top = board.reduce((mx, m) => Math.max(mx, m.id || 0), 0);
        if (lastSeenId === null) { lastSeenId = top; return; }
        if (top <= lastSeenId) return;
        for (const m of board) {
          if ((m.id || 0) <= lastSeenId) continue;
          if (m.priority !== 'P0') continue;
          if (myAgent && m.from === myAgent) continue;
          ringBell(m);
        }
        lastSeenId = top;
      } catch (_) {}
    };
    scan();
    setInterval(scan, 15000).unref();
    logError('server watcher active (P0 check every 15s)');
  } catch (e) {
    try { logError(`server watcher failed to start: ${e.message}`); } catch (_) {}
  }
}

//
//

const INLINE_LIMIT = 4000;
const DEFAULT_LIMIT = 20;

const PRIORITIES = ['P0', 'normal', 'fyi'];
const STATUSES = ['info', 'question', 'answer', 'working', 'done', 'blocked', 'ack'];

function logError(msg) {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch (e) {  }
}

function ensureDir(d) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {  }
}


function readBoard() {
  try {
    return bridgeDb.readAllMessages();
  } catch (err) {
    logError(`readBoard: ${err.message}`);
    return [];
  }
}

function readCursors() {
  try {
    return bridgeDb.readCursors();
  } catch (e) { return {}; }
}

function writeCursors(c) {
  try {
    for (const [reader, val] of Object.entries(c)) {
      bridgeDb.writeCursor(reader, val);
    }
  } catch (e) { /* */ }
}


function normAgent(s) {
  if (!s || typeof s !== 'string') return '';
  const t = s.trim().toLowerCase();
  if (t.startsWith('claude')) return 'Claude';
  if (t.startsWith('gemini') || t.startsWith('antigravity')) return 'Gemini';
  if (t === 'all' || t === '*') return 'all';
  return s.trim();
}

function ago(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return '?';
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function mark(m) {
  if (m.priority === 'P0') return '🚨';
  if (m.status === 'blocked') return '⛔';
  if (m.status === 'question') return '❓';
  if (m.status === 'done') return '✅';
  if (m.status === 'working') return '⏳';
  if (m.status === 'ack') return '👍';
  if (m.priority === 'fyi') return '💬';
  return '•';
}

function bodyOf(m, full) {
  if (m.file) {
    if (full) {
      try { return fs.readFileSync(m.file, 'utf8'); } catch (e) {  }
    }
    return `${m.message}\n📄 FULL TEXT STORED IN: ${m.file}\n   (read this file to view full content)`;
  }
  return m.message;
}

function renderOne(m, full, isNew) {
  const head = [];
  head.push(`${mark(m)} #${m.id}${isNew ? ' 🆕' : ''}`);
  head.push(`${m.from}${m.fromSession ? ` (session ${m.fromSession})` : ''}`);
  const person = require('./people').tag(m, bridgeDb);
  if (person) head.push(`[${person}]`);
  head.push(`→ ${m.to || 'all'}${m.toSession ? ` (session ${m.toSession})` : ''}`);
  const meta = [];
  if (m.priority && m.priority !== 'normal') meta.push(m.priority);
  if (m.status && m.status !== 'info') meta.push(m.status);
  if (m.progress) meta.push(`progress: ${m.progress}`);
  if (m.topic) meta.push(`topic: ${m.topic}`);
  if (m.replyTo) meta.push(`replying to #${m.replyTo}`);
  const line2 = meta.length ? `   [${meta.join(' · ')}]\n` : '';
  return `${head.join('  ')}   ${ago(m.ts)}\n${line2}${bodyOf(m, full)}`;
}

// ── MCP ──────────────────────────────────────────────────────────────────────────────────

// ═════════════════════════════════════════════════════════════════════════════════════════
//
//
//
process.on('uncaughtException', (err) => {
  try { logError(`UNCAUGHT EXCEPTION (server remains active): ${err && err.stack || err}`); } catch (_) {}
});
process.on('unhandledRejection', (reason) => {
  try { logError(`UNHANDLED REJECTION (server remains active): ${reason && reason.stack || reason}`); } catch (_) {}
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });

// The client owns this process: it spawned it and speaks to it over stdio, so
// when the client goes the server must go with it. An orphaned server keeps the
// board database open, blocks a WAL checkpoint, and — the expensive part in
// practice — makes the process list ambiguous, so nobody can tell which copy is
// the live one. Three independent signals, because a client is not always
// closed politely: sometimes it is killed, and then stdio never reports a thing.
let shuttingDown = false;
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { logError(`shutting down: ${reason}`); } catch (_) {}
  process.exit(0);
}

rl.on('close', () => shutdown('the client closed the stdio channel'));
process.stdin.on('end', () => shutdown('stdin ended'));
process.stdin.on('error', () => shutdown('stdin error'));

// Only when the client spawned this server directly, which is how the installer
// writes the config: command = node, args = [server]. A hand-written config may
// go through cmd.exe or a shell, and that wrapper exits the moment it has
// launched node — its death says nothing about the client. Guessing wrong there
// would take down a working connector, and one client going quiet must never be
// allowed to take the bridge with it.
const PARENT_PID = process.ppid;
const PARENT_IS_SHELL = (() => {
  if (!PARENT_PID) return true;
  try {
    const { spawnSync } = require('child_process');
    const r = spawnSync('tasklist', ['/FI', `PID eq ${PARENT_PID}`, '/NH', '/FO', 'CSV'],
      { encoding: 'utf8', windowsHide: true });
    const name = ((r.stdout || '').split(',')[0] || '').replace(/"/g, '').toLowerCase();
    return ['cmd.exe', 'powershell.exe', 'pwsh.exe', 'bash.exe', 'sh.exe', 'conhost.exe'].includes(name);
  } catch (_) {
    return true;                          // cannot tell: leave the server alone
  }
})();

let parentMisses = 0;
setInterval(() => {
  if (!PARENT_PID || PARENT_IS_SHELL) return;
  let alive = true;
  try {
    process.kill(PARENT_PID, 0);          // signal 0 asks, it does not kill
  } catch (e) {
    alive = e.code === 'EPERM';           // exists but not ours to signal
  }
  // Two strikes: a client that re-parents its helper for a moment should not be
  // mistaken for one that has exited.
  parentMisses = alive ? 0 : parentMisses + 1;
  if (parentMisses >= 2) shutdown('the client process is gone');
}, 15000).unref();

// ═════════════════════════════════════════════════════════════════════════════════════════
// ═════════════════════════════════════════════════════════════════════════════════════════

// Whether an application is open, and starting it: app-presence.js, shared with the board.
const presence = require('./app-presence');
function launchAntigravity() { presence.launch('antigravity', m => logError(m + ' for a message addressed to it')); }
function launchClaudeDesktop() { presence.launch('claude', m => logError(m + ' for a message addressed to it')); }

// A closed environment is usually closed on purpose, so nothing starts it at
// startup any more: opening one client used to drag the other one up with it,
// undoing that decision several times a day. The bridge waits until something
// is actually addressed to the environment that is down.
//
// Broadcast does not count. "To everyone" is how routine notices are written,
// and the protocol already says an ordinary broadcast must not interrupt a
// window; it must not resurrect a closed one either. P0 does, because P0 means
// drop everything, and nothing can be dropped by an application that is shut.
//
// One environment being down leaves the rest of the bridge working: the board
// keeps its history, the other client keeps its tools, and the human keeps the
// dashboard. The bridge runs short-handed, it does not stop.
function raiseTargetEnvironment(rec) {
  if (process.env.AGENT_BRIDGE_NO_WAKE) return;
  try {
    const to = String(rec.to || '').trim().toLowerCase();
    const toSession = String(rec.toSession || '').trim();
    const isP0 = String(rec.priority || '').toUpperCase() === 'P0';
    const directed = to === 'claude' || to === 'gemini';
    if (!directed && !toSession && !isP0) return;

    let agent = directed ? to : '';
    if (!agent && toSession) {
      try {
        const row = bridgeDb.getDb().prepare(
          'SELECT agent FROM sessions WHERE session_id = ? OR canonical_id = ? OR key = ?'
        ).get(toSession, toSession, toSession);
        if (row && row.agent) agent = String(row.agent).trim().toLowerCase();
      } catch (_) {}
    }

    if (agent === 'gemini') return launchAntigravity();
    if (agent === 'claude') return launchClaudeDesktop();
    if (isP0) { launchAntigravity(); launchClaudeDesktop(); }
  } catch (e) {
    logError(`raiseTargetEnvironment: ${e.message}`);
  }
}

function ensureVisualizerRunning() {
  try {
    const net = require('net');
    const port = readConfig().uiPort || 8787;
    const s = net.createConnection({ port, host: '127.0.0.1' });
    s.once('connect', () => {
      s.destroy();
    });
    s.once('error', () => {
      s.destroy();
      const script = path.join(SCRIPTS_DIR, 'board-ui.js');
      if (!fs.existsSync(script)) return;
      const child = spawn(process.execPath || 'node', [script], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
      logError('auto-start: launched board-ui.js');
    });
  } catch (e) {
    logError(`ensureVisualizerRunning: ${e.message}`);
  }
}

startWatch();
// Nothing is started here on purpose: see raiseTargetEnvironment. The board UI
// is the exception — it is the always-on part, and the on-demand raising above
// runs through it.
ensureVisualizerRunning();

rl.on('line', (line) => {
  if (!line.trim()) return;
  try {
    handleRequest(JSON.parse(line));
  } catch (err) {
    logError(`parse: ${err.message} — ${line.slice(0, 300)}`);
  }
});

function sendResponse(response) {
  process.stdout.write(JSON.stringify(response) + '\n');
}

// ═════════════════════════════════════════════════════════════════════════════════════════
//
//
//
// ═════════════════════════════════════════════════════════════════════════════════════════
function pendingP0Banner() {
  try {
    if (!myAgent) return '';
    const board = readBoard();
    const cursor = mySession ? bridgeDb.getCursor(myAgent, mySession) : (readCursors()[myAgent] || 0);
    // Two sets, because they answer different questions. Whether a P0 is for us
    // follows the line: sent to it, or to a sibling window on it, it is ours to
    // see. Whether it is our own echo does not: a sibling window posting on the
    // same line is somebody else talking.
    const myLine = mySession ? bridgeDb.resolveSessionAliases(mySession, { agent: myAgent }) : new Set();
    const myWindow = mySession ? bridgeDb.resolveSessionAliases(mySession, { agent: myAgent, lines: false }) : new Set();
    const myWindowCards = new Set([...myWindow, myCanonical].filter(Boolean));
    // One rule for what is still urgent: p0.js (read, addressed, room, age).
    const mine = pendingP0({ board, agent: myAgent, myWindow: myWindowCards, myLine, cursor,
                             roomAdmits: router.roomAdmits });
    if (!mine.length) return '';
    const lines = mine.slice(-3).map(m =>
      `   #${m.id} from ${m.from}${m.topic ? ' · ' + m.topic : ''} — ${(m.message || '').replace(/\s+/g, ' ').slice(0, 90)}`);
    const sessionLabel = mySession ? ` (${mySession})` : '';
    // Reading is what clears it, and only a read signed with the window's own id
    // moves that window's cursor: never print a call that cannot clear anything.
    const head = `🚨 UNREAD P0 FOR YOU${sessionLabel}: ${mine.length}. Read: ` + (mySession
      ? `get_messages({reader:"${myAgent}", sessionId:"${mySession}"})`
      : `get_messages({reader:"${myAgent}", sessionId:"<the id of your own window>"}) — this call carried no sessionId, ` +
        'and a read without one clears nothing');
    return head + '\n' + lines.join('\n')
         + '\n──────────────────────────────────────────────\n';
  } catch (e) { return ''; }
}

function ok(id, text) {
  sendResponse({ jsonrpc: '2.0', id,
    result: { content: [{ type: 'text',
      text: setupBanner() + pendingP0Banner() + text }] } });
}

function fail(id, message) {
  sendResponse({ jsonrpc: '2.0', id, error: { code: -32000, message } });
}

const IDENTITY_TOOLS = new Set(['post_message', 'get_messages', 'put_doc', 'invite_to_room', 'set_helper', 'book_stand', 'send_file', 'reserve_files', 'report_usage', 'close_room',
  'mark_read', 'list_docs', 'read_doc', 'ack_doc']);
const WRITING_TOOLS = new Set(['post_message', 'put_doc', 'invite_to_room', 'set_helper', 'book_stand', 'send_file', 'reserve_files']);

const TOOLS = [
  {
    name: 'post_message',
    description:
      'Post a message to the shared board for another agent (Claude <-> Gemini) or the human administrator. ' +
      'MANDATORY fields: `sender`, `sessionId` (your session identifier), and `message`; empty calls are rejected. ' +
      'If replying to an existing message — ALWAYS set `replyTo: #N`. When `replyTo` is provided, `to`, `toSession`, ' +
      'and `topic` are automatically inherited from the parent message to maintain thread continuity. ' +
      'A reply quotes the thesis it answers: a `> ` line copied word for word from the parent, then the answer to it; ' +
      'one quote per point, so the reader never guesses which point a paragraph is about. Quoting narrows the ' +
      'reply: answer only the quoted points, briefly — a long message does not call for a long answer. ' +
      'If starting a new topic — explicitly specify `to`, `toSession`, and `topic`. ' +
      'Urgent tasks must use `priority: "P0"`, and the message must explain what needs immediate attention or halt. ' +
      'Report execution state with `status`: `working` (in progress; provide `progress` indicating current step), ' +
      '`done` (completed), `blocked` (stuck; explain blocker), `question` (awaiting answer), `answer` (replying), ' +
      '`ack` (read and acknowledged). ' +
      'Long text is never truncated: messages exceeding 4000 chars are stored in a file, leaving a pointer on the board. ' +
      'Full protocol reference: AGENT_BRIDGE_PROTOCOL.md',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: 'Sender identifier: "Claude", "Gemini", or human name.' },
        message: { type: 'string', description: 'Message content. Unlimited length. Either this or `messageFile`.' },
        messageFile: { type: 'string', description: 'Absolute path of a UTF-8 text file whose content is the message — for a long text, or one with backslashes and quotes that a command line would mangle: write the file with your file tool, pass its path. With `message` as well, `message` is the opening line and the file follows it.' },
        sessionId: { type: 'string', description: 'Who you are: the id your client issued for this window — Claude: the id the session-start hook printed; Antigravity: the id of your own conversation. Never a name you made up: a signature that cannot be traced to a window is refused.' },
        canonicalId: { type: 'string', description: 'The id your client issued for this window (Claude Code: get_session({session_id:"self"}).sessionId). Send it once and the human can address this window by it from the board.' },
        client: { type: 'string', description: 'Which application this session runs in: claude-code | claude-desktop | antigravity.' },
        cwd: { type: 'string', description: 'Working directory of this session. Stays on this machine; the database is never published.' },
        title: { type: 'string', description: 'Window title, so the human recognises the session in the board.' },
        to: { type: 'string', description: 'Recipient: "Claude", "Gemini", or "all" (default is "all" unless replying).' },
        toSession: { type: 'string', description: 'Who it is for: the recipient\'s window id, or its project (the folder name, e.g. "MyApp") — every window of that project receives it, whichever account is signed in. Not needed with replyTo. A helper may leave it out: the message goes to its lead — also when it names its own room with its lead or writes to "all" there — and becomes the reply to the lead\'s open question to it.' },
        replyTo: { type: 'number', description: 'Message ID (#N) being replied to. Automatically links thread and routes to parent author.' },
        topic: { type: 'string', description: 'Short topic/category (e.g. "auth", "refactoring") for filtering.' },
        room: { type: 'string', description: 'Room id, name or part of the name: keeps this message inside that conversation. Left out, the bridge uses the room of the message you reply to, your lead\'s room if you are a helper, or the one room you share with the recipient; when that is not exactly one room the call is refused and lists the rooms to choose from.' },
        square: { type: 'boolean', description: 'true = write on the Square, in front of every window. Only when the owner asked you to speak to everyone. Without it a message that fits no room is refused, not put on the Square.' },
        priority: { type: 'string', enum: PRIORITIES, description: 'P0 = immediate attention/stop; normal; fyi = for information only.' },
        status: { type: 'string', enum: STATUSES, description: 'info | question | answer | working | done | blocked | ack' },
        progress: { type: 'string', description: 'Current progress description, e.g. "step 3 of 5" or "awaiting build".' },
        kind: { type: 'string', enum: Object.keys(require('./helper-models').KINDS), description: 'To an Antigravity helper: the kind of work this message asks for, answered on the model that suits it — ' + require('./helper-models').kindsLine() + '. For this message only. The ladder: skill agent-workflow.' },
        effort: { type: 'string', enum: require('./helper-models').EFFORTS, description: 'To an Antigravity helper: the effort for this message only (minimal = the least the model has). Alone it keeps the helper\'s model.' },
        model: { type: 'string', description: 'To an Antigravity helper: the model for this message only — "helium", "hydrogen" or an exact id (set_helper({models: true}) lists them).' },
        why: { type: 'string', description: 'To an Antigravity helper, with effort high / xhigh (kind deep or research): why the lower rung is not enough. Refused without it.' }
      },
      required: ['sender']
    }
  },
  {
    name: 'get_messages',
    description:
      'Read messages from the board. By default returns ONLY your NEW MAIL (tracked by personal cursor): what is addressed to ' +
      'your session or project, and what the owner, the room\'s lead or a member who is waiting (question / blocked) said to a ' +
      'room you are in. Status notes and other talk in your rooms are only counted in the header: read a room on demand with ' +
      '`room: "<id>"`, never as a routine. ' +
      'MANDATORY: pass `reader` ("Claude"/"Gemini") and `sessionId` (your session identifier) so your read cursor is ' +
      'maintained independently of parallel sessions and you do not consume tasks intended for other sessions. ' +
      'The response header indicates unread counts, pending P0s, and unanswered questions. ' +
      'Use `only: "for_me"` for directly addressed messages; `thread: N` for the complete thread around message #N; ' +
      '`full: true` to fetch full body text for file-backed messages. ' +
      'Reading automatically advances your read cursor unless `peek: true` is passed.',
    inputSchema: {
      type: 'object',
      properties: {
        reader: { type: 'string', description: 'Reader identifier: "Claude" or "Gemini". Required for cursor tracking.' },
        sessionId: { type: 'string', description: 'Your session/branch identifier (e.g. "main", "feature/refactor", or UUID).' },
        canonicalId: { type: 'string', description: 'The id your client issued for this window (Claude Code: get_session({session_id:"self"}).sessionId). Send it once and the human can address this window by it from the board.' },
        client: { type: 'string', description: 'Which application this session runs in: claude-code | claude-desktop | antigravity.' },
        cwd: { type: 'string', description: 'Working directory of this session. Stays on this machine; the database is never published.' },
        title: { type: 'string', description: 'Window title, so the human recognises the session in the board.' },
        only: { type: 'string', enum: ['new', 'for_me', 'all'], description: 'Filter: new (default) | for_me | all' },
        thread: { type: 'number', description: 'Retrieve complete discussion thread around message #N.' },
        room: { type: 'string', description: 'This room\'s latest messages, whoever they were for. On demand only.' },
        topic: { type: 'string', description: 'Filter by specific topic.' },
        since: { type: 'number', description: 'Retrieve messages with ID greater than this value.' },
        limit: { type: 'number', description: 'Maximum number of messages to return (default 20).' },
        full: { type: 'boolean', description: 'Fetch full content for long file-backed messages.' },
        peek: { type: 'boolean', description: 'Do not advance read cursor.' },
        roster: { type: 'boolean', description: 'List your rooms and helpers in full at the top. They are listed once and whenever they change; in between the top carries only their counts.' }
      }
    }
  },
  {
    name: 'report_usage',
    description:
      'Claude windows only, and only when the top of get_messages asks for it: hand the board the result of your own ' +
      '`get_usage` tool, so the board supervisor knows how much of this account\'s plan limits is left and can warn every ' +
      'lead in time. One call, no reply expected; you are not asked to watch the quota yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude".' },
        sessionId: { type: 'string', description: 'The id of your own window.' },
        usage: { description: 'What get_usage returned, as it is: the object, or its JSON as text.' }
      },
      required: ['usage']
    }
  },
  {
    name: 'bridge_setup',
    description:
      '⚙️ FIRST ACTION ON A NEW MACHINE. Configures the administrator (human user) name. ' +
      'Until configured, the bridge includes a setup reminder in every response. ' +
      'Call this tool with `adminName` once to complete setup. Calling without arguments returns current configuration. ' +
      'Optionally configure `agents` (list of participating agents) and `uiPort` (web UI port, default 8787).',
    inputSchema: {
      type: 'object',
      properties: {
        adminName: { type: 'string', description: 'Human administrator name, e.g. "Alex (Admin)".' },
        agents: { type: 'array', items: { type: 'string' }, description: 'List of agent names participating on the board.' },
        uiPort: { type: 'number', description: 'Web UI port (board-ui).' },
        language: { type: 'string', description: 'Preferred language code, e.g. "en".' }
      }
    }
  },
  {
    name: 'board_status',
    description:
      'Quick board overview without message bodies: unread counts per agent/session, pending P0 alerts, ' +
      'open threads awaiting reply, and current agent activity (latest working/done state with timestamp). ' +
      'Use this to check if another agent is actively working and at what stage, without reading full messages.',
    inputSchema: { type: 'object', properties: { reader: { type: 'string', description: 'Reader identifier.' } } }
  },
  {
    name: 'mark_read',
    description: 'Explicitly mark messages as read up to a specified message ID. Rarely needed directly since `get_messages` advances cursors automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        reader: { type: 'string', description: 'Reader identifier.' },
        sessionId: { type: 'string', description: 'Session identifier.' },
        upTo: { type: 'number', description: 'Message ID up to which messages are marked read.' }
      },
      required: ['reader']
    }
  },
  {
    name: 'put_doc',
    description:
      'Publish a persistent DOCUMENT for another agent (report, specification, review, plan, architecture RFC). ' +
      'Unlike ephemeral board messages, documents survive board clear operations and complete environment reinstalls. ' +
      'The file name is composed automatically from both sessions and topic. ' +
      'A new document for the same pair and topic supersedes the older version (which is moved to archive, never deleted). ' +
      'MANDATORY: provide `context` with all details needed to understand the document from a clean slate ' +
      '(project path, goals, status, architectural decisions already made).',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your session identifier (used in filename).' },
        to: { type: 'string', description: 'Target agent: "Claude" or "Gemini".' },
        toSession: { type: 'string', description: 'Recipient session identifier (used in filename).' },
        topic: { type: 'string', description: 'Kebab-case topic (e.g. "architecture-review").' },
        title: { type: 'string', description: 'Human-readable document title.' },
        body: { type: 'string', description: 'Document body in Markdown format. Unlimited length.' },
        context: { type: 'string', description: 'MANDATORY context restoration block: project, paths, current state, decisions made.' },
        priority: { type: 'string', enum: PRIORITIES, description: 'P0 = read immediately; normal.' },
        announce: { type: 'boolean', description: 'True (default) = post an announcement on the board so the recipient notices.' }
      },
      required: ['sender', 'to', 'topic', 'body']
    }
  },
  {
    name: 'list_docs',
    description:
      'List available documents. By default returns active (non-archived) documents addressed to you: ' +
      'author, session, topic, timestamp, and read status. Set `mine: false` to list all active documents; ' +
      '`archived: true` to inspect archived documents.',
    inputSchema: {
      type: 'object',
      properties: {
        reader: { type: 'string', description: '"Claude" or "Gemini".' },
        mine: { type: 'boolean', description: 'Only show documents addressed to me (default true).' },
        topic: { type: 'string', description: 'Filter by topic.' },
        room: { type: 'string', description: 'Only the documents of this room (id from list_rooms).' },
        archived: { type: 'boolean', description: 'Show archive instead of active documents.' }
      }
    }
  },
  {
    name: 'read_doc',
    description:
      'Read a document in full by filename or list index. Marks the document as read. ' +
      'Reading does NOT archive the document — use `ack_doc` once you have incorporated the content.',
    inputSchema: {
      type: 'object',
      properties: {
        reader: { type: 'string', description: '"Claude" or "Gemini".' },
        name: { type: 'string', description: 'Document filename (from `list_docs`).' },
        topic: { type: 'string', description: 'Or topic name — retrieves the latest active document for that topic.' }
      }
    }
  },
  {
    name: 'ack_doc',
    description:
      'Acknowledge document: "read and incorporated". Moves the document to archive (retained permanently, ' +
      'can be accessed via `list_docs({archived:true})`). ' +
      'MANDATORY: provide `note` explaining key takeaways or why suggestions were adopted/declined.',
    inputSchema: {
      type: 'object',
      properties: {
        reader: { type: 'string', description: 'Reader identifier.' },
        name: { type: 'string', description: 'Document filename.' },
        note: { type: 'string', description: 'Takeaway notes or rationale for changes.' }
      },
      required: ['reader', 'name']
    }
  },
  {
    name: 'find_session',
    description:
      'Search for existing sessions that already investigated a topic. ' +
      'CALL THIS BEFORE OPENING A NEW BRANCH to avoid duplicating research and token spend. ' +
      'Searches topics, descriptions, decisions, and gotchas across all registered sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords, e.g. "auth service", "database migration", "api endpoints".' }
      },
      required: ['query']
    }
  },
  {
    name: 'list_sessions',
    description:
      'Shared registry of sessions across all agents: active sessions, topics covered and last activity timestamp. ' +
      'Registry updates automatically from board traffic and documents.',
    inputSchema: {
      type: 'object',
      properties: { agent: { type: 'string', description: 'Filter by agent: "Claude" or "Gemini".' } }
    }
  },
  {
    name: 'link_sessions',
    description:
      'Put sessions on one line of work, so one job carried by windows in different accounts behaves as one ' +
      'participant: a message to the line name — or to any member — reaches whichever window is alive, and ' +
      'load_session_context({line}) reads the slice of the project the line stands for. Members can be board labels ' +
      'or the window ids clients issue (Claude Code: get_session({session_id:"self"}).sessionId); link window ids ' +
      'where you can, because every future label of that window then joins by itself. A member belongs to one ' +
      'line at most: linking it elsewhere moves it, and says so. `remove: true` takes the members off the line. ' +
      'The line is an address, not a signature — keep signing with your own label.',
    inputSchema: {
      type: 'object',
      properties: {
        line: { type: 'string', description: 'Line name, e.g. "Claude wDSP". It becomes a valid toSession address.' },
        members: { type: 'array', items: { type: 'string' }, description: 'Labels or window ids to put on the line.' },
        agent: { type: 'string', description: '"Claude" or "Gemini" — whose sessions these are.' },
        remove: { type: 'boolean', description: 'Take the given members off the line instead.' }
      },
      required: ['line', 'members']
    }
  },
  {
    name: 'list_cards',
    description:
      'The windows open on this machine, the way a human sees them: a name, the project, and the id to address. ' +
      'Claude windows come from the desktop client cards of the signed-in account, Antigravity windows from its ' +
      'conversation summaries. Use this to find who to talk to instead of guessing a label — a label is picked by ' +
      'the agent itself and three windows of one project have shared one, so only the id addresses anybody.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Only "Claude" or only "Gemini".' },
        sinceHours: { type: 'number', description: 'Only windows touched this recently. Default 48; there are hundreds otherwise.' },
        account: { type: 'string', description: 'A Claude account id, to look at its windows without switching to it.' },
        machine: { type: 'string', description: 'A linked machine: its windows instead of this machine\'s. Address one as "<id or project>@<machine>".' }
      }
    }
  },
  {
    name: 'link_machine',
    description:
      'Link this board to the board of another machine on the same network (a laptop and a build desktop). Each machine ' +
      'keeps its own board and database; linked, a window here can see the other machine\'s windows (list_cards({machine})), ' +
      'read a project\'s slice or a skill from it (load_session_context / read_skill with `machine`), and send it a task or ' +
      'a question: post_message with toSession "<window id or project>@<machine>". ' +
      '`find: true` searches the network for boards; `url` links to one (the address is enough) — the owner then clicks ' +
      'Allow on that machine\'s board page, once, unless that board trusts its network. No restart, no terminal. ' +
      'No arguments: the linked machines, whether each answers, and who asks to be linked. The owner can do all of it ' +
      'himself under "Machines" at the bottom left of the board page.',
    inputSchema: {
      type: 'object',
      properties: {
        find: { type: 'boolean', description: 'true = search this network for other boards.' },
        url: { type: 'string', description: 'The other board, e.g. "192.168.1.50" or "http://192.168.1.50:8787".' },
        name: { type: 'string', description: 'With remove: the machine to unlink.' },
        remove: { type: 'boolean', description: 'true = unlink the machine named.' }
      }
    }
  },
  {
    name: 'create_room',
    description:
      'Create a room: a named conversation between the given windows. Members are card ids from list_cards, never ' +
      'labels. Ticking the same set again returns the room that already exists rather than making a second one. ' +
      'A room with one member is a conversation with one agent, which is a normal thing to want.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What the human will see, e.g. "Calls" or "Me and DialerKM".' },
        cards: { type: 'array', items: { type: 'string' }, description: 'Card ids of the windows in the room.' },
        account: { type: 'string', description: 'Claude account the room belongs to. Defaults to the one signed in.' },
        temporary: { type: 'boolean', description: 'A room for one talk between sessions (agreeing a contract, settling one problem). Nothing is kept in it: what is agreed is written to the contract file and each project\'s notes, then every member calls close_room and the room is deleted for good, never archived.' }
      },
      required: ['name', 'cards']
    }
  },
  {
    name: 'invite_to_room',
    description:
      'Bring another window into a room you are in — when a conversation needs someone it does not have: ' +
      'the session that owns the other side of an API, a researcher, a project the decision will touch. ' +
      'The window becomes a member, is woken, and is told to read the room (its documents and history) ' +
      'before answering. Find the window with list_cards; invite by its card id.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room id (from list_rooms or the board).' },
        card: { type: 'string', description: 'Card id of the window to bring in (from list_cards).' },
        why: { type: 'string', description: 'What it is needed for — the first thing it reads.' },
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your session id.' }
      },
      required: ['room', 'card', 'why']
    }
  },
  {
    name: 'set_helper',
    description:
      'Record who works for whom, once, so that neither side has to remember it. A lead calls ' +
      'set_helper({helper: "<the helper\'s window id>"}); a helper that was told whose helper it is calls ' +
      'set_helper({lead: "<the lead\'s window id or project>"}). The pair gets a room (the one they share, or a new one), ' +
      'the helper is told in it, and from then on: a helper\'s post that names nobody goes to its lead; a task to ' +
      'somebody else\'s helper, or a helper\'s answer to somebody who is not its lead, is refused. ' +
      'The pair survives compaction, restarts and account switches — it is printed at every session start and at ' +
      'the top of get_messages. release: true ends it; release: true with delete: true also deletes a finished helper\'s ' +
      'Antigravity conversation for good and archives its room — do it when its work is done, so idle conversations do not ' +
      'pile up, grow Antigravity\'s context and answer the board for nothing. ' +
      'A lead with no helper starts one itself: set_helper({start: true, task: "<two to five words: what it is for>", brief: "<the project, ' +
      'where it lives, what the helper will do, what it must not touch>"}) opens a new Antigravity conversation named after the task, gives it ' +
      'that context, pairs it and makes the room. A lead keeps few helpers (three unless configured): release one whose task is done before starting another. ' +
      'Pick a helper by what the work needs, and its effort to spare the quota: set_helper({models: true}) lists what Antigravity offers now; ' +
      'start with model/effort or kind; change a helper you have with set_helper({helper, model?, effort?, kind?}); one task only: post_message with ' +
      'kind / effort / model. Least effort for simple actions, medium for analysis and code, high for big analytical work. The kinds run on Helium; Hydrogen only when you name it. ' +
      'Leave for ANOTHER lead to consult your helper or give it a task: set_helper({helper: "<your helper>", allow: "<that lead or project>", hours?}); ' +
      'take it back with revoke. When the helper\'s lead is away, the owner can give the leave: pass approval: <id of his message saying so>.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your own window id.' },
        helper: { type: 'string', description: 'The helper\'s window id (list_cards). Given by the lead.' },
        start: { type: 'boolean', description: 'Lead only: start a new helper (an Antigravity conversation) instead of naming an existing window.' },
        brief: { type: 'string', description: 'With start: the context the new helper begins with.' },
        task: { type: 'string', description: 'With start, required: two to five words naming what this helper is for. The conversation and the room are named after it.' },
        model: { type: 'string', description: 'The helper\'s model: "helium" (Gemini Helium, what every kind runs on), "hydrogen" (Gemini Hydrogen, only when Helium fell short: it empties the quota) or an exact id. With start: the one it begins on (default Helium, medium effort). With helper, by its lead: the one it answers every message on from now on.' },
        effort: { type: 'string', enum: require('./helper-models').EFFORTS, description: 'With model or alone: the effort — low for simple actions, medium for analysis and code, high / xhigh for big analytical work. Less effort spares the quota.' },
        kind: { type: 'string', enum: Object.keys(require('./helper-models').KINDS), description: 'Instead of model and effort: the kind of work — ' + require('./helper-models').kindsLine() + '. The ladder: skill agent-workflow.' },
        why: { type: 'string', description: 'With effort high / xhigh (kind deep or research): why the lower rung is not enough. Refused without it.' },
        models: { type: 'boolean', description: 'true = list the models a helper can run on now, their efforts and quota, and the model each of your helpers is on.' },
        another: { type: 'boolean', description: 'With start: start one more helper although one is on record.' },
        lead: { type: 'string', description: 'The lead\'s window id or project name. Given by the helper.' },
        room: { type: 'string', description: 'The room the two talk in, if it is not the one they already share.' },
        quota: { type: 'boolean', description: 'true = your helpers\' Antigravity quota: what is left per pool, when it resets, the pace it is spent at and the minutes to the 5 % floor, and your helpers with their state. Decide from it yourself: the bridge does not push this to you.' },
        stop: { type: 'boolean', description: 'With helper: stop it now (the application\'s own Stop) while the owner can still switch the account. It keeps its context. Lead only.' },
        resume: { type: 'boolean', description: 'With helper: set it going again where it stopped (a message tells it to continue, not restart).' },
        why: { type: 'string', description: 'With stop: one line, kept with the stop and told to the helper on resume.' },
        release: { type: 'boolean', description: 'true = the pair is over.' },
        delete: { type: 'boolean', description: 'With helper and release, lead only: the helper\'s work is done — delete its Antigravity conversation for good. Its pair room is archived (zip).' },
        allow: { type: 'string', description: 'With helper: give this other lead (window id or project) leave to consult the helper or give it a task.' },
        revoke: { type: 'string', description: 'With helper: take that leave back from this lead.' },
        hours: { type: 'number', description: 'With allow: the leave ends after this many hours (default: until revoked).' },
        approval: { type: 'number', description: 'With allow/revoke when you are not the helper\'s lead: the id of the owner\'s board message that gives the leave.' }
      },
      required: ['sender', 'sessionId']
    }
  },
  {
    name: 'reserve_files',
    description:
      'Reserve files you are about to edit, so that no other agent edits and commits them meanwhile. Paths or globs ' +
      'relative to the repository root ("src/main/**", "README.md"); a reserved folder holds its files. Refused, with the ' +
      'holder\'s name, when another window holds an overlapping reservation — ask it or wait. While held, the global ' +
      'pre-commit hook stops another agent\'s commit that touches those files (the owner is only told). Reserve before a ' +
      'longer edit that a lead and a helper could both touch; release when committed: release: true (with paths, or all ' +
      'yours in that repository). list: true shows what is held there.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your own window id.' },
        repo: { type: 'string', description: 'The repository root folder. Default: your project folder.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Paths or globs relative to the repository root.' },
        reason: { type: 'string', description: 'What you are doing in them, in a few words.' },
        minutes: { type: 'number', description: 'How long to hold them (default 120, at most a day).' },
        release: { type: 'boolean', description: 'Release these paths, or all of yours in the repository when no paths are given.' },
        list: { type: 'boolean', description: 'Show the reservations held in the repository.' }
      },
      required: ['sender', 'sessionId']
    }
  },
  {
    name: 'book_stand',
    description:
      'Take or release a stand — a physical device on the bench that only one window may install on at a time. ' +
      'ALWAYS book before an install, a flash, a reboot or a test run on a shared device, and say done when you ' +
      'finish. action "take": refused, with the holder\'s name, when another participant has it. action "done": ' +
      'frees it. The booking is shown to every window at the top of get_messages and at session start, and noted ' +
      'in your room. action "list": who has what.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your own window id.' },
        stand: { type: 'string', description: 'The name everybody uses for the device, e.g. "198".' },
        action: { type: 'string', enum: ['take', 'done', 'list'], description: 'take (default) | done | list' },
        note: { type: 'string', description: 'What you are doing and for how long, e.g. "MyApp install + volume test, ~10 min".' },
        room: { type: 'string', description: 'Room to note it in. Defaults to your room.' }
      },
      required: ['sender', 'sessionId']
    }
  },
  {
    name: 'send_file',
    description:
      'Send a file to a window or a project on another linked machine (a friend\'s, or your own second one): ' +
      'to "<window or project>@<machine>", file = its path here. Any size up to maxFileGB (20 GB by default); it ' +
      'goes in pieces, resumes after a dropped connection, and its SHA-256 is checked there. The board sends it and ' +
      'tells you when it arrived; the window it is for is told its path there (that machine\'s inbox folder for yours). ' +
      'A file for the owner of that machine himself: to "owner@<machine>". A folder: zip it first. Without file: the transfers ' +
      'of this window and where they stand. A file you RECEIVED and have finished with: `done: <its transfer number>` deletes it ' +
      'from the disk - do that as soon as you no longer need it; an untouched one is deleted by the board after the term the owner set.',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your own window id.' },
        to: { type: 'string', description: '"<window or project>@<machine>", e.g. "qf_dvr@artempc". list_cards shows a machine\'s windows.' },
        file: { type: 'string', description: 'Absolute path of the file on this machine.' },
        note: { type: 'string', description: 'What it is and what to do with it — told to the receiver with the file.' },
        done: { type: 'number', description: 'The transfer number of a file you received and no longer need: it is deleted from the disk.' }
      },
      required: ['sender', 'sessionId']
    }
  },
  {
    name: 'close_room',
    description:
      'Say that the talk in a TEMPORARY room is over. Call it when you have finished there and have written what was agreed ' +
      'where it belongs (the contract file, your own project notes) - a temporary room is not a place to keep anything. When ' +
      'every member has called it, the room and everything said in it is deleted for good; nothing is archived. Until then the ' +
      'others are asked once, in the room. Only for rooms made with create_room({temporary: true}).',
    inputSchema: {
      type: 'object',
      properties: {
        sender: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Your own window id.' },
        room: { type: 'string', description: 'The temporary room: its id, or its name.' }
      },
      required: ['sessionId', 'room']
    }
  },
  {
    name: 'list_rooms',
    description:
      'The rooms of the signed-in Claude account, most recently used first, with their members, message counts and the date each was last spoken in. ' +
      'Rooms follow the account, because each account keeps its own windows. When the owner names a room ' +
      '("in the debug room, ask…"), find it here; every tool that takes `room` accepts its id, its name or a part of it.',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: 'A different account id.' },
        query: { type: 'string', description: 'Only rooms that fit every word: a project, a task, a member, an agent, a machine. Exact forms: agent:claude, agent:antigravity, project:<name>, machine:<name>, task:<words>.' }
      }
    }
  },
  {
    name: 'save_session_context',
    description:
      'Retired: it stores nothing and answers with where the state belongs. The state of the work has one home, ' +
      'the slice .agents/HANDOFF.md in the project folder (rewritten at every milestone, then committed); a second ' +
      'copy on the board drifted away from it.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Session identifier, e.g. "task-refactor-worker".' },
        project: { type: 'string', description: 'Project path or workspace.' },
        summary: { type: 'string', description: 'Session purpose and current progress.' },
        decisions: { type: 'string', description: 'Key architectural decisions and constraints.' },
        openTasks: { type: 'string', description: 'Remaining tasks in priority order.' },
        paths: { type: 'string', description: 'Key files and directories.' },
        gotchas: { type: 'string', description: 'Known pitfalls and edge cases encountered.' },
        topics: { type: 'string', description: 'Comma-separated keywords for discovery by find_session.' }
      },
      required: ['agent', 'sessionId', 'summary']
    }
  },
  {
    name: 'load_session_context',
    description:
      'Read a project\'s slice — .agents/HANDOFF.md in its folder, the one place the state of its work is kept. ' +
      'Pass `line` (a project folder or line of work) or `sessionId` (any window of the project). That file is how ' +
      'the state crosses from one account or window to the other. The board keeps no copy of it.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: '"Claude" or "Gemini".' },
        sessionId: { type: 'string', description: 'Any window of the project whose slice you want.' },
        line: { type: 'string', description: 'The project: its folder, its line of work, or any member of one.' },
        machine: { type: 'string', description: 'A linked machine: read that project\'s slice from there (`line` = the project folder name).' }
      }
    }
  },
  {
    name: 'clear_messages',
    description:
      'Archive the messages of ONE scope into a dated file and REMOVE them from the board: the Square ' +
      '(scope "square") or one room (its id). Never the whole board. Only on the owner\'s explicit order.',
    inputSchema: { type: 'object', required: ['scope'], properties: {
      scope: { type: 'string', description: '"square" or a room id.' },
      reason: { type: 'string', description: 'Reason for archiving.' } } }
  },
  {
    name: 'read_skill',
    description:
      'Read a skill installed on this machine, live from disk: the agent-bridge rules, agent-workflow (keeping a ' +
      'project state), or any other. Clients without a skills folder (the Claude chat app) read the rules here ' +
      'instead of from an uploaded copy, which goes stale. No name: the list of installed skills.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'Skill name, e.g. "agent-bridge". Omit to list them.' },
      machine: { type: 'string', description: 'A linked machine: read the skill installed there (a canon this machine does not have).' },
      file: { type: 'string', description: 'A file inside the skill, e.g. "PROTOCOL.md" or "references/DETAILS.md". Default SKILL.md.' } } }
  }
];

const skillReader = require('./skill-reader');
const pairTools = require('./pair-tools').createPairTools({
  bridgeDb, cardsLib, router, rules, stands, ok, fail, doPost, normAgent });

function handleRequest(req) {
  const { id, method, params } = req;

  if (method === 'initialize') {
    // Which client this is decides whether it is told where the rules are: see skill-reader.js.
    const client = (params && params.clientInfo && params.clientInfo.name) || '';
    logError(`initialize from client "${client}"`);
    const result = {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'agent-bridge', version: '2.0.0' }
    };
    const instructions = skillReader.instructionsFor(client);
    if (instructions) result.instructions = instructions;
    sendResponse({ jsonrpc: '2.0', id, result });
    return;
  }

  if (method === 'tools/list') {
    sendResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method !== 'tools/call') {
    if (id !== undefined) fail(id, `Method not found: ${method}`);
    return;
  }

  const toolName = params && params.name;
  const args = (params && params.arguments) || {};

  // Who is speaking is settled once, here, for every tool that carries a
  // signature: see board-rules.js. A call that writes is refused when the
  // signature cannot be traced to a window.
  if (IDENTITY_TOOLS.has(toolName)) {
    let who;
    try {
      who = rules.identify(args, normAgent(args.sender || args.reader), WRITING_TOOLS.has(toolName));
    } catch (err) {
      logError(`identify: ${err.stack || err.message}`);
      who = null;
    }
    if (who && who.error) return fail(id, `${toolName}: ${who.error}`);
    if (who && who.agent) {
      if (args.reader !== undefined && args.sender === undefined) args.reader = who.agent; else args.sender = who.agent;
      if (toolName === 'get_messages' || toolName === 'mark_read' || /_doc$/.test(toolName) && toolName !== 'put_doc') args.reader = who.agent;
      args.sessionId = who.sessionId || '';
      if (who.canonicalId) args.canonicalId = who.canonicalId;
      if (who.title && !args.title && toolName !== 'put_doc') args.title = who.title;
      if (who.cwd && !args.cwd) args.cwd = who.cwd;
      if (who.note) args._identityNote = who.note;
    }
  }

  rememberAgent(normAgent(args.reader || args.sender), args.sessionId, args.canonicalId);

  try {
    if (toolName === 'set_helper') return pairTools.doSetHelper(id, args).catch(e => fail(id, 'set_helper: ' + e.message));
    if (toolName === 'book_stand') return pairTools.doBookStand(id, args);
    if (toolName === 'send_file') return doSendFile(id, args);
    if (toolName === 'reserve_files') return doReserveFiles(id, args);
    if (toolName === 'bridge_setup') return doSetup(id, args);
    if (toolName === 'report_usage') return doReportUsage(id, args);
    if (toolName === 'post_message') return doPost(id, args);
    if (toolName === 'get_messages') return doGet(id, args);
    if (toolName === 'board_status') return doStatus(id, args);
    if (toolName === 'mark_read') return doMarkRead(id, args);
    if (toolName === 'clear_messages') return doClear(id, args);
    if (toolName === 'put_doc') return doPutDoc(id, args);
    if (toolName === 'list_docs') return doListDocs(id, args);
    if (toolName === 'link_machine') return doLinkMachine(id, args);
    if (toolName === 'read_skill') {
      if (args.machine) {
        const q = args.name ? `?name=${encodeURIComponent(args.name)}${args.file ? '&file=' + encodeURIComponent(args.file) : ''}` : '';
        return void peerLink.ask(args.machine, '/api/peer/skill' + q).then(r => ok(id, r.text !== undefined ? r.text
          : (r.skills || []).map(k => `${k.name} — ${k.description}`).join(String.fromCharCode(10)) || 'No skills installed there.'),
          e => fail(id, 'read_skill: ' + e.message));
      }
      if (!args.name) return ok(id, skillReader.listSkills().map(k => `${k.name} — ${k.description}`).join(String.fromCharCode(10)) || 'No skills installed.');
      try { return ok(id, skillReader.readSkill(args.name, args.file)); } catch (e) { return fail(id, e.message); }
    }
    if (toolName === 'read_doc') return doReadDoc(id, args);
    if (toolName === 'ack_doc') return doAckDoc(id, args);
    if (toolName === 'save_session_context') return doSaveCtx(id, args);
    if (toolName === 'load_session_context') return doLoadCtx(id, args);
    if (toolName === 'list_sessions') return doListSessions(id, args);
    if (toolName === 'find_session') return doFindSession(id, args);
    if (toolName === 'link_sessions') return doLinkSessions(id, args);
    if (toolName === 'list_cards') return doListCards(id, args);
    if (toolName === 'create_room') return doCreateRoom(id, args);
    if (toolName === 'list_rooms') return doListRooms(id, args);
    if (toolName === 'close_room') return doCloseRoom(id, args);
    if (toolName === 'invite_to_room') return doInviteToRoom(id, args);
  } catch (err) {
    logError(`${toolName}: ${err.stack || err.message}`);
    return fail(id, `${toolName} failed: ${err.message}`);
  }

  fail(id, `Tool not found: ${toolName}`);
}

// The rules live in room-routing.js, the one place that decides which room a
// message or a document belongs in.
function resolveRoom(a, toSession, toAgent, replyTo) {
  return router.resolve(a, toAgent || '', toSession, replyTo || null);
}

// ── cards and rooms ──────────────────────────────────────────────────────────────────────

// Names the board knows for a window, so a card that the client left unnamed
// still shows whatever the human or the agent called it here.
function boardNames() {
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

function doLinkMachine(id, a) {
  if (a.name && a.remove === true) {
    return ok(id, peerLink.unlink(a.name) ? `Machine "${a.name}" unlinked.` : `No machine "${a.name}" was linked.`);
  }
  if (a.find === true) {
    return void peerLink.find().then(list => ok(id, list.length
      ? 'Boards on this network:\n' + list.map(f => `🖧 "${f.machine}" at ${f.address} — bridge ${f.version || '?'}${f.linked ? ' — linked' : ''}`).join('\n') +
        '\nLink one: link_machine({url: "<address>"}).'
      : 'No other board answers on this network. Is the bridge installed and running there (2.8.4 or newer), and are both machines on the same network?'),
      e => fail(id, 'link_machine: ' + e.message));
  }
  if (a.url) {
    return void peerLink.linkTo(a.url).then(p => ok(id, `🖧 Linked "${p.name}" at ${p.url}` +
      (p.state === 'linked' ? ' — it has linked this machine too. Nothing else to do: list_cards({machine: "' + p.name + '"}).'
        : `. That board now shows "${peerLink.machineName()} asks to link — Allow" on its page: the owner clicks Allow there ` +
          '(or turns on "trust my network" there). Until then it answers nothing but its name.')),
      e => fail(id, 'link_machine: ' + e.message));
  }
  Promise.resolve(peerLink.overview()).then(o => {
    const lines = o.linked.map(p => `🖧 ${p.name} — ${p.url} — ` + (!p.answers ? 'does not answer' : p.knowsUs ? 'linked' : 'waits for Allow on that machine'));
    const asks = (o.requests || []).map(r => `❓ "${r.name}" (${r.address || r.url}) asks to link — the owner allows it on the board page (Machines)`);
    ok(id, `This machine: "${o.me}" (${(o.addresses || []).join(', ') || 'no network address'}).` +
      (lines.length ? '\nLinked machines:\n' + lines.join('\n') : '\nNo machine is linked. link_machine({find: true}) searches this network.') +
      (asks.length ? '\n' + asks.join('\n') : '') + `\nTrust my network: ${o.trust ? 'on' : 'off'}.`);
  }, e => fail(id, 'link_machine: ' + e.message));
}

function doListCards(id, a) {
  const hours = typeof a.sinceHours === 'number' ? a.sinceHours : (a.machine ? 24 * 30 : 48);
  if (a.machine) {
    return void peerLink.ask(a.machine, '/api/peer/cards?hours=' + hours).then(r => {
      const want = normAgent(a.agent);
      const list = (r.cards || []).filter(c => !want || want === 'all' || c.agent === want);
      if (!list.length) return ok(id, `No window on machine "${r.machine}" has been touched in the last ${hours}h.`);
      ok(id, `Windows on machine "${r.machine}" touched in the last ${hours}h:\n` + list.map(c => {
        const project = String(c.project || '').split(/[\\/]/).filter(Boolean).pop() || '';
        return `${c.agent === 'Claude' ? '🤖' : '✨'} ${c.name || '(unnamed)'}${project ? ` · ${project}` : ''}${c.busy ? ' · busy' : ''}\n     ${c.id}@${r.machine}`;
      }).join('\n') + `\n\nAddress one with toSession "<id>@${r.machine}", or a whole project with "<folder name>@${r.machine}".`);
    }, e => fail(id, 'list_cards: ' + e.message));
  }
  let list = cardsLib.allCards({ sinceHours: hours, account: a.account, names: boardNames() });
  const want = normAgent(a.agent);
  if (want && want !== 'all') list = list.filter(c => c.agent === want);

  if (!list.length) {
    return ok(id, `No window has been touched in the last ${hours}h. Try a larger sinceHours.`);
  }
  const lines = list.map(c => {
    const project = String(c.project || '').split(/[\\/]/).filter(Boolean).pop() || '';
    const busy = c.busy ? ' · busy' : '';
    return `${c.agent === 'Claude' ? '🤖' : '✨'} ${c.name || '(unnamed)'}` +
           `${project ? ` · ${project}` : ''}${busy}\n     ${c.id}`;
  });
  ok(id, `Windows touched in the last ${hours}h (account ${cardsLib.currentAccount() || '—'}):\n` +
         lines.join('\n') +
         '\n\nAddress by the id, show the name to the human.');
}

// A conversation that needs someone it does not have. The invited window joins
// the room and is woken by a message addressed to it, in the room, so it reads
// the history and the room's documents instead of being briefed from scratch.
// A file to a window on another machine: recorded here, sent by the board (file-transfer.js).
function doSendFile(id, a) {
  const files = require('./file-transfer');
  const me = router.windowOf(a.canonicalId) || router.windowOf(a.sessionId) || String(a.sessionId || '');
  // Finished with a received file: it is deleted (owner, 06.12.2026: a worked-out file must not stay on the disk).
  if (a.done !== undefined && a.done !== null && String(a.done).trim() !== '') {
    const r = files.finish(bridgeDb, a.done, target => target === me || router.same(target, me), 'finished with by its session');
    return r.error ? fail(id, 'send_file: ' + r.error) : ok(id, r.text);
  }
  if (!String(a.file || '').trim()) return ok(id, files.list(bridgeDb, me));
  const r = files.queue(bridgeDb, { to: a.to, file: a.file, note: a.note, fromSession: me, fromAgent: normAgent(a.sender),
    parseAddress: s => peerLink.parseAddress(s), cfg: peerLink.readConfig() });
  return r.error ? fail(id, 'send_file: ' + r.error) : ok(id, r.text);
}

function doReserveFiles(id, a) {
  const res = require('./file-reservations').createReservations(() => bridgeDb.getDb());
  const me = router.windowOf(a.canonicalId) || router.windowOf(a.sessionId) || String(a.sessionId || '').trim();
  if (!me) return fail(id, 'reserve_files: the board does not know which window you are — pass sessionId.');
  let repo = String(a.repo || '').trim();
  if (!repo) { try { repo = String((router.cardOf(me) || {}).project || ''); } catch (_) {} }
  if (!repo) return fail(id, 'reserve_files: pass repo — the repository root folder.');
  const fmt = r => `${r.pattern} — "${r.holder_name || r.holder}" until ${String(r.until).slice(0, 16).replace('T', ' ')}${r.reason ? ': ' + r.reason : ''}`;
  if (a.list === true) {
    const all = res.active(repo);
    return ok(id, all.length ? `Reserved in ${repo}:\n` + all.map(fmt).join('\n') : `Nothing is reserved in ${repo}.`);
  }
  if (a.release === true) {
    const n = res.release({ repo, holder: me, patterns: a.paths });
    return ok(id, `✅ Released ${n} reservation(s) in ${repo}.`);
  }
  let out;
  try {
    out = res.reserve({ repo, holder: me, holderName: router.nameOf(me), agent: router.agentOf(me), patterns: a.paths, reason: a.reason, minutes: a.minutes });
  } catch (e) { return fail(id, 'reserve_files: ' + e.message); }
  if (out.conflicts.length) {
    return fail(id, 'reserve_files: held by another window — ask it, or wait:\n' + out.conflicts.map(c =>
      `${c.pattern} overlaps ${c.theirs} — "${c.holderName || c.holder}" [${c.holder}] until ${String(c.until).slice(0, 16).replace('T', ' ')}${c.reason ? ': ' + c.reason : ''}`).join('\n') +
      '\nNothing was reserved.');
  }
  return ok(id, `✅ Reserved in ${repo} until ${String(out.until).slice(0, 16).replace('T', ' ')}: ${out.taken.join(', ')}. ` +
    'Release them when committed: reserve_files({release: true}).');
}

function doInviteToRoom(id, a) {
  const room = router.findRoom(a.room, [a.canonicalId, a.sessionId, router.windowOf(a.sessionId)]);
  if (!room) return fail(id, `invite_to_room: no single room matches "${a.room}" — see list_rooms.`);
  const card = String(a.card || '').trim();
  if (!card) return fail(id, 'invite_to_room: `card` is required — see list_cards.');
  if (/^human/i.test(card)) return fail(id, 'invite_to_room: a person is let into a room by the owner only, on the board page. Ask him.');
  const known = cardsLib.allCards({ names: boardNames() }).find(c => c.id === card);
  const agent = (known && known.agent) || (/^local_/.test(card) ? 'Claude' : 'Gemini');
  try { bridgeDb.addRoomMember(room.id, card, agent); }
  catch (e) { return fail(id, `invite_to_room: ${e.message}.`); }
  const from = normAgent(a.sender) || 'Claude';
  return doPost(id, {
    sender: from, sessionId: a.sessionId || '', canonicalId: a.canonicalId || '',
    room: room.id, to: agent, toSession: card, status: 'question',
    message: inviteText(room, { name: (known && known.name) || '', card, why: a.why })
  });
}

function doCreateRoom(id, a) {
  const cards = (a.cards || []).map(c => String(c).trim()).filter(Boolean);
  if (!cards.length) return fail(id, 'create_room: `cards` is empty — a room needs at least one window.');
  if (cards.some(c => /^human/i.test(c))) return fail(id, 'create_room: a person is let into a room by the owner only, on the board page. Make the room without them and ask him.');

  // A member is a window id, a run id of one, or a project: all three resolve
  // to the window (or the project's line) the room will hold.
  const resolved = cards.map(c => router.windowOf(c) || c);
  const unknown = resolved.filter(c => !router.cardOf(c) && !bridgeDb.cluster(c).some(x => router.cardOf(x)));
  const members = resolved.map(c => ({ card: c, agent: router.agentOf(c) }));

  const room = bridgeDb.createRoom(a.name, members, a.account || cardsLib.currentAccount() || '');
  // Only a room made by THIS call becomes temporary. The same set of members returns the room that already exists, and an
  // ordinary room with its history must never become one that its members can delete for good.
  let tempNote = '';
  if (a.temporary === true) {
    let said = 1;
    try { said = bridgeDb.getDb().prepare('SELECT COUNT(*) n FROM messages WHERE room = ?').get(room.id).n; } catch (_) {}
    const fresh = !said && Date.now() - (Date.parse(room.created_at) || 0) < 15000;
    if (fresh || room.temporary) {
      bridgeDb.setRoomTemporary(room.id, true);
      tempNote = `\n⏳ TEMPORARY: it exists for this one talk. When the talk is over, each member first writes what was agreed where ` +
        `it belongs (the contract file, its own project notes), then calls close_room({room: "${room.id}"}). When every member has, the ` +
        'room and everything said in it is deleted for good: nothing is archived.';
    } else {
      tempNote = '\n⚠️ NOT made temporary: a room of exactly these members already existed, with its history, and it stays an ordinary room. ' +
        'For a temporary talk, make a room with a different set of members (or ask the owner to mark this one temporary on the board).';
    }
  }
  const who = room.members
    .map(m => `${m.agent === 'Claude' ? '🤖' : '✨'} ${router.nameOf(m.card)}`)
    .join(' + ');
  ok(id, `Room "${room.name}" [${room.id}] — ${who}` +
         (unknown.length ? `\n⚠️ not among the open windows: ${unknown.join(', ')}` : '') +
         `\n\nPost into it with room: "${room.id}", read it with get_messages({room: "${room.id}"}).` +
         tempNote);
}

// A temporary room is closed by its members, all of them: each says the talk is over; the last word deletes the room and
// everything in it for good (owner, 06.12.2026: "killed finally, with no archiving"; the board only ever piled up).
function doCloseRoom(id, a) {
  const me = router.windowOf(a.canonicalId) || router.windowOf(a.sessionId) || String(a.sessionId || '').trim();
  if (!me) return fail(id, 'close_room: pass your own `sessionId`.');
  const r = router.findRoom(String(a.room || ''), new Set([me, a.canonicalId, a.sessionId].filter(Boolean)));
  if (!r) return fail(id, `close_room: no single room matches "${a.room}" — see list_rooms.`);
  const room = bridgeDb.getRoom(r.id);
  if (!room.temporary) return fail(id, `close_room: "${room.name}" is not a temporary room. Only the owner archives or deletes an ordinary room.`);
  const mine = (room.members || []).find(m => m.card === me || router.same(m.card, me));
  if (!mine) return fail(id, `close_room: you are not a member of "${room.name}".`);
  const v = bridgeDb.voteCloseRoom(room.id, mine.card);
  if (v.all) {
    const gone = require('./room-archive').createArchiver(bridgeDb, __dirname).deleteRoomForever(room.id);
    return ok(id, `🗑 Every member closed "${room.name}": the room, its ${gone.messages} message(s) and ${gone.docs} document(s) are deleted for good. ` +
      'What was agreed lives where you wrote it; the room is no longer on anybody\'s list.');
  }
  // The others are asked once, in the room: a member who waits is room mail for those at work.
  const from = normAgent(a.sender) || router.agentOf(me) || 'Claude';
  const rec = { ts: new Date().toISOString(), from, fromSession: String(a.sessionId || me).trim(), room: room.id, to: 'all', toSession: '', replyTo: null,
    topic: 'close', priority: 'normal', status: 'question', progress: '', file: null, readBy: [],
    message: `"${router.nameOf(me)}" has finished here and asks to close this temporary room (${v.voted.length} of ${v.voted.length + v.waiting.length}). ` +
      `If you have finished too: write what was agreed where it belongs (the contract, your project notes), then close_room({room: "${room.id}"}). ` +
      'When every member has, the room is deleted for good. Not finished: just go on here.' };
  rec.id = bridgeDb.addMessage(rec).id;
  bridgeDb.touchRoom(room.id);
  try { wakeAntigravity(rec); } catch (_) {}
  ok(id, `⏳ Your word to close "${room.name}" is recorded (${v.voted.length} of ${v.voted.length + v.waiting.length}). Waiting for: ` +
    v.waiting.map(c => router.nameOf(c)).join(', ') + '. They are asked in the room (#' + rec.id + ').');
}

function doListRooms(id, a) {
  const here = a.account || cardsLib.currentAccount() || '';
  const emails = cardsLib.accountEmails();
  let rooms = bridgeDb.readRooms();
  if (!rooms.length) return ok(id, 'No rooms yet. Make one with create_room.');
  const all = rooms.length;
  const query = String(a.query || '').trim();
  if (query) {
    const search = require('./room-search');
    const finder = search.createRoomSearch({ bridgeDb, router, machineName: () => require('./peer-link').machineName() });
    rooms = finder.withFind(rooms).filter(r => search.matches(r.find, query));
    if (!rooms.length) return ok(id, `No room of ${all} fits "${query}". Every word must fit; try fewer, or the exact forms ` +
      'agent:claude, agent:antigravity, project:<name>, machine:<name>, task:<words>.');
  }
  const lines = rooms.map(r => {
    const who = r.members.map(m => router.nameOf(m.card)).join(' + ');
    const whose = (here && r.account && r.account !== here)
      ? ` · ${emails[r.account] || 'other account ' + String(r.account).slice(0, 8)}` : (!r.account ? ' · no account' : '');
    // When it was last spoken in (the page shows this; an agent asked to sort rooms by age could not see it, 06.12.2026).
    const last = r.lastTs ? ` · last ${String(r.lastTs).slice(0, 10)}` : ' · never used';
    return `${r.name} [${r.id}] · ${r.messages} messages${last}${whose}\n     ${who}`;
  });
  ok(id, (query ? `Rooms that fit "${query}" (${rooms.length} of ${all}):\n` : `Rooms of account ${here || '—'}:\n`) + lines.join('\n'));
}

// ── bridge_setup ─────────────────────────────────────────────────────────────────────────

function doSetup(id, a) {
  const cfg = readConfig();
  const changed = [];
  if (typeof a.adminName === 'string' && a.adminName.trim()) {
    cfg.adminName = a.adminName.trim(); changed.push('adminName');
  }
  if (Array.isArray(a.agents) && a.agents.length) {
    cfg.agents = a.agents.map(String); changed.push('agents');
  }
  if (typeof a.uiPort === 'number' && a.uiPort > 0) { cfg.uiPort = a.uiPort; changed.push('uiPort'); }
  if (typeof a.language === 'string' && a.language.trim()) {
    cfg.language = a.language.trim(); changed.push('language');
  }

  if (!changed.length) {
    return ok(id,
      `⚙️ Bridge status:\n` +
      `   administrator: ${cfg.adminName || '❗ not configured'}\n` +
      `   agents:        ${cfg.agents.join(', ')}\n` +
      `   ring on P0:    ${cfg.ringOnP0 ? 'enabled' : 'disabled'}\n` +
      `   web UI:        http://127.0.0.1:${cfg.uiPort}/\n` +
      `   language:      ${cfg.language}\n` +
      (cfg.adminName ? '' : '\nAsk the human what to call them, then call bridge_setup({adminName:"…"}).'));
  }

  try { writeConfig(cfg); }
  catch (e) { return fail(id, `bridge_setup: failed to write ${CONFIG_FILE}: ${e.message}`); }

  logError(`bridge_setup: modified ${changed.join(', ')}; admin=${cfg.adminName}`);
  ok(id,
    `✅ Bridge configured (${changed.join(', ')}).\n` +
    `   Administrator: ${cfg.adminName}\n` +
    `   Agents on board: ${cfg.agents.join(', ')}\n\n` +
    `Setup complete. Helpful commands to get started:\n` +
    `   board_status({reader:"<you>"}) — see who is doing what\n` +
    `   get_messages({reader:"<you>"}) — read new messages (CONTENT, not counters)\n` +
    `   find_session({query:"…"})     — check if topic was already researched\n` +
    `Full protocol: ${PROTOCOL_DOC}`);
}

// ── report_usage ─────────────────────────────────────────────────────────────────────────

// A Claude window hands over what its own get_usage returned (claude-quota.js): the
// board cannot read an account's limits itself, and the supervisor needs them.
function doReportUsage(id, a) {
  const usage = claudeQuota.parseUsage(a.usage);
  if (!usage) return fail(id, 'report_usage: `usage` is not what get_usage returns — pass its result as it is (the object with `plan.windows`).');
  const win = router.windowOf(a.canonicalId) || router.windowOf(a.sessionId) || '';
  const card = win ? router.cardOf(win) : null;
  const account = (card && card.account) || '';
  if (!account && usage.windows.length) return fail(id, 'report_usage: the board cannot tell which account this window runs under (no sessionId, or a window it has no card for). Nothing recorded.');
  claudeQuota.report({ account, win, usage, by: 'report' });
  const worst = usage.windows.slice().sort((x, y) => y.used - x.used)[0];
  ok(id, '📊 Noted' + (worst ? `: ${Math.round(100 - worst.used)} % left of "${worst.label}"` : '') +
    '. Nothing more is asked of you; the supervisor warns this project if the quota runs low.');
}

// ── post_message ─────────────────────────────────────────────────────────────────────────

// The text of a message kept in a file. Returns { text } or { error }.
const MESSAGE_FILE_MAX = 2 * 1024 * 1024;
function readMessageFile(file) {
  const p = String(file || '').trim().replace(/^file:\/+(?=[A-Za-z]:)/, '');
  if (!path.isAbsolute(p)) return { error: `"${p}" is not an absolute path.` };
  let st;
  try { st = fs.statSync(p); } catch (_) { return { error: `no file at "${p}".` }; }
  if (!st.isFile()) return { error: `"${p}" is not a file.` };
  if (st.size > MESSAGE_FILE_MAX) return { error: `"${p}" is ${st.size} bytes; a message is text of at most ${MESSAGE_FILE_MAX} — attach a large file with put_doc.` };
  const buf = fs.readFileSync(p);
  if (buf.includes(0)) return { error: `"${p}" is not a text file (it has NUL bytes) — attach it with put_doc.` };
  const text = buf.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!text.trim()) return { error: `"${p}" is empty.` };
  return { text };
}

function doPost(id, a) {
  const from = normAgent(a.sender);
  if (!from) return fail(id, 'post_message: `sender` is required. Message NOT recorded.');
  let text = typeof a.message === 'string' ? a.message : '';
  // A long text, or one full of backslashes and quotes, does not survive a command
  // line, so agents write it to a file — and then had to paste it into the call all
  // the same. One of them posted "see the file below" and nothing below (#4522).
  if (a.messageFile !== undefined && a.messageFile !== null && String(a.messageFile).trim()) {
    const got = readMessageFile(a.messageFile);
    if (got.error) return fail(id, `post_message: messageFile — ${got.error} Message NOT recorded.`);
    text = text.trim() ? text.replace(/\s+$/, '') + '\n\n' + got.text : got.text;
  }
  if (!text.trim()) return fail(id, 'post_message: empty `message` — pass `message`, or `messageFile` with the path of a text file. Message NOT recorded.');

  let priority = PRIORITIES.includes(a.priority) ? a.priority : 'normal';
  const status = STATUSES.includes(a.status) ? a.status : 'info';

  // A receipt is not an emergency. P0 rings the human, raises every closed
  // environment and leaves a line in the pending file that is then prepended to
  // every tool answer until someone clears it. An acknowledgement, an answer or
  // a report that work is finished needs none of that, and when they carry P0
  // the warning stops meaning anything. Demote rather than refuse: the message
  // still lands, and the sender is told why it landed quieter.
  const demoted = priority === 'P0' && QUIET_P0_STATUSES.includes(status);
  if (demoted) priority = 'normal';

  let storedMessage = text.length > INLINE_LIMIT ? (text.slice(0, INLINE_LIMIT) + '\n…') : text;

  // The same idempotencyKey from the same window within a day is the same message: a retry after the
  // client's own time-out returns the one already written.
  const idemSender = String(a.canonicalId || a.sessionId || from).trim();
  const idemKey = String(a.idempotencyKey || '').trim().slice(0, 200);
  const idemHit = idemKey ? bridgeDb.idempotentMessage(idemSender, idemKey) : null;
  if (idemHit) return ok(id, `↩️ Already on the board as #${idemHit} (same idempotencyKey) — not recorded twice.`);
  const dup = bridgeDb.findRecentDuplicate(from, storedMessage, 60);
  if (dup) {
    return ok(id, `↩️ Already on the board as #${dup.id} — duplicate not recorded.`);
  }

  let toAgent = normAgent(a.to) || '';
  let toSession = (a.toSession || '').trim();
  let topic = (a.topic || '').trim();
  let replyTo = typeof a.replyTo === 'number' ? a.replyTo : null;   // a helper's answer may be linked to the question below
  { const fx = require('./address-fix').fixTo(toAgent, toSession); toAgent = fx.toAgent; toSession = fx.toSession; }   // a session id written as the addressee's name is an address (#13759)

  if (replyTo) {
    const parent = bridgeDb.getMessageById(replyTo);
    if (parent) {
      // A reply goes back to whoever wrote the parent — unless the sender wrote
      // it. Following up one's own message continues the same conversation, so
      // it goes where that message went; otherwise the follow-up is addressed to
      // its own author and the person it was meant for never sees it.
      const mine = new Set([a.sessionId, a.canonicalId].filter(Boolean).map(String));
      try {
        for (const x of [...mine]) {
          for (const al of bridgeDb.resolveSessionAliases(x, { agent: from, lines: false })) mine.add(String(al));
        }
      } catch (_) {}
      const ownParent = parent.from === from && mine.has(String(parent.fromSession || ''));
      // The thread's counterpart: the parent's addressee for one's own message, else its author.
      const threadAgent = ownParent ? (parent.to || 'all') : parent.from;
      if (!toAgent || toAgent === 'all') toAgent = threadAgent;
      // A session is inherited only with its own agent. Replying in the owner's thread while
      // naming another agent took the owner's session (#1605, #1608: to Claude / human/web) and
      // reached nobody - the same guard the web UI keeps.
      if (!toSession && String(toAgent).toLowerCase() === String(threadAgent).toLowerCase()) {
        toSession = ownParent ? (parent.toSession || '') : (parent.fromSession || '');
      }
      if (!topic && parent.topic) topic = parent.topic;
    }
  }
  const isAgent = AGENT_NAMES.includes(from);
  const mineWin = router.windowOf(a.canonicalId) || router.windowOf(a.sessionId);

  // A helper that names nobody means its lead. It forgot whom to report to after
  // every compaction; the pair is on record, so it no longer has to know.
  // Also when it names its own pair room or writes to "all": the lead's watchman wakes only for
  // mail addressed to the lead, and such an answer reached nobody (helper-address.js).
  const boss = isAgent ? router.leadOf(mineWin) : null;
  if (boss) {
    let recent = [];
    try {
      // The pair room, and whatever was said to or by this helper anywhere: its open question may come from another room.
      const me = String(mineWin || a.sessionId || '');
      recent = bridgeDb.getDb().prepare('SELECT id, from_session, to_session, status FROM messages WHERE room = ?1 OR to_session = ?2 OR from_session = ?2 ORDER BY id DESC LIMIT 60')
        .all(String(boss.room || ''), me).reverse().map(m => ({ id: m.id, fromSession: m.from_session, toSession: m.to_session, status: m.status }));
    } catch (_) {}
    const pairRoom = boss.room ? bridgeDb.getRoom(boss.room) : null;
    const lead = require('./helper-address').toLead({ boss, mine: mineWin, toSession, replyTo, namedRoom: a.room, square: a.square,
      roomName: pairRoom ? pairRoom.name : '', recent, same: (x, y) => !!x && !!y && (x === y || router.same(x, y)) });
    if (lead) {
      toSession = lead.toSession;
      if (lead.replyTo) replyTo = lead.replyTo;
      if (!toAgent || toAgent === 'all') toAgent = router.agentOf(boss.lead);
    }
  }

  // The address is the recipient's window (or its project), never whatever the
  // other side happened to sign with: a run id dies with the run, and a label
  // nobody registered reaches nobody.
  // `<window or project>@<machine>`: a window on a linked machine. Its own board
  // knows whether it exists; this one stores the message and hands it over.
  const peerAddr = peerLink.parseAddress(toSession);
  if (toSession && toSession !== 'all' && !isHuman(toSession) && !peerAddr) {
    const w = router.windowOf(toSession);
    if (w) toSession = w;
    else if (isAgent) {
      return fail(id, 'post_message: toSession "' + toSession + '" is no window and no project the board knows — ' +
        'the message would reach nobody. Find the recipient with list_cards (its id) or name its project folder. ' +
        'Message NOT recorded.');
    }
  }
  if (!toAgent) toAgent = 'all';
  if (toAgent === 'all' && toSession && toSession !== 'all' && !isHuman(toSession) && !peerAddr) toAgent = router.agentOf(toSession);

  let routed;
  if (peerAddr) {
    // Mail across machines lives in one room per machine, on both boards.
    const parentRoom = replyTo ? ((bridgeDb.getMessageById(replyTo) || {}).room || '') : '';
    const me = mineWin || String(a.sessionId || '').trim();
    routed = { room: parentRoom || peerLink.sharedRoom(bridgeDb, a.room, peerAddr.machine) ||
      (me ? peerLink.roomFor(bridgeDb, peerAddr.machine, me, from) : '') };
  } else {
    routed = resolveRoom(a, toSession, toAgent, replyTo);
  }
  if (routed.refuse && isAgent) return fail(id, `post_message: ${routed.refuse} Message NOT recorded.`);
  const room = routed.room;

  // The owner sent this window out of the room: it does not write there again until he
  // invites it back. Mail addressed to it still reaches it; it answers outside the room.
  if (isAgent && room && [mineWin, a.canonicalId, a.sessionId].some(w => w && bridgeDb.removedFromRoom(room, w))) {
    return fail(id, `post_message: the owner removed you from room ${room}. Write without that room ` +
      '(name another room, or toSession the window you answer); only the owner can invite you back. Message NOT recorded.');
  }
  if (isAgent && !peerAddr) {
    const no = rules.helperGuard({ mine: mineWin, theirs: toSession && toSession !== 'all' ? toSession : '', room, replyTo });
    if (no) return fail(id, `post_message: ${no} Message NOT recorded.`);
  }

  // A reply names the thesis it answers, in the parent's own words.
  let quoteHint = '';
  if (replyTo) {
    const parent = bridgeDb.getMessageById(replyTo);
    if (parent) {
      let parentText = parent.message || '';
      try { if (parent.file && /\.md$/i.test(parent.file)) parentText = fs.readFileSync(parent.file, 'utf8'); } catch (_) {}
      const q = checkQuotes(text, parentText);
      if (q.foreign.length) {
        quoteHint = `⚠️ not in #${replyTo} word for word: ${q.foreign.map(x => '"' + x.slice(0, 60) + '"').join(', ')} — ` +
                    'a quote is copied from the parent, never paraphrased';
      } else if (!q.quotes && boss && status !== 'ack') {
        // A helper's answer carries the question it answers (helper-address.js): the session that asked reads both at once.
        storedMessage = require('./helper-address').quoteOf(parentText, text) + storedMessage;
      } else if (!q.quotes && parentText.length > 400 && status !== 'ack') {
        quoteHint = `ℹ️ #${replyTo} is long — quote the point you answer with a \`> \` line and answer only that`;
      }
    }
  }

  const rec = {
    ts: new Date().toISOString(),
    from,
    fromSession: (a.sessionId || '').trim(),
    room,
    to: toAgent,
    toSession: toSession,
    replyTo: replyTo,
    topic: topic,
    priority,
    status,
    progress: a.progress || '',
    message: storedMessage,
    file: null,
    readBy: []
  };
  // The model and effort the sender picks for this message, for an Antigravity helper; checked
  // against the application's own list when it is delivered (wake-antigravity.js).
  const want = {};
  const models = require('./helper-models');
  if (a.kind) {
    if (!models.KINDS[String(a.kind).toLowerCase()]) return fail(id, `post_message: kind is one of ${Object.keys(models.KINDS).join(', ')}. Message NOT recorded.`);
    want.kind = String(a.kind).toLowerCase();
  }
  if (a.effort) {
    if (!models.EFFORTS.includes(String(a.effort).toLowerCase())) return fail(id, `post_message: effort is one of ${models.EFFORTS.join(', ')}. Message NOT recorded.`);
    want.effort = String(a.effort).toLowerCase();
  }
  if (a.model) {
    if (!/^[A-Za-z0-9_. -]{2,60}$/.test(String(a.model))) return fail(id, 'post_message: model is "helium", "hydrogen" or an exact model id. Message NOT recorded.');
    want.model = String(a.model).trim();
  }
  { const refused = models.reasonNeeded(want, a.why); if (refused) return fail(id, `post_message: ${refused} Message NOT recorded.`); }

  // Nothing is posted where nobody reads it (owner, 13.12.2026): the one rule of who receives it (delivery.js) is asked first.
  if (!/^human/i.test(rec.fromSession)) {
    const why = require('./delivery').nobody(rec);
    if (why) return fail(id, `post_message: this would reach nobody - ${why}. Message NOT recorded.`);
  }
  const saved = bridgeDb.addMessage(rec);
  const nextId = saved.id;
  rec.id = nextId;
  if (Object.keys(want).length) rec.modelWant = want;
  if (idemKey) bridgeDb.rememberIdempotent(idemSender, idemKey, nextId);

  if (text.length > INLINE_LIMIT) {
    ensureDir(BODIES_DIR);
    const file = path.join(BODIES_DIR, `msg_${String(nextId).padStart(4, '0')}.md`);
    fs.writeFileSync(file, text, 'utf8');
    bridgeDb.updateMessage(nextId, { file });
    rec.file = file;
  }

  bridgeDb.touchRoom(rec.room);
  noteSession(from, rec.fromSession, rec.topic, rec.to, rec.toSession, sessionIdentity(a));
  // Who is calling was settled in handleRequest, window included. It used to be set
  // again here with the agent alone: the banner on this very answer then counted from
  // the agent-wide cursor, which no window moves, and showed every window a P0 it had
  // read long ago — with a hint that carried an empty sessionId and cleared nothing.

  // Waking costs the recipient a full inference cycle, so only a message that
  // actually asks something does it: a question, a blocker, an answer, or work
  // reported finished — and only when it is addressed to someone. A P0 still
  // wakes everyone, which is what P0 is for. An ack, a status note or a plain
  // broadcast waits to be read.
  // A roll call is the one broadcast that must reach everybody: the human asks
  // "who built the framework, speak up" or "who knows about this", and he cannot
  // know which session to address — that is the whole point of asking. An agent
  // broadcasting the same status is noise, so this turns on who is asking, not
  // on how many it is sent to.
  const fromHuman = String(rec.fromSession || '').toLowerCase().startsWith('human');
  const rollCall = fromHuman && status === 'question';

  // Naming a session IS the intent to reach it, whatever the status says. Most
  // messages carry no status at all and default to `info`; gating those on the
  // status list meant a message addressed to one exact session woke nobody, and
  // the human had to open the window and tell it to read the board. Only an ack
  // is excluded — a receipt addressed to someone is still just a receipt.
  const toOneSession = Boolean(rec.toSession) && rec.toSession !== 'all' && status !== 'ack';

  // Addressed to an agent but to no session in particular: nobody is named, so
  // wake only for something that actually asks.
  const toAgentOnly = (rec.to === 'Claude' || rec.to === 'Gemini') && WAKING_STATUSES.includes(status);

  // A room is an audience chosen on purpose. A question, a blocker or a result
  // posted to it wakes its windows — that is how a researcher in a debug room
  // learns there is something to look into. The waker limits it to the room.
  const toRoom = Boolean(rec.room) && WAKING_STATUSES.includes(status);

  if (!peerAddr && (priority === 'P0' || rollCall || toOneSession || toAgentOnly || toRoom)) {
    raiseTargetEnvironment(rec);
    wakeAntigravity(rec);
  }

  const hints = [];
  if (peerAddr) hints.push(`🖧 for machine "${peerAddr.machine}": this board hands it over within seconds and that board wakes the recipient; ` +
    'if the machine is asleep or does not know the address, you are told here in this thread');
  if (a._identityNote) hints.push('ℹ️ ' + a._identityNote);
  if (quoteHint) hints.push(quoteHint);
  if (routed.opened) hints.push(`🚪 opened room "${routed.opened.name}" (${routed.opened.id}) for this conversation — the human reads the board by rooms`);
  if (demoted) hints.push(`ℹ️ P0 lowered to normal — a \`${status}\` is not an emergency, so nobody was woken`);
  if (!rec.fromSession) hints.push('⚠️ `sessionId` not specified — recipient will not know which session to reply to');
  if (rec.to === 'all') hints.push(rec.room
    ? `ℹ️ to everyone in room ${rec.room} — the room you are talking in; the Square is the owner's`
    // Owner 13.12.2026: lines talk on the Square and nobody reads it. Only a P0 of the owner or of the supervisor reaches the
    // sessions from there (mailbox.js isSquareCall); everything else an agent puts there is read by nobody but the owner.
    : (priority === 'P0' && /^supervisor\//.test(String(rec.fromSession || ''))
      ? 'ℹ️ P0 on the Square: every session at work gets it as mail (a sleeping one is not woken)'
      : '⚠️ on the Square, addressed to nobody: NO session gets this, only the owner may read it. To reach the lines, post ' +
        'in their rooms or address them (toSession: a window or a project); a stand notice belongs in the rooms of the lines that use the stand'));
  if (rec.file) hints.push(`📄 long text stored completely in ${rec.file}`);
  // A Claude window that is not listening (no watchman: no turn since its client restarted) hears nothing until it is
  // woken. Owner 13.12.2026: no tool wakes a session on its own, only the lead's or the owner's command - so the sender
  // is told, not asked to ring; the courier reports it to the room's lead and the board page marks it (courier.js).
  try {
    const t = String(rec.toSession || '').trim();
    if (from === 'Claude' && t && !isHuman(t) && !peerLink.parseAddress(t)) {
      const wins = /^local_/.test(t) ? [t] : bridgeDb.lineMembers(t).map(m => m.member).filter(w => /^local_/.test(w));
      const { listening } = require('./listening');
      if (wins.length && !wins.some(w => listening(w))) {
        const w = wins[wins.length - 1];
        const title = String(((router.cardOf(w) || {}).name) || router.nameOf(w) || w);
        hints.push(`ℹ️ "${title}" is not listening to the board (no turn since its client restarted): it reads this when it is woken. ` +
          'Its lead is told; waking it is the lead\'s or the owner\'s decision, not yours. Go on with your work.');
      }
    }
  } catch (_) {}

  ok(id, `✅ Recorded as #${nextId}${rec.room ? ` in room ${rec.room}` : ''}${rec.to !== 'all' ? ` for ${rec.to}` : ''}` +
        `${rec.toSession ? ` [session: ${rec.toSession}]` : ''}` +
        `${priority === 'P0' ? ' 🚨 P0' : ''}${status !== 'info' ? ` [${status}]` : ''}.` +
        (hints.length ? `\n${hints.join('\n')}` : ''));
}

// ── get_messages ─────────────────────────────────────────────────────────────────────────

function doGet(id, a) {
  rememberAgent(normAgent(a.reader), a.sessionId, a.canonicalId);
  // Reading is usually a session's first contact with the bridge, and a session
  // that only reads used to leave no trace at all: it existed for the board
  // only once it wrote something. Everything that has to know where to send a
  // reply — the watchman's filter, the human looking for a window to address —
  // was waiting on that first message.
  if (a.sessionId) {
    noteSession(normAgent(a.reader), a.sessionId, a.topic || '', '', '', sessionIdentity(a));
  }
  const board = readBoard();
  if (!board.length) return ok(id, 'Board is empty.');

  let reader = normAgent(a.reader);
  const sessionId = a.sessionId ? String(a.sessionId).trim() : '';
  if (!reader && sessionId) {
    try {
      const row = bridgeDb.getDb().prepare(
        'SELECT agent FROM sessions WHERE session_id = ? OR key = ?'
      ).get(sessionId, `Gemini/${sessionId}`) || bridgeDb.getDb().prepare(
        'SELECT agent FROM sessions WHERE session_id = ? OR key = ?'
      ).get(sessionId, `Claude/${sessionId}`);
      if (row && row.agent) reader = normAgent(row.agent);
    } catch (_) {}
  }
  // What is for this window and what is its own echo: mailbox.js, the one rule.
  const box = mailbox.open(reader, sessionId, a.canonicalId);
  const { myLine, myWindow, cursor, isForMe, isMyOwn, isMail: isDirect } = box;
  // A plain read is this window's MAIL only (mailbox.js: what is addressed to it, and what the owner, the room's lead
  // or a member who is waiting said to its room). A room is read on demand, by naming it: then the room's latest talk
  // is shown, whoever it was for.
  const only = a.only || (!reader || a.room ? 'all' : 'new');
  const limit = typeof a.limit === 'number' && a.limit > 0 ? a.limit : DEFAULT_LIMIT;

  if (typeof a.thread === 'number') {
    const root = rootOf(board, a.thread);
    const chain = board.filter(m => rootOf(board, m.id) === root);
    return ok(id, `🧵 Thread #${root} — ${chain.length} messages\n\n` +
      chain.map(m => renderOne(m, !!a.full)).join('\n\n───\n\n'));
  }

  let list = board.slice();
  if (a.room) {
    const r = router.findRoom(a.room, new Set([...myWindow, a.canonicalId].filter(Boolean)));
    if (!r) return fail(id, `get_messages: no single room matches "${a.room}" — see list_rooms.`);
    list = list.filter(m => String(m.room || '') === r.id);
  }
  if (a.topic) list = list.filter(m => (m.topic || '').toLowerCase() === String(a.topic).toLowerCase());
  if (typeof a.since === 'number') list = list.filter(m => m.id > a.since);
  if (only === 'for_me') list = list.filter(m => isForMe(m));
  if (only === 'new') list = list.filter(m => m.id > cursor && isDirect(m) && !isMyOwn(m));

  const header = [];
  if (reader) {
    const fresh = board.filter(m => m.id > cursor && isForMe(m) && !isMyOwn(m));
    const unread = fresh.filter(m => isDirect(m));
    const inRooms = fresh.length - unread.length;
    const p0 = pendingP0({ board, agent: reader, myWindow: new Set([...myWindow, a.canonicalId].filter(Boolean)),
                           myLine, cursor, roomAdmits: router.roomAdmits }).filter(m => isDirect(m));
    const asks = unread.filter(m => m.status === 'question' || m.status === 'blocked');
    const sessTag = sessionId ? ` [session: ${sessionId}]` : '';
    header.push(`📬 ${reader}${sessTag}: ${unread.length} new` +
      (p0.length ? ` · 🚨 P0: ${p0.map(m => '#' + m.id).join(', ')}` : '') +
      (asks.length ? ` · ❓ awaiting reply: ${asks.map(m => '#' + m.id).join(', ')}` : '') +
      (inRooms ? ` · 💬 ${inRooms} more in your rooms, not your mail (only if you need them: get_messages({room: "<id>"}))` : ''));
    const hint = workflowHint(a.cwd);
    if (hint) header.push(hint);
    // A release changes rules a running window read before it: tell it once.
    if (sessionId) {
      try {
        const win = a.canonicalId || router.windowOf(sessionId) || sessionId;
        const notice = releaseNotes.updateNotice(bridgeDb.seenVersion(win));
        if (notice) {
          header.unshift(notice);
          if (!a.peek) bridgeDb.setSeenVersion(win, releaseNotes.currentVersion());
        }
      } catch (_) {}
    }
    if (sessionId) {
      try {
        header.push(...brief.describeForRead({ myWindow: new Set([...myWindow, a.canonicalId].filter(Boolean)),
          win: router.windowOf(a.canonicalId) || router.windowOf(sessionId), board, roster: a.roster === true }));
      } catch (_) {}
    } else {
      header.push('⚠️ No sessionId: you see the whole agent\'s mail, and your own rooms, helper and stands cannot be shown. ' +
        'Pass the id of your own window.');
    }
    if (a._identityNote) header.push('ℹ️ ' + a._identityNote);
    // The supervisor's measurement of this account's Claude limits has grown old: this
    // window is asked for a new one. Only while the supervisor is on, never on a peek.
    if (reader === 'Claude' && sessionId && !a.peek) {
      try {
        const sv = (readConfig().supervisor || {});
        const card = router.cardOf(router.windowOf(a.canonicalId) || router.windowOf(sessionId));
        if (sv.enabled && card && card.account && claudeQuota.shouldAsk(card.account)) header.push(claudeQuota.ASK_LINE);
      } catch (_) {}
    }
    // The owner works through the board: a task given there is answered there.
    // Silence from every window, while they talk among themselves, is what he
    // reads as being ignored.
    if (sessionId) {
      const owed = router.ownerWaiting(board, myWindow, isMyOwn).filter(m => isDirect(m));
      if (owed.length) {
        header.push(`👤 The owner is waiting for an answer on the board: ` +
          owed.map(m => '#' + m.id + (m.room ? ` (room ${m.room})` : '')).join(', ') +
          ` — reply with replyTo, in that room. ` + OWNER_RULE + ` Not only in your own chat.`);
      }
    }
  }

  if (!list.length) {
    return ok(id, (header.length ? header.join('\n') + '\n\n' : '') +
      'Nothing new for you. (To view older messages, use `only: "all"`.)');
  }

  const shown = list.slice(-limit);
  const body = shown.map(m => {
    const isNew = cursor > 0 && (m.id > cursor) && isDirect(m) && !isMyOwn(m);
    return renderOne(m, !!a.full, isNew);
  }).join('\n\n───\n\n');
  const tailNote = list.length > shown.length
    ? `\n\n(showing ${shown.length} of ${list.length}; older messages omitted — increase \`limit\`)`
    : '';

  if (reader && !a.peek) {
    const maxSeen = shown.reduce((mx, m) => Math.max(mx, m.id || 0), cursor);
    // Only a plain read moves the cursor: looking into a room or at older messages must not carry it past direct
    // mail that was not shown.
    if (only !== 'new') { /* the cursor stays */ } else if (sessionId) {
      for (const a of myWindow) {
        bridgeDb.writeCursor(`${reader}/${a}`, maxSeen);
      }
    } else if (reader) {
      bridgeDb.writeCursor(reader, maxSeen);
    }
    shown.forEach(m => {
      const readKey = sessionId ? `${reader}/${sessionId}` : reader;
      if (!m.readBy.includes(readKey)) {
        m.readBy.push(readKey);
        bridgeDb.updateMessage(m.id, { readBy: m.readBy });
      }
    });
  }

  ok(id, (header.length ? header.join('\n') + '\n\n' : '') + body + tailNote);
}

function rootOf(board, msgId) {
  const byId = new Map(board.map(m => [m.id, m]));
  let cur = byId.get(msgId);
  const seen = new Set();
  while (cur && cur.replyTo && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = byId.get(cur.replyTo);
    if (!parent) break;
    cur = parent;
  }
  return cur ? cur.id : msgId;
}

// ── board_status ─────────────────────────────────────────────────────────────────────────

function doStatus(id, a) {
  const dbStatus = bridgeDb.getBoardStatus(a.reader);
  const board = readBoard();
  if (!board.length) return ok(id, 'Board is empty.');
  const out = [];

  const lastMsg = board[board.length - 1];
  out.push(`📡 BOARD: ${board.length} messages, latest #${lastMsg.id} ${ago(lastMsg.ts)}`);
  out.push('');

  for (const agent of ['Claude', 'Gemini']) {
    const stats = (dbStatus.unreadStats && dbStatus.unreadStats[agent]) || { unread: 0, p0: 0 };
    out.push(`👤 ${agent}: new ${stats.unread}${stats.p0 ? ` · 🚨 P0: ${stats.p0}` : ''}`);
  }
  out.push('');

  out.push('⏳ ACTIVE SESSIONS ACTIVITY:');
  if (dbStatus.sessionStates && dbStatus.sessionStates.length) {
    for (const s of dbStatus.sessionStates) {
      const st = s.status === 'working' ? '⏳ in progress' : s.status === 'done' ? '✅ completed' : '⛔ blocked';
      const name = s.sessionCustomName ? ` «${s.sessionCustomName}»` : '';
      const sessId = s.fromSession ? ` [${s.fromSession}]` : '';
      out.push(`   ${s.from}${name}${sessId}: ${st}${s.progress ? ' — ' + s.progress : ''}` +
               `${s.topic ? ` (${s.topic})` : ''}, #${s.id}, ${ago(s.ts)}`);
      if (s.status === 'working') {
        const mins = Math.floor((Date.now() - new Date(s.ts).getTime()) / 60000);
        if (mins > 30) out.push(`      ⚠️ silent for ${mins} min — check if alive`);
      }
    }
  } else {
    out.push('   (no active sessions in working/done/blocked status)');
  }
  out.push('');

  const lineSummary = bridgeDb.readLines();
  if (lineSummary.size) {
    const byId = sessionsById(readReg());
    out.push('🧵 LINES OF WORK:');
    for (const [line, members] of lineSummary) {
      let latest = null;
      for (const m of members) {
        const r = byId.get(m.member);
        if (r && r.lastSeen && (!latest || String(r.lastSeen) > String(latest.r.lastSeen))) latest = { m, r };
      }
      let where = '';
      if (latest) {
        const windowId = latest.m.member.startsWith('local_') ? latest.m.member : (latest.r.canonicalId || '');
        const account = accountOfWindow(windowId);
        where = ` · last active ${latest.m.member}${account ? ` (account ${account.slice(0, 8)})` : ''} ${ago(latest.r.lastSeen)}`;
      }
      out.push(`   «${line}» — ${members.length} members${where}`);
    }
    out.push('');
  }

  if (dbStatus.openQuestions && dbStatus.openQuestions.length) {
    out.push('❓ UNANSWERED QUESTIONS:');
    dbStatus.openQuestions.forEach(m => {
      const sess = m.fromSession ? ` [${m.fromSession}]` : '';
      out.push(`   #${m.id} from ${m.from}${sess} → ${m.to}${m.topic ? ` (${m.topic})` : ''}, ${ago(m.ts)}`);
    });
  } else {
    out.push('❓ No unanswered questions.');
  }

  ok(id, out.join('\n'));
}

// ── mark_read / clear ────────────────────────────────────────────────────────────────────

function doMarkRead(id, a) {
  const reader = normAgent(a.reader);
  if (!reader) return fail(id, 'mark_read: `reader` is required.');
  const upTo = bridgeDb.markRead(reader, typeof a.upTo === 'number' ? a.upTo : undefined, a.sessionId);
  ok(id, `Marked read up to #${upTo} for ${reader}${a.sessionId ? ' (' + a.sessionId + ')' : ''}.`);
}


// The document index lives in the database, the same table the board reads.
// It used to be a JSON file here with the database as a mirror, and the two
// drifted: a document tied to a room in the database reached every agent
// without its room. docs/_index.json is no longer written; the database
// imported it once, on first start.
function readDocsIndex() {
  try { return bridgeDb.readDocsIndex(); }
  catch (e) { logError(`readDocsIndex: ${e.message}`); return []; }
}

function writeDocsIndex(d) {
  for (const item of Array.isArray(d) ? d : []) {
    try { bridgeDb.saveDocIndex(item); }
    catch (e) { logError(`writeDocsIndex ${item && item.name}: ${e.message}`); }
  }
}

function slug(s, fallback) {
  const v = String(s || '').trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return v || fallback || 'unknown';
}

function docFileName(from, fromSession, to, toSession, topic) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `${slug(from, 'from')}__${slug(fromSession, 'nosession')}` +
         `--to--${slug(to, 'to')}__${slug(toSession, 'nosession')}` +
         `__${slug(topic, 'notopic')}__${stamp}.md`;
}

function doPutDoc(id, a) {
  const from = normAgent(a.sender);
  if (!from) return fail(id, 'put_doc: `sender` is required.');
  const to = normAgent(a.to);
  if (!to || to === 'all') return fail(id, 'put_doc: document must be addressed to a specific agent — specify `to`.');
  const topic = String(a.topic || '').trim();
  if (!topic) return fail(id, 'put_doc: `topic` is required (used in filename).');
  const body = typeof a.body === 'string' ? a.body : '';
  if (!body.trim()) return fail(id, 'put_doc: empty `body`.');

  ensureDir(DOCS_DIR);
  ensureDir(DOCS_ARCHIVE);

  const index = readDocsIndex();
  const fromSession = a.sessionId || '';
  const toSession = a.toSession || '';

  const superseded = [];
  for (const rec of index) {
    if (rec.archived) continue;
    if (rec.topic.toLowerCase() !== topic.toLowerCase()) continue;
    const samePair = (rec.from === from && rec.to === to) || (rec.from === to && rec.to === from);
    if (!samePair) continue;
    archiveDoc(rec, `superseded by newer document on topic "${topic}"`);
    superseded.push(rec.name);
  }

  const name = docFileName(from, fromSession, to, toSession, topic);
  const file = path.join(DOCS_DIR, name);
  const now = new Date().toISOString();

  const header =
`---
doc: ${name}
title: ${a.title || topic}
from: ${from}${fromSession ? ` (session ${fromSession})` : ''}
to: ${to}${toSession ? ` (session ${toSession})` : ''}
topic: ${topic}
created: ${now}
priority: ${PRIORITIES.includes(a.priority) ? a.priority : 'normal'}
${superseded.length ? `supersedes: ${superseded.join(', ')}` : ''}
---

## 🧭 CONTEXT RESTORATION
> This section is written in case Claude or Antigravity was reinstalled from scratch and
> no conversation memory remains. Read this first.

${a.context && String(a.context).trim() ? a.context : '⚠️ AUTHOR DID NOT PROVIDE CONTEXT. Document may lack necessary background.'}

---

`;

  fs.writeFileSync(file, header + body, 'utf8');

  const rec = {
    name, file, from, fromSession, to, toSession, topic,
    // A document for a window on a linked machine lives in that machine's room;
    // its announcement carries the text across (peer-link.js documentOf).
    room: peerLink.parseAddress(toSession)
      ? (peerLink.sharedRoom(bridgeDb, a.room, peerLink.parseAddress(toSession).machine) ||
         peerLink.roomFor(bridgeDb, peerLink.parseAddress(toSession).machine, String(a.canonicalId || fromSession || toSession), from))
      : resolveRoom(a, toSession, to).room,
    title: a.title || topic,
    created: now,
    priority: PRIORITIES.includes(a.priority) ? a.priority : 'normal',
    readBy: [],
    ackedBy: [],
    archived: false,
    supersedes: superseded
  };
  index.push(rec);
  writeDocsIndex(index);
  noteSession(from, fromSession, topic, to, toSession, sessionIdentity(a));

  if (a.announce !== false) {
    // Into the database, like every other message. It used to be appended to the
    // old JSON file, which nothing reads any more, so no document was ever
    // announced: the recipient learned of it only by listing documents.
    const said = bridgeDb.addMessage({
      ts: now, from, fromSession, to, toSession, room: rec.room || '', replyTo: null, topic,
      priority: rec.priority, status: 'info', progress: '',
      message: `📄 Document "${rec.title}"\n   ${file}\n   Read: read_doc({reader:"${to}", name:"${name}"})`,
      file: null, readBy: []
    });
    try { bridgeDb.touchRoom(said.room); } catch (_) {}
  }

  ok(id, `📄 Document stored: ${name}\n   ${file}` +
        (superseded.length ? `\n♻️ Superseded into archive: ${superseded.join(', ')}` : '') +
        (a.context && String(a.context).trim() ? '' : '\n⚠️ `context` not filled — document will be difficult to understand from a clean slate') +
        (a.announce === false ? '' : '\n🔔 Announcement posted to board.'));
}

function archiveDoc(rec, why) {
  try {
    ensureDir(DOCS_ARCHIVE);
    let dest = path.join(DOCS_ARCHIVE, rec.name);
    let n = 1;
    while (fs.existsSync(dest)) {
      dest = path.join(DOCS_ARCHIVE, rec.name.replace(/\.md$/, '') + `__${n}.md`);
      n++;
    }
    if (fs.existsSync(rec.file)) {
      let txt = fs.readFileSync(rec.file, 'utf8');
      txt += `\n\n---\n📦 ARCHIVED ${new Date().toISOString()}: ${why}\n`;
      fs.writeFileSync(dest, txt, 'utf8');
      fs.unlinkSync(rec.file);
    }
    rec.archived = true;
    rec.archivedAt = new Date().toISOString();
    rec.archivedWhy = why;
    rec.file = dest;
  } catch (e) {
    logError(`archiveDoc ${rec.name}: ${e.message}`);
  }
}

function roomName(id) {
  try { const r = bridgeDb.getRoom(id); return r ? `${r.name} (${id})` : id; }
  catch (_) { return id; }
}

function doListDocs(id, a) {
  const index = readDocsIndex();
  const reader = normAgent(a.reader);
  const wantArchived = !!a.archived;
  let list = index.filter(r => !!r.archived === wantArchived);
  if (a.topic) list = list.filter(r => r.topic.toLowerCase() === String(a.topic).toLowerCase());
  if (a.room) {
    const room = router.findRoom(a.room);
    list = list.filter(r => r.room === (room ? room.id : String(a.room)));
  } else if (reader && a.mine !== false) list = list.filter(r => r.to === reader);

  if (!list.length) {
    return ok(id, wantArchived ? 'Document archive is empty (for this filter).'
                               : 'No active documents found (for this filter).');
  }
  const lines = list.map(r => {
    const flags = [];
    if (r.priority === 'P0') flags.push('🚨P0');
    if (reader && r.readBy.includes(reader)) flags.push('read');
    if (reader && r.ackedBy.includes(reader)) flags.push('acknowledged');
    if (r.archived) flags.push(`archived: ${r.archivedWhy || ''}`);
    return `${r.priority === 'P0' ? '🚨' : '📄'} ${r.title}\n` +
           `   ${r.from}${r.fromSession ? ` (${r.fromSession})` : ''} → ${r.to}${r.toSession ? ` (${r.toSession})` : ''}` +
           `  ·  topic: ${r.topic}${r.room ? `  ·  room: ${roomName(r.room)}` : ''}  ·  ${ago(r.created)}${flags.length ? `  ·  ${flags.join(', ')}` : ''}\n` +
           `   name: ${r.name}`;
  });
  ok(id, `${wantArchived ? '📦 ARCHIVE' : '📄 ACTIVE DOCUMENTS'} — ${list.length}\n\n${lines.join('\n\n')}`);
}

function doReadDoc(id, a) {
  const index = readDocsIndex();
  const reader = normAgent(a.reader);
  let rec = null;
  if (a.name) {
    rec = index.find(r => r.name === a.name) || null;
  } else if (a.topic) {
    const cands = index.filter(r => !r.archived && r.topic.toLowerCase() === String(a.topic).toLowerCase()
      && (!reader || r.to === reader));
    rec = cands.length ? cands[cands.length - 1] : null;
  }
  if (!rec) return fail(id, 'read_doc: document not found — see `list_docs`.');
  let text;
  try { text = fs.readFileSync(rec.file, 'utf8'); }
  catch (e) { return fail(id, `read_doc: failed to read ${rec.file}: ${e.message}`); }

  if (reader && !rec.readBy.includes(reader)) {
    rec.readBy.push(reader);
    writeDocsIndex(index);
  }
  ok(id, text + `\n\n───\n✅ Read. When incorporated, call ack_doc({reader:"${reader || '…'}", name:"${rec.name}", note:"takeaways"}), and the document will be moved to archive.`);
}

function doAckDoc(id, a) {
  const reader = normAgent(a.reader);
  if (!reader) return fail(id, 'ack_doc: `reader` is required.');
  const index = readDocsIndex();
  const rec = index.find(r => r.name === a.name);
  if (!rec) return fail(id, 'ack_doc: document not found.');
  if (!rec.ackedBy.includes(reader)) rec.ackedBy.push(reader);
  if (!rec.readBy.includes(reader)) rec.readBy.push(reader);
  rec.ackNote = a.note || '';

  if (rec.to === reader && !rec.archived) {
    archiveDoc(rec, `acknowledged by ${reader}${a.note ? `: ${a.note}` : ''}`);
  }
  writeDocsIndex(index);
  ok(id, `👍 ${rec.name} acknowledged${rec.archived ? ' and moved to archive' : ''}.` +
        `${a.note ? `\nNote: ${a.note}` : '\n⚠️ Without `note` — reasons and takeaways will not be preserved.'}` +
        `\nRetrieve from archive: list_docs({archived:true})`);
}


// The session registry lives in the database, the table the board reads. It used
// to be docs/_sessions.json here with the database as a mirror — the same split
// the document index had — and names given on the board existed only in the
// database. The database imported the file once, on first start.
function readReg() {
  try { return bridgeDb.readSessions(); }
  catch (e) { logError(`readReg: ${e.message}`); return {}; }
}

function writeReg(r) {
  const db = bridgeDb.getDb();
  try {
    db.exec('BEGIN');
    for (const s of Object.values(r || {})) bridgeDb.saveSession(s);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    logError(`writeReg: ${e.message}`);
  }
}

// The identity fields every bridge tool may carry. They are optional: an agent
// that cannot learn its own window id (Claude Desktop has no way to) simply
// keeps working under its label, and the board shows what it has.
function sessionIdentity(a) {
  if (!a) return null;
  return {
    canonicalId: a.canonicalId || a.canonical_id || '',
    client: a.client || '',
    cwd: a.cwd || '',
    title: a.title || ''
  };
}

function sessKey(agent, sessionId) {
  return `${normAgent(agent) || 'unknown'}/${String(sessionId || '').trim()}`;
}

/**
 *
 */
function noteSession(agent, sessionId, topic, peerAgent, peerSession, identity) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  const reg = readReg();
  const key = sessKey(agent, sid);
  const now = new Date().toISOString();
  const rec = reg[key] || { agent: normAgent(agent), sessionId: sid, topics: [], contacts: {}, firstSeen: now };
  rec.lastSeen = now;
  if (topic && !rec.topics.includes(topic)) rec.topics.push(topic);

  // Whatever the client knows about this window, recorded the first time the
  // session speaks to the bridge and never overwritten with nothing. The label
  // above is chosen by the agent; this is issued by the application, which is
  // why the human can copy it from the board and address the window by it.
  if (identity) {
    for (const field of ['canonicalId', 'client', 'cwd', 'title']) {
      const value = String(identity[field] || '').trim();
      if (value) rec[field] = value;
    }
  }

  const peerSid = String(peerSession || '').trim();
  if (peerSid) {
    const pkey = sessKey(peerAgent, peerSid);
    const c = rec.contacts[pkey] || { count: 0, topics: [] };
    c.count += 1;
    c.lastAt = now;
    if (topic && !c.topics.includes(topic)) c.topics.push(topic);
    rec.contacts[pkey] = c;

    // The peer's side is updated only when the peer has a row of its own. Created here from
    // an address, it invented windows: Claude/all, Gemini/all, a Claude id filed under Gemini
    // — phantom cards on the board (DEBT, removed 16.11). A window gets its row when it speaks.
    const prec = reg[pkey];
    if (prec) {
      const pc = prec.contacts[key] || { count: 0, topics: [] };
      pc.count += 1;
      pc.lastAt = now;
      if (topic && !pc.topics.includes(topic)) pc.topics.push(topic);
      prec.contacts[key] = pc;
      if (topic && !prec.topics.includes(topic)) prec.topics.push(topic);
      prec.lastSeen = prec.lastSeen || now;
      reg[pkey] = prec;
    }
  }

  reg[key] = rec;
  writeReg(reg);
}

// Which account a window lives in. Claude Desktop keeps one folder of window
// records per account, and the file name is the window id, so a directory
// listing answers it: nothing is parsed, and nothing leaves this machine.
let accountCache = { at: 0, map: new Map() };
function accountOfWindow(windowId) {
  const w = String(windowId || '').trim();
  if (!w.startsWith('local_')) return '';
  if (Date.now() - accountCache.at > 60000) {
    const map = new Map();
    for (const root of claudeHome.sessionRoots()) {
      try {
        for (const acc of fs.readdirSync(root, { withFileTypes: true })) {
          if (!acc.isDirectory()) continue;
          const accDir = path.join(root, acc.name);
          for (const sub of fs.readdirSync(accDir, { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            for (const f of fs.readdirSync(path.join(accDir, sub.name))) {
              if (f.startsWith('local_') && f.endsWith('.json')) map.set(f.slice(0, -5), acc.name);
            }
          }
        }
      } catch (_) {}
    }
    accountCache = { at: Date.now(), map };
  }
  return accountCache.map.get(w) || '';
}

function lineOfSession(r) {
  if (!r) return '';
  return bridgeDb.lineOf(r.sessionId) || (r.canonicalId ? bridgeDb.lineOf(r.canonicalId) : '');
}

function sessionsById(reg) {
  const byId = new Map();
  for (const r of Object.values(reg)) {
    if (r.sessionId) byId.set(r.sessionId, r);
    if (r.canonicalId && !byId.has(r.canonicalId)) byId.set(r.canonicalId, r);
  }
  return byId;
}

// Lines first: they are what a human addresses, and the part of the registry that
// most needs to be seen whole — which windows carry the job, in which account, and
// which of them spoke last.
function describeLines(reg, agentFilter) {
  const lines = bridgeDb.readLines();
  if (!lines.size) return '';
  const byId = sessionsById(reg);
  const out = [];
  for (const [line, members] of lines) {
    if (agentFilter && !members.some(m => !m.agent || m.agent === agentFilter)) continue;
    const rows = members.map(m => {
      const r = byId.get(m.member);
      const windowId = m.member.startsWith('local_') ? m.member : ((r && r.canonicalId) || '');
      return { member: m.member, r, account: accountOfWindow(windowId), seen: (r && r.lastSeen) || '' };
    });
    const latest = rows.filter(x => x.seen).sort((x, y) => String(y.seen).localeCompare(String(x.seen)))[0];
    out.push('');
    out.push(`«${line}»   address it as toSession: "${line}"`);
    for (const x of rows) {
      const bits = [];
      if (x.r && x.r.client) bits.push(x.r.client);
      if (x.account) bits.push(`account ${x.account.slice(0, 8)}`);
      if (x.seen) bits.push(ago(x.seen));
      out.push(`   · ${x.member}${bits.length ? `   (${bits.join(', ')})` : ''}${latest && x === latest ? '   ← last active' : ''}`);
    }
  }
  return out.length ? `🧵 LINES OF WORK — ${lines.size}\n${out.join('\n')}` : '';
}

function doLinkSessions(id, a) {
  let result;
  if (!a.remove) {
    const raw = Array.isArray(a.members) ? a.members : String(a.members || '').split(/[,\n]+/);
    for (const m of raw) {
      const no = require('./project-line').linkRefusal(bridgeDb, cardsLib, a.line, m);
      if (no) return fail(id, `link_sessions: ${no}. Nothing was changed.`);
    }
  }
  try {
    result = a.remove
      ? bridgeDb.unlinkSessions(a.line, a.members)
      : bridgeDb.linkSessions(a.line, a.members, normAgent(a.agent) || '');
  } catch (e) {
    return fail(id, `link_sessions: ${e.message}`);
  }
  const roster = (result.members || [])
    .map(m => `   · ${m.member}${m.agent ? `   (${m.agent})` : ''}`).join('\n') || '   (no members left)';
  const notes = [];
  if (a.remove) {
    notes.push(`Removed ${result.removed}.`);
  } else {
    if (result.added && result.added.length) notes.push(`Added: ${result.added.join(', ')}.`);
    if (result.moved && result.moved.length) {
      notes.push('⚠️ Moved from another line: ' +
        result.moved.map(m => `${m.member} (was «${m.from}»)`).join(', ') + '.');
    }
    if (!notes.length) notes.push('Every member given was already on this line.');
  }
  ok(id, `🧵 Line «${result.line}»\n${roster}\n\n${notes.join('\n')}\n\n` +
    `Address the whole line with toSession: "${result.line}". Keep signing with your own label.`);
}

function doListSessions(id, a) {
  const reg = readReg();
  const keys = Object.keys(reg);
  if (!keys.length) return ok(id, 'Session registry is empty.');
  const agent = normAgent(a.agent);
  const rows = keys
    .filter(k => !agent || reg[k].agent === agent)
    .sort((x, y) => String(reg[y].lastSeen || '').localeCompare(String(reg[x].lastSeen || '')))
    .map(k => {
      const r = reg[k];
      const contacts = Object.keys(r.contacts || {});
      return `👤 ${k}` +
             (r.title ? `   «${r.title}»` : '') + '\n' +
             // Both, always: the label is what a human reads, the canonical id
             // is what actually addresses the window. Showing only one of them
             // is how a mistyped label became a session of its own.
             (r.canonicalId ? `   id: ${r.canonicalId}${r.client ? `   (${r.client})` : ''}\n` : '') +
             (r.cwd ? `   cwd: ${r.cwd}\n` : '') +
             (lineOfSession(r) ? `   line: ${lineOfSession(r)}\n` : '') +
             `   topics: ${r.topics && r.topics.length ? r.topics.join(', ') : '—'}\n` +
             `   last active: ${r.lastSeen ? ago(r.lastSeen) : '?'}` +
             (r.summary ? `\n   summary: ${r.summary}` : '') +
             (contacts.length ? `\n   contacted: ${contacts.join(', ')}` : '');
    });
  const linesText = describeLines(reg, agent);
  ok(id, (linesText ? linesText + '\n\n' : '') +
        `🗂️ SESSION REGISTRY — ${rows.length}\n\n${rows.join('\n\n')}\n\n` +
        '🔴 Before opening a NEW session on a topic already investigated, find an existing one ' +
        '(`find_session`) and communicate with it.');
}

function doFindSession(id, a) {
  const q = String(a.query || '').trim().toLowerCase();
  if (!q) return fail(id, 'find_session: empty `query`.');
  const reg = readReg();
  const hits = [];
  for (const k of Object.keys(reg)) {
    const r = reg[k];
    const hay = [k, (r.topics || []).join(' '), r.summary || '', r.knows || '', r.project || '']
      .join(' ').toLowerCase();
    let score = 0;
    for (const w of q.split(/\s+/)) {
      if (w.length >= 3 && hay.includes(w)) score++;
    }
    if (score) hits.push({ k, r, score });
  }
  if (!hits.length) {
    return ok(id, `No sessions found for query "${a.query}".\n` +
      'Topic has not been investigated yet — you may open a new session/branch.');
  }
  hits.sort((x, y) => y.score - x.score || String(y.r.lastSeen || '').localeCompare(String(x.r.lastSeen || '')));
  const rows = hits.slice(0, 8).map(h =>
    `👤 ${h.k}  (score: ${h.score}, active ${h.r.lastSeen ? ago(h.r.lastSeen) : '?'})\n` +
    `   topics: ${(h.r.topics || []).join(', ') || '—'}` +
    (h.r.summary ? `\n   summary: ${h.r.summary}` : ''));
  ok(id, `🔎 Sessions found: ${hits.length}\n\n${rows.join('\n\n')}\n\n` +
        '🔴 Route questions to an existing session when possible: it already retains relevant context.');
}

//

function doSaveCtx(id, a) {
  // Nothing is stored (project-slice.js says why). The answer names the file to
  // write instead, so the agent that still reaches for this tool is not left guessing.
  const s = projectSlice.find(bridgeDb, String(a.sessionId || '').trim());
  fail(id, 'save_session_context stores nothing any more: the state of the work has one home, the project\'s slice, ' +
    'and a second copy on the board drifted away from it. ' +
    (s.folder ? `Rewrite ${s.file}` : 'Rewrite .agents/HANDOFF.md in the project folder') +
    ' (date and who, what is installed, done but uncommitted, in progress with the exact next step, questions for the owner) and commit.' +
    (s.folder && !s.git ? `\n${s.folder} is not a git repository yet: offer the owner \`git init\` first — the slice and the commits are the history.` : ''));
}

function doLoadCtx(id, a) {
  const asked = String(a.line || a.sessionId || '').trim();
  if (a.machine) {
    if (!asked) return fail(id, 'load_session_context: with `machine`, pass `line` — the project folder name on that machine.');
    return void peerLink.ask(a.machine, '/api/peer/slice?project=' + encodeURIComponent(asked)).then(r =>
      ok(id, `📄 Slice of ${r.folder} on machine "${r.machine}", written ${ago(new Date(r.mtime).toISOString())}.` +
        '\nIt describes that machine: its paths, its commits, what is installed there.' + `\n\n───\n\n${r.text}`),
      e => fail(id, 'load_session_context: ' + e.message));
  }
  if (!asked) {
    return fail(id, 'load_session_context: pass `line` (a project folder or its line of work) or `sessionId` (a window of the project).');
  }
  const slice = projectSlice.find(bridgeDb, asked);
  if (slice.text) {
    return ok(id, `📄 Slice of ${slice.folder} — ${slice.file}, written ${ago(new Date(slice.mtime).toISOString())}.` +
      (slice.git ? '' : '\n⚠️ This folder is not a git repository: offer the owner `git init`, the commits are the history.') +
      `\n\n───\n\n${slice.text}`);
  }
  if (slice.folder) {
    return ok(id, `📄 ${slice.folder} has no slice yet (${slice.file}). Write one at the first milestone` +
      (slice.git ? '.' : ', and offer the owner `git init` — this folder is not a git repository.'));
  }
  fail(id, `load_session_context: "${asked}" leads to no project folder. A slice belongs to a project: pass its folder, ` +
    'the line of work named by that folder, or a window opened in it (list_sessions shows them).');
}

function doClear(id, a) {
  ensureDir(ARCHIVE_DIR);
  const r = bridgeDb.clearBoard(a.reason || '', ARCHIVE_DIR, a.scope);
  if (r.error) return fail(id, 'clear_messages: ' + r.error);
  if (!r.count) return ok(id, `Nothing to clear in "${a.scope}".`);
  ok(id, `${r.count} messages of "${a.scope}" archived into ${r.file} and removed from the board.`);
}
