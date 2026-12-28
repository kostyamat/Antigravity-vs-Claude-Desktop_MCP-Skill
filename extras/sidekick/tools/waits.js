#!/usr/bin/env node
'use strict';
// Lines waiting on the lead: two short questions to a cheap model (Haiku) on the API credits, never the session's quota.
//
//   node tools/waits.js wait  < {"from":"name","text":"message"}               -> {"waits":true,"what":"one line"}
//   node tools/waits.js close < {"reply":"text","waits":[{"id":7,"what":"..."}]} -> {"closes":[{"id":7,"how":"one line"}]}
//
// `wait` asks whether the sender now WAITS on the receiving session (a gate or approval, an install or a stand slot, an answer or an owner
// decision to relay, a translation or a build input). `close` asks which of the sender's open waits a reply from the session answers.
// The key is read as tools/ask.js reads it; the cost is recorded and the month's budget guards it (tools/spend.js).

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');

const WAIT_SYSTEM =
  'You sort messages that one AI work session sends to its team lead. Decide whether the sender is now BLOCKED WAITING on the lead. ' +
  'It waits when it needs one of: a gate or an approval; an install or a slot on a test stand; an answer, or an owner decision the lead must ' +
  'relay; a translation or a build input. A status report, a "done" note, an acknowledgement, a result with nothing asked, or information ' +
  'only is NOT a wait. Answer with JSON only: {"waits": true|false, "what": "<what it waits for, at most 15 words, English>"}.';

const CLOSE_SYSTEM =
  'A team lead sends a reply to a work session that was waiting on it. You get the open waits of that session and the reply. Decide which ' +
  'waits the reply settles: it gives the answer, the approval or refusal, the slot, the install, the input, or says the thing is done. A reply ' +
  'that only says "later" or asks something back settles nothing. Answer with JSON only: {"closes": [{"id": <id>, "how": "<at most 12 words>"}]}.';

function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`no JSON in the answer: ${String(text).slice(0, 200)}`);
  return JSON.parse(m[0]);
}

async function call(system, user, label, fetchImpl) {
  const model = prices.resolve(process.env.WAITS_MODEL || 'haiku');
  spend.guard(prices.cost(model, Math.ceil((system.length + user.length) / 3.5), 200, false), { tool: 'waits', model });
  const keyFile = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${keyFile}`);
  const res = await (fetchImpl || fetch)('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1400, system, messages: [{ role: 'user', content: user }], output_config: { effort: 'low' } }),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(out).slice(0, 300)}`);
  spend.record('waits', model, prices.cost(model, out.usage.input_tokens, out.usage.output_tokens, false), label);
  return parseJson(out.content.filter(c => c.type === 'text').map(c => c.text).join(''));
}

async function judgeWait(input, fetchImpl) {
  const text = String(input.text || '').slice(0, 6000);
  const r = await call(WAIT_SYSTEM, `From: ${input.from || 'unknown'}\n\n${text}`, `wait? ${input.from || ''}`, fetchImpl);
  return { waits: r.waits === true, what: String(r.what || '').slice(0, 160) };
}

async function judgeClose(input, fetchImpl) {
  const waits = (input.waits || []).map(w => ({ id: Number(w.id), what: String(w.what || '') }));
  if (!waits.length) return { closes: [] };
  const user = `Open waits:\n${waits.map(w => `#${w.id}: ${w.what}`).join('\n')}\n\nReply:\n${String(input.reply || '').slice(0, 6000)}`;
  const r = await call(CLOSE_SYSTEM, user, 'close?', fetchImpl);
  const ids = new Set(waits.map(w => w.id));
  return { closes: (Array.isArray(r.closes) ? r.closes : []).filter(c => ids.has(Number(c.id))).map(c => ({ id: Number(c.id), how: String(c.how || 'answered').slice(0, 120) })) };
}

module.exports = { judgeWait, judgeClose, parseJson };

if (require.main === module) {
  const mode = process.argv[2];
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => { raw += c; });
  process.stdin.on('end', async () => {
    try {
      const input = JSON.parse(raw || '{}');
      const out = mode === 'wait' ? await judgeWait(input) : mode === 'close' ? await judgeClose(input) : null;
      if (!out) throw new Error('usage: waits.js wait|close < json');
      process.stdout.write(JSON.stringify(out));
    } catch (error) {
      process.stderr.write(String(error && error.message || error));
      process.exit(1);
    }
  });
}
