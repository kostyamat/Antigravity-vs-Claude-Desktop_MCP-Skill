// ─────────────────────────────────────────────────────────────────────────────────────────
// 🚀 INSTALL-BRIDGE: Automated Deployment and Configuration of the Agent-Bridge Ecosystem
//
// Performs complete turnkey setup:
//   1. Checks runtime environment (Node.js >= 22.5 for native SQLite, Python 3).
//   2. Creates working directories (root, docs, bodies, archive, backups).
//   3. Initializes SQLite database (agent_bridge.db) with WAL mode.
//   4. Configures Claude Desktop (%APPDATA%\Claude\claude_desktop_config.json).
//   5. Configures Antigravity IDE (~/.gemini/config/mcp_config.json + tool schemas).
//   6. Creates desktop launch shortcut (Agent-Bridge.lnk).
//   7. Adds background server daemon to Windows Startup (Agent-Bridge-Server.lnk).
//   8. Configures bridge settings (bridge_config.json).
// ─────────────────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, spawnSync } = require('child_process');

const SCRIPTS_DIR = path.resolve(__dirname);
const USER_PROFILE = process.env.USERPROFILE || os.homedir();
const APPDATA = process.env.APPDATA || path.join(USER_PROFILE, 'AppData', 'Roaming');

// An update has to be able to say what actually changed. A client holds the MCP
// server it spawned, so "restart Claude Desktop" is worth printing only when the
// server really is new — and worth printing loudly when it is. Printing the same
// four instructions after every run is how people learn to skip all four.
const crypto = require('crypto');

const VERSION = (() => {
  try { return fs.readFileSync(path.join(SCRIPTS_DIR, 'VERSION'), 'utf8').trim(); } catch (_) { return ''; }
})();

function fingerprintFile(rel) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(SCRIPTS_DIR, rel))).digest('hex').slice(0, 16);
  } catch (_) { return ''; }
}

function fingerprintTree(rel) {
  const hash = crypto.createHash('sha256');
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      hash.update(e.name);
      try { hash.update(fs.readFileSync(p)); } catch (_) {}
    }
  };
  walk(path.join(SCRIPTS_DIR, rel));
  return hash.digest('hex').slice(0, 16);
}

// The board listens on the local network so that another machine's board can find it
// and link (peer-link.js). Windows lets nothing in without a rule, and the owner used to
// be told to type one into an administrator console. The installer adds it: one rule,
// this port, private and domain networks only — Windows asks for permission once.
// A machine linked over Tailscale reaches the board through the Tailscale adapter: where Tailscale is
// installed, the port is opened to tailnet addresses only. One rule, kept in tailscale-setup.js.
function ensureTailnetRule() {
  if (process.argv.includes('--no-firewall')) return;
  try { require('./tailscale-setup').ensureTailnetRule(); } catch (_) {}
}

function ensureFirewallRule() {
  if (process.platform !== 'win32' || process.argv.includes('--no-firewall')) return;
  const port = Number(process.env.AGENT_BRIDGE_PORT) || 8787;
  const name = 'Agent Bridge board';
  const has = () => spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + name],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 }).status === 0;
  try {
    if (has()) return void console.log('  ✅ Windows Firewall: the board\'s rule is in place (port ' + port + ', private networks).');
    console.log('  … Windows Firewall: adding one rule so that your other machine can reach the board (port ' + port +
      ', private networks only). Windows will ask for permission.');
    const args = `advfirewall firewall add rule name="${name}" dir=in action=allow protocol=TCP localport=${port} profile=private,domain`;
    spawnSync('powershell', ['-NoProfile', '-Command',
      `Start-Process netsh -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '${args}'`],
      { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    if (has()) console.log('  ✅ Windows Firewall: rule added.');
    else {
      warnCount++;
      console.warn('  ⚠️ Windows Firewall: the rule was not added (permission declined?). Another machine cannot reach this board until it is.');
      console.warn('     Run the installer again and allow it, or in an administrator console: netsh ' + args);
    }
  } catch (e) {
    console.warn('  ⚠️ Windows Firewall: could not check the rule (' + e.message + ').');
  }
}

// A release unpacked beside the bridge the clients were using, not over it
// (takeover.js): its board, documents and settings come here before anything
// below reads them, so this run upgrades that board instead of starting an empty one.
try {
  const takeover = require('./takeover');
  const other = takeover.findOther(SCRIPTS_DIR);
  const was = other ? `An earlier bridge${other.version ? ' (' + other.version + ')' : ''} is installed in ${other.dir}` : '';
  if (other && !takeover.hasBoard(SCRIPTS_DIR)) {
    const t = takeover.take(other.dir, SCRIPTS_DIR);
    console.log(`  ✅ ${was}.`);
    console.log(`     Its board came along: ${t.messages} message(s), ${t.files} file(s), and its settings. The bridge now lives here: ${SCRIPTS_DIR}`);
    console.log('     The old folder was not changed. Delete it once you have looked at the board.');
  } else if (other) {
    console.warn(`  ⚠️ ${was}, and this folder already has a board of its own.`);
    console.warn('     Nothing was merged: the clients will use this folder from now on, and the earlier board stays in its folder.');
  }
} catch (e) {
  console.warn('  ⚠️ An earlier bridge was found, but its board could not be brought here: ' + e.message);
}

const CONFIG_FILE = path.join(SCRIPTS_DIR, 'bridge_config.json');
// An older Claude Code does not know hooks of type "http" and might refuse the whole hooks file for one: there the session is stopped
// by the owner's P0 at the end of its turn only. No `claude` command to ask: the desktop app brings its own, a recent one.
function knowsHttpHooks() {
  try {
    const r = spawnSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, timeout: 20000 });
    const v = /(\d+)\.(\d+)\.(\d+)/.exec(String(r.stdout || ''));
    if (!v) return true;
    const [a, b, c] = v.slice(1).map(Number);
    return a > 2 || (a === 2 && (b > 1 || (b === 1 && c >= 200)));
  } catch (_) { return true; }
}
let previousConfig = {};
try {
  if (fs.existsSync(CONFIG_FILE)) previousConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
} catch (_) { previousConfig = {}; }

// The server and the dashboard are both built from the modules beside them, so
// "did it change" is asked of all of them: a release that touched only the
// routing rules used to leave the old dashboard running.
const modulesPrint = require('./build-print').modulesPrint(SCRIPTS_DIR);
const fingerprints = {
  server: modulesPrint,
  db: fingerprintFile('bridge-db.js'),
  ui: modulesPrint + fingerprintTree('ui'),
  skill: fingerprintTree('skill')
};
const lastTime = previousConfig.installedFingerprints || {};

