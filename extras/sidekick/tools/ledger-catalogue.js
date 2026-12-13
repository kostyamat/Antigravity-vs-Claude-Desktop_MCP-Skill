#!/usr/bin/env node
// ledger-catalogue.js — the open work of a ledger as a catalogue by owning line (owner 13.12.2026, head lead ledger #8386: «maybe turn this
// file into a catalogue»). Reads LEDGER.jsonl (open entries; `line` set by ledger-triage --mode stale / ledger-tidy), writes OPEN_BY_LINE.md
// beside it: one section per line, newest first, one row per item (id, kind, date, due, first 200 characters). Each line reviews its own
// section in one batch and closes what is done with ledger_close and its proof.
//
//   node tools/ledger-catalogue.js --ledger <project>/.agents/ledger/LEDGER.jsonl
const fs = require('fs');
const path = require('path');

const opt = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const file = opt('--ledger');
if (!file) { console.log('usage: node tools/ledger-catalogue.js --ledger LEDGER.jsonl'); process.exit(2); }
const open = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.status === 'open');
const by = new Map();
for (const e of open) { const k = e.line || 'not assigned'; if (!by.has(k)) by.set(k, []); by.get(k).push(e); }
const order = [...by.keys()].sort((a, b) => by.get(b).length - by.get(a).length);
const cut = s => String(s || '').replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 200);
const out = [
  `# Open work by line — ${path.basename(path.dirname(path.dirname(path.dirname(file))))}`,
  '',
  `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from ${file} by sidekick tools/ledger-catalogue.js. ${open.length} open items.`,
  'Each line: go through YOUR section in one batch; close what is done or void with ledger_close and its proof; the rest is your queue.',
  '',
  '| line | items |', '|---|---|', ...order.map(k => `| ${k} | ${by.get(k).length} |`), '',
];
for (const k of order) {
  out.push(`## ${k} (${by.get(k).length})`, '', '| # | kind | at | due | what |', '|---|---|---|---|---|');
  for (const e of by.get(k).sort((a, b) => b.id - a.id)) out.push(`| ${e.id} | ${e.kind} | ${String(e.at || '').slice(0, 10)} | ${e.due || ''} | ${cut(e.text)} |`);
  out.push('');
}
const dest = path.join(path.dirname(file), 'OPEN_BY_LINE.md');
fs.writeFileSync(dest, out.join('\n'));
console.log(`${dest}: ${open.length} items in ${order.length} sections`);
