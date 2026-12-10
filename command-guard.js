#!/usr/bin/env node
'use strict';
// A PreToolUse hook that refuses commands which destroy work or history.
//
// One script serves both clients. It reads the hook payload on stdin and answers
// in the dialect of whoever called it:
//   Antigravity  {"toolCall":{"name":"run_command","args":{"CommandLine":"…"}}}
//                → {"decision":"deny","reason":"…"}; endless → {decision, overwrite}
//   Claude Code  {"tool_name":"Bash"|"PowerShell","tool_input":{"command":"…"}}
//                → {"hookSpecificOutput":{…,"permissionDecision":"deny"}}; no opinion → nothing
//
// Text rules ("never run git reset --hard") are read and then argued with: an
// agent that decides a reset is the simpler way back finds a spelling the rule
// did not list. So this does not match prefixes. It splits the command line into
// separate commands, looks inside `powershell -Command "…"` and `cmd /c …`, and
// judges each by what it does: git with any options before the subcommand, rm
// with its flags in any order and form, Remove-Item with -Recurse anywhere.
//
// It never throws and never blocks on its own failure: a guard that crashes must
// not take the agent's terminal with it.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const RULES = [
  { label: 'git reset --hard', test: g => g.sub === 'reset' && g.has('--hard') },
  { label: 'git clean -f', test: g => g.sub === 'clean' && (g.flag('f') || g.has('--force')) },
  { label: 'git push --force / -f / --force-with-lease', test: g => g.sub === 'push' && (g.flag('f') || g.hasPrefix('--force')) },
  { label: 'git push --delete', test: g => g.sub === 'push' && (g.has('--delete') || g.flag('d') || g.args.some(a => /^:/.test(a))) },
  { label: 'git branch -D', test: g => g.sub === 'branch' && (g.args.includes('-D') || (g.has('--delete') && g.has('--force'))) },
  { label: 'git checkout -- .', test: g => g.sub === 'checkout' && g.args.includes('--') && g.args.some(a => a === '.' || a === '*') },
  { label: 'git restore .', test: g => g.sub === 'restore' && g.args.some(a => a === '.' || a === '*' || a === ':/') },
  { label: 'git stash drop / clear', test: g => g.sub === 'stash' && ['drop', 'clear'].includes(g.args[0]) },
  { label: 'git commit --amend', test: g => g.sub === 'commit' && g.hasPrefix('--amend') },
  { label: 'git commit --no-verify', test: g => g.sub === 'commit' && (g.has('--no-verify') || g.flag('n')) },
  { label: 'git filter-branch / filter-repo', test: g => g.sub === 'filter-branch' || g.sub === 'filter-repo' },
  { label: 'git update-ref -d', test: g => g.sub === 'update-ref' && g.flag('d') },
  // A forced worktree removal deletes the folder recursively and follows junctions out of it:
  // on 29.11.2026 it emptied a main tree's build output (134 builds) through a junction.
  // Without --force git refuses a worktree that holds anything untracked, which is the safe form.
  { label: 'git worktree remove --force (it deletes through junctions; remove the links first, then run it without --force)',
    test: g => g.sub === 'worktree' && g.args[0] === 'remove' && (g.has('--force') || g.flag('f')) },
  // Recursive delete, with or without -f: that is how a project directory goes.
  { label: 'rm -r / rm -rf (recursive delete)', test: c => c.cmd === 'rm' && c.posixRecursive },
  { label: 'Remove-Item -Recurse', test: c => ['remove-item', 'ri', 'rm', 'rmdir', 'del', 'erase', 'rd'].includes(c.cmd) && c.args.some(a => /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(a)) && c.isPowerShellish },
  { label: 'rmdir /s · rd /s · del /s', test: c => ['rmdir', 'rd', 'del', 'erase'].includes(c.cmd) && c.args.some(a => /^\/s$/i.test(a)) },
  { label: 'Format-Volume / format', test: c => c.cmd === 'format-volume' || (c.cmd === 'format' && c.args.some(a => /^[a-z]:$/i.test(a))) },
  // The board lives in one file. Nothing an agent is asked to do needs it deleted, moved or
  // overwritten; the board itself archives and clears through its own tools.
  { label: 'deleting or overwriting the board database (agent_bridge.db)', test: c =>
      ['rm', 'del', 'erase', 'remove-item', 'ri', 'unlink', 'truncate', 'mv', 'move', 'move-item', 'clear-content', 'shred'].includes(c.cmd) &&
      c.args.some(a => /agent_bridge\.db/i.test(a)) },
  { label: 'adb shell pm grant / appops set (Permission Cheating)', test: c => c.cmd === 'adb' && /(pm\s+grant|appops\s+set)/.test(c.args.join(' ')) }
];