// Where agreed contracts between applications live. Rooms on the board are where
// they are negotiated; the text both sides shook hands on is filed here, one
// folder per pair of applications. A machine that already keeps such a folder
// names it in bridge_config.json (contractsDir) and it is used as it is.
const CONTRACTS_DIR = previousConfig.contractsDir || path.join(SCRIPTS_DIR, 'contracts');

// Where agents work on anything that is not a project — patching an APK, a
// one-off script — instead of leaving files next to the input, on the device or
// on another drive. A machine that already has such a place names it in
// bridge_config.json (sandboxDir).
const SANDBOX_DIR = previousConfig.sandboxDir || path.join(SCRIPTS_DIR, 'sandbox');
// A machine with a config has been installed on before, whatever that install
// knew about versions. Calling that a first install would be a lie on the one
// line the human reads to decide whether anything of theirs is at risk.
const isFirstInstall = !fs.existsSync(CONFIG_FILE);
// No fingerprint from last time means this is the first run that keeps them —
// every install made before this version. Unknown is not the same as unchanged,
// and guessing "unchanged" would tell exactly those people that an update which
// replaced their server and their skill left them nothing to do.
const changedSince = key => !lastTime[key] || lastTime[key] !== fingerprints[key];
const serverChanged = changedSince('server') || changedSince('db');
const uiChanged = changedSince('ui');
const skillChanged = changedSince('skill');
// A package without a VERSION file — anything built before versions were stamped —
// still deserves an honest answer: if not one fingerprint moved, this is the same
// build being run again, not an update.
const nothingMoved = !serverChanged && !uiChanged && !skillChanged;

let errorCount = 0;
let warnCount = 0;
// Claude Desktop takes its Skill only by hand. Remember where the bundle was
// written so the closing summary can name the one step left to the human.
const claudePlugin = require('./claude-plugin');
let pluginHooks = null; // set in 4b, written into the plugin in 4c

console.log('════════════════════════════════════════════════════════════════');
console.log('🚀 Agent-Bridge' + (VERSION ? ' v' + VERSION : '') + ': Deployment & Setup');
console.log('════════════════════════════════════════════════════════════════');
if (isFirstInstall) {
  console.log('First install on this machine.');
} else if ((VERSION && previousConfig.installedVersion === VERSION) || (!VERSION && nothingMoved)) {
  console.log('Re-running over the same ' + (VERSION ? 'version (' + VERSION + ')' : 'build') + '.');
} else {
  console.log('Updating in place: ' + (previousConfig.installedVersion || 'an earlier build') +
    ' -> ' + (VERSION || 'this build') + '. The board, its documents and your settings are left alone.');
}
console.log('');

// Helper: dynamically discover real Python 3 command
function detectPython() {
  const candidates = [
    { cmd: 'python', verArgs: ['--version'], testArgs: ['-c', 'import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)'], prefix: 'python' },
    { cmd: 'python3', verArgs: ['--version'], testArgs: ['-c', 'import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)'], prefix: 'python3' },
    { cmd: 'py', verArgs: ['-3', '--version'], testArgs: ['-3', '-c', 'import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)'], prefix: 'py -3' }
  ];

  for (const c of candidates) {
    try {
      const test = spawnSync(c.cmd, c.testArgs, { stdio: 'ignore', timeout: 3000 });
      if (test.status === 0) {
        const ver = spawnSync(c.cmd, c.verArgs, { encoding: 'utf8', timeout: 3000 });
        const verStr = ((ver.stdout || '') + (ver.stderr || '')).trim();
        return {
          found: true,
          cmd: c.prefix,
          version: verStr || 'Python 3.x'
        };
      }
    } catch (_) {}
  }
  return { found: false, cmd: null, version: null };
}

// 1. Check Node.js & Python 3
console.log('[1/8] Checking runtime environment...');

const nodeVer = process.version;
const [majorStr, minorStr] = nodeVer.replace(/^v/, '').split('.');
const major = parseInt(majorStr, 10);
const minor = parseInt(minorStr || '0', 10);

let sqliteOk = false;
try {
  require('node:sqlite');
  sqliteOk = true;
} catch (e) {
  sqliteOk = false;
}

if (!sqliteOk || major < 22 || (major === 22 && minor < 5)) {
  console.error(`  ❌ CRITICAL ERROR: Node.js ${nodeVer} does not support native SQLite (node:sqlite)!`);
  console.error(`     Agent-Bridge v2 requires Node.js v22.5.0 or higher for autonomous database operations.`);
  console.error(`     Please update Node.js from https://nodejs.org/ or run: winget install OpenJS.NodeJS.LTS`);
  process.exit(1);
} else {
  console.log(`  ✅ Node.js: ${nodeVer} (native node:sqlite supported).`);
}

const detectedPython = detectPython();
if (detectedPython.found) {
  console.log(`  ✅ Python 3: detected command '${detectedPython.cmd}' (${detectedPython.version}).`);
} else {
  warnCount++;
  console.warn(`  ⚠️ Python 3: NOT found in system (tested commands: python, python3, py -3).`);
  console.warn(`     Background SessionStart hook for Claude Code and watchmen will not function.`);
  console.warn(`     Please install Python 3 from https://www.python.org/ or run: winget install Python.Python.3.12`);
}

// 2. Create directories
console.log('\n[2/8] Creating working directories...');
try {
  const dirs = [
    SCRIPTS_DIR,
    path.join(SCRIPTS_DIR, 'docs'),
    path.join(SCRIPTS_DIR, 'docs', 'sessions'),
    path.join(SCRIPTS_DIR, 'docs', 'archive'),
    path.join(SCRIPTS_DIR, 'agent_bridge_bodies'),
    path.join(SCRIPTS_DIR, 'agent_bridge_archive'),
    path.join(SCRIPTS_DIR, 'agent_bridge_backups'),
    path.join(SCRIPTS_DIR, 'skill', 'agent-bridge')
  ];
  for (const d of dirs) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
      console.log(`  + Created: ${d}`);
    }
  }
  if (!fs.existsSync(CONTRACTS_DIR)) fs.mkdirSync(CONTRACTS_DIR, { recursive: true });
  const contractsReadme = path.join(CONTRACTS_DIR, 'README.md');
  if (!fs.existsSync(contractsReadme)) {
    fs.copyFileSync(path.join(SCRIPTS_DIR, 'templates', 'CONTRACTS_README.md'), contractsReadme);
  }
  console.log(`  ✅ Contracts between applications: ${CONTRACTS_DIR}`);
  if (!fs.existsSync(SANDBOX_DIR)) fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  const sandboxReadme = path.join(SANDBOX_DIR, 'README.md');
  if (!fs.existsSync(sandboxReadme)) {
    fs.copyFileSync(path.join(SCRIPTS_DIR, 'templates', 'SANDBOX_README.md'), sandboxReadme);
  }
  console.log(`  ✅ Sandbox for work outside projects: ${SANDBOX_DIR}`);
  console.log('  ✅ Working directories ready.');
} catch (e) {
  errorCount++;
  console.error(`  ❌ Error creating directories: ${e.message}`);
}

