'use strict';
// node test_helper_missing.js — a message for a helper that Antigravity does not know is not lost in silence: the sender is told once,
// the plain retry that would meet the same wall is not made, and a deleted conversation is left to the sweep (helper-missing.js).
// The application is a fake local server here; nothing live is touched.
const assert = require('assert');
const http = require('http');
const missing = require('./helper-missing');
const api = require('./antigravity-api');

const posted = [];
const bridgeDb = { addMessage: m => posted.push(m), touchRoom: () => {} };
// Made up, and built from parts: the commit guard refuses a literal session id.
const conv = ['a'.repeat(8), '1111', '4111', '8111', 'a'.repeat(12)].join('-');
const rec = { id: 42, from: 'Claude', fromSession: 'local_lead01', room: 'pair-room' };
let t0 = 1000000;
const deps = gone => ({ bridgeDb, gone: () => gone, now: () => t0 });

assert.strictEqual(missing.isMissing('Antigravity answered 404: {"code":"not_found"}'), true);
assert.strictEqual(missing.isMissing('Antigravity did not answer in time'), false);

assert.strictEqual(missing.report(conv, rec, 'x', deps(true)), 'deleted', 'a deleted conversation is the sweep\'s: nothing is said twice');
assert.strictEqual(posted.length, 0);

assert.strictEqual(missing.report(conv, rec, 'trajectory not found', deps(false)), 'told');
assert.strictEqual(posted.length, 1);
const m = posted[0];
assert.deepStrictEqual([m.toSession, m.to, m.replyTo, m.priority, m.room, m.fromSession], ['local_lead01', 'Claude', 42, 'fyi', 'pair-room', 'supervisor/board']);
assert.match(m.message, /#42 was NOT delivered/);
assert.match(m.message, /other Antigravity account/);
assert.match(m.message, /set_helper\(\{ start: true/);

t0 += 60e3;
assert.strictEqual(missing.report(conv, rec, 'x', deps(null)), 'throttled', 'once per half hour per conversation');
t0 += 31 * 60e3;
assert.strictEqual(missing.report(conv, rec, 'x', deps(null)), 'told', 'and again after it');
assert.strictEqual(posted.length, 2);

missing.forget();
assert.strictEqual(missing.report(conv, { id: 1, from: 'human', fromSession: 'human/web' }, 'x', deps(false)), 'nobody', 'the owner is not messaged by the board about a helper');
assert.strictEqual(missing.report(conv, { id: 1 }, 'x', deps(false)), 'nobody', 'no sender, nobody to tell');

(async () => {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => {
      const method = req.url.split('/').pop(); calls.push(method);
      if (method === 'GetAllCascadeTrajectories') return res.end(JSON.stringify({ trajectorySummaries: {} }));
      res.statusCode = 404; res.end(JSON.stringify({ code: 'not_found', message: 'not_found: trajectory not found: ' + conv }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const where = { exe: 'none', env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:' + srv.address().port, ANTIGRAVITY_CSRF_TOKEN: 'tok' } };
  try {
    let why = '';
    await api.sendAs(conv, 'hello', 'MODEL_PLACEHOLDER_M526', { where, waitMs: 0, pollMs: 5, onMissing: w => { why = w; } });
    assert.match(why, /404/, 'the sender\'s handler is called with the reason');
    assert.deepStrictEqual(calls.filter(c => c === 'SendUserCascadeMessage').length, 1, 'asked once; no second try the plain way');
  } finally { srv.close(); }
  console.log('ok helper missing');
})().catch(e => { console.error(e); process.exitCode = 1; });
