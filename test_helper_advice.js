'use strict';
// node test_helper_advice.js — what a lead is told about its helpers' quota: only when it matters, only to a lead that has helpers
// (helper-advice.js), and nobody is pushed or woken. The numbers are the owner's of 4.12.2026: 70 % left is normal working state,
// his alert at 15 %, the board's stop at 8 %.
const assert = require('assert');
const { advice } = require('./helper-advice');
const { ADVISE_LEFT, WARN_LEFT, STOP_LEFT } = require('./quota-watch');

assert.deepStrictEqual([ADVISE_LEFT, WARN_LEFT, STOP_LEFT], [35, 15, 8]);

const base = { factor: 1, rate: 0, minToFloor: null, mine: ['port', 'ui'], all: 2 };

assert.strictEqual(advice({ ...base, left: 70 }), '', '70 % left: the normal working state, nothing said');
assert.strictEqual(advice({ ...base, left: 36 }), '', 'just above the advice line');
assert.strictEqual(advice({ ...base, left: 35 }).length > 0, true, 'at 35 % the lead is advised');
assert.strictEqual(advice({ ...base, left: 70, rate: 3, minToFloor: 21 }).length > 0, true, 'falling fast: the floor within half an hour, advised even at 70 %');
assert.strictEqual(advice({ ...base, left: 70, rate: 0.3, minToFloor: 216 }), '', 'falling slowly at 70 %: nothing');
assert.strictEqual(advice({ ...base, left: 20, mine: [] }), '', 'a lead without helpers hears nothing');
assert.strictEqual(advice({ ...base, left: 20, mine: undefined }), '');
assert.strictEqual(advice({ ...base, left: 30, factor: 4 }), '', 'on a plan four times Pro, 30 % is 120 Pro-equivalent: plenty');
assert.strictEqual(advice({ ...base, left: 8, factor: 4 }).length > 0, true, '8 % of a 4x plan is 32 Pro-equivalent: advised');

const t = advice({ ...base, left: 22, rate: 0.6, minToFloor: 28 });
assert.match(t, /\(port, ui\): 22 % left/);
assert.match(t, /0\.6 % a minute in all \(about 0\.3 % each of 2 helpers\), 28 min to the 5 % floor/);
assert.match(t, /alerted at 15 % and the board stops every helper at 8 %/);
assert.match(t, /set_helper\(\{ helper, stop: true, why \}\)/, 'it names the call that stops a helper');
assert.match(t, /the account must be switched, naming the exact point it stopped at/, 'and what to tell the owner when it cannot finish');
assert.match(advice({ ...base, left: 30 }), /no pace is measured now/);

// The summary carries it for the asking window only.
const ms = require('./mod-summary');
const mkDeps = (mine) => {
  const helpers = [{ helper: 'h1', lead: 'local_lead01', stopped: null }, { helper: 'h2', lead: 'local_other02', stopped: null }, { helper: 'h3', lead: 'local_lead01', stopped: { at: 'x' } }];
  return {
    bridgeDb: { boardPaused: () => false, readStands: () => [], readHelpers: () => helpers, getDb: () => ({ prepare: () => ({ all: () => [] }) }) },
    router: { nameOf: id => 'N:' + id, same: (a, b) => a === b, agentOf: () => 'Gemini' },
    mailbox: { open: () => ({}), ownCursor: () => null, urgentFor: () => [] },
    listening: () => true,
    settings: { get: () => '', planFactor: () => 1 },
    quota: { pools: [{ remaining: 0.2, reset: new Date(Date.now() + 3600e3).toISOString(), labels: ['Gemini 4 Hydrogen (High)'] }] },
  };
};
const mine = ms.summary(mkDeps(), 'local_lead01');
assert.match(mine.advice || '', /\(N:h1\): 20 % left/, 'its own helper only, a stopped one and another lead\'s are not named');
assert.strictEqual(ms.summary(mkDeps(), 'local_nohelp03').advice, undefined, 'a lead without helpers: no advice');
assert.strictEqual(ms.summary(mkDeps(), '').advice, undefined, 'no window asking: no advice');
console.log('ok helper advice');