// 3. Initialize SQLite database
console.log('\n[3/8] Initializing agent_bridge.db SQLite database...');
try {
  const bridgeDb = require('./bridge-db');
  const db = bridgeDb.getDb();
  const status = bridgeDb.getBoardStatus();
  console.log(`  ✅ SQLite database ready (total messages: ${status.total}, latest id: ${status.maxId})`);
} catch (e) {
  errorCount++;
  console.error(`  ❌ Database initialization error: ${e.message}`);
}

// Boards from releases before rooms hold one undivided feed. Sort it into rooms
// once — by the pairs of windows that talked — and remember that it was done,
// so a later run never rebuilds rooms the owner has since removed.
let roomsFromHistoryDone = previousConfig.roomsFromHistory || null;
if (!roomsFromHistoryDone) {
  try {
    const { roomsFromHistory } = require('./history-rooms');
    const r = roomsFromHistory(require('./bridge-db'), require('./cards'));
    roomsFromHistoryDone = Object.assign({ at: new Date().toISOString() }, r);
    if (r.skipped) {
      console.log(`  ✅ Rooms: nothing to sort (${r.skipped}).`);
    } else if (r.rooms) {
      console.log(`  ✅ Rooms: history sorted into ${r.rooms} room(s) — ${r.messages} messages and ` +
        `${r.docs} document(s) moved in, ${r.leftOnSquare} message(s) stay on the Square.`);
    } else {
      console.log('  ✅ Rooms: no conversation in the history is long enough for a room; all of it stays on the Square.');
    }
  } catch (e) {
    roomsFromHistoryDone = null;   // try again on the next run
    console.warn(`  ⚠️ Rooms were not built from history (${e.message}); the board works, everything is on the Square.`);
  }
}

// 4. Configure Claude Desktop
console.log('\n[4/8] Configuring MCP for Claude Desktop...');
// The app has moved its data folder more than once, and reads its MCP servers
// from wherever it lives now: claude-home.js knows the candidates. Every file
// that exists is brought up to date; when none does, the classic one is made.
const claudeHome = require('./claude-home');
{
  const all = claudeHome.desktopConfigFiles();
  const present = all.filter(f => fs.existsSync(f));
  const targets = present.length ? present : all.slice(-1);
  const targetMcp = path.join(SCRIPTS_DIR, 'agent-bridge-mcp.js');
  for (const claudeConfigPath of targets) {
    try {
      let claudeCfg = {}, parsed = true;
      if (fs.existsSync(claudeConfigPath)) {
        try {
          claudeCfg = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8').replace(/^\uFEFF/, '')) || {};
        } catch (e) {
          parsed = false;
        }
      }
      if (!parsed) {
        warnCount++;
        console.warn(`  ⚠️ ${claudeConfigPath} contains invalid JSON — NOT overwriting.`);
        console.warn('     Please fix the file or add agent-bridge manually.');
        continue;
      }
      if (!claudeCfg.mcpServers) claudeCfg.mcpServers = {};
      const currMcp = claudeCfg.mcpServers['agent-bridge'];
      const needsUpdate = !currMcp ||
        currMcp.command !== process.execPath ||
        !currMcp.args ||
        currMcp.args[0] !== targetMcp;

      if (needsUpdate) {
        claudeCfg.mcpServers['agent-bridge'] = {
          command: process.execPath,
          args: [targetMcp]
        };
        const claudeDir = path.dirname(claudeConfigPath);
        if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true });
        if (fs.existsSync(claudeConfigPath)) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          fs.copyFileSync(claudeConfigPath, `${claudeConfigPath}.bak-${stamp}`);
        }
        fs.writeFileSync(claudeConfigPath, JSON.stringify(claudeCfg, null, 2), 'utf8');
        console.log(`  ✅ Claude Desktop configured (${claudeConfigPath})`);
      } else {
        console.log(`  ✅ Claude Desktop configuration is up to date (${claudeConfigPath})`);
      }
    } catch (e) {
      errorCount++;
      console.error(`  ❌ Failed to update Claude configuration (${claudeConfigPath}): ${e.message}`);
    }
  }
  const roots = claudeHome.dataRoots();
  if (roots.length) console.log(`  ✅ Claude Desktop data found: ${roots.join('; ')}`);
  else console.log('  ℹ️ Claude Desktop has no data folder yet; its windows appear on the board once it has run.');
}

// 4b. Configure SessionStart hook for Claude Code
console.log('\n[4b/8] Claude Code hooks: one plugin instead of settings.json...');
try {
  const briefSource = path.join(SCRIPTS_DIR, 'skill', 'agent-bridge', 'board_brief.py');
  const briefTarget = path.join(SCRIPTS_DIR, 'board_brief.py');
  if (fs.existsSync(briefSource) && path.resolve(briefSource) !== path.resolve(briefTarget)) {
    fs.copyFileSync(briefSource, briefTarget);
    console.log(`  + Copied board_brief.py to ${briefTarget}`);
  }

  if (!detectedPython.found) {
    warnCount++;
    console.warn('  ⚠️ Python 3 not found: Claude Code SessionStart hook and background watchmen will not function.');
    console.warn('     Please install Python 3 (https://www.python.org/) and re-run the installer.');
  }

  const pyCmd = detectedPython.found ? detectedPython.cmd : 'python';
  // The board's hooks live in the agent-bridge plugin (claude-plugin.js), which
  // is written beside the skill in step 4c. Here only the copies earlier
  // installs put into settings.json are taken out, or every hook would run twice.
  pluginHooks = claudePlugin.bridgeHooks({ nodeExe: process.execPath, scriptsDir: SCRIPTS_DIR, pyCmd,
    ...(() => { try { const c = require('./config-file').readNow(CONFIG_FILE); return { port: c.uiPort, stepPort: c.stepPort }; } catch (_) { return { port: 8787 }; } })(), steps: knowsHttpHooks() });

  const claudeSettingsPath = path.join(USER_PROFILE, '.claude', 'settings.json');
  let settings = null;
  if (fs.existsSync(claudeSettingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8')) || {};
    } catch (e) {
      warnCount++;
      console.warn('  ⚠️ settings.json cannot be read (invalid JSON) — NOT modifying.');
      console.warn('     If it still holds bridge hooks (board_brief, bridge-hook.js, pre/after_compact), remove them by hand:');
      console.warn('     the plugin runs them now, and a second copy runs every hook twice.');
    }
  }
  if (settings) {
    const removed = claudePlugin.stripFromSettings(settings, pluginHooks);
    if (removed.length) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(claudeSettingsPath, `${claudeSettingsPath}.bak-${stamp}`);
      fs.writeFileSync(claudeSettingsPath, JSON.stringify(settings, null, 2), 'utf8');
      for (const r of removed) console.log(`  ✅ Moved to the plugin, removed from settings.json: ${r}`);
    } else {
      console.log('  ✅ settings.json holds no bridge hooks: the plugin carries them.');
    }
  }
} catch (e) {
  warnCount++;
  console.error(`  ⚠️ Failed to configure SessionStart hook: ${e.message}`);
}

