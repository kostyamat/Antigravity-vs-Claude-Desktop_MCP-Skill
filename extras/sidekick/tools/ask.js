#!/usr/bin/env node
'use strict';
// Ask a cheap model (default Haiku 5.5) a question over files, on API credits, so that a working session does not read big files on its own
// subscription quota: digests, log reads, CSV captures, comparisons go here.
//
//   node tools/ask.js --q "question" [--model haiku|sonnet] [--max-chars 400000] [--max-tokens 12000] [--thinking-off] FILE [FILE ...]
//
// A failed answer is billed too: it is counted with its reason, and the same request is refused for 24 hours (failed.js).
//
// The files are read as text (a binary file is refused), each one is cut to its share of --max-chars (head and tail kept, the cut is said),
// and sent with the question. A picture (png, jpg, webp, gif: a screenshot, a photo of a screen, an attached image) is sent as a picture, so
// that the cheap model looks at it and the session does not: it costs the session one line of text instead of the picture's tokens.
// The answer only is printed, with the cost. The key is read from ~/.claude/anthropic_api_key.txt (or ANTHROPIC_KEY_FILE), never printed or stored. Only the named files leave the machine. A run is refused when the month's budget is spent
// (tools/spend.js). For a big logcat, run tools/logdigest.js first and ask over its digest.

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');
const dear = require('./dear');
const failed = require('./failed');

const SYSTEM =
  'You read files for an engineer who must not spend time reading them himself. Answer the question from the files only. ' +
  'Quote the exact lines or values you rely on (with the file name and, when you can, the line number). Say plainly what the files do ' +
  'not show. Do not guess a cause the files do not support. Be brief: at most 25 lines unless the question asks for a table or a full list. ' +
  'For a picture: answer from what is visible in it. Copy any text in it exactly, in its own language. Say where a thing is (top, left, which ' +
  'row, which window) when the place matters, and say plainly what cannot be seen or read.';

// A picture goes to the model as a picture. The API takes 5 MB of base64 for one: 3.7 MB of file.
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const IMAGE_MAX = 3.7 * 1024 * 1024;
const IMAGE_TOKENS = 1600;      // what one full-size picture costs at most, for the estimate
const isImage = file => Object.prototype.hasOwnProperty.call(IMAGE, path.extname(file).toLowerCase());

function readImage(file) {
  const buf = fs.readFileSync(file);
  if (buf.length > IMAGE_MAX) throw new Error(`${file} is ${(buf.length / 1048576).toFixed(1)} MB; a picture may be 3.7 MB at most: scale it down or crop it first`);
  return { type: 'image', source: { type: 'base64', media_type: IMAGE[path.extname(file).toLowerCase()], data: buf.toString('base64') } };
}

function readText(file, budget) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8000).includes(0)) throw new Error(`${file} looks binary; convert it to text first`);
  let text = buf.toString('utf8');
  if (text.length > budget) {
    const half = Math.floor(budget / 2);
    text = text.slice(0, half) + `\n\n[... ${text.length - budget} characters cut from the middle by ask.js ...]\n\n` + text.slice(-half);
  }
  return text;
}

// opts: { maxTokens, thinkingOff, tool }; tool: the name a script of its own pays under in the spend file (default: ask).
async function ask(files, question, model, maxChars, fetchImpl, opts) {
  const tool = (opts && opts.tool) || 'ask';
  model = prices.resolve(model || 'haiku');
  const pictures = files.filter(isImage), texts = files.filter(f => !isImage(f));
  const share = Math.max(2000, Math.floor((maxChars || 400000) / Math.max(1, texts.length)));
  const parts = texts.map(f => `=== FILE ${f} ===\n${readText(f, share)}`);
  if (pictures.length) parts.push('=== PICTURES (in this order) ===\n' + pictures.map((f, i) => `${i + 1}. ${f}`).join('\n'));
  const body = parts.join('\n\n') + `\n\n=== QUESTION ===\n${question}`;
  // The files as one block marked for the cache, the question after it (owner, 13.12.2026: the same canon pages were sent dozens of times
  // in an hour): asked again over the same files within minutes, they are billed at a tenth.
  const filesBlock = { type: 'text', text: parts.join('\n\n') || '(no text files)', cache_control: { type: 'ephemeral' } };
  const content = (pictures.length ? pictures.map(readImage) : []).concat([filesBlock, { type: 'text', text: `=== QUESTION ===\n${question}` }]);
  const estIn = Math.ceil(body.length / 3.5) + pictures.length * IMAGE_TOKENS;
  const est = prices.cost(model, estIn, 2000, false);
  dear.gate(model, files, pictures.length > 0, est);
  // 13.12: default 12000 (was 4000): a Sonnet log question spent all 4000 thinking (0.31 USD, no text) and Haiku cut its answer.
  // maxTokens (or ASK_MAX_TOKENS) sets the answer limit; thinkingOff (or ASK_THINKING=off) makes the model think as little as it can:
  // low effort, which every model here takes; no current model lets thinking be switched off.
  const s = failed.settings(opts, 12000);
  const request = failed.keyOf(content, s);
  failed.gate(request);
  spend.guard(est, { tool, model });
  const keyFile = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${keyFile}`);
  const res = await (fetchImpl || fetch)('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: s.maxTokens, system: SYSTEM, messages: [{ role: 'user', content }],
      ...(s.thinkingOff ? { output_config: { effort: 'low' } } : {}) }),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(out).slice(0, 300)}`);
  const u = out.usage;
  const billedIn = (u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0);
  const prompt = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const cost = prices.cost(model, billedIn, u.output_tokens, false, prompt);
  const text = (out.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const reason = failed.reasonOf(out, text);
  spend.record(tool, model, cost, question, reason);
  if (reason) {
    failed.remember(request, reason, cost);
    throw new Error(`failed (${reason}, ${u.output_tokens} out tokens, ${cost.toFixed(4)} USD spent). Do not send it again unchanged: ${failed.WAY_OUT}`);
  }
  dear.answered(model, files);
  return { text, model, cost, tin: u.input_tokens, tout: u.output_tokens };
}

module.exports = { ask, readText, isImage, IMAGE_MAX };

if (require.main === module) {
  (async () => {
    const a = process.argv.slice(2);
    const valued = new Set(['--q', '--model', '--max-chars', '--max-tokens']);
    const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
    const files = a.filter((x, i) => !x.startsWith('--') && !valued.has(a[i - 1]));
    const q = opt('--q');
    if (!q || !files.length) { console.log('usage: node tools/ask.js --q "question" [--model haiku] [--max-chars 400000] [--max-tokens 12000] [--thinking-off] FILE [FILE ...]'); process.exit(2); }
    for (const f of files) if (!fs.existsSync(f)) { console.error(`no such file: ${f}`); process.exit(2); }
    try {
      const r = await ask(files, q, opt('--model'), Number(opt('--max-chars', '400000')), undefined,
        { maxTokens: opt('--max-tokens'), ...(a.includes('--thinking-off') ? { thinkingOff: true } : {}) });
      console.log(r.text);
      console.log(`\n[ask.js: ${r.model}, ${r.tin} in / ${r.tout} out tokens = ${r.cost.toFixed(4)} USD on the API credits]`);
    } catch (e) { console.error(`ask.js: ${e.message}`); process.exit(1); }
  })();
}