// Split a command line into words, honouring quotes.
function words(s) {
  const out = [];
  let cur = '', q = null;
  for (const ch of s) {
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// Separate commands: ; && || | and newlines, outside quotes.
function segments(s) {
  const out = [];
  let cur = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function base(word) {
  return String(word || '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
}

// Every command a line runs, including the ones wrapped in a shell call.
function commands(line, depth) {
  const all = [];
  for (const seg of segments(line)) {
    const w = words(seg);
    if (!w.length) continue;
    const cmd = base(w[0]);
    const args = w.slice(1);
    if (depth < 3 && ['powershell', 'pwsh'].includes(cmd)) {
      const i = args.findIndex(a => /^-(c|command)$/i.test(a));
      if (i >= 0) { all.push(...commands(args.slice(i + 1).join(' '), depth + 1)); continue; }
    }
    if (depth < 3 && cmd === 'cmd') {
      const i = args.findIndex(a => /^\/[ck]$/i.test(a));
      if (i >= 0) { all.push(...commands(args.slice(i + 1).join(' '), depth + 1)); continue; }
    }
    if (depth < 3 && ['bash', 'sh', 'wsl'].includes(cmd)) {
      const i = args.findIndex(a => a === '-c' || a === '-lc' || a === '-e');
      if (i >= 0) { all.push(...commands(args.slice(i + 1).join(' '), depth + 1)); continue; }
    }
    all.push({ cmd, args });
  }
  return all;
}

// `rm -r` of what git ignores inside the project is build output, not work (owner, 10.12.2026: a firmware
// builder could not clean out/ without calling him, and stood). It is let through when ALL of this holds:
// POSIX rm (PowerShell 5.1's Remove-Item -Recurse follows junctions, so it stays refused); the session's folder
// is known and no `cd` came earlier in the line (a relative path would mean another folder); every target lies
// inside a git work tree, below its top, is ignored by git, holds no tracked file, and is not itself a link or
// junction; no wildcard other than a trailing `/*`. Anything unsure is refused, as before.
const CD = ['cd', 'pushd', 'chdir', 'set-location', 'sl'];
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, windowsHide: true });
  return r.status === 0 ? String(r.stdout || '') : null;
}
function ignoredBuildOutput(args, cwd) {
  if (!cwd) return false;
  const targets = args.filter(a => !a.startsWith('-'));
  if (!targets.length) return false;
  for (const raw of targets) {
    if (/[*?[\]{}$`~]/.test(raw.replace(/\/\*$/, ''))) return false;
    const p = raw.replace(/\/\*$/, '').replace(/^\/([a-zA-Z])(\/|$)/, '$1:/');
    const abs = path.resolve(cwd, p);
    let dir = abs;
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    if (!fs.existsSync(dir)) return false;
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
    const top = (git(['rev-parse', '--show-toplevel'], dir) || '').trim();
    if (!top) return false;
    const rel = path.relative(path.resolve(top), abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel === '.git' || rel.startsWith('.git/')) return false;
    try { if (fs.lstatSync(abs).isSymbolicLink()) return false; } catch (_) { /* not there: nothing to lose */ }
    if (git(['check-ignore', '-q', '--', rel], top) === null) return false;
    const tracked = git(['ls-files', '--', rel], top);
    if (tracked === null || tracked.trim()) return false;
  }
  return true;
}

function judge(line, cwd) {
  let sawCd = false;
  for (const c of commands(String(line || ''), 0)) {
    if (CD.includes(c.cmd)) sawCd = true;
    let subject;
    if (c.cmd === 'git') {
      // Skip options that come before the subcommand: -C dir, -c k=v, --git-dir=…
      let i = 0;
      while (i < c.args.length && c.args[i].startsWith('-')) {
        if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(c.args[i])) i += 2; else i += 1;
      }
      const args = c.args.slice(i + 1);
      const shortFlags = args.filter(a => /^-[a-zA-Z]+$/.test(a)).join('');
      subject = {
        sub: c.args[i], args,
        has: x => args.includes(x),
        hasPrefix: x => args.some(a => a.startsWith(x)),
        flag: ch => shortFlags.includes(ch)
      };
    } else {
      const short = c.args.filter(a => /^-[a-zA-Z]+$/.test(a)).join('');
      subject = {
        cmd: c.cmd, args: c.args,
        posixRecursive: /[rR]/.test(short) || c.args.includes('--recursive'),
        isPowerShellish: true
      };
    }
    for (const r of RULES) {
      let hit = false;
      try { hit = r.test(subject); } catch (_) {}
      if (!hit) continue;
      if (r.label.startsWith('rm -r') && !sawCd) {
        let fine = false;
        try { fine = ignoredBuildOutput(c.args, cwd); } catch (_) {}
        if (fine) continue;
      }
      return r.label;
    }
  }
  return null;
}

// Commands that never end on their own. Antigravity runs a command in the
// foreground for WaitMsBeforeAsync milliseconds, up to ten seconds, and an agent
// that asks for the maximum on `adb logcat` sits locked with it: it answers
// nobody until the owner kills the process. Such a command is let through, but
// sent to the background at once (WaitMsBeforeAsync 500, through the hook's
// `overwrite`), so the conversation stays free and the task can be stopped.
// A command wrapped in `timeout` is bounded already.
const STREAMING = [
  { label: 'adb logcat without -d / -t', test: c => {
      const a = c.args.map(x => x.toLowerCase());
      const at = c.cmd === 'logcat' ? 0 : (c.cmd === 'adb' ? a.indexOf('logcat') + 1 : 0);
      if (c.cmd !== 'logcat' && !(c.cmd === 'adb' && at > 0)) return false;
      const rest = a.slice(at);
      return !rest.some(x => /^-(d|c|g|t|-dump|-clear)$/.test(x) || /^-[a-z]*d[a-z]*$/.test(x) || /^-t\d*$/i.test(x));
    } },
  { label: 'tail -f', test: c => c.cmd === 'tail' && c.args.some(a => /^-[a-z]*[fF]/.test(a) || a === '--follow') },
  { label: 'Get-Content -Wait', test: c => ['get-content', 'gc', 'cat', 'type'].includes(c.cmd) && c.args.some(a => /^-wait$/i.test(a)) },
  { label: 'ping -t', test: c => c.cmd === 'ping' && c.args.some(a => /^[-/]t$/i.test(a)) },
  { label: 'a watch mode', test: c => c.args.some(a => a === '--watch' || a === '--continuous') || c.cmd === 'watch' },
  { label: 'a dev server', test: c => (['npm', 'pnpm', 'yarn'].includes(c.cmd) && /^(dev|start|serve)$/.test((c.args[0] === 'run' ? c.args[1] : c.args[0]) || '')) ||
      (['python', 'python3', 'py'].includes(c.cmd) && c.args.join(' ').includes('-m http.server')) }
];

function streaming(line) {
  for (const c of commands(String(line || ''), 0)) {
    if (c.cmd === 'timeout') return null;
    for (const r of STREAMING) {
      try { if (r.test(c)) return r.label; } catch (_) {}
    }
  }
  return null;
}

function reasonFor(label) {
  if (label.includes('Permission Cheating')) {
    return 'Blocked by the agent-bridge guard: Permission Cheating via adb pm grant / appops set is FORBIDDEN. ' +
      'It works on the test stand but fails for end users. The app must handle permissions natively via UI or system APIs.';
  }
  const buildOutput = label.startsWith('rm -r')
    ? 'rm -r IS allowed on build output: paths inside the project that git ignores and that hold no tracked file, ' +
      'given relative to the session folder without a cd before them (e.g. rm -rf out build/tmp). This target is not that. '
    : '';
  return `Blocked by the agent-bridge guard: ${label} destroys work or history. ` + buildOutput +
    'Do not look for another way to do the same. If it really is needed, stop and ask the owner to run it. ' +
    'A damaged file is restored on its own: git restore <file>.';
}

// A heredoc in the Bash tool of Claude Code on Windows does not keep backslashes: a
// doubled one arrives single, "\n" inside a string becomes a real line break, and a
// regex or a Windows path in a script written that way comes out broken. It went
// wrong again and again (the owner asked on 11.11.2026 to ban it),
// each time costing a failed run and a repair. The Write tool keeps every byte, so a
// script with a backslash in it is written with Write and only run from Bash. A
// heredoc without a backslash (a commit message) is let through.
const HEREDOC_REASON_ANTIGRAVITY = 'Blocked by the agent-bridge guard: this heredoc has a backslash in it, and a heredoc ' +
  'passed through the command line does not keep backslashes (doubled ones arrive single, \\n inside a string becomes ' +
  'a line break). Write the script or the text to a file with your file-writing tool, then run that file.';
function heredocWithBackslash(line) {
  const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(String(line || ''));
  if (!m) return false;
  return String(line).slice(m.index + m[0].length).includes('\\');
}

// Claude Code's Bash, measured on 16.11.2026 with od on what the shell received.
// Under a quoted delimiter (<<'EOF') a single backslash arrives as written: \d+, \n,
// \$, C:\Users, one at the end of a line. A doubled one does not: x\\y arrived as
// x\y, while "\\" between quotes arrived whole — it depends on what stands next to
// it, so no doubled backslash can be trusted. Under an unquoted delimiter the shell
// itself rewrites backslashes on top of that. So the ban is on what is lost: an
// unquoted heredoc with any backslash, a quoted one with a doubled backslash. A
// quoted heredoc with single backslashes — a regex, a Windows path — used to be
// refused too, each time for a round trip and for nothing (#4549).
// Returns '' when the heredoc is safe, else which of the two it is.
function heredocTrouble(line) {
  const s = String(line || '');
  const re = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g;
  let m, first = -1, unquoted = -1;
  while ((m = re.exec(s))) {
    if (first < 0) first = m.index + m[0].length;
    if (!m[1] && unquoted < 0) unquoted = m.index + m[0].length;
  }
  if (first < 0) return '';
  if (unquoted >= 0 && s.slice(unquoted).includes('\\')) return 'unquoted';
  return s.slice(first).includes('\\\\') ? 'doubled' : '';
}
const HEREDOC_REASON_UNQUOTED = 'Blocked by the agent-bridge guard: this heredoc has a backslash under an unquoted ' +
  'delimiter, where the shell rewrites backslashes. If none of them is doubled, quote the delimiter (<<\'EOF\') and ' +
  'they arrive as written; otherwise write the text with the Write tool, then run or pass the file.';
const HEREDOC_REASON_DOUBLED = 'Blocked by the agent-bridge guard: this heredoc has a doubled backslash, and in this ' +
  'shell a doubled backslash can arrive single even under a quoted delimiter (measured: x\\\\y arrived as x\\y). ' +
  'Write the script or the text with the Write tool, then run the file from Bash — for a board message, ' +
  'post_message({messageFile: "<path>"}).';

function main(input) {
  let p = {};
  try { p = JSON.parse(input || '{}'); } catch (_) { return ''; }
  if (p.toolCall) {                                   // Antigravity
    const line = (p.toolCall.args || {}).CommandLine || (p.toolCall.args || {}).commandLine || '';
    // The same ban for Antigravity (owner, 11.11.2026). Its shell is PowerShell, so
    // a heredoc there is always inside a bash or wsl call, with one more layer of
    // quoting between the script and the shell that finally reads it.
    if (heredocWithBackslash(line)) return JSON.stringify({ decision: 'deny', reason: HEREDOC_REASON_ANTIGRAVITY });
    const hit = judge(line, (p.toolCall.args || {}).Cwd || (p.toolCall.args || {}).cwd || "");
    if (hit) return JSON.stringify({ decision: 'deny', reason: reasonFor(hit) });
    // Antigravity requires a decision for every call: {} reads as a denial with
    // no reason, and every command fails (tested on the board, #1008). So a
    // command the guard has nothing against gets the owner's choice, set at
    // install time: "ask" (Antigravity asks, honouring "Always Allow") or
    // "allow" (it runs, as with auto-execution on). "ask" unless told otherwise:
    // a guard must never quietly loosen someone's review setting.
    const decision = process.env.AGENT_BRIDGE_SAFE_COMMANDS === 'allow' ? 'allow' : 'ask';
    const endless = streaming(line);
    if (endless) {
      // The whole argument set goes back, changed in one field, whether
      // Antigravity merges `overwrite` into the call or replaces it.
      return JSON.stringify({ decision,
        reason: `agent-bridge guard: ${endless} never ends on its own, so it runs in the background. ` +
                'Read its output as it arrives and stop it with manage_task when done; answer the owner meanwhile.',
        overwrite: Object.assign({}, p.toolCall.args, { WaitMsBeforeAsync: 500 }) });
    }
    return JSON.stringify({ decision });
  }
  if (p.tool_input) {                                 // Claude Code
    // `script_file: true` — the text goes into a file that a shell then runs, never through a shell's
    // command line (the machine mod's `sh` tool does so): a heredoc cannot be mangled on the way, so
    // the heredoc rule does not apply. Every other rule — deletes, git — judges the text as ever.
    const mangled = p.tool_name === 'Bash' && !p.tool_input.script_file ? heredocTrouble(p.tool_input.command || '') : '';
    if (mangled) return JSON.stringify({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny',
      permissionDecisionReason: mangled === 'doubled' ? HEREDOC_REASON_DOUBLED : HEREDOC_REASON_UNQUOTED } });
    const hit = judge(p.tool_input.command || '', p.cwd || '');
    if (!hit) return '';
    return JSON.stringify({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reasonFor(hit) } });
  }
  return '';
}

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { buf += d; });
  process.stdin.on('end', () => {
    let out = '';
    try { out = main(buf); } catch (_) { out = ''; }
    if (out) process.stdout.write(out);
  });
}

module.exports = { judge, streaming, main, RULES, heredocWithBackslash, heredocTrouble };
