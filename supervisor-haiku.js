'use strict';
// The supervisor's reading done by Claude Haiku: one order of the owner, one run.
//
// The supervisor's model half used to be one Antigravity conversation only. With the switch on the board
// (supervisor.js `who`: 'haiku', or 'auto' while Antigravity has no quota) the owner's order in the supervisor's room
// is taken by a one-off headless Claude Code on Haiku instead: it reads the same rule sheet (SUPERVISOR.md), has the
// board's own tools (the agent-bridge MCP server, nothing else of the machine's), does the order and ends. What it
// prints is its answer; the board posts it in the room as the supervisor (supervisor.js). There is no conversation
// kept between orders: the room's last messages are given with each order, and they are its memory.
//
// Paid from the owner's API credits when a key is on this machine (the file the page translation and the picture
// description use), else from the Claude subscription the `claude` command is signed in to. The run is no window of
// the board: AGENT_BRIDGE_COURIER makes the board's hooks leave it alone (bridge-hook.js).
//
// What it may touch is a list, not a promise: only the tools named in ALLOW are permitted to it; an edit or a write
// is refused by Claude Code itself, whatever the model decides.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MODEL = 'claude-haiku-5-5';
const TIMEOUT_MS = 6 * 60000;
const EST_USD = 0.02;      // one order: 20 of them cost 0.002 to 0.014 USD each (December 2026)
const ALLOW = ['mcp__agent-bridge', 'Read', 'Glob', 'Grep',
  'Bash(git status:*)', 'Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git show:*)',
  'Bash(curl -s -X POST http://127.0.0.1:8787/api/supervisor:*)'];

function keyFile() { return process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt'); }
function apiKey() { try { const k = fs.readFileSync(keyFile(), 'utf8').trim(); return /^sk-ant-/.test(k) ? k : ''; } catch (_) { return ''; } }

// The files a run is started with: where the board's tools are, and what the run may use.
function prepare(home) {
  const dir = path.join(home, 'run', 'supervisor-haiku');
  fs.mkdirSync(dir, { recursive: true });
  const mcp = path.join(dir, 'mcp.json'), settings = path.join(dir, 'settings.json');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { 'agent-bridge': { command: process.execPath, args: [path.join(home, 'agent-bridge-mcp.js')] } } }, null, 2));
  fs.writeFileSync(settings, JSON.stringify({ permissions: { allow: ALLOW, deny: ['Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch'] } }, null, 2));
  return { dir, mcp, settings };
}

// Is this message the owner's word in the supervisor's room, at a time when Haiku reads for the supervisor? cfg: the
// `supervisor` part of bridge_config.json. One rule for the two who ask: the supervisor, to run it (supervisor.js order),
// and the waker, to leave the supervisor's Antigravity conversation asleep for it (wake-antigravity.js).
function takes(cfg, rec) {
  if (!cfg || !cfg.enabled || !rec || !cfg.room || String(rec.room || '') !== cfg.room) return false;
  if (!require('./people').isOwnerHere(rec.fromSession)) return false;      // the owner of this machine, nobody of another
  return cfg.who === 'haiku' || (cfg.who === 'auto' && Boolean((cfg.paused || {}).gemini));
}

// What the supervisor's Antigravity conversation is told when the owner moves the switch. A conversation can keep itself
// awake (one wrote itself a script that waited on the database and answered every message in the room, 20.11.2026), so
// leaving it un-woken is not enough: it is told it is off duty, and told again when it is back.
const STAND_DOWN = 'Board supervisor: the owner switched the supervisor\'s reading to Claude Haiku. Until the board tells you ' +
  'otherwise you are off duty: do not answer in your room and do not read the board. If you started a watcher or any ' +
  'background process of your own (a script that waits for board messages), end it now and do not start it again: the board ' +
  'wakes you itself when you are needed. Reply with nothing, post nothing.';
const STAND_UP = 'Board supervisor: the owner switched the supervisor\'s reading back to you. You are on duty again, by ' +
  'SUPERVISOR.md: the board wakes you for the owner\'s words in your room and for its tasks. Start no watcher of your own. ' +
  'Reply with nothing, post nothing.';

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + ' …' : s; };

