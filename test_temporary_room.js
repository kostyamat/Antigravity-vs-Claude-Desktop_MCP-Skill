'use strict';
// node test_temporary_room.js - a temporary room (owner, 06.12.2026): made for one talk between sessions, closed by
// its members - all of them, two or twenty - and then deleted for good, with nothing archived. An ordinary room is
// never closed this way, and never becomes temporary behind its members' backs. Speaks JSON-RPC to a real server
// started on a copy of the code.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-temp-'));
for (const f of fs.readdirSync(__dirname)) if (/\.(js|py|md)$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
for (const d of ['locales', 'skill']) { try { fs.cpSync(path.join(__dirname, d), path.join(dir, d), { recursive: true }); } catch (_) {} }
const id = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const A = id('a', '1'), B = id('b', '2'), C = id('c', '3');

const srv = spawn(process.execPath, [path.join(dir, 'agent-bridge-mcp.js')], { env: Object.assign({}, process.env, { AGENT_BRIDGE_NO_WAKE: '1' }), stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '', seq = 0;
const waiting = new Map();
srv.stdout.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    try { const m = JSON.parse(line); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } } catch (_) {}
  }
});
const rpc = (method, params) => new Promise((resolve, reject) => {
  const n = ++seq;
  const t = setTimeout(() => reject(new Error('no answer to ' + method)), 20000);
  waiting.set(n, m => { clearTimeout(t); resolve(m); });
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
});
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  return ((r.result && r.result.content) || []).map(c => c.text).join('\n') + (r.error ? ' ERROR ' + JSON.stringify(r.error) : '');
};

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const db = require(path.join(dir, 'bridge-db.js'));
    const rooms = () => db.readRooms();

    // An ordinary room is not closed by its members.
    let t = await call('create_room', { name: 'ordinary', cards: [A, B] });
    const plain = rooms().find(r => r.name === 'ordinary');
    assert.ok(plain && !plain.temporary, t);
    assert.match(await call('close_room', { sender: 'Claude', sessionId: A, room: plain.id }), /not a temporary room/);
    await call('post_message', { sender: 'Claude', sessionId: A, room: plain.id, toSession: B, message: 'something worth keeping' });
    // ...and asking for a temporary room of the same members does not turn it into one.
    t = await call('create_room', { name: 'talk', cards: [A, B], temporary: true });
    assert.match(t, /NOT made temporary/);
    assert.ok(!db.getRoom(plain.id).temporary, 'the room with its history stays ordinary');
    ok('an ordinary room is not closed by its members and never becomes temporary by a second create_room');

    // A temporary room for three: registered with each, closed only when all three have said so.
    t = await call('create_room', { name: 'contract: tuner API', cards: [A, B, C], temporary: true });
    assert.match(t, /TEMPORARY: it exists for this one talk/);
    const temp = rooms().find(r => r.name === 'contract: tuner API');
    assert.ok(temp && temp.temporary);
    await call('post_message', { sender: 'Claude', sessionId: A, room: temp.id, toSession: B, status: 'question', message: 'which field carries the frequency?' });
    await call('post_message', { sender: 'Claude', sessionId: B, room: temp.id, toSession: A, status: 'answer', message: 'freq_khz' });
    assert.match(await call('close_room', { sender: 'Claude', sessionId: id('d', '4'), room: temp.id }), /no single room|not a member/);
    t = await call('close_room', { sender: 'Claude', sessionId: A, room: temp.id });
    assert.match(t, /recorded \(1 of 3\)/);
    assert.ok(db.getRoom(temp.id), 'one word does not close it');
    const asked = db.readAllMessages().filter(m => m.room === temp.id && m.topic === 'close');
    assert.strictEqual(asked.length, 1, 'the others are asked once, in the room');
    assert.strictEqual(asked[0].status, 'question');
    await call('close_room', { sender: 'Claude', sessionId: A, room: temp.id });
    t = await call('close_room', { sender: 'Claude', sessionId: B, room: temp.id });
    assert.match(t, /recorded \(2 of 3\)/, 'a repeated word counts once');
    assert.ok(db.getRoom(temp.id));
    ok('a temporary room is closed only by all its members; the others are asked in the room');

    t = await call('close_room', { sender: 'Claude', sessionId: C, room: temp.id });
    assert.match(t, /deleted for good/);
    assert.strictEqual(db.getRoom(temp.id), null, 'the room is gone');
    assert.strictEqual(db.readAllMessages().filter(m => m.room === temp.id).length, 0, 'and everything said in it');
    assert.ok(db.getRoom(plain.id) && db.readAllMessages().some(m => m.room === plain.id), 'another room is untouched');
    let archived = [];
    try { archived = fs.readdirSync(path.join(dir, 'agent_bridge_archive', 'rooms')); } catch (_) {}
    assert.strictEqual(archived.length, 0, 'nothing was archived');
    ok('the last word deletes the room and its messages for good: no archive, other rooms untouched');

    // The owner can mark a room temporary from the board, and take the mark off: then nobody's word stands.
    db.setRoomTemporary(plain.id, true);
    assert.match(await call('close_room', { sender: 'Claude', sessionId: A, room: plain.id }), /recorded \(1 of 2\)/);
    db.setRoomTemporary(plain.id, false);
    assert.strictEqual(db.voteCloseRoom(plain.id, '').voted.length, 0, 'the mark taken off: the words to close are forgotten');
    assert.match(await call('close_room', { sender: 'Claude', sessionId: B, room: plain.id }), /not a temporary room/);
    ok('the owner marks and unmarks a room; an unmarked room cannot be closed by its members');
    try { db.getDb().close(); } catch (_) {}
  } finally {
    try { srv.kill(); } catch (_) {}
    await new Promise(r => setTimeout(r, 300));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/4 passed');
})().catch(e => { console.error(e); process.exitCode = 1; try { srv.kill(); } catch (_) {} });
