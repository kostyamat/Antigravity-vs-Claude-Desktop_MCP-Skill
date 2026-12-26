'use strict';
// node test_mod_summary.js — the summary the Claude mod "agent-bridge-board" draws (mod-summary.js):
// this window's unread mail, the stands with their holders, the courier's hour, the lowest Gemini
// pool. Fake board, nothing live.
const assert = require('assert');
const { summary } = require('./mod-summary');

const WIN = 'local_' + 'a'.repeat(8) + '-0000-4000-8000-' + '1'.repeat(12);
const hourAgo = new Date(Date.now() - 90 * 60e3).toISOString();
let reads = 0;
const deps = {
  bridgeDb: {
    boardPaused: () => true,
    readStands: () => [{ stand: '198', holder: WIN, since: new Date(Date.now() - 5 * 60e3).toISOString(), note: 'install  and test' },
                       { stand: '77', holder: 'other', since: new Date(Date.now() - 7 * 3600e3).toISOString(), note: '' }],
    readHelpers: () => [{}, {}],
    lastMessageId: () => 14,
    readAllMessages: o => { reads++; assert.deepStrictEqual(o, { since: 10, brief: true }, 'counted from what the window has read, without the words');
      return [1, 2, 3, 4].map(i => ({ id: 10 + i, from: 'Claude', status: 'question', topic: 'stand' })); },
    getDb: () => ({ prepare: () => ({ all: () => [{ result: 'relayed to local_x' }, { result: 'rate limit' }, { result: 'not found' }] }) })
  },
  router: { nameOf: w => (w === WIN ? 'repos' : 'qfplayer  fork'), same: (a, b) => a === b },
  mailbox: {
    open: () => ({ isUrgent: () => true, isForMe: () => true, isMail: () => true, isMyOwn: () => false }), ownCursor: () => 10
  },
  listening: w => w === WIN ? false : null,
  settings: { get: () => '' },
  quota: { pools: [{ remaining: 0.5, reset: 'r1', labels: ['Claude Sonnet 4.6'] }, { remaining: 0.09, reset: 'r2', labels: ['Gemini 4 Hydrogen (High)'] },
                   { remaining: 0.4, reset: 'r3', labels: ['Gemini 3.8 Flash (Low)'] }] }
};

const s = summary(deps, WIN);
summary(deps, WIN);
assert.strictEqual(reads, 1, 'nothing written and nothing read since: the figures are kept');
assert.strictEqual(s.paused, true);
assert.deepStrictEqual([s.window.name, s.window.unread, s.window.listening], ['repos', 4, false]);
assert.deepStrictEqual(s.window.urgent.map(u => u.id), [12, 13, 14], 'the last three are named');
assert.deepStrictEqual(s.stands.map(x => [x.stand, x.mine, x.stale]), [['198', true, false], ['77', false, true]]);
assert.strictEqual(s.stands[0].note, 'install and test', 'spaces in a note are normalised');
assert.strictEqual(s.stands[1].holder, 'qfplayer fork');
assert.deepStrictEqual(s.courier, { lastHour: 3, failed: 2 });
assert.strictEqual(s.helpers, 2);
assert.deepStrictEqual(s.quota, { leftPct: 9, reset: 'r2' }, 'the lowest Gemini pool, not the Claude one');

assert.strictEqual(s.hold, undefined, 'MCP servers on demand are the machine mod\'s, not the board\'s: the summary carries no list');
assert.strictEqual(summary(deps, '').window, null, 'no window asked: no window part');
assert.strictEqual(summary(deps, 'not-a-window; DROP').window, null, 'an odd id is not taken');
void hourAgo;
console.log('ok 1/1 mod summary');

// A quota answer that belongs to a window that has reset is not shown (owner, 4.12.2026: 82 % in the status line, 31 % in Antigravity).
{
  const ms = require('./mod-summary');
  const now = Date.parse('2026-12-04T05:00:00Z');
  const gem = (reset, remaining) => ({ pools: [{ remaining, reset, labels: ['Gemini 4 Hydrogen (High)'] }] });
  assert.strictEqual(ms.staleQuota(gem('2026-12-04T03:58:02Z', 0.82), now), true, 'the reset was an hour ago: that window is over');
  assert.strictEqual(ms.staleQuota(gem('2026-12-04T08:58:02Z', 0.29), now), false, 'the reset is still ahead');
  assert.strictEqual(ms.staleQuota({ error: 'no answer' }, now), true);
  assert.strictEqual(ms.staleQuota(null, now), true);
  assert.strictEqual(ms.staleQuota({ pools: [{ remaining: 0.5, labels: ['x'] }] }, now), false, 'no reset time given: nothing says it is old');
}