// 4e. One board for every account: projects, pairs, and what each account still holds apart
console.log('\n[4e/8] One environment for every account...');
try {
  const bridgeDb = require('./bridge-db');
  const cardsLib = require('./cards');
  const projectLine = require('./project-line');
  const dbBackup = require('./db-backup');
  const router = require('./room-routing').createRouter(bridgeDb, cardsLib);
  const rules = require('./board-rules').createRules(bridgeDb, cardsLib, router);

  // Before anything is rewritten: a copy of the board as it is.
  try { console.log(`  ✅ Board database snapshot: ${dbBackup.snapshot(bridgeDb, SCRIPTS_DIR)}`); }
  catch (e) { warnCount++; console.warn(`  ⚠️ Board snapshot failed (${e.message}); nothing below is destructive.`); }

  // Rooms built around the id of one run of a window get the window itself.
  for (const r of projectLine.adoptRunIds(bridgeDb, cardsLib)) {
    console.log(`  ✅ Room member ${r.from.slice(0, 8)}… is the window "${r.name}" — fixed.`);
  }
  // Every Claude window joins the line of the folder it is opened in.
  const by = new Map();
  for (const l of projectLine.adoptAll(bridgeDb, cardsLib)) by.set(l.line, (by.get(l.line) || 0) + 1);
  try { ensureFirewallRule(); } catch (_) {}
  try { ensureTailnetRule(); } catch (_) {}
  // The lead of a pair is its project, never one window of it.
  try { projectLine.leadsToProjects(bridgeDb); } catch (_) {}
  // A helper is tied to its lead by the pair, not by sitting on the lead's line.
  try {
    const off = projectLine.unseatHelpers(bridgeDb);
    if (off.length) console.log(`  ✅ ${off.length} helper(s) taken off their lead's line: a helper is not its lead.`);
  } catch (_) {}
  // A window the owner archived is not on the board.
  try { projectLine.dropArchived(bridgeDb, cardsLib); } catch (_) {}
  for (const [line, n] of by) console.log(`  ✅ Project "${projectLine.projectName(line) || line}": ${n} window(s) are now one participant.`);
  if (!by.size) console.log('  ✅ Projects: every window already answers for its project folder.');

  // Pairs are not made here any more: a room of one project and one Antigravity
  // window is not by itself a pair (set_helper records one; see board-rules.js).

  // What still differs between accounts, and what does not.
  const accounts = cardsLib.claudeAccounts();
  const globalMd = path.join(USER_PROFILE, '.claude', 'CLAUDE.md');
  console.log(`  ✅ Claude accounts on this machine: ${accounts.length}. They share one settings folder (${path.join(USER_PROFILE, '.claude')}): ` +
    `hooks, skills on disk${fs.existsSync(globalMd) ? ' and the global CLAUDE.md' : ''} are the same file for all of them.`);
  const { staleAccountSkills } = require('./window-brief');
  const emails = cardsLib.accountEmails();
  let staleAny = false;
  for (const acct of [...new Set(claudeHome.accountSkillDirs().map(x => x.account))]) {
    const stale = staleAccountSkills(acct);
    if (!stale.length) continue;
    staleAny = true;
    warnCount++;
    console.warn(`  ⚠️ Account ${emails[acct] || acct.slice(0, 8)} holds its own uploaded copies of: ${stale.join(', ')}.`);
  }
  if (staleAny) {
    console.warn('     Uploaded copies (Settings → Capabilities → Skills) are frozen per account, and Claude Code sees them');
    console.warn('     beside the current ones on disk. Nothing needs uploading any more — the chat app reads the installed');
    console.warn('     skills through the board server — so delete these uploaded copies in each account, once.');
  }
} catch (e) {
  warnCount++;
  console.warn(`  ⚠️ Could not finish the account check: ${e.message}`);
}

// 4f. The board in Claude's own interface: a Claude Code mod, installed once for every session of the account
console.log('\n[4f/8] Claude Code mod (the board beside the chat)...');
if (process.argv.includes('--no-mods')) {
  console.log('  - Skipped (--no-mods).');
} else {
  try {
    const r = require('./mods-install').install(SCRIPTS_DIR);
    if (r.state === 'failed') warnCount++;
  } catch (e) {
    warnCount++;
    console.warn(`  ⚠️ The Claude mod step failed (${e.message}); the rest of the install is not affected.`);
  }
}

// 4c. Install the Skill into every agent's skill directory
console.log('');
console.log('[4c/8] Installing the Skills for Claude Code and Antigravity...');

// Documentation in this repository refers to the bridge home through the
// {{BRIDGE_HOME}} placeholders, so no machine's absolute path is ever
// published. The installed copies get the real path written in, because an
// agent reading its skill folder needs a path it can actually run.
const BRIDGE_HOME_POSIX = SCRIPTS_DIR.split(path.sep).join('/');
function materialise(text) {
  return text
    .split('{{BRIDGE_HOME_POSIX}}').join(BRIDGE_HOME_POSIX)
    .split('{{BRIDGE_HOME}}').join(SCRIPTS_DIR)
    .split('{{CONTRACTS_DIR}}').join(CONTRACTS_DIR)
    .split('{{SANDBOX_DIR}}').join(SANDBOX_DIR);
}

const BS = String.fromCharCode(92);
function vbsStr(s) {
  return '"' + String(s).split('"').join('""') + '"';
}

