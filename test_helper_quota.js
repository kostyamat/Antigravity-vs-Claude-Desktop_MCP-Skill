'use strict';
// node test_helper_quota.js — what a lead sees about its helpers' quota (helper-quota.js) and the stop it can give them
// (antigravity-api.js cancel, against a fake local language server: nothing live is touched).
const assert = require('assert');
const http = require('http');
const quota = require('./helper-quota');
const api = require('./antigravity-api');

assert.strictEqual(quota.minToFloor(27, 0.4), 55, '(27 − 5) / 0.4');
assert.strictEqual(quota.minToFloor(5, 0.4), null, 'at the floor already');
assert.strictEqual(quota.minToFloor(40, 0), null, 'not falling');

const soon = new Date(Date.now() + 130 * 60e3).toISOString();
const q = { account: 'account-one', pools: [
  { remaining: 0.27, reset: soon, labels: ['Gemini 4 Hydrogen (High)', 'Gemini 4 Hydrogen (Medium)'] },
  { remaining: 0.9, reset: soon, labels: ['Claude Sonnet 4.6'] }] };
const cfg = { geminiPace: { rate: 0.4, left: 27, at: new Date().toISOString(), reset: soon, account: 'x' } };
const text = quota.report(q, [{ name: 'boot animation', helper: 'h1', state: 'working' }, { name: 'port', helper: 'h2', state: 'idle', stopped: { at: '2026-11-28T20:00:00Z', why: 'quota' } }], { cfg, plan: { plan: 'pro', session: 5, weekly: 5, monthly: 5 } });
assert.match(text, /plan pro:/);
assert.match(text, /stops helpers by itself only at this account's thresholds: 5-hour 5 %, weekly 5 %, monthly 5 % left \(0 = never\), and tells you once/);
assert.match(text, /Gemini 4 Hydrogen \(High\), Gemini 4 Hydrogen \(Medium\): 27 % left, resets \d\d:\d\dZ \(in 2\.2 h\); spending 0\.4 % a minute, about 55 min to the 5 % floor/);
assert.match(text, /Claude Sonnet 4\.6: 90 % left/);
assert.doesNotMatch(text.split('\n').filter(l => /Claude Sonnet/.test(l)).join(''), /spending/, 'the pace belongs to the Gemini pool only');
assert.match(text, /"boot animation" \[h1\]: working/);
assert.match(text, /"port" \[h2\]: STOPPED by you 20:00Z \(quota\)/);
assert.match(text, /set_helper\(\{ helper, stop: true, why \}\)/);
assert.match(quota.report(q, [], { cfg: {} }), /Pace: not measured now/);

(async () => {
  let running = true; const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      const method = req.url.split('/').pop(); calls.push(method);
      if (method === 'GetAllCascadeTrajectories') res.end(JSON.stringify({ trajectorySummaries: { 'conv-9': { status: running ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE' } } }));
      else if (method === 'CancelCascadeInvocation') { running = false; assert.strictEqual(JSON.parse(b).cascadeId, 'conv-9'); res.end('{}'); }
      else { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const where = { exe: 'none', env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:' + srv.address().port, ANTIGRAVITY_CSRF_TOKEN: 'tok' } };
  try {
    assert.strictEqual(await api.cancel('conv-9', where), true, 'it was running, and is stopped now');
    assert.strictEqual(await api.cancel('conv-9', where), false, 'a second stop finds it idle');
    assert.deepStrictEqual(calls.filter(c => c === 'CancelCascadeInvocation').length, 2);
  } finally { srv.close(); }
  console.log('ok helper quota and stop');
})().catch(e => { console.error(e); process.exitCode = 1; });