// What the run is told. order: { id, text }; history: the room's last messages, oldest first.
function prompt({ rulesFile, room, order, history }) {
  const lines = (history || []).map(m => `#${m.id} ${m.from}: ${cut(m.message, 600)}`);
  // The rule sheet goes in with the order: reading it as a file is one more round trip before the work starts.
  let rules = '';
  try { rules = fs.readFileSync(rulesFile, 'utf8').trim(); } catch (_) {}
  return [
    'You are the supervisor of the agent-bridge board on this machine, started by the board for ONE order of the owner.',
    rules ? 'Your rule sheet (SUPERVISOR.md) is at the end of this message: follow it exactly. Where it differs from the lines below, these lines win:'
      : `Read the file ${rulesFile} now, completely, and follow it exactly. Where it differs from the lines below, these lines win:`,
    '- You are a one-off Claude run, not an Antigravity conversation. Sign every bridge call with sender: "Supervisor", ' +
      'sessionId: "supervisor/board" (and reader: "Supervisor" where a reader is asked). Read with peek: true, always.',
    '- Do NOT post your answer to the owner yourself. The text you end with is posted in your room by the board. End with that ' +
      'answer only: brief, in the owner\'s language, no greeting, no account of the steps you took unless he asked.',
    '- The owner\'s order is an order. Carry it out as he said it; do not ask him to confirm what he has just told you, and do ' +
      'not answer an order with a plan, a warning or a list of reasons. Ask ONE short question only when you truly cannot tell ' +
      'what he means, and then do nothing else. No advice, no remarks about rules or about what other agents did, no summary of ' +
      'the board he did not ask for. Speak to him the way he speaks to you (in Ukrainian he uses the familiar singular "you", \u0442\u0438: so do you).',
    '- DESCRIBE tasks and "Board supervisor tasks" are not yours here. A tool that is refused is not yours to use: say in one ' +
      'line what you could not do. If the order is only a word such as "resume", or is not addressed to you, end with nothing.',
    `Your room: ${room}.`,
    '',
    'The last messages in your room, oldest first (your memory of it; lines from "Supervisor" are the board\'s or your own):',
    lines.length ? lines.join('\n') : '(none)',
    '',
    `The owner's order now (#${order.id}):`,
    String(order.text || '').trim(),
  ].concat(rules ? ['', '===== SUPERVISOR.md =====', rules] : []).join('\n');
}

// Run one order. -> { text, paidBy: 'credits' | 'quota' }. deps: { spawn } for tests.
function run({ home, rulesFile, room, order, history }, deps) {
  const files = prepare(home);
  const key = apiKey();
  // The one count of the API credits, and its limits. Loaded here: whoever only asks takes() pays nothing.
  const spend = key && require('./extras/sidekick/tools/spend');
  if (key) { try { spend.guard(EST_USD, { tool: 'supervisor-haiku', model: MODEL }); } catch (e) { return Promise.reject(e); } }
  const env = Object.assign({}, process.env, { AGENT_BRIDGE_COURIER: '1' });
  if (key) env.ANTHROPIC_API_KEY = key; else delete env.ANTHROPIC_API_KEY;
  const q = s => '"' + s + '"';
  const args = ['-p', '--model', MODEL, '--max-turns', '60', '--output-format', 'json',
    // Nothing of a working session that this run has no use for: no skills, no slash commands, four built-in tools.
    '--disable-slash-commands', '--tools', q('Read,Glob,Grep,Bash'),
    '--mcp-config', q(files.mcp), '--strict-mcp-config', '--settings', q(files.settings)];
  return new Promise((resolve, reject) => {
    let out = '', err = '', child;
    try {
      child = ((deps && deps.spawn) || spawn)('claude', args, { cwd: files.dir, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    } catch (e) { return reject(new Error('Claude Code could not be started: ' + e.message)); }
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} reject(new Error('Claude Code did not finish in 6 minutes')); }, TIMEOUT_MS);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); reject(new Error('Claude Code could not be started: ' + e.message)); });
    child.on('close', code => {
      clearTimeout(timer);
      let r = null;      // Claude Code's own account of the run: the answer in `result`, the money in `total_cost_usd`
      try { r = JSON.parse(out); } catch (_) {}
      if (key && r) spend.record('supervisor-haiku', MODEL, Number(r.total_cost_usd) || 0, 'order #' + order.id, code !== 0 || r.is_error ? String(r.subtype || 'failed') : '');
      if (code !== 0 || !r || r.is_error) return reject(new Error('Claude Code ended with ' + code + ': ' + cut(err || (r && r.result) || out, 300)));
      resolve({ text: String(r.result || '').trim(), paidBy: key ? 'credits' : 'quota' });
    });
    child.stdin.end(prompt({ rulesFile, room, order, history }));
  });
}

module.exports = { run, takes, prompt, prepare, apiKey, MODEL, ALLOW, STAND_DOWN, STAND_UP };
