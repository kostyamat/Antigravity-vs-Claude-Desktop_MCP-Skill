'use strict';
// node test_courier.js - the courier (courier.js) gets mail to a Claude window that cannot hear the board by asking
// a participant that can ring it: the lead of the room, else the sender, else another listening member. It names
// the room the mail came from. No model is started.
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

    // A room of peers, no lead: the sender, a Claude window that listens, is asked to ring.
    let results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[mine, 'relayed to ' + OTHER]]);
    assert.strictEqual(said.length, 1);
    assert.strictEqual(said[0].toSession, OTHER, 'addressed to the one that rings, and to nobody else');
    assert.match(said[0].message, new RegExp('session_id: "' + DEAF + '"'));
    assert.match(said[0].message, new RegExp('#' + mine + ' in room ' + room.id), 'the room the mail came from is named');
    assert.doesNotMatch(said[0].message, /task for the deaf window/, 'no text of the message is repeated');
    assert.strictEqual(await tick(), null, 'not twice for the same message');
    ok('peers with no lead: the sender is asked, once, to ring the deaf window by its id, with the room named');

    // Mail from an Antigravity conversation (it cannot ring anybody): the member that spoke last is asked.
    const fromHelper = post({ toSession: DEAF, from: 'Gemini', fromSession: HELPER, status: 'answer', message: 'an answer from a helper' });
    results = await tick();
    assert.strictEqual(results[0].id, fromHelper);
    assert.match(results[0].result, /^relayed to local_/, 'Antigravity -> Claude is delivered too');
    ok('mail from an Antigravity conversation to a deaf Claude window is relayed by a listening member');

    // The owner ticks the lead: from then on the lead rings.
    db.setRoomLead(room.id, LEAD);
    assert.strictEqual(db.getRoom(room.id).members.filter(m => m.lead).map(m => m.card).join(), LEAD, 'one lead per room');
    const second = post({ toSession: DEAF, message: 'another task' });
    results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[second, 'relayed to ' + LEAD]]);
    assert.strictEqual(said[said.length - 1].toSession, LEAD);
    ok('a lead is ticked: the lead is the one asked to ring');

    // Room mail (the owner's word to the room) for a deaf member that is at work.
    const toRoom = post({ from: 'Owner', fromSession: 'human/web', to: 'all', status: 'info', message: 'the owner to the room' });
    results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.win]), [[toRoom, DEAF]], 'the deaf member gets the room\'s mail; those who hear need no courier');
    ok('the owner\'s word to the room is relayed to a deaf member that is at work');

    // Nobody can ring: nothing is sent or recorded, and the next round tries again.
    hearing = new Set();
    const third = post({ toSession: DEAF, message: 'a third' });
    const before = said.length;
    results = await tick();
    assert.deepStrictEqual(results.filter(r => r.win === DEAF).map(r => [r.id, r.result]), [[third, 'nobody listening can ring']]);
    assert.strictEqual(said.length, before);
    hearing = new Set([HEARS, LEAD, OTHER]);
    results = await tick();
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[third, 'relayed to ' + LEAD]], 'tried again once somebody listens');
    ok('nobody can ring: nothing is sent, and it is tried again when somebody listens');

    // A sleeping window: only what may wake a sleeper is relayed.
    readAll();
    db.getDb().prepare('UPDATE messages SET ts = ? WHERE from_session = ? AND message = ?').run(new Date(Date.now() - 5 * 3600e3).toISOString(), DEAF, 'at work');
    post({ toSession: DEAF, message: 'from an ordinary session to a sleeper' });
    post({ from: 'Owner', fromSession: 'human/web', to: 'all', message: 'the owner to the room, Deliver' });
    post({ toSession: DEAF, from: 'Owner', fromSession: 'human/web', message: 'the owner to it, Deliver' });
    assert.strictEqual(courier.due(deps).length, 0, 'asleep: neither an ordinary session nor the owner\'s Deliver gets it rung');
    const fromLead = post({ toSession: DEAF, fromSession: LEAD, message: 'from the lead' });
    const wake = post({ toSession: DEAF, from: 'Owner', fromSession: 'human/web', priority: 'wake', message: 'the owner, Wake' });
    const wakeAll = post({ from: 'Owner', fromSession: 'human/web', to: 'all', priority: 'wake', message: 'Wake everyone' });
    assert.deepStrictEqual(courier.due(deps).map(d => d.msg.id), [fromLead, wake, wakeAll]);
    ok('a sleeping window is rung only for its lead\'s direct mail and the owner\'s Wake');

    readAll();
    assert.strictEqual(courier.due(deps).length, 0, 'mail it has read is not rung');
    settings.set('courier', false);
    assert.strictEqual(await courier.tick(Object.assign({}, deps, { say: () => { throw new Error('said'); } })), null);
    ok('never for mail already read; switched off on the Settings tab: nothing');
  } finally {
    try { db.getDb().close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/8 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
