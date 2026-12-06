'use strict';
// node tools/test_prices.js — the model names the helpers accept, and what a run costs on each.
const assert = require('assert');
const { resolve, cost, TABLE } = require('./prices');

assert.strictEqual(resolve('haiku'), 'claude-haiku-5-5');
assert.strictEqual(resolve('Fable'), 'claude-fable-5-2');
assert.strictEqual(resolve('claude-opus-5-5'), 'claude-opus-5-5');
assert.strictEqual(resolve(undefined), 'claude-haiku-5-5', 'the default is the cheapest');
assert.throws(() => resolve('gpt'), /unknown model/);
assert.ok(Math.abs(cost('haiku', 1e6, 1e6) - 0.6) < 1e-9);
assert.ok(Math.abs(cost('sonnet', 1e6, 1e6) - 12) < 1e-9);
assert.ok(Math.abs(cost('fable', 1e6, 1e6) - 48) < 1e-9);
assert.ok(Math.abs(cost('fable', 1e6, 1e6, true) - 24) < 1e-9, 'a batch is half');
assert.ok(cost('fable', 1, 1) > 80 * cost('haiku', 1, 1) * 0.99, 'Fable is some eighty times Haiku');
assert.ok(Object.values(TABLE).every(m => m.use && m.use.length > 10), 'each model says what it is for');
console.log('ok prices');
