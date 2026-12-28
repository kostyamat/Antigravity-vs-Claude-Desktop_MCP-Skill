#!/usr/bin/env node
'use strict';
// Translate files with Claude on API credits (Claude Console), by the Messages API directly (a few small files) or by the Message Batches
// API (many, half the price), so that translations do not spend a working session's subscription quota.
//
//   node tools/translate.js --to uk FILE [FILE ...]            dry run: what would be sent, how many tokens, what it would cost
//   node tools/translate.js --to uk --go FILE [FILE ...]       do it (direct for up to 3 files, a batch for more; --batch / --direct force)
//   node tools/translate.js --collect BATCH_ID                 take the results of a batch that was started earlier
//
// Where the translation goes: next to the source as NAME.<to>.EXT, or into --out-dir. An existing file is never overwritten unless --overwrite.
// The key is read from ~/.claude/anthropic_api_key.txt (or the file named by ANTHROPIC_KEY_FILE) and is never printed, logged or stored.
// Only the files named on the command line are sent: nothing is searched for, nothing else leaves the machine.

const fs = require('fs');
const os = require('os');
const path = require('path');

const API = 'https://api.anthropic.com';
const VERSION = '2026-10-21';
const prices = require('./prices');
const spend = require('./spend');
let MODEL = 'claude-haiku-5-5';   // --model haiku | sonnet | opus | fable: the cheapest that does the work; see prices.js
const CHUNK_CHARS = 12000;      // about 3000 tokens of source; the answer is longer in Ukrainian, so max_tokens is generous
const MAX_TOKENS = 8192;
const DIRECT_UP_TO = 3;         // files; more than that go as a batch
const STATE_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), 'translate-batches');

const LANGS = { uk: 'Ukrainian', en: 'English', ru: 'Russian', de: 'German', fr: 'French', es: 'Spanish', pl: 'Polish' };

// ── pure parts (tested in test_translate.js) ────────────────────────────────────────────────

// Split text into chunks of at most `limit` characters at blank lines, never inside a ``` fence. A single block longer than the limit
// is kept whole (a long code block must not be cut).
function chunk(text, limit) {
  const lines = String(text).split('\n');
  const blocks = [];
  let cur = [], inFence = false;
  const flush = () => { if (cur.length) { blocks.push(cur.join('\n')); cur = []; } };
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    cur.push(line);
    if (!inFence && line.trim() === '') flush();
  }
  flush();
  const out = [];
  let acc = '';
  for (const b of blocks) {
    if (acc && (acc.length + b.length + 1) > limit) { out.push(acc); acc = b; } else { acc = acc ? acc + '\n' + b : b; }
  }
  if (acc) out.push(acc);
  return out;
}

const estimateTokens = chars => Math.ceil(chars / 3.5);

function targetPath(src, to, outDir) {
  const ext = path.extname(src);
  const base = path.basename(src, ext);
  const name = `${base}.${to}${ext}`;
  return path.join(outDir || path.dirname(src), name);
}

function prompt(to, text) {
  const lang = LANGS[to] || to;
  return `Translate the text below into ${lang}. Rules: translate the prose only. Keep Markdown structure, headings, lists, tables, links and their URLs exactly. ` +
    'Never translate or alter code blocks, inline code, file names and paths, commands, identifiers, numbers, version numbers, hashes and ids. ' +
    'Keep technical terms and product names in their original form where that is the usual practice. Do not add commentary, notes or a preface: ' +
    `answer with the translation only.\n\n${text}`;
}

const cost = (inTok, outTok, mode) => prices.cost(MODEL, inTok, outTok, mode === 'batch', 0);   // a sum of short requests (CHUNK_CHARS)

// ── the key and the API ─────────────────────────────────────────────────────────────────────

