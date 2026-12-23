'use strict';
// node test_halt.js - the owner's P0 (halt.js): a session at work stops before its next action and reads it; the one session it is sent to
// is woken if it sleeps, and rung by any other that hears if it is deaf; a P0 to a room stops those at work and leaves the sleeping alone.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-halt-'));
for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const need = f => require(path.join(dir, f));
const db = need('bridge-db.js'), halt = need('halt.js'), courier = need('courier.js'), settings = need('settings.js');
const { createMailbox } = need('mailbox.js');
const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const WORK = id('1', 'a'), SLEEP = id('2', 'b'), IDLE = id('3', 'c'), OUT = id('4', 'd'), LEAD = id('5', 'e');
const names = { [WORK]: 'Worker', [SLEEP]: 'Sleeper', [IDLE]: 'Idle', [OUT]: 'Outsider', [LEAD]: 'Lead' };
const router = { cardOf: w => names[w] ? { name: names[w] } : null, roomAdmits: () => true, nameOf: w => names[w] || w };
const mailbox = createMailbox(db, router);
const inTurn = new Set([WORK]), hears = new Set([WORK, SLEEP, IDLE, OUT]);
const deps = { bridgeDb: db, router, mailbox, settings, listening: w => hears.has(w), inTurn: w => inTurn.has(w), nameOf: w => names[w] || w, windowsOf: c => [c], activeMs: 60 * 60e3 };
const room = db.createRoom('work', [WORK, SLEEP, IDLE].map(card => ({ card, agent: 'Claude' })), '').id;
const at = min => new Date(Date.now() - min * 60e3).toISOString();
const post = m => { const r = db.addMessage(Object.assign({ ts: new Date().toISOString(), from: 'Owner', fromSession: 'human/web', to: 'all', toSession: '', room, replyTo: null,
  priority: 'P0', status: 'info', progress: '', topic: '', file: null, readBy: [] }, m)); halt.forget(); return r.id; };
