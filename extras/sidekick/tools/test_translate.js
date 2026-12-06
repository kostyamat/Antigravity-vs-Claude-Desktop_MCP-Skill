'use strict';
// node tools/test_translate.js — the pure parts of translate.js: chunking that never cuts a code fence, the target path, the cost.
const assert = require('assert');
const path = require('path');
const { chunk, estimateTokens, targetPath, prompt, cost } = require('./translate');

// Small text stays whole.
assert.deepStrictEqual(chunk('a\n\nb\n', 1000), ['a\n\nb\n']);

// Blocks are packed up to the limit and cut at blank lines only.
const para = n => 'x'.repeat(n) + '\n\n';
const parts = chunk(para(40) + para(40) + para(40), 100);
assert.strictEqual(parts.length, 2);
assert.ok(parts.every(p => p.length <= 100 + 2), 'each part stays near the limit');
assert.strictEqual(parts.join('\n'), para(40) + para(40) + para(40), 'nothing is lost and the order is kept');

// A blank line inside a ``` fence is not a cut point, and a long fence is kept whole.
const code = '```js\nconst a = 1;\n\nconst b = 2;\n```\n\n';
const withCode = 'intro\n\n' + code + 'outro\n';
const c2 = chunk(withCode, 20);
assert.ok(c2.some(p => p.includes('const a = 1;\n\nconst b = 2;')), 'the fence is in one piece');
assert.strictEqual(c2.join('\n'), withCode);

// Target path: NAME.<lang>.EXT beside the source, or in the output folder.
assert.strictEqual(targetPath(path.join('d', 'README.md'), 'uk'), path.join('d', 'README.uk.md'));
assert.strictEqual(targetPath(path.join('d', 'GUIDE.md'), 'de', path.join('o')), path.join('o', 'GUIDE.de.md'));

assert.strictEqual(estimateTokens(350), 100);
assert.match(prompt('uk', 'Hello'), /Ukrainian[\s\S]*Never translate or alter code blocks[\s\S]*Hello$/);
assert.ok(Math.abs(cost(1e6, 1e6, 'standard') - 0.6) < 1e-9, '0.10 in + 0.50 out per million');
assert.ok(Math.abs(cost(1e6, 1e6, 'batch') - 0.3) < 1e-9, 'half in a batch');
console.log('ok translate');
