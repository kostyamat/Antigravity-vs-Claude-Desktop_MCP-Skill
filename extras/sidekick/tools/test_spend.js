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

// The day: perDay by the local clock, what runs past it, and whose day a row belongs to.
const conf = c => fs.writeFileSync(path.join(process.env.API_SPEND_DIR, 'config.json'), JSON.stringify(c));
const row = (d, usd, tool = 'ask') => JSON.stringify({ at: d.toISOString(), tool, model: 'claude-haiku-5-5', usd }) + '\n';
const noon = new Date(2026, 11, 20, 12);
fs.writeFileSync(spend.FILE, row(new Date(2026, 11, 19, 23, 59, 59), 1.9) + row(new Date(2026, 11, 20, 0, 0, 1), 1) + row(new Date(2026, 11, 20, 9), 0.5, 'secretary'));
conf({ limit: 300 });
assert.doesNotThrow(() => spend.guard(50, { tool: 'ask' }, noon.getTime()), 'no daily limit unless one is set');
conf({ limit: 300, perDay: 2 });
assert.ok(Math.abs(spend.status(noon.getTime()).today - 1.5) < 1e-9, 'yesterday 23:59 is not today, 00:00:01 is, and an exempt tool counts');
assert.doesNotThrow(() => spend.guard(0.4, { tool: 'ask' }, noon.getTime()), 'under');
assert.throws(() => spend.guard(0.6, { tool: 'ask' }, noon.getTime()), /daily limit: 1\.50 of 2 USD.*Antigravity helper \(Gemini Helium, low effort\).*tomorrow/, 'over');
assert.throws(() => spend.guard(0.6, undefined, noon.getTime()), /daily limit/, 'a run that names no tool is not exempt');
for (const tool of ['canon-sweep', 'secretary', 'foreman', 'waits', 'guard', 'translate-android', 'canon-check', 'daily-truth', 'day-memory', 'team-memory']) assert.doesNotThrow(() => spend.guard(5, { tool }, noon.getTime()), tool);
assert.throws(() => spend.guard(0.6, { tool: 'german-watch' }, noon.getTime()), /daily limit/, 'a watch of other people\'s work waits until tomorrow');
assert.throws(() => spend.guard(295, { tool: 'secretary' }, noon.getTime()), /monthly budget/, 'the cycle holds for everybody');
assert.throws(() => spend.guard(0.2, { tool: 'ask' }, new Date(2026, 11, 19, 23, 59, 59, 900).getTime()), /daily limit/, 'a second before midnight the old day still counts');
assert.doesNotThrow(() => spend.guard(0.9, { tool: 'ask' }, new Date(2026, 11, 21, 0, 0, 1).getTime()), 'after midnight the day is new');
// dearPerDay 0 closes every model but Haiku, whoever asks
conf({ limit: 300, dearPerDay: 0, dearInstead: 'Ask the helper.' });
assert.throws(() => spend.guard(0.1, { tool: 'canon-sweep', model: 'claude-sonnet-5-6' }, noon.getTime()), /closed on this machine\. Ask the helper\./);
assert.doesNotThrow(() => spend.guard(0.1, { tool: 'canon-sweep', model: 'claude-haiku-5-5' }, noon.getTime()));
conf({ limit: 300, perDay: 2 });
assert.match(require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'spend.js')], { encoding: 'utf8' }), /; today \d+\.\d+ of 2 a day; left/);
console.log('ok spend');
