#!/usr/bin/env node
'use strict';
// The compaction guard's reader: before a session's context is compacted, a cheap model (Haiku, on API credits) reads the conversation that is
// about to be summarised and writes what must not be lost into the project's ledger: the person's decisions (quoted), the promises the
// assistant made, the next steps, open to-dos and defects, questions waiting for an answer, work that is not committed or not installed.
// It works even when the compaction came by chance and the session had no time to write a handover.
//
//   node tools/guard.js --transcript FILE --ledger FILE [--project NAME] [--model haiku]
//
// FILE (transcript) is plain text written by lib/guard.ts. The ledger is JSON lines in the format of lib/ledger.ts (id, at, kind, keys, text,
// quote, ref, due, status). Only new items are appended; items already open in the ledger are passed to the model so it does not repeat them.
// Prints one line: how many items were written. Never deletes or rewrites existing lines.

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');

// The kinds that are records in force, not work (lib/ledger.ts RECORD_KINDS): they are written 'kept', never 'open'.
const RECORD_KINDS = new Set(['decision', 'fact', 'result', 'event', 'device', 'idea']);

const KINDS = ['decision', 'todo', 'next', 'event', 'fact', 'result', 'promise', 'ask', 'device', 'defect', 'idea', 'reminder'];
const MAX_TRANSCRIPT = 300000;      // characters of transcript one request reads
const MAX_PARTS = 8;                // a longer conversation keeps its newest parts
const OVERLAP = 4000;

const SYSTEM = [
  'You protect an AI coding session\'s memory. Its conversation is about to be compacted (summarised), and details get lost.',
  'From the transcript, list ONLY what must survive and is not already in the OPEN LIST given to you:',
  '- todo: work the human owner asked for, or an idea he wants done later, that is not finished, even if he said it in passing in the',
  '  middle of other work; his exact words in "quote" (keep his language). These matter most: list every one;',
  '- decision: a standing instruction or decision of the owner (how to work, what never to do), with his exact words in "quote";',
  '- promise: something the assistant promised the owner to do or to report (not its own plans);',
  '- next: the exact next step in progress (one item);',
  '- defect: a bug found and not yet fixed;',
  '- ask: a question waiting for an answer (from the owner or another session), with its message id if shown;',
  '- result: a verified outcome that later work depends on (versions, checksums, what is installed where, what passed).',
  'Rules: English for "text" (the quote stays in the owner\'s words); one item per fact; at most 25 items; each "text" self-contained,',
  'naming files, versions, ids and numbers exactly as in the transcript; "keys" = 3-8 words in English AND Ukrainian someone would search for.',
  'Skip chit-chat, tool noise, things clearly finished and closed, and anything already in the OPEN LIST.',
  'Answer with a JSON array only: [{"kind":"…","text":"…","quote":"…optional…","due":"YYYY-MM-DD HH:MM optional","keys":["…"]}]',
].join('\n');

function stamp(d) {
  return new Date(d.getTime() + 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' CET';
}

function readLedger(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}

// The whole transcript, cut into parts one request can read, oldest first. Until 06.12.2026 only the last 300 000
// characters were read: in a long session (a day's work is two or three times that) everything the owner had said before
// that point was dropped without a word, and those are the decisions a compaction loses first.
function split(tx) {
  if (tx.length <= MAX_TRANSCRIPT) return [tx];
  const out = [];
  for (let i = 0; i < tx.length; i += MAX_TRANSCRIPT - OVERLAP) out.push(tx.slice(i, i + MAX_TRANSCRIPT));
  return out.slice(-MAX_PARTS);
}

// An earlier part must not bring back work that a later part finished: from it only what does not expire is taken.
const EARLIER = 'This is an EARLIER part of a long conversation; later parts exist and may have finished the work discussed here. ' +
  'From this part record ONLY: todo that is the owner\'s own request in his words (quote) and is not shown finished, decision (the ' +
  'owner\'s instructions and decisions, with his words), promise, result, and ask that is plainly still unanswered. Do NOT record next, ' +
  'defect, or a todo without the owner\'s words from this part.';

const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 90);