// Windows shell folders are not where a profile path suggests. OneDrive moves
// the Desktop into its own tree, and a localized Windows names it in the user's
// language — Escritorio, Bureau, Schreibtisch. WScript.Shell and User Shell Folders
// registry resolve the real folder so shortcuts and skill bundles land where the
// user actually sees them.
function resolveSpecialFolder(specialFolder) {
  try {
    const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
    const regOut = execSync('reg query "' + regKey + '" /v ' + specialFolder, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const match = regOut.match(new RegExp(specialFolder + '\\s+REG_[^\\s]+\\s+(.+)', 'i'));
    if (match && match[1]) {
      let resolved = match[1].trim().replace(/%([^%]+)%/g, function (_, v) { return process.env[v] || ''; });
      if (fs.existsSync(resolved)) return resolved;
    }
  } catch (_) {}

  const lines = [
    'Set WshShell = CreateObject("WScript.Shell")',
    'folder = WshShell.SpecialFolders(' + vbsStr(specialFolder) + ')',
    'If folder = "" Then',
    '  WScript.Echo "UNRESOLVED"',
    '  WScript.Quit 1',
    'End If',
    'WScript.Echo folder'
  ];
  const tmpVbs = path.join(SCRIPTS_DIR, '_tmp_folder_' + specialFolder + '.vbs');
  try {
    fs.writeFileSync(tmpVbs, lines.join('\r\n'), 'utf8');
    const out = execSync('cscript //nologo "' + tmpVbs + '"', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out && out !== 'UNRESOLVED' && fs.existsSync(out)) return out;
  } catch (_) {}
  finally {
    try { fs.unlinkSync(tmpVbs); } catch (_) {}
  }

  const fallback = path.join(USER_PROFILE, specialFolder);
  return fs.existsSync(fallback) ? fallback : null;
}

const TEXT_EXT = ['.md', '.py', '.json', '.txt', '.cmd', '.ps1'];
// A skill folder holds instructions and scripts, never archives. One left
// beside them is copied into every agent's skill directory and then packed
// into the Claude Desktop bundle — a zip inside a zip inside a skill.
const SKIP_EXT = ['.zip', '.7z', '.rar', '.tar', '.gz'];
function isText(name) {
  const lower = name.toLowerCase();
  return TEXT_EXT.some(function (e) { return lower.endsWith(e); });
}

function copySkillTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  let n = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (path.resolve(src) === path.resolve(dst)) continue;
    if (entry.isDirectory()) { n += copySkillTree(src, dst); continue; }
    if (SKIP_EXT.some(function (e) { return entry.name.toLowerCase().endsWith(e); })) continue;
    if (isText(entry.name)) {
      fs.writeFileSync(dst, materialise(fs.readFileSync(src, 'utf8')), 'utf8');
    } else {
      fs.copyFileSync(src, dst);
    }
    n++;
  }
  return n;
}

