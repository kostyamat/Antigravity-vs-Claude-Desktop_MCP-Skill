'use strict';
// node tools/test_install.js - install.js: what it reads of this machine, what it runs, what it asks, with Claude Code and the person faked.
const assert = require('assert');
const t = require('../install');

const LIST = `Installed plugins:

  > other@market
    Version: 1.0.0
    Status: × disabled

  > sidekick@sidekick
    Version: 0.1.0
    Scope: user
    Status: √ enabled
`;

function fake(over) {
  const d = Object.assign({ claude: '2.1.336 (Claude Code)', list: '', key: false, budget: null, answers: [], tty: true, fail: {} }, over);
  const ran = [], log = [], saved = {};
  const deps = {
    tty: d.tty, log: s => log.push(s), keyFile: () => 'KEYFILE',
    run: (cmd, args) => {
      const line = args.join(' ');
      ran.push(line);
      if (line === '--version') return d.claude ? { code: 0, out: d.claude } : { code: 1, out: 'not found' };
      if (line === 'plugin list') return { code: 0, out: d.list };
      for (const k of Object.keys(d.fail)) if (line.startsWith(k)) return { code: 1, out: d.fail[k] };
      return { code: 0, out: 'Successfully done' };
    },
    ask: async (q, hidden) => { saved.asked = (saved.asked || []).concat([[q.trim(), Boolean(hidden)]]); return d.answers.shift() || ''; },
    hasKey: () => d.key, writeKey: k => { saved.key = k; },
    budget: () => d.budget, setBudget: b => { saved.budget = b; },
  };
  return { deps, ran, log, saved };
}

(async () => {
  assert.deepStrictEqual(t.versionOf('2.1.332 (Claude Code)'), [2, 1, 332]);
  assert.strictEqual(t.versionOf('command not found'), null);
  assert.deepStrictEqual([t.older([2, 1, 331], [2, 1, 332]), t.older([2, 1, 332], [2, 1, 332]), t.older([3, 0, 0], [2, 1, 332]), t.older([2, 0, 999], [2, 1, 0])], [true, false, false, true]);
  assert.deepStrictEqual([t.state(LIST), t.state(''), t.state(LIST.replace('√ enabled', '× disabled'))], ['enabled', 'absent', 'disabled']);

  // A clean machine, a person at the keyboard: the two plugin commands, the key typed unseen, the budget asked.
  let f = fake({ answers: ['sk-ant-abc', '50', '', '12'] });
  assert.strictEqual(await t.main([], f.deps), 0);
  assert.ok(f.ran[2].startsWith('plugin marketplace add ') && f.ran[3] === 'plugin install sidekick@sidekick --scope user', f.ran.join(' | '));
  assert.strictEqual(f.saved.key, 'sk-ant-abc');
  assert.strictEqual(f.saved.asked[0][1], true, 'the key is asked for unseen');
  assert.deepStrictEqual(f.saved.budget, { limit: 50, reserve: 10, cycleDay: 12 });
  assert.ok(!f.log.join('\n').includes('sk-ant-abc'), 'the key is never printed');
  assert.match(f.log.join('\n'), /close Claude completely/);

  // Everything is there already: nothing is run, asked or written.
  f = fake({ list: LIST, key: true, budget: { limit: 30, reserve: 3, cycleDay: 5 } });
  assert.strictEqual(await t.main([], f.deps), 0);
  assert.deepStrictEqual([f.ran, f.saved], [['--version', 'plugin list'], {}]);
  assert.match(f.log.join('\n'), /installed already[\s\S]*key is in its file already[\s\S]*30 USD a cycle, 3 in reserve/);

  // --yes, or no terminal: no questions; the budget only when its numbers are given.
  f = fake({});
  assert.strictEqual(await t.main(['--yes', '--limit', '40'], f.deps), 0);
  assert.deepStrictEqual([f.saved.asked, f.saved.key, f.saved.budget], [undefined, undefined, { limit: 40, reserve: 10, cycleDay: 1 }]);
  f = fake({ tty: false });
  assert.strictEqual(await t.main([], f.deps), 0);
  assert.deepStrictEqual(f.saved, {});
  assert.match(f.log.join('\n'), /No API key\. Put one[\s\S]*the defaults; change with --limit/);

  // What is typed wrong is not saved.
  f = fake({ answers: ['my-password', 'abc', '', ''] });
  assert.strictEqual(await t.main([], f.deps), 0);
  assert.strictEqual(f.saved.key, undefined);
  assert.deepStrictEqual(f.saved.budget, { limit: 200, reserve: 10, cycleDay: 1 });
  assert.ok(!f.log.join('\n').includes('my-password'));
  f = fake({});
  assert.strictEqual(await t.main(['--yes', '--cycle-day', '31'], f.deps), 1);
  assert.strictEqual(f.saved.budget, undefined);

  // No Claude Code, or one too old: nothing is changed.
  f = fake({ claude: '' });
  assert.strictEqual(await t.main([], f.deps), 1);
  assert.deepStrictEqual(f.ran, ['--version']);
  assert.match(f.log.join('\n'), /`claude` command was not found[\s\S]*Nothing was changed/);
  f = fake({ claude: '2.0.14 (Claude Code)' });
  assert.strictEqual(await t.main([], f.deps), 1);
  assert.match(f.log.join('\n'), /2\.0\.14 is too old/);
  assert.strictEqual(f.ran.length, 2);

  // Claude Code refuses: said as it is, and the rest is not done. A marketplace that is there already is no refusal.
  f = fake({ fail: { 'plugin install': 'no such plugin' } });
  assert.strictEqual(await t.main([], f.deps), 1);
  assert.match(f.log.join('\n'), /could not install the mod: no such plugin/);
  assert.strictEqual(f.saved.asked, undefined);
  f = fake({ fail: { 'plugin marketplace add': 'Marketplace sidekick is already added' }, tty: false });
  assert.strictEqual(await t.main([], f.deps), 0);

  // Switched off: switched on. --check changes nothing. --remove runs the one uninstall.
  f = fake({ list: LIST.replace('√ enabled', '× disabled'), key: true, tty: false });
  assert.strictEqual(await t.main([], f.deps), 0);
  assert.strictEqual(f.ran[2], 'plugin enable sidekick@sidekick');
  f = fake({});
  assert.strictEqual(await t.main(['--check'], f.deps), 0);
  assert.deepStrictEqual([f.ran, f.saved], [['--version', 'plugin list'], {}]);
  assert.match(f.log.join('\n'), /The mod: not installed\nThe API key: none/);
  f = fake({ list: LIST });
  assert.strictEqual(await t.main(['--remove'], f.deps), 0);
  assert.deepStrictEqual(f.ran, ['plugin uninstall sidekick@sidekick --scope user']);
  console.log('ok install');
})().catch(e => { console.error(e); process.exitCode = 1; });