async function run(transcriptFile, ledgerFile, project, model) {
  model = prices.resolve(model || 'haiku');
  const parts = split(fs.readFileSync(transcriptFile, 'utf8'));
  const ledger = readLedger(ledgerFile);
  // What is already recorded: open work AND kept records (decisions, results…), the newest 150. Until 13.12.2026 only open items were shown,
  // so the guard wrote again what the session had already recorded in other words (#8395 = #8361, #8396 = #8379 in the head lead's ledger).
  const open = ledger.filter(e => (e.status === 'open' || e.status === 'kept') && !/^backfill /.test(e.ref || '')).slice(-150).map(e => `#${e.id} ${e.kind}: ${String(e.text).slice(0, 200)}`);
  const head = `PROJECT: ${project || '?'}\n\nOPEN LIST (already recorded, do not repeat):\n${open.join('\n') || '(none)'}\n\n`;
  spend.guard(parts.reduce((sum, p) => sum + prices.cost(model, Math.ceil((head.length + p.length) / 3.5), 4000, false), 0), { tool: 'guard', model });
  const keyFile = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${keyFile}`);

  // Each part is asked on its own, all at once, and what a part returns is written at once: a run cut short by its
  // time limit keeps what the finished parts found.
  let id = ledger.reduce((mx, e) => Math.max(mx, Number(e.id) || 0), 0);
  const seen = new Set(ledger.filter(e => e.status !== 'superseded').map(e => norm(e.text)));
  const at = stamp(new Date());
  let written = 0;
  const append = items => {
    // the highest id on disk NOW, not at the start: the model call takes minutes and the secretary or the session may have written meanwhile
    // (13.12.2026: the guard and the secretary both wrote #8413-#8420 into the head lead's ledger in the same minute)
    id = Math.max(id, readLedger(ledgerFile).reduce((mx, e) => Math.max(mx, Number(e.id) || 0), 0));
    const lines = [];
    for (const x of items) {
      const k = norm(x.text);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      lines.push(JSON.stringify({
        id: ++id, at, kind: x.kind,
        keys: Array.isArray(x.keys) ? x.keys.map(String).slice(0, 10) : [],
        text: String(x.text).slice(0, 1200),
        ...(x.quote ? { quote: String(x.quote).slice(0, 600) } : {}),
        ref: `guard: compaction ${at}`,
        ...(x.due && /^\d{4}-\d\d-\d\d/.test(x.due) ? { due: String(x.due).slice(0, 16) } : {}),
        status: RECORD_KINDS.has(x.kind) ? 'kept' : 'open',
      }));
    }
    if (!lines.length) return;
    fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
    fs.appendFileSync(ledgerFile, lines.join('\n') + '\n');
    written += lines.length;
  };
  const ask = async (part, i) => {
    const last = i === parts.length - 1;
    const user = head + (parts.length > 1 ? `PART ${i + 1} of ${parts.length}. ${last ? 'This is the LATEST part: the state of the work is here.' : EARLIER}\n\n` : '') +
      `TRANSCRIPT (oldest first):\n${part}`;
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 12000, system: SYSTEM, messages: [{ role: 'user', content: user }] }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
    const u = body.usage;
    spend.record('guard', model, prices.cost(model, u.input_tokens, u.output_tokens, false), project);
    const out = body.content.filter(c => c.type === 'text').map(c => c.text).join('');
    const m = out.match(/\[[\s\S]*\]/);
    let items = [];
    try { items = m ? JSON.parse(m[0]) : []; } catch (_) { items = []; }
    if (!items.length && process.env.GUARD_DEBUG) fs.writeFileSync(process.env.GUARD_DEBUG, `part=${i + 1} stop=${body.stop_reason}\n${out}`);
    items = items.filter(x => x && KINDS.includes(x.kind) && typeof x.text === 'string' && x.text.trim());
    // From an earlier part the owner's own requests (a todo with his words) are kept too: a request lost here never comes back,
    // while one that a later part finished is closed by the session in a word.
    if (!last) items = items.filter(x => ['decision', 'promise', 'result', 'ask'].includes(x.kind) || (x.kind === 'todo' && x.quote));
    append(items.slice(0, 25));
  };
  const done = await Promise.allSettled(parts.map(ask));
  const failed = done.filter(d => d.status === 'rejected');
  if (failed.length === parts.length) throw failed[0].reason;
  return written;
}

module.exports = { run, split };

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  if (!opt('--transcript') || !opt('--ledger')) { console.log('usage: node tools/guard.js --transcript FILE --ledger FILE [--project NAME] [--model haiku]'); process.exit(2); }
  run(opt('--transcript'), opt('--ledger'), opt('--project'), opt('--model'))
    .then(n => console.log(`guard: ${n} item(s) written to ${opt('--ledger')}`))
    .catch(e => { console.error(`guard: ${e.message}`); process.exit(1); });
}