// copySkillTree overwrites and adds, but it never removes. A file dropped
// from the package would otherwise survive forever in an agent's skill
// folder, which is how an installed PROTOCOL.md once ended up hundreds of
// lines behind the working one. pruneSkillTree deletes what the source no
// longer has.
//
// It is deliberately paranoid. A bug in here must not be able to wipe a
// user's skills directory, so it refuses to run unless the source really
// looks like the package, and every single deletion is checked to fall
// inside the agent-bridge folder that was just written.
function isInside(root, candidate) {
  const rel = path.relative(root, path.resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function pruneOrphans(srcDir, dstDir, root) {
  let removed = 0;
  let entries;
  try {
    entries = fs.readdirSync(dstDir, { withFileTypes: true });
  } catch (e) {
    return removed; // nothing installed here, or unreadable: leave it alone
  }
  for (const entry of entries) {
    const dst = path.join(dstDir, entry.name);
    const src = path.join(srcDir, entry.name);
    if (!isInside(root, dst)) continue; // never step outside the skill folder
    let srcStat = null;
    try { srcStat = fs.statSync(src); } catch (e) { srcStat = null; }
    // A name that changed kind (file <-> directory) counts as orphaned too:
    // copySkillTree cannot write a file over a directory.
    if (srcStat && srcStat.isDirectory() === entry.isDirectory()) {
      if (entry.isDirectory()) removed += pruneOrphans(src, dst, root);
      continue;
    }
    fs.rmSync(dst, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

function pruneSkillTree(srcDir, dstDir) {
  const root = path.resolve(dstDir);
  // Only ever the agent-bridge skill folder itself, never a parent of it and
  // never a drive root.
  if (!['agent-bridge', 'agent-workflow'].includes(path.basename(root).toLowerCase())) return 0;
  if (path.dirname(root) === root) return 0;
  // An empty or unreadable source is a broken checkout, not an instruction to
  // delete the installed skill.
  let sourceEntries;
  try { sourceEntries = fs.readdirSync(srcDir); } catch (e) { return 0; }
  if (sourceEntries.length === 0) return 0;
  if (!fs.existsSync(path.join(srcDir, 'SKILL.md'))) return 0;
  return pruneOrphans(srcDir, root, root);
}

// Every folder under skill/ is one skill: agent-bridge (the board) and
// agent-workflow (how to work on a project without losing state or wasting
// tokens). Each goes to the same places and gets its own Claude Desktop archive.
const SKILL_ROOT = path.join(SCRIPTS_DIR, 'skill');
const skillNames = (() => {
  try {
    return fs.readdirSync(SKILL_ROOT).filter(n => fs.existsSync(path.join(SKILL_ROOT, n, 'SKILL.md'))).sort();
  } catch (_) { return []; }
})();

// The Claude chat app has no skills folder on disk. It used to get a zip of each
// skill to upload by hand; an uploaded copy is frozen per account and is seen by
// Claude Code too, so the copies drifted from the disk. The chat now reads the
// installed skills through the board's MCP server (read_skill, skill-reader.js):
// nothing to build, nothing to upload. Archives an older install left behind are
// removed, so nobody uploads a stale one.
function removeOldBundles() {
  const names = ['Claude_skill_bridge.zip', 'Claude_skill_workflow.zip', 'agent-bridge-skill.zip', 'skill_bridge.zip'];
  const dirs = [path.join(SCRIPTS_DIR, 'sharing'), resolveSpecialFolder('Desktop'), path.join(USER_PROFILE, 'Desktop')].filter(Boolean);
  let n = 0;
  for (const d of new Set(dirs)) for (const z of names) {
    try { fs.unlinkSync(path.join(d, z)); n++; } catch (_) {}
  }
  return n;
}

if (!skillNames.length) {
  warnCount++;
  console.warn('  Not found: ' + SKILL_ROOT + ' holds no skill — nothing installed.');
}
for (const skillName of skillNames) {
  const skillSourceDir = path.join(SKILL_ROOT, skillName);
  const skillTargets = [
    { name: 'Claude Code', dir: path.join(USER_PROFILE, '.claude', 'skills', skillName) },
    { name: 'Antigravity', dir: path.join(USER_PROFILE, '.gemini', 'config', 'skills', skillName) }
  ];
  console.log('  ' + skillName + ':');
  for (const target of skillTargets) {
    try {
      const n = copySkillTree(skillSourceDir, target.dir);
      const stale = pruneSkillTree(skillSourceDir, target.dir);
      console.log('  + ' + target.name + ': ' + n + ' files -> ' + target.dir +
        (stale ? ' (' + stale + ' stale removed)' : ''));
    } catch (e) {
      warnCount++;
      console.warn('  ' + target.dir + ': ' + e.message);
    }
  }
}
try {
  const gone = removeOldBundles();
  console.log('  + Claude chat app: reads these skills through the board server (read_skill), nothing to upload' +
    (gone ? ' (' + gone + ' old upload archive' + (gone > 1 ? 's' : '') + ' removed)' : '') + '.');
} catch (_) {}

// The installed Claude Code copy of the agent-bridge skill becomes the plugin
// agent-bridge@skills-dir: its manifest and hooks.json are written after the
// copy and the prune above, which would otherwise delete them as strangers.
if (pluginHooks) {
  const pluginDir = path.join(USER_PROFILE, '.claude', 'skills', claudePlugin.PLUGIN_NAME);
  try {
    const w = claudePlugin.writePlugin(pluginDir, pluginHooks, VERSION);
    console.log('  ✅ Claude Code plugin ' + claudePlugin.PLUGIN_NAME + '@skills-dir ' +
      (w.manifest || w.hooks ? 'written' : 'up to date') + ': ' + pluginHooks.length + ' hooks + the skill, one switch.');
    console.log('     Off: claude plugin disable ' + claudePlugin.PLUGIN_NAME + '@skills-dir   On: claude plugin enable ' + claudePlugin.PLUGIN_NAME + '@skills-dir');
    if (w.manifest || w.hooks) console.log('     Open Claude Code sessions pick it up on /reload-plugins or a restart.');
  } catch (e) {
    warnCount++;
    console.warn('  ⚠️ Claude Code plugin not written (' + e.message + '): the board hooks are not active.');
  }
}

// 4d. Guards: git hooks that keep history clean, and commands agents may not run.
console.log('\n[4d/8] Installing guards (git hooks, destructive commands)...');
try {
  const guards = require('./install-guards');
  const h = guards.installGitHooks(path.join(SCRIPTS_DIR, 'git-hooks'));
  if (!h.ok) {
    warnCount++;
    console.warn('  ⚠️ Git hooks not installed: ' + h.why);
  } else if (h.state === 'kept yours') {
    console.log('  ✅ Git hooks: your own global hooks stay (' + h.path + ').');
    console.log('     The bridge hooks are in ' + h.ours + ' if you want to call them from yours.');
  } else {
    console.log('  ✅ Git hooks ' + h.state + ': ' + h.path);
  }
  const d = guards.installDenyList(path.join(USER_PROFILE, '.claude', 'settings.json'));
  if (!d.ok) {
    warnCount++;
    console.warn('  ⚠️ Claude Code deny list not installed: ' + d.why);
  } else {
    console.log('  ✅ Claude Code: destructive commands denied' + (d.added ? ' (' + d.added + ' rules added)' : ' (up to date)'));
  }
  const ch = guards.installClaudeGuardHook(path.join(USER_PROFILE, '.claude', 'settings.json'), process.execPath, SCRIPTS_DIR);
  if (!ch.ok) { warnCount++; console.warn('  ⚠️ Claude Code guard hook not installed: ' + ch.why); }
  else console.log('  ✅ Claude Code: command guard hook ' + (ch.changed ? 'installed' : 'up to date') + ' (PreToolUse on Bash and PowerShell)');
  // What the guard answers for a command it has nothing against: "ask" (the
  // default) or "allow" — bridge_config.json, geminiSafeCommands.
  const g = guards.installGeminiPlugin(path.join(USER_PROFILE, '.gemini', 'config'), SCRIPTS_DIR, process.execPath,
    SANDBOX_DIR, previousConfig.geminiSafeCommands);
  console.log('  ✅ Antigravity: plugin with the command guard ' + (g.changed ? 'installed' : 'up to date') + ' -> ' + g.dir);
  console.log('     Safe commands: ' + (previousConfig.geminiSafeCommands === 'allow' ? 'allowed' : 'Antigravity asks (set geminiSafeCommands to "allow" to run them without asking)'));
} catch (e) {
  warnCount++;
  console.warn('  ⚠️ Guards not installed: ' + e.message);
}

// 5. Configure Antigravity IDE
// The page's language (optional): `--language uk` has the board's page translated once, here, by the person's own
// cheap model (ui-locale.js), and chooses it. Without the flag the page stays as it is (English, or what was chosen).
{
  const li = process.argv.indexOf('--language');
  const lang = li > 0 ? String(process.argv[li + 1] || '').toLowerCase() : '';
  if (lang) {
    console.log('\n[4h/8] Language of the board\'s page: ' + lang + '...');
    try {
      const ui = require('./ui-locale');
      if (lang === 'en') { require('./settings').set('uiLanguage', 'en'); console.log('  ✅ English.'); }
      else if (!ui.valid(lang)) console.log('  ⚠️ Unknown language "' + lang + '". One of: ' + ui.LANGS.join(', '));
      else {
        // Its own process: the translation is asynchronous and may take a few minutes; its lines are shown as they come.
        const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'ui-locale.js'), '--lang', lang], { stdio: 'inherit', timeout: 15 * 60000, windowsHide: true });
        if (r.status === 0) { require('./settings').set('uiLanguage', lang); console.log('  Reload the board\'s page to see it.'); }
        else console.log('  ⚠️ The page was not translated. Choose the language later on the board\'s Settings tab, or run: node ui-locale.js --lang ' + lang);
      }
    } catch (e) { console.log('  ⚠️ The page was not translated: ' + e.message); }
  }
}
// Optional, and only with the person's consent: speech to text on this machine for the board's microphone button.
console.log('\n[4g/8] Local dictation (optional)...');
try {
  let chosen = false;
  try { chosen = String(JSON.parse(fs.readFileSync(path.join(__dirname, 'bridge_config.json'), 'utf8')).dictationEngine || '') === 'whisper'; } catch (_) {}
  require('./dictation-install').step({ want: process.argv.includes('--dictation') || chosen, log: console.log });
} catch (e) {
  console.warn(`  ⚠️ Local dictation step failed: ${e.message}`);
}

console.log('\n[5/8] Configuring MCP for Antigravity IDE...');
const antiMcpConfigPath = path.join(USER_PROFILE, '.gemini', 'config', 'mcp_config.json');
try {
  let antiCfg = {}, parsed = true;
  if (fs.existsSync(antiMcpConfigPath)) {
    try {
      antiCfg = JSON.parse(fs.readFileSync(antiMcpConfigPath, 'utf8')) || {};
    } catch (e) {
      parsed = false;
    }
  }
  if (!parsed) {
    warnCount++;
    console.warn(`  ⚠️ ${antiMcpConfigPath} contains invalid JSON — NOT overwriting.`);
  } else {
    if (!antiCfg.mcpServers) antiCfg.mcpServers = {};
    const targetMcp = path.join(SCRIPTS_DIR, 'agent-bridge-mcp.js');
    const currMcp = antiCfg.mcpServers['agent-bridge'];
    const needsUpdate = !currMcp ||
      currMcp.command !== process.execPath ||
      !currMcp.args ||
      currMcp.args[0] !== targetMcp;

    if (needsUpdate) {
      antiCfg.mcpServers['agent-bridge'] = {
        command: process.execPath,
        args: [targetMcp]
      };
      const mcpConfigDir = path.dirname(antiMcpConfigPath);
      if (!fs.existsSync(mcpConfigDir)) fs.mkdirSync(mcpConfigDir, { recursive: true });
      if (fs.existsSync(antiMcpConfigPath)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(antiMcpConfigPath, `${antiMcpConfigPath}.bak-${stamp}`);
      }
      fs.writeFileSync(antiMcpConfigPath, JSON.stringify(antiCfg, null, 2), 'utf8');
      console.log(`  ✅ Antigravity MCP runner configured (${antiMcpConfigPath})`);
    } else {
      console.log(`  ✅ Antigravity MCP runner configuration is up to date (${antiMcpConfigPath})`);
    }
  }

  // Tool schemas are not written here. Antigravity asks the server for them and
  // caches what it gets in ~/.gemini/antigravity/mcp/agent-bridge/, so they are
  // always the server's own. A hand-kept list here once drifted from the server
  // and still told agents to acknowledge every task.
} catch (e) {
  errorCount++;
  console.error(`  ❌ Failed to configure Antigravity MCP: ${e.message}`);
}

// Shortcut helpers.
//
// Windows shell folders are not where a profile path suggests. OneDrive moves
// the Desktop into its own tree, and a localized Windows names it in the user's
// language — Escritorio, Bureau, Schreibtisch. WScript.Shell and User Shell Folders
// registry resolve the real folder so shortcuts land where the user actually sees them.
//
// Note also that VBScript has no backslash escape: doubling separators the way
// a C-like language needs produces a literally doubled path in the shortcut.
// The only character that needs escaping inside a VBS string is the quote.
function createShortcut(specialFolder, linkName, targetVbs, description) {
  const folder = resolveSpecialFolder(specialFolder);
  if (!folder) throw new Error('Windows did not resolve the ' + specialFolder + ' folder');
  const lnkPath = path.join(folder, linkName);
  const lines = [
    'Set WshShell = CreateObject("WScript.Shell")',
    'Set lnk = WshShell.CreateShortcut(' + vbsStr(lnkPath) + ')',
    'lnk.TargetPath = ' + vbsStr('wscript.exe'),
    'lnk.Arguments = ' + vbsStr('"' + targetVbs + '"'),
    'lnk.WorkingDirectory = ' + vbsStr(SCRIPTS_DIR),
    'lnk.Description = ' + vbsStr(description),
    'lnk.Save',
    'WScript.Echo ' + vbsStr(lnkPath)
  ];
  const tmpVbs = path.join(SCRIPTS_DIR, '_tmp_shortcut_' + specialFolder + '.vbs');
  fs.writeFileSync(tmpVbs, lines.join('\r\n'), 'utf8');
  try {
    const out = execSync('cscript //nologo "' + tmpVbs + '"', { encoding: 'utf8' }).trim();
    if (!out) throw new Error('Failed to create shortcut at ' + lnkPath);
    return out;
  } finally {
    try { fs.unlinkSync(tmpVbs); } catch (_) {}
  }
}

// The command `claude-acct`: the Claude CLI started as the account the desktop app is
// signed in to (claude-accounts.js). Put beside `claude` itself, where the PATH already
// looks; on a machine where the CLI is not installed there, nothing is written.
try {
  const bin = path.join(USER_PROFILE, '.local', 'bin');
  if (fs.existsSync(path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude'))) {
    const js = path.join(SCRIPTS_DIR, 'claude-accounts.js');
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(bin, 'claude-acct.cmd'), `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`);
    }
    fs.writeFileSync(path.join(bin, 'claude-acct'), `#!/bin/sh\nexec node "${js.split(path.sep).join('/')}" "$@"\n`, { mode: 0o755 });
    console.log('  ✅ Command claude-acct installed beside claude: the CLI as the account the desktop app uses now.');
    console.log('     Once per account: claude-acct --accounts login');
  }
} catch (e) {
  warnCount++;
  console.warn(`  ⚠️ claude-acct was not installed (${e.message}).`);
}

// 6. Create Desktop shortcut
console.log('');
console.log('[6/8] Creating Desktop shortcut...');
try {
  const created = createShortcut(
    'Desktop', 'Agent-Bridge.lnk',
    path.join(SCRIPTS_DIR, 'open-board.vbs'),
    'Agent-Bridge: Cross-Agent & Human Collaborative Board');
  console.log('  + ' + created);

  // An install that guessed the folder may have left a shortcut in the profile
  // directory. It is invisible when the Desktop is redirected, so clean it up
  // or warn if unlinking fails.
  const guessed = path.join(USER_PROFILE, 'Desktop', 'Agent-Bridge.lnk');
  if (path.resolve(guessed) !== path.resolve(created) && fs.existsSync(guessed)) {
    try {
      fs.unlinkSync(guessed);
      console.log('  - Removed stale shortcut from unredirected profile Desktop: ' + guessed);
    } catch (_) {
      warnCount++;
      console.warn('  Note: an older shortcut remains at ' + guessed);
      console.warn('        Your Desktop is redirected, so that one is not the icon you see. Delete it.');
    }
  }
} catch (e) {
  warnCount++;
  console.error('  Failed to create Desktop shortcut: ' + e.message);
}

// 7. Add background daemon to Windows Startup
console.log('');
console.log('[7/8] Adding background daemon to Windows Startup...');
try {
  const created = createShortcut(
    'Startup', 'Agent-Bridge-Server.lnk',
    path.join(SCRIPTS_DIR, 'board-ui-hidden.vbs'),
    'Agent-Bridge Server Background Daemon');
  console.log('  + ' + created);
} catch (e) {
  warnCount++;
  console.error('  Failed to configure Startup: ' + e.message);
}

// 8. Bridge configuration
console.log('\n[8/8] Verifying bridge_config.json...');
const configPath = path.join(SCRIPTS_DIR, 'bridge_config.json');
try {
  const configFile = require('./config-file');
  const base = { adminName: '', agents: ['Claude', 'Gemini'], ringOnP0: true, uiPort: 8787, language: 'en' };
  const before = configFile.readNow(configPath);
  const cfg = Object.assign({}, base, before);
  // Remembered so the next run can tell an update from a re-run, and name what moved.
  cfg.installedVersion = VERSION || cfg.installedVersion || '';
  cfg.installedAt = new Date().toISOString();
  cfg.installedFingerprints = fingerprints;
  cfg.contractsDir = CONTRACTS_DIR;
  cfg.sandboxDir = SANDBOX_DIR;
  if (roomsFromHistoryDone) cfg.roomsFromHistory = roomsFromHistoryDone;
  configFile.patch(configPath, configFile.changed(JSON.stringify(before), cfg));
  console.log(`  ✅ Config saved (Administrator: ${cfg.adminName || 'Not configured'}, Port: ${cfg.uiPort}` +
    (cfg.installedVersion ? `, version ${cfg.installedVersion}` : '') + ')');
} catch (e) {
  errorCount++;
  console.error(`  ❌ Configuration error: ${e.message}`);
}

// Only what this run actually changed. On a re-run that moved nothing, the honest
// output is that there is nothing to do — and that is what makes the times it does
// ask for something worth reading.
function printNextSteps() {
  const steps = [];
  if (isFirstInstall || serverChanged) {
    steps.push([
      'Restart Claude Desktop and Antigravity.',
      '   A client holds the MCP server it spawned, so both are still running the',
      '   previous one; nothing new reaches their tools until they restart.'
    ]);
  }
  if (!steps.length) {
    console.log('• Nothing is left to do by hand: no part that needs your help changed.');
    return;
  }
  console.log('• Left for you:');
  steps.forEach((lines, i) => {
    console.log('   ' + (i + 1) + '. ' + lines[0]);
    lines.slice(1).forEach(l => console.log('   ' + l));
  });
}

// The dashboard is ours, not the human's application, so when its code changes we
// restart it instead of asking. A client holding a conversation is a different
// matter and is only ever asked for.
function restartDashboardIfChanged() {
  try {
    const port = Number(previousConfig.uiPort || 8787);
    // What is running is asked, not remembered: the dashboard names the build it
    // was started from. One that cannot say is older than this question.
    const asked = spawnSync(process.execPath, ['-e',
      `fetch('http://127.0.0.1:${port}/api/version',{signal:AbortSignal.timeout(4000)}).then(r=>r.json())` +
      `.then(j=>process.stdout.write(String(j.build||''))).catch(()=>{})`],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (String(asked.stdout || '').trim() === modulesPrint) return;
    const query = spawnSync('powershell', ['-NoProfile', '-Command',
      `try { (Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction Stop | Select-Object -First 1).OwningProcess } catch { '' }`],
      { encoding: 'utf8', windowsHide: true });
    let pid = parseInt(String(query.stdout || '').trim(), 10);
    if (!pid) {
      // The port lookup comes back empty in some shells (it needs rights the
      // installer may not have); the dashboard is then found by what it runs.
      const script = path.join(SCRIPTS_DIR, 'board-ui.js').split(path.sep).join('/').toLowerCase().replace(/'/g, "''");
      const byName = spawnSync('powershell', ['-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and ` +
        `$_.CommandLine.Replace([string][char]92, '/').ToLower().Contains('${script}') } | Select-Object -First 1).ProcessId`],
        { encoding: 'utf8', windowsHide: true });
      pid = parseInt(String(byName.stdout || '').trim(), 10);
    }
    if (!pid) {
      console.log('  ℹ️ The dashboard is not running; start it with the Agent-Bridge shortcut.');
      return;
    }
    spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true });
    const vbs = path.join(SCRIPTS_DIR, 'board-ui-hidden.vbs');
    if (!fs.existsSync(vbs)) return;
    spawnSync('cmd.exe', ['/c', 'start', '""', 'wscript.exe', vbs], { cwd: SCRIPTS_DIR, windowsHide: true });
    console.log('  ↻ Dashboard restarted: its code changed in this update.');
  } catch (e) {
    warnCount++;
    console.warn('  Could not restart the dashboard (' + e.message + ') — start it yourself: board-ui-hidden.vbs');
  }
}

restartDashboardIfChanged();

if (errorCount > 0) {
  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`❌ DEPLOYMENT COMPLETED WITH ERRORS (errors: ${errorCount}, warnings: ${warnCount})`);
  console.log('════════════════════════════════════════════════════════════════');
  console.log('• Some critical components could not be configured automatically.');
  console.log('• Please resolve the error messages above before using Agent-Bridge.');
  process.exit(1);
} else if (warnCount > 0) {
  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(`🎉 DEPLOYMENT COMPLETED WITH WARNINGS (${warnCount})`);
  console.log('════════════════════════════════════════════════════════════════');
  console.log(`• Web UI: click the Agent-Bridge shortcut on your Desktop or run: node "${path.join(SCRIPTS_DIR, 'board-ui.js')}"`);
  console.log('• Please review the warnings above (e.g. Python 3 requirement).');
  printNextSteps();
  console.log('');
} else {
  console.log('\n════════════════════════════════════════════════════════════════');
  console.log('🎉 DEPLOYMENT COMPLETED SUCCESSFULLY!');
  console.log('════════════════════════════════════════════════════════════════');
  console.log(`• Web UI: click the Agent-Bridge shortcut on your Desktop or run: node "${path.join(SCRIPTS_DIR, 'board-ui.js')}"`);
  console.log('• Claude Code: SessionStart hook will display board digest on session start');
  console.log('• Antigravity & Claude Desktop: MCP server registered and ready to use');
  printNextSteps();
  console.log('');
}
