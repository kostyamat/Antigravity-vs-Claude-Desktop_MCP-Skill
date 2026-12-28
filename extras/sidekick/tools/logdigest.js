#!/usr/bin/env node
'use strict';
// A logcat of 90 megabytes into a page: what a lead (or a helper) needs to read, and where in the file the rest is. Local, no model, read-only.
// The session is handed only what matters and does not carry megabytes in its context.
//
//   node tools/logdigest.js FILE [--max-bytes 9000] [--grep REGEX] [--context 3] [--grep-cap 120] [--out FILE]
//   node tools/logdigest.js FILE --ask "why does the radio app restart?"      (adds one short Haiku call over the digest, on the API credits)
//
// The digest: span and size, lines per level, crashes / ANRs / watchdog / fatal signals / process deaths / low memory with line numbers,
// the exception classes, SELinux denials grouped, the noisiest tags, and the messages that repeat (numbers and addresses folded). --grep adds
// the matching lines of the file with some context, numbered, so that the lead can ask for a precise piece with `sed -n A,Bp`. A package
// name in --grep also keeps every line of that package's processes: logcat lines carry tags and pids, not package names (13.12: a
// question about com.cod.bitperfect over a 12 MB boot log got a digest without one line of it), so the pids come from
// «Start proc <pid>:<package>» and am_proc_start.
// The file is only read. Nothing is cleared, nothing is sent anywhere unless --ask is given, and then only the digest is sent.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const THREADTIME = /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFAS])\s+(.+?)\s*:\s?(.*)$/;
const TIME = /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+([VDIWEFAS])\/(.+?)\(\s*(\d+)\):\s?(.*)$/;

function parse(line) {
  let m = THREADTIME.exec(line);
  if (m) return { ts: m[1], pid: m[2], lvl: m[4], tag: m[5], msg: m[6] };
  m = TIME.exec(line);
  if (m) return { ts: m[1], pid: m[4], lvl: m[2], tag: m[3], msg: m[5] };
  return null;
}

