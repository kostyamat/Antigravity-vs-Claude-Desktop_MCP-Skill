'use strict';
// node test_mods_install.js — the installer's step for Claude mods (mods-install.js), with a fake `claude`.
const assert = require('assert');
const mods = require('./mods-install');

const HOME = 'C:\\bridge';
const run = (script) => {
  const calls = [], lines = [];
  const exec = args => { calls.push(args.join(' ')); return script(args, calls); };
  const r = mods.install(HOME, { exec, log: l => lines.push(l) });
  return { r, calls, lines: lines.join('\n') };
};
const ok = (out) => ({ code: 0, out: out || '' });
const LIST_HERE = `  > agent-bridge-board@agent-bridge\n      Version: 0.1.0\n      Read from: C:\\bridge\\claude-mod\n      Scope: user\n      Status: √ enabled\n`;
const MARKET_HERE = `  > agent-bridge\n      Source: Folder (C:\\bridge\\claude-mod)\n`;

assert.deepStrictEqual(mods.parseVersion('2.1.332 (Claude Code)'), [2, 1, 332]);
assert.ok(mods.atLeast([2, 1, 287], mods.MIN) && mods.atLeast([2, 2, 0], mods.MIN) && !mods.atLeast([2, 1, 286], mods.MIN));

let t = run(() => ({ code: -1, out: '' }));
assert.strictEqual(t.r.state, 'no-claude'); assert.match(t.lines, /not found.*claude plugin install agent-bridge-board@agent-bridge --scope user/);

t = run(a => a[0] === '--version' ? ok('2.1.200 (Claude Code)') : ok());
assert.strictEqual(t.r.state, 'old-claude'); assert.match(t.lines, /needs 2\.1\.287/);
assert.strictEqual(t.calls.length, 1, 'nothing else is run on an old Claude Code');

t = run(a => a[0] === '--version' ? ok('2.1.332') : a.join(' ') === 'plugin list' ? ok(LIST_HERE) : a.join(' ') === 'plugin marketplace list' ? ok(MARKET_HERE) : ok());
assert.strictEqual(t.r.state, 'present'); assert.strictEqual(t.calls.length, 3, 'already there: only looked');

t = run(a => a[0] === '--version' ? ok('2.1.332') : ok());
assert.strictEqual(t.r.state, 'installed');
assert.deepStrictEqual(t.calls.slice(3), ['plugin marketplace add C:\\bridge\\claude-mod', 'plugin install agent-bridge-board@agent-bridge --scope user']);

t = run(a => a[0] === '--version' ? ok('2.1.332') : a.join(' ') === 'plugin marketplace list' ? ok('  > agent-bridge\n      Source: Folder (D:\\old\\claude-mod)\n') : ok());
assert.ok(t.calls.includes('plugin marketplace remove agent-bridge'), 'a moved bridge re-points its own marketplace');
assert.strictEqual(t.r.state, 'installed');

t = run(a => a[0] === '--version' ? ok('2.1.332') : a[1] === 'install' ? { code: 1, out: 'boom' } : ok());
assert.strictEqual(t.r.state, 'failed'); assert.match(t.lines, /could not be installed \(boom\)/);

console.log('ok mods install');
