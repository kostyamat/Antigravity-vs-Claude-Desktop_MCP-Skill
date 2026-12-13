// node tools/test_ledger_tidy.js — the clean-up keeps every entry, closes only with a proof the model was shown, and never archives open work.
const assert = require('assert');
const { tidy } = require('./ledger-tidy');
const { candidates, parse } = require('./ledger-triage');

const E = (id, kind, status, at, text = `item ${id}`) => ({ id, kind, status, at, keys: [], text });
const list = [
  E(1, 'todo', 'open', '2026-12-01 08:00 CET', 'prove gps fix after sleep build twelve'),
  E(2, 'decision', 'open', '2026-12-01 09:00 CET'),
  E(3, 'todo', 'open', '2026-12-02 09:00 CET'),
  E(4, 'result', 'open', '2026-12-03 09:00 CET', 'proved gps fix after sleep build twelve'),
  E(4, 'todo', 'open', '2026-12-12 09:00 CET'), // a duplicated id
  E(5, 'defect', 'open', '2026-12-02 10:00 CET'),
  E(6, 'todo', 'open', '2026-12-02 11:00 CET'),
];
const verdicts = [
  { id: 1, v: 'DONE', by: 4, why: 'result says proved', cands: [4] },
  { id: 3, v: 'DONE', by: 4, why: 'not shown', cands: [] },          // proof not among its candidates: unproven
  { id: 5, v: 'DUP', by: 6, why: 'same', cands: [6] },               // a DUP must point to an OLDER id: unproven
  { id: 6, v: 'SUPERSEDED', by: 2, why: 'decision voids it', cands: [2] },
];
const r = tidy(list.map(e => ({ ...e })), verdicts, '2026-12-10', 'now');
assert.strictEqual(r.report.kept, 2);
assert.deepStrictEqual(r.report.renumbered, ['4 -> 7']);
assert.strictEqual(r.report.done, 1);
assert.strictEqual(r.report.superseded, 1);
assert.strictEqual(r.report.unproven, 2);
const all = [...r.live, ...[...r.archived.values()].flat()];
assert.strictEqual(all.length, list.length, 'no entry lost');
assert.deepStrictEqual(r.live.map(e => e.id).sort((a, b) => a - b), [3, 5, 7], 'open work and the last days stay live');
assert.ok(r.archived.get('2026-12').every(e => e.status !== 'open'), 'nothing open in the archive');
assert.match(all.find(e => e.id === 1).how, /proof #4/);

// the triage: an item's candidates are later entries or older open work, alike by at least three stems; the answer is parsed per item
const c = candidates([E(10, 'todo', 'open', 'a', 'prove gps fix after sleep build twelve'), E(11, 'result', 'kept', 'b', 'gps fix proved after sleep build twelve'), E(12, 'todo', 'open', 'c', 'unrelated words here')]);
assert.deepStrictEqual(c.find(x => x.item.id === 10).cands.map(e => e.id), [11]);
assert.deepStrictEqual(c.find(x => x.item.id === 12).cands, []);
const p = parse('{"id":10,"v":"DONE","by":11,"why":"proved"}\n{"id":99,"v":"DONE","by":1}\n{"id":12,"v":"MAYBE"}', c);
assert.deepStrictEqual(p.map(v => `${v.id} ${v.v} ${v.by}`), ['10 DONE 11']);
console.log('test_ledger_tidy: ok');
