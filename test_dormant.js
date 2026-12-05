'use strict';
// node test_dormant.js - a session is touched only by what is addressed to it (owner, 06.12.2026: "every session
// re-reads every message that was not addressed to it"). A window that is not addressed gets ZERO hook text and
// ZERO wake-ups: not at the end of a turn (stop), not at a prompt, not from its watchman - for a word to its
// room, the owner's word to the room, a P0 to all, an fyi, a status post or another window's mail. A sleeping
// window is woken only by direct mail from the owner or from the lead of a room it is in. A watchman leaves
// with the window that started it. Run in a copy of the code.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-dormant-'));
for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const db = require(path.join(dir, 'bridge-db.js'));

const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const WIN = id('e', '5'), OTHER = id('f', '6'), LEAD = id('a', '7');
const room = db.createRoom('work', [WIN, OTHER, LEAD].map(card => ({ card, agent: 'Claude' })), '');
db.setRoomLead(room.id, LEAD);
const post = m => db.addMessage(Object.assign({ ts: new Date().toISOString(), from: 'Claude', fromSession: OTHER, to: 'Claude',
  toSession: '', room: room.id, replyTo: null, priority: 'normal', status: 'question', progress: '', topic: '', file: null, readBy: [] }, m)).id;

const envFor = extra => { const e = Object.assign({}, process.env, { CLAUDE_CODE_HOST_SESSION_ID: WIN }, extra || {}); delete e.CLAUDE_PID; return e; };

function watch(ms, activeMs) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(dir, 'bridge-hook.js'), 'watch'], { env: envFor({ BRIDGE_ACTIVE_MS: String(activeMs) }) });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => { p.kill(); resolve({ code: null, err }); }, ms);
    p.on('exit', code => { clearTimeout(t); resolve({ code, err }); });
    p.stdin.end('{}');
  });
}
function hook(mode) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(dir, 'bridge-hook.js'), mode], { env: envFor() });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('exit', () => resolve(out)); p.stdin.end('{}');
  });
}

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    const read = post({ status: 'info', message: 'read' });
    db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, ?)').run('Claude/' + WIN, read);

    // Everything that is NOT addressed to this window.
    post({ fromSession: 'human/web', from: 'Owner', to: 'all', status: 'question', message: 'the owner to the room' });
    post({ message: 'a question to the room' });
    post({ status: 'blocked', message: 'blocked, to the room' });
    post({ to: 'all', toSession: 'all', priority: 'P0', room: '', message: 'a P0 to all' });
    post({ priority: 'fyi', status: 'info', message: 'an fyi' });
    post({ status: 'done', message: 'a status post' });
    post({ toSession: OTHER, fromSession: LEAD, status: 'answer', message: 'for the other window of the room' });
    post({ replyTo: read, fromSession: LEAD, to: 'all', status: 'answer', message: 'a reply in a thread it did not start' });

    let r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, null, 'an ACTIVE window is not woken by anything that is not addressed to it: ' + r.err);
    assert.strictEqual(r.err, '', 'and the watchman says nothing');
    ok('not addressed: zero wake-ups, even for an active window');

    assert.strictEqual(await hook('stop'), '', 'the end of a turn: no "do not go idle", no text at all');
    assert.strictEqual(await hook('prompt'), '', 'a prompt: no "unread on the board", no text at all');
    ok('not addressed: zero hook text at the end of a turn and at a prompt');

    // A window in a turn listens: it reads its mail at the turn's end.
    const lis = require(path.join(dir, 'listening.js'));
    const rd = path.join(dir, 'run');
    assert.strictEqual(lis.listening(OTHER, rd), false);
    lis.markBusy(OTHER, rd);
    assert.strictEqual(lis.listening(OTHER, rd), true, 'in a turn: listening');
    lis.clearBusy(OTHER, rd);
    lis.clearBusy(WIN, rd);
    ok('a window in a turn counts as listening, so nobody is told to ring it');

    // Addressed to it by an ordinary session: an active window is woken and held, a sleeping one is not.
    const mine = post({ toSession: WIN, status: 'answer', message: 'for this window by its id' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, null, 'asleep: an ordinary session\'s mail does not wake it: ' + r.err);
    ok('a sleeping window is not woken by an ordinary session, even by its id');

    assert.match(await hook('stop'), new RegExp('"decision":"block"[^]*#' + mine + '\\b'), 'at the end of its own turn it is held for it');
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'active: its own mail wakes it');
    assert.match(r.err, new RegExp('#' + mine + '\\b'));
    assert.doesNotMatch(r.err, /to the room|a P0 to all|for the other window/, 'and only its own mail is named');
    ok('an active window is woken and held for mail addressed to it, and only that is named');

    // A sleeping window: the lead of its room and the owner wake it.
    const fromLead = post({ toSession: WIN, fromSession: LEAD, status: 'question', message: 'from the lead' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, 2, 'asleep, addressed by the lead of its room: woken');
    assert.match(r.err, new RegExp('#' + fromLead + '\\b'));
    const fromOwner = post({ toSession: WIN, fromSession: 'human/web', from: 'Owner', message: 'from the owner' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, 2, 'asleep, addressed by the owner: woken');
    assert.match(r.err, new RegExp('#' + fromOwner + '\\b'));
    ok('a sleeping window is woken by direct mail from the lead of its room and from the owner');

    // A watchman dies with its window: started through a parent that goes away, it leaves within a round or two.
    const starter = path.join(dir, 'starter.js');
    fs.writeFileSync(starter, 'const { spawn } = require("child_process");' +
      'const p = spawn(process.execPath, [process.argv[2], "watch"], { stdio: ["pipe", "ignore", "ignore"], detached: true });' +
      'p.stdin.end("{}"); p.unref(); console.log(p.pid); setTimeout(() => process.exit(0), 1500);');
    db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, ?)').run('Claude/' + WIN, 1e9);
    const pid = await new Promise(resolve => {
      const s = spawn(process.execPath, [starter, path.join(dir, 'bridge-hook.js')], { env: envFor({ BRIDGE_ACTIVE_MS: '3600000' }) });
      let out = ''; s.stdout.on('data', d => { out += d; }); s.on('exit', () => resolve(Number(out.trim())));
    });
    const alive = p => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    assert.ok(pid > 0);
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) { await new Promise(res => setTimeout(res, 500)); gone = !alive(pid); }
    if (!gone) { try { process.kill(pid); } catch (_) {} }
    assert.ok(gone, 'the watchman left after the process that started it was gone');
    assert.ok(!fs.existsSync(path.join(rd, 'rewake_' + WIN + '.json')), 'and took its lock with it');
    ok('a watchman dies with its window: no leftovers');
  } finally {
    try { db.getDb().close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/7 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
