'use strict';
// node tools/test_spend.js — the spend ledger: the billing cycle, what is counted, and the guard.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.API_SPEND_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-'));
const spend = require('./spend');

assert.strictEqual(spend.cycleStart(Date.UTC(2026, 11, 4), 1).slice(0, 10), '2026-12-01');
assert.strictEqual(spend.cycleStart(Date.UTC(2026, 11, 4), 12).slice(0, 10), '2026-11-12', 'the 12th has not come yet this month');
assert.strictEqual(spend.cycleStart(Date.UTC(2027, 0, 3), 12).slice(0, 10), '2026-12-12', 'across the new year');
assert.strictEqual(spend.cycleStart(Date.UTC(2026, 11, 12), 12).slice(0, 10), '2026-12-12');

const now = Date.UTC(2026, 11, 20, 12);
assert.strictEqual(spend.status(now).cycle, 0);
spend.record('translate', 'claude-haiku-5-5', 1.5);
spend.record('operator', 'claude-haiku-5-5', 0.25, 'screens');
spend.record('logdigest', 'claude-sonnet-5-5', 0.05);
fs.appendFileSync(spend.FILE, JSON.stringify({ at: '2020-01-01T00:00:00.000Z', tool: 'old', model: 'x', usd: 99 }) + '\nnot json\n');
const s = spend.status(Date.now());
assert.ok(Math.abs(s.cycle - 1.8) < 1e-9, 'an old row and a broken line are not counted');
assert.ok(Math.abs(s.left - 198.2) < 1e-9);
assert.deepStrictEqual(Object.keys(s.by).sort(), ['logdigest / claude-sonnet-5-5', 'operator / claude-haiku-5-5', 'translate / claude-haiku-5-5']);

assert.doesNotThrow(() => spend.guard(5));
assert.throws(() => spend.guard(190), /monthly budget/, 'the reserve is kept');
fs.writeFileSync(path.join(process.env.API_SPEND_DIR, 'config.json'), JSON.stringify({ limit: 300 }));
assert.doesNotThrow(() => spend.guard(190), 'the limit is the owner\'s to change');
console.log('ok spend');
