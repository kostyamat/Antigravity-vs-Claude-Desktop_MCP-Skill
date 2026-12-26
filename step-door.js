'use strict';
// The door that answers "may this action go on" (halt.js), on a thread and a port of its own.
//
// Claude Code asks it before every action of every session and waits at most a few seconds; an answer that comes late shows the owner
// "A hook didn't answer in time". While the board's one thread answered it too, the question stood behind whatever the board was doing:
// with the PC at 99 % CPU and 1 GB of free memory a page's read of the database took 1.7 s, and the worst answer was 2.7 s (measured
// 26.12.2026). Here nothing else runs. The owner's P0s of the last hours and the pause switch are kept in memory and refreshed twice a
// second, aside; an answer reads the database only when a P0 waits. Writing "this window acts" is left to the board.
//
// The board starts it (start); the address is the board's port + 2 (+ 1 is dictation), or "stepPort" in bridge_config.json. The board
// goes on answering the same question on its own port, for sessions opened before this door was.

const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const REFRESH_MS = 500;
const portOf = (uiPort, cfg) => Number((cfg || {}).stepPort) || (Number(uiPort) || 8787) + 2;
const WINDOW = /^local_[\w-]+$/;

// The board's side. deps: { port, note(win, at), windowOf(run id) -> window id or '' }.
function start(deps) {
  let closed = false, worker = null;
  const run = () => {
    if (closed) return;
    worker = new Worker(__filename, { workerData: { stepDoor: true, port: deps.port } });
    worker.on('message', m => {
      try {
        if (m.note) deps.note(m.note, m.at);
        else if (m.run) worker.postMessage({ run: m.run, win: deps.windowOf(m.run) || '' });
        else if (m.say) { console.error('[step-door] ' + m.say); if (deps.onSay) deps.onSay(m.say); }
      } catch (_) {}
    });
    worker.on('error', e => console.error('[step-door] ' + e.message));
    worker.on('exit', () => { if (!closed) setTimeout(run, 3000).unref(); });
  };
  run();
  return { close: () => { closed = true; return worker ? worker.terminate() : null; } };
}

// The thread's side.
function serve(port) {
  const http = require('http');
  const bridgeDb = require('./bridge-db'), halt = require('./halt');
  let box = null, paused = false;
  // Made only when a P0 waits: most of the time nothing here needs the cards or the rooms.
  const mailbox = { open: (...a) => mail().open(...a), ownCursor: (...a) => mail().ownCursor(...a) };
  const mail = () => (box = box || require('./mailbox').createMailbox(bridgeDb, require('./room-routing').createRouter(bridgeDb, require('./cards'))));

  const refresh = () => { try { halt.refresh(bridgeDb); paused = !!bridgeDb.boardPaused(); } catch (_) {} };
  bridgeDb.getDb().exec('PRAGMA busy_timeout = 300');      // only "told" is written here, and never worth a wait
  refresh();
  setInterval(refresh, REFRESH_MS);

  // A run of a session Claude Desktop did not start names no window: the board is asked once, the answer is used from the next action on.
  const runs = new Map();
  parentPort.on('message', m => { if (m && m.run) runs.set(m.run, { win: m.win, at: Date.now() }); });
  const windowOfRun = run => {
    const known = runs.get(run);
    if (!known || (!known.win && Date.now() - known.at > 60000)) {
      runs.set(run, { win: '', at: Date.now() });
      parentPort.postMessage({ run });
    }
    return known ? known.win : '';
  };
  const noted = new Map();
  const note = (win, at) => {
    if (at - (noted.get(win) || 0) < 60000) return;
    noted.set(win, at);
    parentPort.postMessage({ note: win, at });
  };

  const server = http.createServer((req, res) => {
    const answer = o => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
    if (req.method !== 'POST' || req.url !== '/api/hook/step') { req.resume(); res.writeHead(404); return res.end(); }
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size < 4e6) chunks.push(c); });
    req.on('end', () => {
      let out = {};
      try {
        let win = String(req.headers['x-bridge-window'] || '').trim(), input = null;
        const read = () => { if (!input) { try { input = JSON.parse(size < 4e6 ? Buffer.concat(chunks).toString('utf8') : '{}'); } catch (_) { input = {}; } } return input || {}; };
        if (!WINDOW.test(win)) win = read().session_id ? windowOfRun(String(input.session_id)) : '';
        if (win && !paused) {
          note(win, Date.now());
          const why = halt.waits() ? halt.step({ bridgeDb, mailbox, note: () => {} }, win, read()) : null;
          if (why) out = halt.refusal(why);
        }
      } catch (_) { out = {}; }
      answer(out);
    });
    req.on('error', () => {});
  });
  let tries = 0;
  server.on('error', e => {
    // The board being replaced still holds it for a moment; after half a minute it is somebody else's, and that is said once.
    if (++tries === 30) parentPort.postMessage({ say: `port ${port}: ${e.message}. A P0 reaches a session at work only when its turn ends. Set "stepPort" in bridge_config.json to a free port and run install-bridge.js.` });
    setTimeout(() => server.listen(port, '127.0.0.1'), tries < 30 ? 1000 : 30000);
  });
  server.on('listening', () => { tries = 0; });
  server.listen(port, '127.0.0.1');
}

if (!isMainThread && workerData && workerData.stepDoor) serve(workerData.port);

module.exports = { start, portOf };
