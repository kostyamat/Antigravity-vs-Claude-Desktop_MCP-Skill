#!/usr/bin/env node
// ledger-triage.js — which OPEN work items of a ledger are already finished, replaced or duplicated, judged by a model on the API credits.
// Why (owner, 13.12.2026, ledger #8386 of the head lead): «4182 open items… why are they not solved?» Most were done long ago and never
// closed. Nobody closes in bulk without evidence, so every verdict names the ledger entry that proves it, and only an entry the model was
// shown for that item counts (ledger-tidy.js --verdicts checks that before it closes anything).
//
//   node tools/ledger-triage.js --ledger FILE --out VERDICTS.jsonl [--model sonnet] [--batch 60] [--go]
//
// Without --go it only counts the items and the cost. Items already judged in --out are skipped, so a broken run resumes.
// Work kinds: todo, defect, promise, ask, next, reminder. Candidates of an item: the 6 entries most alike it (shared word stems of text and
// keys) among the LATER entries of any status, and the older OPEN work items (a duplicate keeps the older one).

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');

const WORK = new Set(['todo', 'defect', 'promise', 'ask', 'next', 'reminder']);
const STOP = new Set('the and for that this with from have what when will your into are was not but you they them owner lead must should after before then than each only also more one two its his her has had been were which their there about would could'.split(' '));

function stems(text) {
  const set = new Set();
  for (const w of String(text).toLowerCase().match(/[\p{L}\p{N}_.-]{3,}/gu) || []) if (!STOP.has(w)) set.add(w.slice(0, 6));
  return set;
}

function readLedger(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
}

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const show = (e, n) => `#${e.id} ${e.kind} [${e.status}] ${e.at || ''}: ${cut(e.text, n)}${e.how ? ` {closed: ${cut(e.how, 80)}}` : ''}`;

// The candidates of every open work item, by shared stems (an inverted index keeps it fast on thousands of entries).
function candidates(list, per = 6) {
  const st = list.map(e => stems(`${e.text} ${(e.keys || []).join(' ')}`));
  const index = new Map();
  st.forEach((s, i) => { for (const w of s) { if (!index.has(w)) index.set(w, []); index.get(w).push(i); } });
  const out = [];
  list.forEach((e, i) => {
    if (e.status !== 'open' || !WORK.has(e.kind)) return;
    const hits = new Map();
    for (const w of st[i]) {
      const posts = index.get(w);
      if (!posts || posts.length > 400) continue; // a word in hundreds of entries says nothing
      for (const j of posts) if (j !== i) hits.set(j, (hits.get(j) || 0) + 1);
    }
    const ok = [...hits].filter(([j, n]) => n >= 3 && (list[j].id > e.id || (list[j].status === 'open' && WORK.has(list[j].kind))))
      .sort((a, b) => b[1] - a[1] || list[b[0]].id - list[a[0]].id).slice(0, per).map(([j]) => list[j]);
    out.push({ item: e, cands: ok });
  });
  return out;
}

const SYSTEM = [
  'You check the work ledger of a software project (an Android car head-unit firmware). Each ITEM is an open piece of work (todo, defect,',
  'promise, ask, next step, reminder). Under it are CANDIDATES: other ledger entries that may show it finished, replaced or duplicated.',
  'For each item give exactly one verdict:',
  'DONE — a candidate states that THIS work was done, fixed, delivered, answered or verified (not planned, not only a part of it).',
  'SUPERSEDED — a candidate (a later decision or item) makes this work void, or replaces it with different work.',
  'DUP — a candidate with a LOWER id is an open item asking for the same work (the older one stays open).',
  'OPEN — none of these is clearly shown by a candidate.',
  'Be strict: when unsure, OPEN. Time passing proves nothing. "by" is the id of the candidate that proves the verdict (null for OPEN).',
  'Answer JSON lines only, one per item, nothing else: {"id":N,"v":"DONE|SUPERSEDED|DUP|OPEN","by":N|null,"why":"at most 15 words"}',
].join('\n');

async function ask(key, model, user) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 8000, system: SYSTEM, messages: [{ role: 'user', content: user }] }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const u = body.usage || {};
  spend.record('ledger-triage', model, prices.cost(model, u.input_tokens || 0, u.output_tokens || 0, false), 'ledger');
  return (body.content || []).map(c => c.text || '').join('');
}

function parse(text, batch) {
  const want = new Map(batch.map(b => [b.item.id, b]));
  const out = [];
  for (const m of String(text).matchAll(/\{[^{}]*"id"\s*:\s*\d+[^{}]*\}/g)) {
    let v; try { v = JSON.parse(m[0]); } catch (_) { continue; }
    const b = want.get(Number(v.id));
    if (!b || !/^(DONE|SUPERSEDED|DUP|OPEN)$/.test(v.v)) continue;
    out.push({ id: b.item.id, v: v.v, by: v.by == null ? null : Number(v.by), why: cut(v.why, 140), cands: b.cands.map(c => c.id) });
    want.delete(b.item.id);
  }
  return out;
}

async function main() {
  const opt = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const file = opt('--ledger'), outFile = opt('--out');
  if (!file || !outFile) { console.log('usage: node tools/ledger-triage.js --ledger FILE --out VERDICTS.jsonl [--model sonnet] [--batch 60] [--go]'); process.exit(2); }
  const model = prices.resolve(opt('--model') || 'sonnet');
  const size = Number(opt('--batch')) || 60;
  const done = new Set(fs.existsSync(outFile) ? readLedger(outFile).map(v => v.id) : []);
  const all = candidates(readLedger(file)).filter(x => !done.has(x.item.id));
  const batches = [];
  for (let i = 0; i < all.length; i += size) batches.push(all.slice(i, i + size));
  const users = batches.map(b => b.map(({ item, cands }) =>
    `ITEM ${show(item, 420)}${item.quote ? ` (owner: «${cut(item.quote, 160)}»)` : ''}\n` +
    (cands.length ? cands.map(c => `  - ${show(c, 300)}`).join('\n') : '  (no candidates)')).join('\n\n'));
  const est = users.reduce((s, u) => s + prices.cost(model, Math.ceil((SYSTEM.length + u.length) / 3.5), 3000, false), 0);
  console.log(`${all.length} open work items to judge (${done.size} already in ${outFile}), ${batches.length} requests to ${model}, about $${est.toFixed(2)}`);
  if (!process.argv.includes('--go')) return;
  spend.guard(est);
  const keyFile = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${keyFile}`);
  let next = 0, failed = 0;
  const tally = {};
  const worker = async () => {
    while (next < batches.length) {
      const i = next++;
      try {
        const got = parse(await ask(key, model, users[i]), batches[i]);
        fs.appendFileSync(outFile, got.map(v => JSON.stringify(v)).join('\n') + (got.length ? '\n' : ''));
        for (const v of got) tally[v.v] = (tally[v.v] || 0) + 1;
        if (got.length < batches[i].length) failed += batches[i].length - got.length;
      } catch (e) { failed += batches[i].length; console.error(`batch ${i}: ${e.message}`); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log(`verdicts ${JSON.stringify(tally)}; not judged ${failed} (run again to retry them)`);
}

module.exports = { stems, candidates, parse };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
