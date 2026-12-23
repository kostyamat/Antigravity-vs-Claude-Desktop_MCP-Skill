'use strict';
// node test_courier.js - the courier (courier.js) only REPORTS unread mail of a Claude window that cannot hear the
// board: one line per window to the lead ticked in its room, or the board page alone. Nobody is asked to ring it,
// except for the owner's Wake (owner 13.12.2026: no tool wakes a session on its own). No model is started.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-courier-'));
for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const db = require(path.join(dir, 'bridge-db.js'));
const courier = require(path.join(dir, 'courier.js'));
const { createMailbox } = require(path.join(dir, 'mailbox.js'));
const settings = require(path.join(dir, 'settings.js'));

const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const DEAF = id('1', 'a'), HEARS = id('2', 'b'), LEAD = id('3', 'c'), OTHER = id('4', 'd');
const HELPER = ['0f0e0d0c', '1111', '4222', '8333', '944455556666'].join('-');     // an Antigravity conversation of the room
const names = { [DEAF]: 'Repair  of  apps', [HEARS]: 'BitPerfect', [LEAD]: 'ROM Builder', [OTHER]: 'Radio' };
const router = { cardOf: w => names[w] ? { name: names[w] } : null, roomAdmits: () => true, nameOf: w => names[w] || w };
let hearing = new Set([HEARS, LEAD, OTHER]);
const listening = w => hearing.has(w);
const old = new Date(Date.now() - 5 * 60e3).toISOString();
const room = db.createRoom('work', [...[DEAF, HEARS, LEAD, OTHER].map(card => ({ card, agent: 'Claude' })), { card: HELPER, agent: 'Gemini' }], '');
const post = m => db.addMessage(Object.assign({ ts: old, from: 'Claude', fromSession: OTHER, to: 'Claude', toSession: '', room: room.id,
  replyTo: null, priority: 'normal', status: 'question', progress: '', topic: '', file: null, readBy: [] }, m)).id;
// The windows have been at work lately: they are not asleep.
for (const w of [DEAF, HEARS, LEAD, OTHER]) post({ fromSession: w, room: '', ts: new Date(Date.now() - 10 * 60e3).toISOString(), status: 'info', message: 'at work' });
const readAll = () => db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, (SELECT MAX(id) FROM messages))').run('Claude/' + DEAF);

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    const deps = { bridgeDb: db, router, mailbox: createMailbox(db, router), listening, settings };
    const said = [];
    const tick = () => courier.tick(Object.assign({}, deps, { say: m => said.push(m) }));

    const mine = post({ toSession: DEAF, message: 'task for the deaf window' });
    post({ toSession: HEARS, message: 'for a window that hears' });
    post({ toSession: DEAF, status: 'working', message: 'a working note' });
    post({ toSession: DEAF, priority: 'fyi', message: 'for information' });
    post({ status: 'done', message: 'a notice to the room' });
    post({ to: 'all', toSession: 'all', priority: 'P0', room: '', message: 'a P0 to all on the Square' });
    post({ toSession: DEAF, ts: new Date().toISOString(), message: 'too fresh' });
    assert.deepStrictEqual(courier.due(deps).map(d => [d.msg.id, d.win]), [[mine, DEAF]], 'only the deaf window, only its mail, after two minutes');
    ok('due: a deaf window, for its mail - never a listening one, a notice, the Square, a note, fyi, or fresh mail');

    // A room of peers, no lead: nobody is told or asked anything; the board page shows it (recorded once).
    let results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[mine, 'reported on the board page']]);
    assert.strictEqual(said.length, 0, 'with no lead, no session is written to - not the sender, not a peer');
    assert.strictEqual(await tick(), null, 'not twice for the same message');
    ok('no lead: the report stays on the board page, nobody is asked to ring');

    // The owner ticks the lead: the lead is told, in one line, and not asked to ring.
    db.setRoomLead(room.id, LEAD);
    const second = post({ toSession: DEAF, message: 'another task' });
    const third = post({ toSession: DEAF, from: 'Gemini', fromSession: HELPER, status: 'answer', message: 'an answer from a helper' });
    results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[second, 'reported to ' + LEAD], [third, 'reported to ' + LEAD]]);
    assert.strictEqual(said.length, 1, 'one message for the round');
    assert.strictEqual(said[0].toSession, LEAD);
    assert.strictEqual(said[0].status, 'info');
    assert.strictEqual(said[0].topic, 'courier');
    assert.match(said[0].message, new RegExp('"Repair of apps" \\(' + DEAF + '\\): 2 unread, oldest #' + second));
    assert.doesNotMatch(said[0].message, /send_message|[Rr]ing each/, 'no call to ring, no request to ring');
    assert.doesNotMatch(said[0].message, /another task/, 'no text of the message is repeated');
    ok('a lead is ticked: it gets one line per deaf window (how many, the oldest), and no request to ring');

    // The report never wakes a sleeping lead; the owner's Wake relayed does.
    const leadBox = createMailbox(db, router).open('Claude', LEAD, LEAD);
    assert.strictEqual(leadBox.wakesDormant(said[0]), false, 'a report wakes nobody');
    ok('the courier\'s report does not wake a sleeping lead');

    // A sleeping deaf window: its unread mail is reported too (it waits; nobody rings it).
    db.getDb().prepare('UPDATE messages SET ts = ? WHERE from_session = ? AND message = ?').run(new Date(Date.now() - 5 * 3600e3).toISOString(), DEAF, 'at work');
    const plain = post({ toSession: DEAF, message: 'from an ordinary session to a sleeper' });
    results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[plain, 'reported to ' + LEAD]]);
    assert.doesNotMatch(said[said.length - 1].message, /send_message/);
    ok('a sleeping deaf window: reported, not rung');

    // The owner's Wake is a command: the lead is asked to ring, once, by the window's id.
    const wake = post({ toSession: DEAF, from: 'Owner', fromSession: 'human/web', priority: 'wake', message: 'the owner, Wake' });
    results = await tick();
    assert.deepStrictEqual(results.map(r => r.id), [wake]);
    const w = said[said.length - 1];
    assert.strictEqual(w.topic, 'courier-wake');
    assert.match(w.message, new RegExp('session_id: "' + DEAF + '"'));
    assert.strictEqual(leadBox.wakesDormant(w), true, 'the owner\'s Wake relayed may wake a sleeping lead');
    ok('the owner\'s Wake: the lead is asked to ring the window by its id');

    // 23.12.2026: a window of another machine is not called deaf here; its own board knows whether it hears.
    const FAR = id('5', 'e') + '@vpc';
    db.addRoomMember(room.id, FAR, 'Claude', { owner: true });
    hearing.delete(FAR);
    post({ toSession: FAR, message: 'to a window of another machine' });
    assert.deepStrictEqual(courier.due(deps).filter(r => r.win === FAR), []);
    ok('a window of another machine is not reported by this machine');

    readAll();
    post({ toSession: DEAF, ts: old, message: 'read already' });
    readAll();
    assert.strictEqual(courier.due(deps).length, 0, 'mail it has read is not reported');
    settings.set('courier', false);
    post({ toSession: DEAF, message: 'after the switch' });
    assert.strictEqual(await courier.tick(Object.assign({}, deps, { say: () => { throw new Error('said'); } })), null);
    ok('never for mail already read; switched off on the Settings tab: nothing');
  } finally {
    try { db.getDb().close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/8 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
