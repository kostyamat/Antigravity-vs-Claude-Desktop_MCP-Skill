#!/usr/bin/env node
'use strict';
// One command that installs the sidekick mod into Claude Code for this user:
//
//   node install.js                 check what is here, install the mod, ask for the API key and the budget
//   node install.js --yes           no questions: install the mod, leave the key and the budget as they are
//   node install.js --limit 50 --reserve 5 --cycle-day 1     set the budget without being asked
//   node install.js --check         change nothing: say what is installed and what is missing
//   node install.js --remove        take the mod out of Claude Code (the key, the budget and the ledgers stay)
//
// It does what the README's steps do by hand, and nothing else: two `claude plugin` commands, one key file, one
// budget file. The key is typed without being shown, written to its file and never printed. Claude Code reads the mod
// from this folder at each session start, so the folder must stay where it is.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const PLUGIN = 'sidekick@sidekick';
const NEED_CLAUDE = [2, 1, 332];
const NEED_NODE = 18;

function keyFile() { return process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt'); }
function hasKey() { try { return /^sk-ant-/.test(fs.readFileSync(keyFile(), 'utf8').trim()); } catch (_) { return false; } }

// "2.1.332 (Claude Code)" -> [2, 1, 332]; null when there is no version in the text.
function versionOf(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function older(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// Is the mod in `claude plugin list`, and switched on? The list is text: the plugin's line, then its lines up to the next plugin.
function state(listText) {
  const lines = String(listText || '').split(/\r?\n/);
  const at = lines.findIndex(l => l.includes(PLUGIN));
  if (at < 0) return 'absent';
  for (let i = at + 1; i < lines.length && !/^\s*>\s/.test(lines[i]); i++) {
    if (/Status:/.test(lines[i])) return /disabled/.test(lines[i]) ? 'disabled' : 'enabled';
  }
  return 'enabled';
}

function run(cmd, args) {
  // `claude` is a .cmd shim on Windows: it needs the shell. Arguments with spaces are quoted for it.
  const line = [cmd].concat(args.map(a => /[\s"]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a)).join(' ');
  const r = spawnSync(line, { shell: true, encoding: 'utf8', windowsHide: true });
  return { code: r.status === null ? 1 : r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}

// One line typed by the person. hidden: nothing is echoed (the key).
function ask(question, hidden) {
  return new Promise(resolve => {
    const stdin = process.stdin, stdout = process.stdout;
    stdout.write(question);
    if (!hidden || !stdin.isTTY) {
      const rl = require('readline').createInterface({ input: stdin, output: hidden ? undefined : stdout, terminal: false });
      rl.once('line', l => { rl.close(); resolve(l.trim()); });
      rl.once('close', () => resolve(''));
      return;
    }
    let got = '';
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const done = v => { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData); stdout.write('\n'); resolve(v); };
    const onData = chunk => {
      for (const c of String(chunk)) {
        if (c === '\r' || c === '\n') return done(got.trim());
        if (c === '\u0003') { stdin.setRawMode(false); stdout.write('\n'); process.exit(130); }
        if (c === '\u007f' || c === '\b') got = got.slice(0, -1); else if (c >= ' ') got += c;
      }
    };
    stdin.on('data', onData);
  });
}

function options(argv) {
  const has = n => argv.includes(n);
  const num = n => { const i = argv.indexOf(n); return i >= 0 ? Number(argv[i + 1]) : undefined; };
  return { yes: has('--yes') || has('-y'), check: has('--check'), remove: has('--remove'), help: has('--help') || has('-h'),
    limit: num('--limit'), reserve: num('--reserve'), cycleDay: num('--cycle-day') };
}

// What is here. -> { node, claude, claudeText, plugin, key, budget, problems[] }
function look(deps) {
  const node = Number(process.versions.node.split('.')[0]);
  const v = deps.run('claude', ['--version']);
  const claude = v.code === 0 ? versionOf(v.out) : null;
  const problems = [];
  if (node < NEED_NODE) problems.push(`Node.js ${process.versions.node} is too old: install Node.js LTS (https://nodejs.org), ${NEED_NODE} or newer.`);
  if (!claude) problems.push('The `claude` command was not found: install Claude Code first (https://claude.com/claude-code), then run this again.');
  else if (older(claude, NEED_CLAUDE)) problems.push(`Claude Code ${claude.join('.')} is too old to load a mod's code: update it (run \`claude update\`, and update the Claude desktop app) to ${NEED_CLAUDE.join('.')} or newer.`);
  const plugin = claude ? state(deps.run('claude', ['plugin', 'list']).out) : 'absent';
  return { node, claude, plugin, key: deps.hasKey(), budget: deps.budget(), problems };
}

function report(s, log) {
  log(`Claude Code: ${s.claude ? s.claude.join('.') : 'not found'}; Node.js: ${process.versions.node}`);
  log(`The mod: ${s.plugin === 'enabled' ? 'installed and on' : s.plugin === 'disabled' ? 'installed, switched OFF (claude plugin enable ' + PLUGIN + ')' : 'not installed'}`);
  log(`The API key: ${s.key ? 'in its file' : 'none (the compaction guard, ask and translate need one; the rest works without)'}`);
  log(`The budget: ${s.budget ? `${s.budget.limit} USD a cycle, ${s.budget.reserve} kept in reserve, the cycle starts on day ${s.budget.cycleDay}` : 'not set (the defaults apply: 200 USD a cycle, 10 in reserve, day 1)'}`);
}

// deps: { run, ask, hasKey, writeKey, budget, setBudget, log, tty } - the real ones below, fakes in the test.
async function main(argv, deps) {
  const o = options(argv), log = deps.log;
  if (o.help) { log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 14).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); return 0; }

  if (o.remove) {
    const r = deps.run('claude', ['plugin', 'uninstall', PLUGIN, '--scope', 'user']);
    log(r.code === 0 ? 'The mod is removed. Your key file, budget and ledgers were left as they are. Restart Claude.' : 'Claude Code refused: ' + r.out.trim());
    return r.code === 0 ? 0 : 1;
  }

  const s = look(deps);
  if (o.check) { report(s, log); s.problems.forEach(p => log('! ' + p)); return s.problems.length ? 1 : 0; }
  if (s.problems.length) { s.problems.forEach(p => log('! ' + p)); log('Nothing was changed.'); return 1; }

  // 1. The mod itself. Adding a marketplace that is already there and installing an installed plugin are both harmless.
  if (s.plugin === 'absent') {
    const a = deps.run('claude', ['plugin', 'marketplace', 'add', HERE]);
    if (a.code !== 0 && !/already/i.test(a.out)) { log('Claude Code could not add the folder: ' + a.out.trim()); return 1; }
    const i = deps.run('claude', ['plugin', 'install', PLUGIN, '--scope', 'user']);
    if (i.code !== 0) { log('Claude Code could not install the mod: ' + i.out.trim()); return 1; }
    log('1/3 The mod is installed. Claude Code reads it from ' + HERE + ' - leave this folder where it is.');
  } else if (s.plugin === 'disabled') {
    const e = deps.run('claude', ['plugin', 'enable', PLUGIN]);
    log(e.code === 0 ? '1/3 The mod was installed but switched off: it is on now.' : '1/3 The mod is installed but switched off, and Claude Code refused to switch it on: ' + e.out.trim());
  } else log('1/3 The mod is installed already.');

  // 2. The key: typed unseen, written to its file, never printed.
  const asking = deps.tty && !o.yes;
  if (s.key) log('2/3 The API key is in its file already.');
  else if (!asking) log('2/3 No API key. Put one (it starts with sk-ant-) as the only line of ' + deps.keyFile() + ' when you have it; the ledger and the tool lists work without.');
  else {
    log('2/3 An API key lets the cheap model do the side work (compaction guard, ask, translate) on your credits.');
    log('    Create one in the Claude Console (https://platform.claude.com, API keys). It is not shown as you paste it.');
    const k = await deps.ask('    Paste the key and press Enter (or just Enter to skip): ', true);
    if (!k) log('    Skipped. You can run this again later.');
    else if (!/^sk-ant-/.test(k)) log('    That does not look like a Claude API key (it must start with sk-ant-): nothing was saved.');
    else { deps.writeKey(k); log('    Saved to ' + deps.keyFile() + '.'); }
  }

  // 3. The budget: what these tools may spend of the credits in one billing cycle.
  const given = [o.limit, o.reserve, o.cycleDay].some(v => v !== undefined);
  const b = Object.assign({ limit: 200, reserve: 10, cycleDay: 1 }, s.budget || {});
  if (given) {
    for (const [k, v] of [['limit', o.limit], ['reserve', o.reserve], ['cycleDay', o.cycleDay]]) if (v !== undefined) b[k] = v;
  } else if (asking && !s.budget) {
    log('3/3 The budget: the most these tools may spend of your credits in one billing cycle, in US dollars.');
    const n = async (q, d) => { const t = await deps.ask(`    ${q} [${d}]: `); const v = Number(t); return t && v >= 0 ? v : d; };
    b.limit = await n('The limit for a cycle', b.limit);
    b.reserve = await n('Kept in reserve (never spent by these tools)', b.reserve);
    b.cycleDay = await n('The day of the month your billing cycle starts', b.cycleDay);
  }
  if (!(b.limit >= 0) || !(b.reserve >= 0) || !(b.cycleDay >= 1 && b.cycleDay <= 28)) { log('3/3 The budget numbers are not valid (the day is 1 to 28): nothing was saved.'); return 1; }
  if (given || (asking && !s.budget)) deps.setBudget(b);
  log(`${given || (asking && !s.budget) ? (asking && !given ? '    Saved: ' : '3/3 The budget is saved: ') : '3/3 The budget: '}${b.limit} USD a cycle, ${b.reserve} in reserve, the cycle starts on day ${b.cycleDay}${s.budget || given || asking ? '' : ' (the defaults; change with --limit, --reserve, --cycle-day)'}.`);

  log('');
  log('Done. Now close Claude completely and open it again (or start a new `claude` session): a session that is open keeps running without the mod.');
  log('To check, ask a new session: Which tools whose name starts with mcp__sidekick do you have?');
  log('To switch the ledger on in a project, create the folder .agents/ledger inside it.');
  return 0;
}

function real() {
  const spendDir = process.env.API_SPEND_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'api-spend');
  const cfg = path.join(spendDir, 'config.json');
  return {
    run, ask, hasKey, keyFile, tty: Boolean(process.stdin.isTTY), log: s => console.log(s),
    writeKey: k => { fs.mkdirSync(path.dirname(keyFile()), { recursive: true }); fs.writeFileSync(keyFile(), k + '\n', { mode: 0o600 }); },
    budget: () => { try { return Object.assign({ limit: 200, reserve: 10, cycleDay: 1 }, JSON.parse(fs.readFileSync(cfg, 'utf8'))); } catch (_) { return null; } },
    setBudget: b => { fs.mkdirSync(spendDir, { recursive: true }); fs.writeFileSync(cfg, JSON.stringify(b)); },
  };
}

module.exports = { main, look, state, versionOf, older, options, PLUGIN, NEED_CLAUDE };

if (require.main === module) main(process.argv.slice(2), real()).then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 1; });
