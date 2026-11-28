'use strict';
// node test_mod_summary.js — the summary the Claude mod "agent-bridge-board" draws (mod-summary.js):
// this window's unread mail, the stands with their holders, the courier's hour, the lowest Gemini
// pool. Fake board, nothing live.
const assert = require('assert');
const { summary } = require('./mod-summary');

const WIN = 'local_' + 'a'.repeat(8) + '-0000-4000-8000-' + '1'.repeat(12);
const hourAgo = new Date(Date.now() - 90 * 60e3).toISOString();
const deps = {
  bridgeDb: {
    boardPaused: () => true,
    readStands: () => [{ stand: '198', holder: WIN, since: new Date(Date.now() - 5 * 60e3).toISOString(), note: 'install  and test' },
                       { stand: '77', holder: 'other', since: new Date(Date.now() - 7 * 3600e3).toISOString(), note: '' }],
    readHelpers: () => [{}, {}],
    getDb: () => ({ prepare: () => ({ all: () => [{ result: 'rung' }, { result: 'failed: x' }, { result: 'not found' }] }) })
  },
  router: { nameOf: w => (w === WIN ? 'repos' : 'qfplayer  fork'), same: (a, b) => a === b },
  mailbox: {
    open: () => ({}), ownCursor: () => 10,
    urgentFor: (_r, _s, _c, after) => { assert.strictEqual(after, 10, 'counted from what the window has read');
      return [1, 2, 3, 4].map(i => ({ id: 10 + i, from: 'Claude', status: 'question', topic: 'stand' })); }
  },
  listening: w => w === WIN ? false : null,
  settings: { get: k => k === 'heldMcpServers' ? 'rea, rea-wsl,\n claude.ai *,,' : '' },
  quota: { pools: [{ remaining: 0.5, reset: 'r1', labels: ['Claude Sonnet 4.6'] }, { remaining: 0.09, reset: 'r2', labels: ['Gemini 4 Hydrogen (High)'] },
                   { remaining: 0.4, reset: 'r3', labels: ['Gemini 3.8 Flash (Low)'] }] }
};

const s = summary(deps, WIN);
assert.strictEqual(s.paused, true);
assert.deepStrictEqual([s.window.name, s.window.unread, s.window.listening], ['repos', 4, false]);
assert.deepStrictEqual(s.window.urgent.map(u => u.id), [12, 13, 14], 'the last three are named');
assert.deepStrictEqual(s.stands.map(x => [x.stand, x.mine, x.stale]), [['198', true, false], ['77', false, true]]);
assert.strictEqual(s.stands[0].note, 'install and test', 'spaces in a note are normalised');
assert.strictEqual(s.stands[1].holder, 'qfplayer fork');
assert.deepStrictEqual(s.courier, { lastHour: 3, failed: 2 });
assert.strictEqual(s.helpers, 2);
assert.deepStrictEqual(s.quota, { leftPct: 9, reset: 'r2' }, 'the lowest Gemini pool, not the Claude one');

assert.deepStrictEqual(s.hold, ['rea', 'rea-wsl', 'claude.ai *'], 'the servers kept out of a start, from the Settings tab');
assert.strictEqual(summary(deps, '').window, null, 'no window asked: no window part');
assert.strictEqual(summary(deps, 'not-a-window; DROP').window, null, 'an odd id is not taken');
void hourAgo;
console.log('ok 1/1 mod summary');
