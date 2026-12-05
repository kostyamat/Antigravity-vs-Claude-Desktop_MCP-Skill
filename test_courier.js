'use strict';
// node test_courier.js - the courier (courier.js) gets direct mail to a Claude window that cannot hear the
// board by asking the lead of the room (the member the owner ticked) to ring it. No model is started.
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
const names = { [DEAF]: 'Repair  of  apps', [HEARS]: 'BitPerfect', [LEAD]: 'ROM Builder', [OTHER]: 'Radio' };
const router = { cardOf: w => names[w] ? { name: names[w] } : null, roomAdmits: () => true, nameOf: w => names[w] || w };
let hearing = new Set([HEARS, LEAD]);
const listening = w => hearing.has(w);
const old = new Date(Date.now() - 5 * 60e3).toISOString();
const room = db.createRoom('work', [DEAF, HEARS, LEAD, OTHER].map(card => ({ card, agent: 'Claude' })), '');
const post = m => db.addMessage(Object.assign({ ts: old, from: 'Claude', fromSession: OTHER, to: 'Claude', toSession: '', room: room.id,
  replyTo: null, priority: 'normal', status: 'question', progress: '', topic: '', file: null, readBy: [] }, m)).id;
// The windows have been at work lately: they are not asleep.
for (const w of [DEAF, HEARS, LEAD, OTHER]) post({ fromSession: w, ts: new Date(Date.now() - 10 * 60e3).toISOString(), status: 'info', message: 'at work' });

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    const mine = post({ toSession: DEAF, message: 'task for the deaf window' });
    post({ toSession: HEARS, message: 'for a window that hears' });
    post({ toSession: DEAF, status: 'working', message: 'a working note' });
    post({ toSession: DEAF, priority: 'fyi', message: 'for information' });
    post({ toSession: '', message: 'to the room' });
    post({ toSession: 'all', priority: 'P0', message: 'a P0 to everyone' });
    post({ toSession: DEAF, ts: new Date().toISOString(), message: 'too fresh' });
    const deps = { bridgeDb: db, router, mailbox: createMailbox(db, router), listening, settings };
    const due = courier.due(deps);
    assert.deepStrictEqual(due.map(d => [d.msg.id, d.win]), [[mine, DEAF]], 'only the deaf window, only its own direct mail, after two minutes');
    ok('due: a deaf window, for mail addressed to it - never a listening one, a room, a P0 to all, a note, fyi, or fresh mail');

    // No lead ticked in the room: nobody is asked, the reason is recorded, nothing is started.
    const said = [];
    let results = await courier.tick(Object.assign({}, deps, { say: m => said.push(m) }));
    assert.deepStrictEqual(results.map(r => r.result), ['no lead listening']);
    assert.strictEqual(said.length, 0, 'no lead: nobody is touched');
    ok('no lead ticked in the room: nothing is sent');

    // The owner ticks the lead: the next message to the deaf window is relayed to the lead, once.
    db.setRoomLead(room.id, LEAD);
    assert.strictEqual(db.getRoom(room.id).members.filter(m => m.lead).map(m => m.card).join(), LEAD, 'one lead per room');
    const second = post({ toSession: DEAF, message: 'another task' });
    results = await courier.tick(Object.assign({}, deps, { say: m => said.push(m) }));
    assert.deepStrictEqual(results.map(r => [r.id, r.result]), [[second, 'relayed to ' + LEAD]]);
    assert.strictEqual(said.length, 1);
    assert.strictEqual(said[0].toSession, LEAD, 'addressed to the lead, and to nobody else');
    assert.match(said[0].message, new RegExp('session_id: "' + DEAF + '"'));
    assert.match(said[0].message, new RegExp('#' + second + '\\b'));
    assert.doesNotMatch(said[0].message, /another task/, 'no text of the message is repeated');
    ok('a lead is ticked: one short message asks the lead to ring the deaf window by its id');

    assert.strictEqual(await courier.tick(Object.assign({}, deps, { say: m => said.push(m) })), null, 'not twice for the same message');
    ok('never twice for one message');

    // The lead cannot hear either: nothing is sent.
    hearing = new Set([HEARS]);
    post({ toSession: DEAF, message: 'a third' });
    results = await courier.tick(Object.assign({}, deps, { say: m => said.push(m) }));
    assert.deepStrictEqual(results.map(r => r.result), ['no lead listening']);
    assert.strictEqual(said.length, 1);
    hearing = new Set([HEARS, LEAD]);
    ok('the lead is deaf too: nothing is sent');

    // A sleeping window: an ordinary session's mail is not relayed; the lead's and the owner's are.
    db.getDb().prepare('UPDATE messages SET ts = ? WHERE from_session = ? AND message = ?').run(new Date(Date.now() - 5 * 3600e3).toISOString(), DEAF, 'at work');
    post({ toSession: DEAF, message: 'from an ordinary session to a sleeper' });
    assert.strictEqual(courier.due(deps).length, 0, 'asleep: an ordinary session does not get it rung');
    const fromLead = post({ toSession: DEAF, fromSession: LEAD, message: 'from the lead' });
    const fromOwner = post({ toSession: DEAF, from: 'Owner', fromSession: 'human/web', message: 'from the owner' });
    assert.deepStrictEqual(courier.due(deps).map(d => d.msg.id), [fromLead, fromOwner]);
    ok('a sleeping window is rung only for the lead\'s and the owner\'s mail');

    db.getDb().prepare('INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, ?)').run('Claude/' + DEAF, 1e9);
    assert.strictEqual(courier.due(deps).length, 0, 'mail it has read is not rung');
    settings.set('courier', false);
    assert.strictEqual(await courier.tick(Object.assign({}, deps, { say: () => { throw new Error('said'); } })), null);
    ok('never for mail already read; switched off on the Settings tab: nothing');
  } finally {
    try { db.getDb().close(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/7 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