for (const [w, min] of [[WORK, 1], [IDLE, 10], [SLEEP, 300], [OUT, 5]]) post({ from: 'Claude', fromSession: w, ts: at(min), priority: 'normal', message: 'was here', room: w === OUT ? '' : room });
const read = (w, n) => db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, ?)').run('Claude/' + w, n);
const top = () => db.getDb().prepare('SELECT MAX(id) n FROM messages').get().n;
const step = (w, tool, more) => halt.step(deps, w, Object.assign({ tool_name: tool || 'Bash' }, more));
const dormant = (w, n) => mailbox.open('Claude', w, w).wakesDormant(db.getMessageById(n));
const urgent = (w, n) => mailbox.open('Claude', w, w).isUrgent(db.getMessageById(n));
// A step just made counts as being at work for two minutes: two minutes later.
const later = () => db.getDb().exec('DELETE FROM session_steps');
let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    assert.strictEqual(step(WORK), null, 'nothing waits: go on');
    post({ from: 'Claude', fromSession: OUT, message: 'an agent thinks it is urgent' });
    assert.strictEqual(step(WORK), null, 'an agent\'s P0 is mail, it stops nobody');
    ok('without the owner\'s P0 every action goes on');

    // To one session at work.
    const one = post({ toSession: WORK, to: 'Claude', message: 'stop the build, wrong branch' });
    const why = step(WORK);
    assert.match(why, new RegExp(`P0 #${one}`)); assert.match(why, /wrong branch/); assert.match(why, /not run/);
    assert.strictEqual(step(WORK, 'mcp__agent-bridge__get_messages'), null, 'the board itself stays open to it');
    assert.match(step(WORK, 'Edit'), /STOP/, 'nothing else, until it has read it');
    assert.match(step(WORK, 'Read', { agent_id: 'sub1' }), /return what you have/, 'its helpers inside the session are sent back');
    assert.strictEqual(step(IDLE), null, 'nobody else is stopped');
    read(WORK, one);
    assert.strictEqual(step(WORK), null, 'read: it goes on, or not, as he said');
    ok('a P0 to a session at work: stopped before its next action, free once it has read it');

    // To one that sleeps.
    const wake = post({ toSession: SLEEP, to: 'Claude', message: 'get up' });
    assert.ok(urgent(SLEEP, wake) && dormant(SLEEP, wake), 'its watchman wakes it');
    assert.strictEqual(halt.status(deps, wake)[0].state, 'waking');
    read(SLEEP, wake);
    assert.strictEqual(halt.status(deps, wake)[0].state, 'read');
    const by = post({ toSession: SLEEP, to: 'Claude', priority: 'wake', message: 'the Wake button' });
    assert.ok(dormant(SLEEP, by), 'and so does the Wake button');
    read(SLEEP, by);
    ok('a P0 to a sleeping session wakes it, and so does Wake');

    // To the room.
    const all = post({ message: 'everybody stop' });
    assert.match(step(WORK), /everybody stop/, 'who works there stops');
    assert.ok(urgent(IDLE, all), 'who waits there hears it');
    assert.ok(!dormant(SLEEP, all), 'who sleeps, sleeps on');
    assert.strictEqual(step(OUT), null, 'another room is not touched');
    assert.strictEqual(halt.stateOf(deps, OUT).state, 'working', 'who acted a moment ago is at work, marked or not');
    later();
    let s = Object.fromEntries(halt.status(deps, all).map(r => [r.name, r.state]));
    assert.deepStrictEqual(s, { Worker: 'stopped', Sleeper: 'asleep', Idle: 'waking' });
    post({ from: 'Claude', fromSession: WORK, to: 'Owner', toSession: 'human/web', priority: 'normal', status: 'ack', replyTo: all, message: 'stopped' });
    read(IDLE, all);
    s = Object.fromEntries(halt.status(deps, all).map(r => [r.name, r.state]));
    assert.deepStrictEqual(s, { Worker: 'answered', Sleeper: 'asleep', Idle: 'read' }, 'the page tells each one');
    assert.strictEqual(step(WORK), null, 'answered: it goes on');
    ok('a P0 to a room stops those at work, leaves the sleeping alone, and the page says what became of each');

    // At the end of a turn, and a session that never manages to read.
    const last = post({ toSession: IDLE, to: 'Claude', message: 'before you go' });
    assert.match(halt.atStop(deps, IDLE), /before you go/);
    assert.strictEqual(halt.atStop(deps, IDLE), null, 'held once, not for ever');
    let held = 0; while (step(IDLE)) held++;
    assert.ok(held > 0 && held <= halt.MAX_REFUSALS, 'a session that cannot reach the board is let go after a few: ' + held);
    read(IDLE, last);
    ok('heard at the end of a turn too; nobody is held for ever');

    // Deaf: no watchman since the client restarted.
    later();
    hears.delete(SLEEP);
    const said = [], tick = () => courier.tick(Object.assign({}, deps, { say: m => said.push(m) }));
    db.getDb().prepare("UPDATE messages SET ts = ? WHERE priority <> 'P0'").run(at(600));
    for (const w of [WORK, IDLE, OUT, SLEEP]) read(w, top());
    db.getDb().prepare("INSERT OR REPLACE INTO sessions (session_id, agent, last_seen) VALUES (?, 'Claude', ?)").run(OUT, at(5));
    const deaf = post({ toSession: SLEEP, to: 'Claude', message: 'can you hear' });
    assert.strictEqual(halt.status(deps, deaf)[0].state, 'deaf');
    await tick();
    assert.strictEqual(said.length, 1, 'at once, not after two minutes');
    assert.ok([WORK, IDLE].includes(said[0].toSession) && said[0].topic === 'courier-wake', 'a session of the room that hears is asked, lead or not');
    assert.match(said[0].message, new RegExp('session_id: "' + SLEEP + '"'));
    assert.strictEqual(halt.status(deps, deaf)[0].state, 'ringing');
    hears.delete(WORK); hears.delete(IDLE);
    read(SLEEP, deaf);
    const far = post({ toSession: SLEEP, to: 'Claude', message: 'and now' });
    await tick();
    assert.strictEqual(said[1].toSession, OUT, 'nobody of the room hears: any session of this machine that does');
    hears.delete(OUT); read(SLEEP, far);
    const none = post({ toSession: SLEEP, to: 'Claude', message: 'nobody there' });
    await tick();
    assert.strictEqual(said.length, 2);
    assert.match(halt.status(deps, none)[0].text, /open it yourself/, 'and when nobody can, the page says so');
    hears.add(OUT);
    await tick();
    assert.strictEqual(said[2].toSession, OUT, 'asked as soon as somebody hears again');
    const quiet = post({ message: 'to the room' });
    await tick();
    assert.ok(!said.slice(3).some(m => m.topic === 'courier-wake'), 'a P0 to the room has nobody rung');
    assert.ok(quiet);
    ok('a session that cannot hear is rung by any that can; if none can, the page says to open it');

    hears.add(IDLE); later();
    assert.deepStrictEqual([WORK, IDLE, SLEEP].map(w => halt.stateOf(deps, w).state), ['working', 'asleep', 'deaf']);
    db.getDb().prepare("UPDATE messages SET ts = ? WHERE from_session = ?").run(at(5), IDLE);
    assert.strictEqual(halt.stateOf(deps, IDLE).state, 'ready');
    ok('the page can tell who works, waits or sleeps');
    console.log(n + '/7 passed');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { try { db.getDb().close(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
})();
