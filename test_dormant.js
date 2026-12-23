'use strict';
// node test_dormant.js - a session is touched only by its mail (mailbox.js; owner, 06.12.2026: "every session
// re-reads every message that was not addressed to it"). A window gets ZERO hook text and ZERO wake-ups - not at
// the end of a turn (stop), not at a prompt, not from its watchman - for a member's status note or "done" to its
// room, an fyi, a P0 to all on the Square, another window's mail or a reply addressed to somebody else. Its mail
// (addressed to it; the owner's or the lead's word to its room; a member who is waiting) reaches it while it is at
// work. A sleeping window is woken only by the owner's Wake and by direct mail from the lead of its room. A
// watchman leaves with the window that started it. Run in a copy of the code.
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

function watch(ms, activeMs, input, extra) {
  const { onStart, ...vars } = extra || {};
  return new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(dir, 'bridge-hook.js'), 'watch'], { env: envFor(Object.assign({ BRIDGE_ACTIVE_MS: String(activeMs) }, vars)) });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => { p.kill(); resolve({ code: null, err }); }, ms);
    p.on('exit', code => { clearTimeout(t); resolve({ code, err }); });
    p.stdin.end(JSON.stringify(input || {}));
    // Once the watchman has taken its lock (it clears the mark right after), not after a fixed time: at full load it needs seconds to start.
    if (onStart) {
      const lock = path.join(dir, 'run', `rewake_${WIN}.json`);
      const poll = setInterval(() => { let pid = 0; try { pid = JSON.parse(fs.readFileSync(lock, 'utf8')).pid; } catch (_) {}
        if (pid === p.pid) { clearInterval(poll); setTimeout(onStart, 150); } }, 20);
      p.on('exit', () => clearInterval(poll));
    }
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

    post({ status: 'info', message: 'a status note to the room' });
    post({ status: 'done', message: 'done, to the room' });
    post({ status: 'answer', message: 'an answer to the room' });
    post({ to: 'all', toSession: 'all', priority: 'P0', room: '', message: 'a P0 to all on the Square' });
    post({ priority: 'fyi', status: 'question', message: 'an fyi' });
    post({ fromSession: 'human/web', from: 'Owner', to: 'all', room: '', status: 'question', message: 'the owner on the Square' });
    post({ toSession: OTHER, fromSession: LEAD, status: 'answer', message: 'for the other window of the room' });
    post({ replyTo: read, fromSession: LEAD, to: 'Owner', toSession: 'human/web', status: 'answer', message: 'a reply addressed to the owner' });

    let r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, null, 'a window AT WORK is not woken by anything that is not its mail: ' + r.err);
    assert.strictEqual(r.err, '', 'and the watchman says nothing');
    ok('not its mail: zero wake-ups, even for a window at work');

    assert.strictEqual(await hook('stop'), '', 'the end of a turn: no "do not go idle", no text at all');
    assert.strictEqual(await hook('prompt'), '', 'a prompt: no "unread on the board", no text at all');
    ok('not its mail: zero hook text at the end of a turn and at a prompt');

    // A window in a turn listens: it reads its mail at the turn's end.
    const lis = require(path.join(dir, 'listening.js'));
    const rd = path.join(dir, 'run');
    assert.strictEqual(lis.listening(OTHER, rd), false);
    lis.markBusy(OTHER, rd);
    assert.strictEqual(lis.listening(OTHER, rd), true, 'in a turn: listening');
    lis.clearBusy(OTHER, rd);
    lis.clearBusy(WIN, rd);
    ok('a window in a turn counts as listening, so nobody is told to ring it');

    const readAll = () => db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, (SELECT MAX(id) FROM messages))').run('Claude/' + WIN);

    // Addressed to it by an ordinary session: a window at work is woken after its turn, a sleeping one is not.
    const mine = post({ toSession: WIN, status: 'answer', message: 'for this window by its id' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, null, 'asleep: an ordinary session\'s mail does not wake it: ' + r.err);
    assert.strictEqual(await hook('stop'), '', 'the end of its turn is never held for board mail (owner, 07.12.2026): it is woken after');
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'at work: its own mail wakes it');
    assert.match(r.err, new RegExp('#' + mine + '\\b'));
    assert.doesNotMatch(r.err, /status note|on the Square|for the other window|addressed to the owner/, 'and only its mail is named');
    ok('mail addressed to it: never holds the turn, wakes a window at work as a new turn, not a sleeping one; only its mail is named');
    readAll();

    // Never in the middle of a step (owner, 07.12.2026). Started by the Stop hook, the watchman lets the turn end
    // before it wakes; and a turn that began meanwhile is never cut into.
    const late = post({ toSession: WIN, status: 'answer', message: 'came as the turn was ending' });
    const settle = { BRIDGE_WAKE_SETTLE_MS: '5000' };
    r = await watch(3000, 3600e3, { hook_event_name: 'Stop' }, settle);
    assert.strictEqual(r.code, null, 'not within the settle time after the turn ended: ' + r.err);
    const t0 = Date.now();
    r = await watch(12000, 3600e3, { hook_event_name: 'Stop' }, settle);
    assert.strictEqual(r.code, 2, 'after it: woken, as a new turn');
    assert.ok(Date.now() - t0 >= 4500, 'and not sooner than the settle time');
    assert.match(r.err, new RegExp('#' + late + '\\b'));
    readAll();
    const during = post({ toSession: WIN, status: 'question', message: 'came while the owner\'s turn ran' });
    r = await watch(6000, 3600e3, {}, { onStart: () => lis.markBusy(WIN, rd) });
    assert.strictEqual(r.code, null, 'a turn in progress is never woken into: ' + r.err);
    lis.clearBusy(WIN, rd);
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'once that turn ended, its new watchman wakes it for the mail');
    assert.match(r.err, new RegExp('#' + during + '\\b'));
    readAll();
    // A compaction starts the session again inside a turn: that watchman keeps the turn's mark and wakes nothing.
    const compacted = post({ toSession: WIN, status: 'question', message: 'came while the turn compacted' });
    lis.markBusy(WIN, rd);
    r = await watch(5000, 3600e3, { hook_event_name: 'SessionStart', source: 'compact' }, { BRIDGE_WAKE_SETTLE_MS: '0' });
    assert.strictEqual(r.code, null, 'a session start inside a turn does not wake into it: ' + r.err);
    assert.strictEqual(lis.inTurn(WIN, rd), true, 'and the turn is still marked as in progress');
    lis.clearBusy(WIN, rd);
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'that turn over, the mail wakes it');
    assert.match(r.err, new RegExp('#' + compacted + '\\b'));
    readAll();
    ok('never mid-step: the turn ends first, a turn in progress (also one that compacted) is never woken into, the wake comes as a new turn');

    // A word to its room: a member who is waiting, the owner, the lead - to those at work, not to sleepers.
    const asked = post({ status: 'question', message: 'a member asks the room' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, null, 'asleep: a question to the room does not wake it: ' + r.err);
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'at work: a question to its room reaches it');
    assert.match(r.err, new RegExp('#' + asked + '\\b[^\\n]*\\[' + room.id + '\\]'), 'and names the room it came from');
    readAll();
    const said = post({ fromSession: 'human/web', from: 'Owner', to: 'all', status: 'info', message: 'the owner to the room (Deliver)' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, null, 'asleep: the owner\'s Deliver to the room does not wake it: ' + r.err);
    r = await watch(6000, 3600e3);
    assert.strictEqual(r.code, 2, 'at work: the owner\'s word to its room reaches it');
    assert.match(r.err, new RegExp('#' + said + '\\b'));
    readAll();
    ok('a word to its room (the owner, a member who waits) reaches a window at work and wakes no sleeper');

    // A sleeping window: the owner's Wake (to it, or to everyone in the room) and the lead's direct mail.
    post({ toSession: WIN, fromSession: 'human/web', from: 'Owner', message: 'from the owner, Deliver' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, null, 'asleep: the owner\'s Deliver to it does not wake it: ' + r.err);
    readAll();
    const wakeOne = post({ toSession: WIN, fromSession: 'human/web', from: 'Owner', priority: 'wake', message: 'from the owner, Wake' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, 2, 'asleep: the owner\'s Wake wakes it');
    assert.match(r.err, new RegExp('#' + wakeOne + '\\b'));
    readAll();
    const wakeAll = post({ fromSession: 'human/web', from: 'Owner', to: 'all', priority: 'wake', message: 'Wake everyone' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, 2, 'asleep: Wake everyone in its room wakes it');
    assert.match(r.err, new RegExp('#' + wakeAll + '\\b'));
    readAll();
    const fromLead = post({ toSession: WIN, fromSession: LEAD, status: 'question', message: 'from the lead' });
    r = await watch(6000, 1);
    assert.strictEqual(r.code, 2, 'asleep, addressed by the lead of its room: woken');
    assert.match(r.err, new RegExp('#' + fromLead + '\\b'));
    ok('a sleeping window is woken only by the owner\'s Wake (to it or to its room) and by its lead\'s direct mail');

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
  console.log(n + '/8 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
