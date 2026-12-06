'use strict';
// node tools/test_guard.js - the compaction guard's reader (guard.js) reads the WHOLE transcript, in parts, not only its
// tail; takes from an earlier part only what does not expire; writes each part's items as they come, without repeats.
// The API, the prices and the spend book are faked: nothing is paid and nothing real is written.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const stub = (file, exports) => { const p = require.resolve(file); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('./prices', { resolve: m => m, cost: () => 0.001 });
const spent = [];
stub('./spend', { guard: () => {}, record: (...a) => spent.push(a) });
const guard = require('./guard');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
const keyFile = path.join(dir, 'key.txt');
fs.writeFileSync(keyFile, 'sk-ant-test');
process.env.ANTHROPIC_KEY_FILE = keyFile;

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    // A short transcript is one part; a long one is cut into overlapping parts that together cover all of it.
    assert.deepStrictEqual(guard.split('abc'), ['abc']);
    const long = 'EARLY-DECISION ' + 'x'.repeat(700000) + ' LATE-STEP';
    const parts = guard.split(long);
    assert.ok(parts.length >= 3 && parts.length <= 8);
    assert.ok(parts[0].startsWith('EARLY-DECISION') && parts[parts.length - 1].endsWith('LATE-STEP'), 'the beginning is read too, not only the tail');
    ok('the whole transcript is read, in parts');

    const asked = [];
    global.fetch = async (url, opts) => {
      const user = JSON.parse(opts.body).messages[0].content;
      asked.push(user);
      const last = !/EARLIER part/.test(user) ;
      const items = last
        ? [{ kind: 'next', text: 'Install build 12 on the stand', keys: ['install'] }, { kind: 'decision', text: 'The owner wants one revision, not patches', quote: 'one revision' }]
        : [{ kind: 'decision', text: 'The owner wants one revision, not patches' }, { kind: 'next', text: 'A step that was finished later' },
           { kind: 'decision', text: 'Thresholds per plan: Pro 5 %, Max 1 %', quote: 'Pro 5 %' }];
      return { ok: true, json: async () => ({ usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(items) }] }) };
    };
    const tx = path.join(dir, 'tx.txt');
    fs.writeFileSync(tx, long);
    const ledger = path.join(dir, 'ledger', 'LEDGER.jsonl');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(ledger, JSON.stringify({ id: 7, kind: 'todo', text: 'An older open item', status: 'open' }) + '\n');
    const wrote = await guard.run(tx, ledger, 'proj', 'haiku');
    const rows = fs.readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.strictEqual(asked.length, parts.length, 'every part was asked');
    assert.ok(asked.every(u => u.includes('#7 todo: An older open item')), 'each part is given the open list');
    assert.strictEqual(asked.filter(u => /LATEST part/.test(u)).length, 1);
    const texts = rows.slice(1).map(r => r.kind + ': ' + r.text);
    assert.deepStrictEqual(texts.sort(), ['decision: The owner wants one revision, not patches', 'decision: Thresholds per plan: Pro 5 %, Max 1 %', 'next: Install build 12 on the stand'],
      'an earlier part gives its decisions but not its "next"; a repeat across parts is written once');
    assert.strictEqual(wrote, 3);
    assert.deepStrictEqual(rows.map(r => r.id), [7, 8, 9, 10], 'ids go on from the ledger\'s last');
    assert.strictEqual(spent.length, parts.length, 'every request is recorded in the spend book');
    ok('earlier parts give decisions only, nothing is written twice, ids continue');

    // One part failing does not lose the others; all failing is an error.
    let k = 0;
    const good = global.fetch;
    global.fetch = async (u, o) => (++k === 1 ? { ok: false, json: async () => ({ error: 'overloaded' }) } : good(u, o));
    fs.writeFileSync(ledger, '');
    assert.ok(await guard.run(tx, ledger, 'proj', 'haiku') >= 1, 'the parts that answered are kept');
    global.fetch = async () => ({ ok: false, json: async () => ({ error: 'down' }) });
    await assert.rejects(guard.run(tx, ledger, 'proj', 'haiku'), /API/);
    ok('a failed part does not lose the others');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/3 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