function readKey() {
  const file = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(file, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${file} (one line, starting with sk-ant-)`);
  return key;
}

async function api(key, method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : API + url, {
    method,
    headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`API ${res.status}: ${text.slice(0, 300)}`);
  return { text, json: () => JSON.parse(text) };
}

const params = (to, text) => ({ model: MODEL, max_tokens: MAX_TOKENS, messages: [{ role: 'user', content: prompt(to, text) }] });
const answerOf = msg => (msg.content || []).filter(c => c.type === 'text').map(c => c.text).join('');

// ── the job ─────────────────────────────────────────────────────────────────────────────────

function plan(files, to, outDir, overwrite) {
  const items = [];
  for (const f of files) {
    const src = path.resolve(f);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`not a file: ${f}`);
    const dst = targetPath(src, to, outDir);
    if (fs.existsSync(dst) && !overwrite) { console.log(`skip ${f}: ${dst} exists (--overwrite to replace)`); continue; }
    const text = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
    items.push({ src, dst, chunks: chunk(text, CHUNK_CHARS), crlf: /\r\n/.test(fs.readFileSync(src, 'utf8')) });
  }
  return items;
}

function report(items, mode) {
  let chars = 0, parts = 0;
  for (const it of items) { it.chars = it.chunks.reduce((a, c) => a + c.length, 0); chars += it.chars; parts += it.chunks.length; console.log(`  ${path.basename(it.src)}: ${it.chars} chars, ${it.chunks.length} part(s) -> ${it.dst}`); }
  const inTok = estimateTokens(chars) + parts * 120, outTok = Math.round(estimateTokens(chars) * 1.6);
  console.log(`total ${items.length} file(s), ${parts} request(s), about ${inTok} tokens in, ${outTok} out`);
  console.log(`estimated cost: ${cost(inTok, outTok, 'standard').toFixed(4)} USD direct, ${cost(inTok, outTok, 'batch').toFixed(4)} USD as a batch (prices of the pricing page; the real figure is below after a run)`);
  return { mode, parts, est: cost(inTok, outTok, mode === 'batch' ? 'batch' : 'standard') };
}

function writeResult(it, pieces) {
  fs.mkdirSync(path.dirname(it.dst), { recursive: true });
  let out = pieces.join('\n');
  if (it.crlf) out = out.replace(/\n/g, '\r\n');
  fs.writeFileSync(it.dst, out.endsWith('\n') || it.crlf ? out : out + '\n', 'utf8');
}

async function runDirect(key, items, to) {
  let tin = 0, tout = 0;
  for (const it of items) {
    const pieces = [];
    for (const c of it.chunks) {
      const msg = (await api(key, 'POST', '/v1/messages', params(to, c))).json();
      tin += msg.usage.input_tokens; tout += msg.usage.output_tokens;
      if (msg.stop_reason === 'max_tokens') throw new Error(`${it.src}: an answer was cut at max_tokens; nothing written for this file`);
      if (msg.stop_reason === 'refusal') throw new Error(`${it.src}: the model declined a part; nothing written for this file`);
      pieces.push(answerOf(msg).replace(/\n+$/, ''));
    }
    writeResult(it, pieces);
    console.log(`written ${it.dst}`);
  }
  console.log(`used ${tin} in / ${tout} out tokens: ${cost(tin, tout, 'standard').toFixed(5)} USD at the direct price`);
  spend.record('translate', MODEL, cost(tin, tout, 'standard'));
}

async function runBatch(key, items, to) {
  const requests = [];
  const manifest = { to, files: [] };
  items.forEach((it, fi) => {
    manifest.files.push({ src: it.src, dst: it.dst, crlf: it.crlf, parts: it.chunks.length });
    it.chunks.forEach((c, ci) => requests.push({ custom_id: `f${fi}-c${ci}`, params: params(to, c) }));
  });
  const b = (await api(key, 'POST', '/v1/messages/batches', { requests })).json();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(STATE_DIR, b.id + '.json'), JSON.stringify(manifest));
  console.log(`batch ${b.id} started with ${requests.length} request(s). Collect it with: node tools/translate.js --collect ${b.id}`);
  return b.id;
}

async function collect(key, id, wait) {
  const mf = JSON.parse(fs.readFileSync(path.join(STATE_DIR, id + '.json'), 'utf8'));
  for (;;) {
    const b = (await api(key, 'GET', `/v1/messages/batches/${id}`)).json();
    if (b.processing_status === 'ended') {
      const lines = (await api(key, 'GET', b.results_url)).text.split('\n').filter(Boolean).map(l => JSON.parse(l));
      const by = {};
      let tin = 0, tout = 0, bad = 0;
      for (const r of lines) {
        if (r.result && r.result.type === 'succeeded') { const m = r.result.message; by[r.custom_id] = answerOf(m).replace(/\n+$/, ''); tin += m.usage.input_tokens; tout += m.usage.output_tokens; if (m.stop_reason === 'max_tokens' || m.stop_reason === 'refusal') { bad++; delete by[r.custom_id]; } }
        else bad++;
      }
      mf.files.forEach((f, fi) => {
        const pieces = [];
        for (let ci = 0; ci < f.parts; ci++) pieces.push(by[`f${fi}-c${ci}`]);
        if (pieces.some(p => p === undefined)) { console.log(`NOT written ${f.dst}: some parts failed`); return; }
        writeResult(f, pieces);
        console.log(`written ${f.dst}`);
      });
      console.log(`used ${tin} in / ${tout} out tokens: ${cost(tin, tout, 'batch').toFixed(5)} USD at the batch price; ${bad} part(s) failed`);
      spend.record('translate', MODEL, cost(tin, tout, 'batch'), 'batch ' + id);
      return;
    }
    if (!wait) { console.log(`batch ${id}: ${b.processing_status} (${JSON.stringify(b.request_counts)}). Ask again later.`); return; }
    await new Promise(r => setTimeout(r, 15000));
  }
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  const flag = n => a.includes(n);
  const valued = new Set(['--to', '--out-dir', '--collect', '--model']);
  MODEL = prices.resolve(opt('--model', 'haiku'));
  const files = a.filter((x, i) => !x.startsWith('--') && !valued.has(a[i - 1]));
  if (opt('--collect')) return collect(readKey(), opt('--collect'), !flag('--no-wait'));
  const to = opt('--to', 'uk');
  if (!files.length) { console.log('usage: node tools/translate.js --to uk [--model haiku|sonnet|opus|fable] [--go] [--batch|--direct] [--out-dir DIR] [--overwrite] FILE...'); return; }
  const items = plan(files, to, opt('--out-dir'), flag('--overwrite'));
  if (!items.length) return;
  const mode = flag('--batch') ? 'batch' : flag('--direct') ? 'direct' : items.length > DIRECT_UP_TO ? 'batch' : 'direct';
  const rep = report(items, mode);
  if (!flag('--go')) { console.log(`dry run: nothing was sent. Add --go to translate (${mode}).`); return; }
  spend.guard(rep.est, { tool: 'translate', model: MODEL });
  const key = readKey();
  if (mode === 'direct') await runDirect(key, items, to);
  else { const id = await runBatch(key, items, to); await collect(key, id, !flag('--no-wait')); }
}

module.exports = { chunk, estimateTokens, targetPath, prompt, cost };
if (require.main === module) main().catch(e => { console.error('error: ' + e.message); process.exitCode = 1; });
