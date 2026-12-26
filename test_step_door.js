'use strict';
// node test_step_door.js - the question before every action is answered by a thread of its own (step-door.js): in time while the board's
// thread is held, and with the owner's words when his P0 waits.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ask = (port, win, body) => new Promise((ok, no) => {
  const at = Date.now();
  const q = require('http').request({ host: '127.0.0.1', port, path: '/api/hook/step', method: 'POST', headers: win ? { 'X-Bridge-Window': win } : {} }, r => {
    let b = ''; r.on('data', c => { b += c; }); r.on('end', () => ok({ ms: Date.now() - at, out: JSON.parse(b) }));
  });
  q.on('error', no); q.end(JSON.stringify(body || { tool_name: 'Bash' }));
});

if (!isMainThread) {
  // The asker: a session's side, not on the thread that is held.
  (async () => {
    const worst = []; const end = Date.now() + 2500;
    while (Date.now() < end) { worst.push((await ask(workerData.port, workerData.win)).ms); await new Promise(r => setTimeout(r, 20)); }
    parentPort.postMessage(worst);
  })();
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-door-'));
  for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  const db = require(path.join(dir, 'bridge-db.js')), door = require(path.join(dir, 'step-door.js'));
  const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
  const WIN = id('1', 'a'), RUN = 'run-of-a-terminal';
  const post = m => db.addMessage(Object.assign({ ts: new Date().toISOString(), from: 'Owner', fromSession: 'human/web', to: 'Claude', toSession: WIN, room: '', replyTo: null,
    priority: 'P0', status: 'info', progress: '', topic: '', file: null, readBy: [], message: 'wrong branch' }, m)).id;
  const pause = ms => new Promise(r => setTimeout(r, ms));
  let n = 0; const ok = name => { n++; console.log('ok ' + name); };
  (async () => {
    let d;
    try {
      db.getDb();
      const port = await new Promise(r => { const s = require('net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
      const notes = [];
      d = door.start({ port, note: w => notes.push(w), windowOf: run => (run === RUN ? WIN : '') });
      for (let i = 0; ; i++) { try { await ask(port, WIN); break; } catch (e) { if (i > 100) throw e; await pause(100); } }
      assert.deepStrictEqual((await ask(port, WIN)).out, {});
      await pause(50);
      assert.deepStrictEqual(notes, [WIN], 'the board is told once a minute that the window acts');
      ok('nothing waits: go on');

      const w = new Worker(__filename, { workerData: { port, win: WIN } });
      const got = new Promise((r, no) => { w.on('message', r); w.on('error', no); });
      await new Promise(r => w.on('online', r)); await pause(200);
      const until = Date.now() + 1800; while (Date.now() < until);             // the board's thread does something long
      const all = await got;
      assert.ok(all.length > 10 && Math.max(...all) < 1000, 'worst answer ' + Math.max(...all) + ' ms of ' + all.length);
      ok('answered while the board is busy');

      const p0 = post();
      await pause(900);
      const o = (await ask(port, WIN)).out.hookSpecificOutput;
      assert.strictEqual(o.permissionDecision, 'deny');
      assert.match(o.permissionDecisionReason, new RegExp(`P0 #${p0}.*wrong branch`));
      assert.deepStrictEqual((await ask(port, WIN, { tool_name: 'mcp__agent-bridge__get_messages' })).out, {}, 'the board stays open to it');
      assert.deepStrictEqual((await ask(port, id('2', 'b'))).out, {}, 'nobody else is stopped');
      ok('the owner\'s P0 stops the session it is for');

      await ask(port, '', { tool_name: 'Bash', session_id: RUN }); await pause(150);
      assert.ok((await ask(port, '', { tool_name: 'Bash', session_id: RUN })).out.hookSpecificOutput, 'a run in a terminal is known from its second action on');
      db.setBoardPaused(true, 'Owner'); await pause(900);
      assert.deepStrictEqual((await ask(port, WIN)).out, {}, 'a board stopped by the owner stops nobody');
      ok('a run without a window id, and a paused board');
    } finally {
      if (d) await d.close();
      try { db.getDb().close(); } catch (_) {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
    console.log(n + '/4 passed');
  })().catch(e => { console.error(e); process.exitCode = 1; });
}