// Numbers, hex and ids folded, so that "took 31 ms" and "took 47 ms" are one message.
const signature = s => String(s).replace(/0x[0-9a-fA-F]+/g, '<hex>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{20,}/g, '<uuid>').replace(/\d+/g, '#').slice(0, 150);

const EVENTS = [
  ['crash', /FATAL EXCEPTION|am_crash|Fatal signal|\*\*\* \*\*\* \*\*\*|backtrace:|AndroidRuntime.*Shutting down/],
  ['anr', /\bANR in\b|am_anr|Input dispatching timed out/],
  ['watchdog', /WATCHDOG|Watchdog.*(kill|blocked)|system_server.*died|SYSTEM_RESTART/i],
  ['process death', /Process .* has died|am_proc_died|am_kill|lowmemorykiller|lmkd.*kill|Killing \d+:/],
  ['low memory', /OutOfMemoryError|am_low_memory|Low on memory/],
  ['selinux', /avc:\s+denied/]
];

const newDigest = () => ({ lines: 0, bytes: 0, first: '', last: '', levels: {}, tags: new Map(), sigs: new Map(), errs: new Map(), events: [], eventCount: {}, exc: new Map(), avc: new Map(), unparsed: 0, procs: new Map() });

function ingest(lines) {
  const d = newDigest();
  for (const raw of lines) addLine(d, raw);
  return d;
}

// One line at a time, so that a 90 MB file is never held in memory.
function addLine(d, raw) {
  {
    const no = ++d.lines;
    d.bytes += raw.length + 1;
    const sp = /Start proc (\d+):([\w.]+)/.exec(raw) || /am_proc_start: \[\d+,(\d+),\d+,([\w.]+)/.exec(raw);
    if (sp) d.procs.set(sp[1], sp[2]);
    const p = parse(raw);
    if (!p) { d.unparsed++; const exc = /\b((?:[a-z][\w]*\.)+[A-Z]\w*(?:Exception|Error))\b/.exec(raw); if (exc) d.exc.set(exc[1], (d.exc.get(exc[1]) || 0) + 1); return; }
    if (!d.first) d.first = p.ts;
    d.last = p.ts;
    d.levels[p.lvl] = (d.levels[p.lvl] || 0) + 1;
    d.tags.set(p.tag, (d.tags.get(p.tag) || 0) + 1);
    // The frames of a stack trace say nothing new line by line: they are counted, and the digest names the exception that heads them.
    if (/^\s+at\s|^\s*\.\.\. \d+ more|^\s*Caused by:/.test(p.msg)) { d.frames = (d.frames || 0) + 1; return; }
    const sig = p.tag + ': ' + signature(p.msg);
    const s = d.sigs.get(sig) || { n: 0, first: no, ts1: p.ts, ts2: p.ts, ex: raw.slice(0, 200), lvl: p.lvl };
    s.n++; s.ts2 = p.ts; d.sigs.set(sig, s);
    if (p.lvl === 'E' || p.lvl === 'F') { const e = d.errs.get(sig) || { n: 0, first: no, ts1: p.ts, ts2: p.ts, ex: raw.slice(0, 220) }; e.n++; e.ts2 = p.ts; d.errs.set(sig, e); }
    const exc = /\b((?:[a-z][\w]*\.)+[A-Z]\w*(?:Exception|Error))\b/.exec(p.msg);
    if (exc) d.exc.set(exc[1], (d.exc.get(exc[1]) || 0) + 1);
    for (const [kind, re] of EVENTS) {
      if (!re.test(raw)) continue;
      d.eventCount[kind] = (d.eventCount[kind] || 0) + 1;
      if (kind === 'selinux') {
        const a = /avc:\s+denied\s+\{ ([^}]+) \}.*?scontext=(\S+).*?tcontext=(\S+).*?tclass=(\S+)/.exec(raw);
        if (a) { const k = `${a[1].trim()} ${a[2].replace(/^u:r:|:s0.*$/g, '')} -> ${a[3].replace(/^u:object_r:|:s0.*$/g, '')} (${a[4]})`; d.avc.set(k, (d.avc.get(k) || 0) + 1); }
      } else if (d.events.length < 400) d.events.push({ kind, no, ts: p.ts, text: raw.slice(0, 190) });
      break;
    }
  }
}

const top = (map, n, key) => [...map.entries()].sort((a, b) => (key ? key(b[1]) - key(a[1]) : b[1] - a[1])).slice(0, n);

function render(d, file, maxBytes) {
  const out = [];
  const kb = x => (x / 1048576).toFixed(1) + ' MB';
  out.push(`# Log digest: ${path.basename(file)} (${kb(d.bytes)}, ${d.lines} lines, ${d.first} -> ${d.last})`);
  out.push('levels: ' + ['F', 'E', 'W', 'I', 'D', 'V'].filter(l => d.levels[l]).map(l => `${l} ${d.levels[l]}`).join(', ') + (d.unparsed ? `; ${d.unparsed} continuation lines` : '') + (d.frames ? `; ${d.frames} stack-trace frames folded` : ''));
  out.push('events: ' + (Object.keys(d.eventCount).length ? Object.entries(d.eventCount).map(([k, v]) => `${k} ${v}`).join(', ') : 'none of crash / anr / watchdog / process death / low memory / selinux'));
  const sect = (title, lines) => { if (lines.length) { out.push('', `## ${title}`, ...lines); } };
  // Crashes and the like: the first of each kind in full, then times.
  const byKind = {};
  for (const e of d.events) (byKind[e.kind] = byKind[e.kind] || []).push(e);
  for (const [k, list] of Object.entries(byKind)) sect(`${k} (${d.eventCount[k]})`, list.slice(0, 8).map(e => `line ${e.no} ${e.ts}  ${e.text}`).concat(list.length > 8 ? [`… ${d.eventCount[k] - 8} more, first at line ${list[0].no}, last at line ${list[list.length - 1].no}`] : []));
  sect('exception classes', top(d.exc, 10).map(([k, v]) => `${v}x ${k}`));
  sect('selinux denials, grouped', top(d.avc, 10).map(([k, v]) => `${v}x ${k}`));
  sect('errors (E/F), distinct messages', top(d.errs, 14, x => x.n).map(([k, v]) => `${v.n}x line ${v.first} ${v.ts1}${v.n > 1 ? '..' + v.ts2 : ''}  ${v.ex.slice(0, 170)}`));
  const total = d.lines || 1;
  sect('noisiest tags', top(d.tags, 8).map(([k, v]) => `${v}x (${Math.round(100 * v / total)} %) ${k}`));
  sect('messages that repeat most', top(d.sigs, 8, x => x.n).filter(([, v]) => v.n > 20).map(([k, v]) => `${v.n}x ${k.slice(0, 140)}  (first at line ${v.first})`));
  let text = out.join('\n');
  if (text.length > maxBytes) text = text.slice(0, maxBytes) + '\n… digest cut at ' + maxBytes + ' bytes (raise --max-bytes)';
  return text;
}

async function grep(file, re, ctx, cap, pids) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const before = [], hits = [];
  let no = 0, after = 0, lastPrinted = 0;
  for await (const line of rl) {
    no++;
    let hit = re.test(line);
    if (!hit && pids && pids.size) { const p = parse(line); hit = !!(p && pids.has(p.pid)); }
    if (hit) { for (const b of before) if (b.no > lastPrinted) { hits.push(`${b.no}: ${b.line.slice(0, 220)}`); lastPrinted = b.no; } hits.push(`${no}: ${line.slice(0, 220)}`); lastPrinted = no; after = ctx; }
    else if (after > 0) { hits.push(`${no}: ${line.slice(0, 220)}`); lastPrinted = no; after--; }
    before.push({ no, line }); if (before.length > ctx) before.shift();
    if (hits.length >= cap) { hits.push('… cut: more matches in the file'); break; }
  }
  return hits;
}

