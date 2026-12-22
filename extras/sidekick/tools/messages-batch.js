'use strict';
// One Message Batch on the API credits, for the tools that do not need an answer this second (owner, 13.12.2026: 41 USD in a day, most of
// it Sonnet at full price on work nobody was waiting for). A batch is half the price; a block marked cache_control is billed at a tenth
// when it is read again inside the batch. Used by ledger-triage.js and the machine's secretary.
//
//   const { run } = require('./messages-batch');
//   const got = await run([{ custom_id, params }], { tool: 'ledger-triage', waitMin: 30 });
//   got: Map custom_id -> { text, stop, usage, usd }, or null when the batch did not end in time (it is cancelled; the caller falls back).
const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');

const API = 'https://api.anthropic.com';
const VERSION = '2026-10-21';

function readKey() {
  const f = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let k = '';
  try { k = fs.readFileSync(f, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(k)) throw new Error(`no API key in ${f}`);
  return k;
}

async function api(key, method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : API + url, { method,
    headers: { 'x-api-key': key, 'anthropic-version': VERSION, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

// Input tokens as billed: a cache write costs 1.25 of an input token, a cache read 0.1.
const billedIn = u => (u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0);

async function run(requests, o = {}) {
  if (!requests.length) return new Map();
  const key = o.key || readKey();
  const b = await (await api(key, 'POST', '/v1/messages/batches', { requests })).json();
  const until = Date.now() + (o.waitMin || 30) * 60000;
  let st = b;
  while (st.processing_status !== 'ended') {
    if (Date.now() > until) {
      try { await api(key, 'POST', `/v1/messages/batches/${b.id}/cancel`); } catch (_) {}
      return null;
    }
    await new Promise(r => setTimeout(r, o.pollMs || 20000));
    st = await (await api(key, 'GET', `/v1/messages/batches/${b.id}`)).json();
  }
  const out = new Map();
  let total = 0;
  const lines = (await (await api(key, 'GET', st.results_url)).text()).split('\n').filter(Boolean);
  for (const l of lines) {
    let r; try { r = JSON.parse(l); } catch (_) { continue; }
    if (!r.result || r.result.type !== 'succeeded') { out.set(r.custom_id, { text: '', stop: r.result ? r.result.type : 'missing', usage: {}, usd: 0 }); continue; }
    const m = r.result.message;
    const usd = prices.cost(m.model, billedIn(m.usage), m.usage.output_tokens || 0, true,
      (m.usage.input_tokens || 0) + (m.usage.cache_creation_input_tokens || 0) + (m.usage.cache_read_input_tokens || 0));
    total += usd;
    out.set(r.custom_id, { text: (m.content || []).filter(c => c.type === 'text').map(c => c.text).join(''), stop: m.stop_reason, usage: m.usage, usd });
  }
  spend.record(o.tool || 'batch', requests[0].params.model, total, `batch ${b.id}, ${requests.length} request(s)`);
  return out;
}

module.exports = { run, billedIn, readKey };
