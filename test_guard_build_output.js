'use strict';
// node test_guard_build_output.js: rm -r of build output that git ignores inside the project is let through;
// everything else a recursive delete could reach stays refused.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { main } = require('./command-guard');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-build-'));
const repo = path.join(root, 'app');
const sh = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
fs.mkdirSync(path.join(repo, 'out', 'obj'), { recursive: true });
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
fs.mkdirSync(path.join(repo, 'build', 'keep'), { recursive: true });
fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\nbuild/\n');
fs.writeFileSync(path.join(repo, 'out', 'obj', 'a.o'), 'x');
fs.writeFileSync(path.join(repo, 'src', 'main.c'), 'int main(){}');
fs.writeFileSync(path.join(repo, 'build', 'keep', 'tracked.txt'), 'x');
sh(['init', '-q'], repo);
sh(['add', '.gitignore', 'src'], repo);
sh(['add', '-f', 'build/keep/tracked.txt'], repo);

const call = (command, cwd, tool = 'Bash') => JSON.parse(main(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd })) || '{}');
const denied = (command, cwd = repo, tool) => (call(command, cwd, tool).hookSpecificOutput || {}).permissionDecision === 'deny';
let n = 0;
const ok = (cond, name) => { assert.ok(cond, name); n++; };

ok(!denied('rm -rf out'), 'ignored build output: allowed');
ok(!denied('rm -rf out/*'), 'its contents with a trailing /*: allowed');
ok(!denied('rm -rf ./out/obj'), 'a folder inside it: allowed');
ok(!denied('rm -rf out/never-built'), 'a path that is not there yet but is ignored: allowed');
ok(denied('rm -rf src'), 'tracked sources: refused');
ok(denied('rm -rf build'), 'ignored, but holds a tracked file: refused');
ok(denied('rm -rf .'), 'the project itself: refused');
ok(denied('rm -rf .git'), 'the repository: refused');
ok(denied('rm -rf ..'), 'outside the project: refused');
ok(denied('rm -rf out src'), 'one bad target refuses the whole command');
ok(denied('rm -rf out/*.o'), 'a wildcard other than a trailing /*: refused');
ok(denied('cd src && rm -rf out'), 'a cd before it: refused (the folder is no longer known)');
ok(denied('rm -rf out', ''), 'no session folder: refused');
ok(denied('rm -rf out', root), 'outside any git work tree: refused');
ok(denied('Remove-Item -Recurse out', repo, 'PowerShell'), 'Remove-Item -Recurse stays refused (it follows junctions)');
const why = call('rm -rf src', repo).hookSpecificOutput.permissionDecisionReason;
ok(/IS allowed on build output/.test(why), 'the refusal says what is allowed');

try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
console.log(`ok ${n} checks: rm -r of ignored build output only`);