async function ask(digest, question, model, source, opts, fetchImpl) {
  const prices = require('./prices');
  const spend = require('./spend');
  const dear = require('./dear');
  const failed = require('./failed');
  model = prices.resolve(model || 'haiku');
  dear.gate(model, [source], false, 0.25);
  const s = failed.settings(opts, 4000);
  const request = failed.keyOf([question, digest], s);
  failed.gate(request);
  spend.guard(0.25, { tool: 'logdigest', model });
  const file = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = ''; try { key = fs.readFileSync(file, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${file}`);
  const res = await (fetchImpl || fetch)('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: s.maxTokens, ...(s.thinkingOff ? { output_config: { effort: 'low' } } : {}),
      system: 'You read a digest of an Android log for a lead engineer. Answer the question from the digest only. Say what the log shows, what it does not show, and which line numbers or tags the lead should look at next. Do not guess a cause the digest does not support, and do not write code. Be brief: at most 15 lines.',
      messages: [{ role: 'user', content: `Question: ${question}\n\n${digest}` }] }) });
  const body = await res.json();
  if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  const u = body.usage;
  const cost = prices.cost(model, u.input_tokens, u.output_tokens, false);
  const answer = (body.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const reason = failed.reasonOf(body, answer);
  spend.record('logdigest', model, cost, question, reason);
  if (reason) {
    failed.remember(request, reason, cost);
    throw new Error(`failed (${reason}, ${u.output_tokens} out tokens, ${cost.toFixed(4)} USD spent). Do not send it again unchanged: ${failed.WAY_OUT}`);
  }
  dear.answered(model, [source]);
  return { text: answer, cost, model, tin: u.input_tokens, tout: u.output_tokens };
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  const valued = new Set(['--max-bytes', '--grep', '--context', '--grep-cap', '--out', '--ask', '--ask-model', '--max-tokens']);
  const file = a.find((x, i) => !x.startsWith('--') && !valued.has(a[i - 1]));
  if (!file || !fs.existsSync(file)) { console.log('usage: node tools/logdigest.js FILE [--max-bytes 9000] [--grep REGEX] [--context 3] [--out FILE] [--ask "question"]'); return; }
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const d = newDigest();
  for await (const l of rl) addLine(d, l);
  let text = render(d, file, Number(opt('--max-bytes', '9000')));
  if (opt('--grep')) {
    const re = new RegExp(opt('--grep'), 'i');
    const pids = new Set([...d.procs.entries()].filter(([, pkg]) => re.test(pkg)).map(([pid]) => pid));
    const hits = await grep(file, re, Number(opt('--context', '3')), Number(opt('--grep-cap', '120')), pids);
    text += `\n\n## lines matching /${opt('--grep')}/${pids.size ? ` or from its processes (pid ${[...pids].join(', ')})` : ''} (${hits.length})\n` + hits.join('\n');
  }
  if (opt('--ask')) {
    // With a question the caller gets the answer, not the digest and the cut lines it was built from: those are the log the
    // caller must not carry in its window (--out keeps all of it in a file).
    const r = await ask(text, opt('--ask'), opt('--ask-model'), file,
      { maxTokens: opt('--max-tokens'), ...(a.includes('--thinking-off') ? { thinkingOff: true } : {}) });
    const answer = `## answer (${r.model}, ${r.tin} in / ${r.tout} out tokens = ${r.cost.toFixed(5)} USD)\n${r.text}`;
    if (opt('--out')) fs.writeFileSync(opt('--out'), text + '\n\n' + answer + '\n');
    console.log(text.split('\n')[0] + '\n\n' + answer);
    return;
  }
  if (opt('--out')) { fs.writeFileSync(opt('--out'), text + '\n'); console.log(`written ${opt('--out')} (${text.length} bytes)`); } else console.log(text);
}

module.exports = { parse, signature, ingest, render, grep, ask };
if (require.main === module) main().catch(e => { console.error('error: ' + e.message); process.exitCode = 1; });
