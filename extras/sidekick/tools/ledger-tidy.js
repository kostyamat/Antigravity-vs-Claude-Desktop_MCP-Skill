#!/usr/bin/env node
// ledger-tidy.js — put a project's ledger in order (owner, 13.12.2026, head lead's ledger #8386: «put that file in order, it is a fright»).
//
//   node tools/ledger-tidy.js --ledger <project>/.agents/ledger/LEDGER.jsonl [--verdicts V.jsonl ...] [--context PLAN.md ...] [--days 3] [--go]
//
// 1. Records in force (decision, fact, result, event, device, idea) that are 'open' become 'kept': 'open' means work only (lib/ledger.ts).
// 2. A duplicated id: the later entry gets a new id (closing by id must hit one entry).
// 3. Verdicts of tools/ledger-triage.js: DONE closes, SUPERSEDED and DUP supersede — only when the proving entry exists and was one of the
//    candidates the model was shown for that item; the proof is written into `how`. OPEN and anything unproven change nothing.
// 4. The archive: everything not open and written more than --days days ago moves to archive/LEDGER_YYYY-MM.jsonl beside the ledger (merged
//    with what is there, by id); the live file keeps the open work and the last days. The count of entries before and after must match.
// Without --go it prints what it would do and writes nothing.

const fs = require('fs');
const path = require('path');
const { save } = require('./save');

const RECORD_KINDS = new Set(['decision', 'fact', 'result', 'event', 'device', 'idea']);

const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l)) : []);
const write = (file, list, expected) => { fs.mkdirSync(path.dirname(file), { recursive: true }); if (!save(file, list.map(x => JSON.stringify(x)).join('\n') + (list.length ? '\n' : ''), expected)) throw new Error(`${file} changed meanwhile: run it again`); };
const stamp = d => new Date(d.getTime() + 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' CET';

// Words of a quote as they must stand in the context (case, spaces, quotes and dashes of either kind do not matter).
const norm = s => String(s || '').toLowerCase().replace(/[«»"'‘’“”`*_]/g, '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

function tidy(list, verdicts, cutoff, at, context = '') {
  const report = { kept: 0, renumbered: [], done: 0, superseded: 0, dup: 0, unproven: 0, open: 0, stale: 0, needed: 0 };
  const ctx = norm(context);
  // 1
  for (const e of list) if (e.status === 'open' && RECORD_KINDS.has(e.kind)) { e.status = 'kept'; report.kept++; }
  // 2
  let max = list.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0);
  const seen = new Set();
  for (const e of list) {
    if (seen.has(e.id)) { report.renumbered.push(`${e.id} -> ${max + 1}`); e.renumbered_from = e.id; e.id = ++max; }
    seen.add(e.id);
  }
  // 3
  const byId = new Map(list.map(e => [e.id, e]));
  for (const v of verdicts) {
    const e = byId.get(v.id);
    if (!e || e.status !== 'open' || RECORD_KINDS.has(e.kind)) continue;
    if (v.v === 'OPEN') { report.open++; continue; }
    // the second pass (--mode stale): STALE only with a quote that really stands in the context; NEEDED keeps it open and notes its owner
    if (v.v === 'NEEDED') { if (v.line) e.line = v.line; report.needed++; continue; }
    if (v.v === 'STALE') {
      const q = norm(v.quote);
      if (q.split(' ').length < 4 || !ctx.includes(q)) { report.unproven++; continue; }
      Object.assign(e, { status: 'superseded', how: `triage 13.12 (Sonnet), stale against the plan/slice: «${String(v.quote).slice(0, 200)}» — ${String(v.why || '').slice(0, 100)}`, closed_at: at });
      report.stale++;
      continue;
    }
    const proof = byId.get(v.by);
    if (!proof || v.by === v.id || !(v.cands || []).includes(v.by) || (v.v === 'DUP' && !(v.by < v.id))) { report.unproven++; continue; }
    const why = String(v.why || '').slice(0, 140);
    if (v.v === 'DONE') { Object.assign(e, { status: 'done', how: `triage 13.12 (Sonnet, checked by the lead): ${why} — proof #${v.by}`, closed_at: at }); report.done++; }
    else if (v.v === 'SUPERSEDED') { Object.assign(e, { status: 'superseded', how: `triage 13.12 (Sonnet): ${why} — by #${v.by}`, closed_at: at }); report.superseded++; }
    else if (v.v === 'DUP') { Object.assign(e, { status: 'superseded', how: `triage 13.12 (Sonnet): duplicate of #${v.by}`, closed_at: at }); report.dup++; }
  }
  // 4
  const live = [], archived = new Map();
  for (const e of list) {
    if (e.status === 'open' || String(e.at || '') >= cutoff) { live.push(e); continue; }
    const m = String(e.at || '').slice(0, 7) || '2026-11';
    if (!archived.has(m)) archived.set(m, []);
    archived.get(m).push(e);
  }
  return { report, live, archived };
}

function main() {
  const opt = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const file = opt('--ledger');
  if (!file) { console.log('usage: node tools/ledger-tidy.js --ledger LEDGER.jsonl [--verdicts FILE] [--days 3] [--go]'); process.exit(2); }
  const days = Number(opt('--days') || 3);
  const at = stamp(new Date());
  const cutoff = stamp(new Date(Date.now() - days * 86400e3)).slice(0, 10);
  const st = fs.existsSync(file) ? fs.statSync(file) : undefined;
  const list = read(file);
  const verdicts = process.argv.flatMap((a, i) => (a === '--verdicts' ? read(process.argv[i + 1]) : []));
  const context = process.argv.flatMap((a, i) => (a === '--context' ? [fs.readFileSync(process.argv[i + 1], 'utf8')] : [])).join('\n');
  const archDir = path.join(path.dirname(file), 'archive');
  const before = list.length;
  const { report, live, archived } = tidy(list, verdicts, cutoff, at, context);
  const merged = new Map();
  let archBefore = 0;
  for (const [m, add] of archived) {
    const f = path.join(archDir, `LEDGER_${m}.jsonl`);
    const old = read(f);
    archBefore += old.length;
    const ids = new Set(add.map(e => e.id));
    merged.set(f, [...old.filter(e => !ids.has(e.id)), ...add].sort((a, b) => a.id - b.id));
  }
  const archAfter = [...merged.values()].reduce((s, l) => s + l.length, 0);
  const open = live.filter(e => e.status === 'open');
  const byKind = {};
  for (const e of open) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  console.log(JSON.stringify({ ...report, renumbered: report.renumbered.join(', ') || 'none' }));
  console.log(`cutoff ${cutoff}: live ${live.length} (open work ${open.length}: ${JSON.stringify(byKind)}), to the archive ${[...archived.values()].reduce((s, l) => s + l.length, 0)} in ${[...merged.keys()].map(f => path.basename(f)).join(', ') || 'none'}`);
  if (live.length + archAfter - archBefore !== before) throw new Error(`count mismatch: ${before} before, ${live.length} live + ${archAfter - archBefore} new in the archive`);
  if (!process.argv.includes('--go')) { console.log('dry run: nothing written (--go writes)'); return; }
  for (const [f, l] of merged) write(f, l);
  write(file, live, st ? `${st.size}:${st.mtimeMs}` : 'absent');
  console.log(`written: ${file} (${live.length}) and ${merged.size} archive file(s)`);
}

module.exports = { tidy };
if (require.main === module) { try { main(); } catch (e) { console.error(e.message); process.exit(1); } }
