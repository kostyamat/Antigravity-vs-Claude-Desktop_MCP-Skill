'use strict';
// node test_two_boards.js - two boards that never had the same count: one years old, one set up today, set up anew, or of an
// older version. Every one of these lost letters, files or rooms before 23.12.2026, because a number of one database was
// compared with a number of another. Each board is a copy of the bridge in its own folder and its own PROCESS (so a database can
// be replaced under it, as an update set up anew does); they talk over HTTP on loopback. The live board is not touched.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFileSync } = require('child_process');

// ── one board: a child process that obeys { do, ... } lines ─────────────────────────────────
if (process.argv[2] === 'board') {
  const dir = process.argv[3], port = Number(process.argv[4]);
  const db = require(path.join(dir, 'bridge-db.js')), peer = require(path.join(dir, 'peer-link.js')), cards = require(path.join(dir, 'cards.js'));
  const files = require(path.join(dir, 'file-transfer.js'));
  const router = require(path.join(dir, 'room-routing.js')).createRouter(db, cards);
  const say = m => db.addMessage(Object.assign({ ts: new Date().toISOString(), replyTo: null, progress: '', file: null, readBy: [] }, m));
  const deps = { bridgeDb: db, cardsLib: cards, router, projectSlice: null, skillReader: null,
    roomMember: async (a, id, card, agent, by) => a === 'add' ? db.addRoomMember(id, card, agent, { owner: true }) : db.removeRoomMember(id, card, { by }),
    files: (req, res, machine) => files.handle(req, res, { bridgeDb: db, router, say, cfg: peer.readConfig() }, machine) };
  const server = require('http').createServer((req, res) => peer.handle(req, res, deps)).listen(port, '127.0.0.1', () => reply({ ready: true }));
  const reply = o => process.stdout.write('\u0001' + JSON.stringify(o) + '\n');
  const all = room => db.getDb().prepare('SELECT id, message, from_session f, to_session t, to_agent tn, reply_to r, room FROM messages WHERE room = ? ORDER BY id').all(room);
  const act = {
    say: a => say(Object.assign({ to: 'all', toSession: '', status: 'info', priority: 'normal', topic: '' }, a.m)).id,
    count: a => { db.getDb().prepare("INSERT OR REPLACE INTO sqlite_sequence (name, seq) VALUES ('messages', ?)").run(a.at); db.getDb().prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'messages'").run(a.at); },
    room: a => db.createRoom(a.name, a.cards.map(card => ({ card, agent: 'Claude' })), '').id,
    add: a => { db.addRoomMember(a.room, a.card, 'Claude', { owner: true }); },
    pump: async () => { await peer.pump(deps); },
    rooms: () => db.readRooms().map(r => ({ id: r.id, name: r.name, from: db.roomOrigin(r.id), members: (r.members || []).map(m => m.card).sort() })),
    all: a => all(a.room),
    sendFile: async a => { files.queue(db, { to: a.to, file: a.file, note: '', fromSession: a.from, fromAgent: 'Claude', parseAddress: s => peer.parseAddress(s), cfg: peer.readConfig() });
      await files.pump({ bridgeDb: db, peerByName: peer.peerByName, machineName: peer.machineName, say }); },
    gotFiles: () => files.all(db).filter(r => r.dir === 'in').map(r => fs.readFileSync(r.path, 'utf8')),
    board: () => (db.boardId ? db.boardId() : ''),
    stop: () => { server.close(); db.getDb().close(); setTimeout(() => process.exit(0), 20); }
  };
  let buf = '', chain = Promise.resolve();
  process.stdin.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const a = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    chain = chain.then(async () => { try { reply({ ok: (await act[a.do](a)) ?? null }); } catch (e) { reply({ error: e.stack }); } }); } });
  return;
}

// ── the play ────────────────────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-two-'));
const PORT = 19000 + Math.floor(Math.random() * 900) * 3;
const NAMES = ['alpha', 'beta', 'gamma'];
const env = Object.assign({}, process.env, { USERPROFILE: tmp, HOME: tmp, LOCALAPPDATA: tmp, APPDATA: tmp, AGENT_BRIDGE_NO_WAKE: '1', NODE_NO_WARNINGS: '1' });

// folder: where its code and database are. version: '' = this one, else a git tag.
function lay(folder, name, version, peers) {
  const dir = path.join(tmp, folder);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  if (version) for (const f of ['peer-link.js', 'bridge-db.js', 'file-transfer.js', 'courier.js', 'bridge-hook.js', 'supervisor.js', 'board-ui.js'])
    fs.writeFileSync(path.join(dir, f), execFileSync('git', ['show', `${version}:${f}`], { cwd: __dirname, maxBuffer: 1 << 26 }));
  fs.cpSync(path.join(__dirname, 'locales'), path.join(dir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ machineName: name, adminName: 'Owner of ' + name,
    peers: (peers || NAMES.slice(0, 2)).filter(n => n !== name).map(n => ({ name: n, url: `http://127.0.0.1:${PORT + NAMES.indexOf(n)}` })) }));
  return dir;
}
async function start(dir, name) {
  const p = spawn(process.execPath, [__filename, 'board', dir, String(PORT + NAMES.indexOf(name))], { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const wait = []; let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l[0] === '\u0001' && wait.length) wait.shift()(JSON.parse(l.slice(1))); } });
  const next = () => new Promise(r => wait.push(r));
  const ready = next();
  const call = async (what, a) => { const n = next(); p.stdin.write(JSON.stringify(Object.assign({ do: what }, a)) + '\n'); const r = await n; if (r.error) throw new Error(name + ' ' + what + ': ' + r.error); return r.ok; };
  await ready;
  return { call, dir, name, p, stop: async () => { const gone = new Promise(r => p.on('exit', r)); await call('stop').catch(() => {}); await gone; } };
}
const running = new Set();
const up = async (dir, name) => { const b = await start(dir, name); running.add(b); return b; };
const down = async b => { running.delete(b); await b.stop(); };
const texts = async (b, room) => (await b.call('all', { room })).map(m => m.message);
const person = { from: 'Friend', fromSession: 'human/web' };
let n = 0;
const ok = name => { n++; console.log('ok ' + name); };

(async () => {
  try {
    // An old board (18 000 messages) meets a board set up today.
    let A = await up(lay('a', 'alpha'), 'alpha'), B = await up(lay('b1', 'beta'), 'beta');
    await A.call('count', { at: 18000 });
    const both = async () => { await A.call('pump'); await B.call('pump'); await A.call('pump'); };
    const room = await A.call('room', { name: 'Work', cards: ['local_a1', 'local_a2'] });
    await A.call('add', { room, card: 'local_b1@beta' });
    await both();
    const a1 = await A.call('say', { m: { from: 'Claude', fromSession: 'local_a1', room, message: 'A first' } });
    await both();
    let there = (await B.call('all', { room }))[0];
    assert.ok(a1 > 18000 && there.id < 10, 'each board counts for itself: ' + a1 + ' and ' + there.id);
    const b1 = await B.call('say', { m: Object.assign({ room, replyTo: there.id, to: 'Claude', toSession: 'local_a1@alpha', message: `B first, see #${there.id}` }, person) });
    await both(); await both();
    let here = await A.call('all', { room });
    assert.strictEqual(here.length, 2, 'once each, no echo');
    assert.strictEqual(here[1].r, a1, 'the answer hangs on the message it answers');
    assert.strictEqual(here[1].t, 'local_a1');
    assert.match(here[1].message, new RegExp(`see #${there.id}\\n\\[numbers of beta, on this board: #${there.id} is #${a1}\\]$`), 'a quoted number is translated, the words are left alone');
    ok('an old board and a new one: each its own count, letters, answers and quoted numbers find each other');

    // Two rooms of one name, made on each board before they met.
    const testA = await A.call('room', { name: 'Test', cards: ['local_a1'] }), testB = await B.call('room', { name: 'Test', cards: ['local_b1'] });
    assert.strictEqual(testA, testB, 'the same id on both');
    await A.call('add', { room: testA, card: 'local_b1@beta' });
    await both();
    const copy = (await B.call('rooms')).find(r => r.name === 'Test' && r.from === 'alpha');
    assert.ok(copy && copy.id !== testB, 'the copy stands beside the own room under an id of its own');
    await B.call('say', { m: Object.assign({ room: copy.id, message: 'in your Test' }, person) });
    await A.call('say', { m: Object.assign({ room: testA, message: 'I hear' }, person, { from: 'Owner' }) });
    await both();
    assert.deepStrictEqual(await texts(A, testA), ['in your Test', 'I hear'].sort((x, y) => (x === 'I hear' ? -1 : 1)));
    assert.deepStrictEqual((await texts(B, copy.id)).sort(), ['I hear', 'in your Test']);
    assert.deepStrictEqual(await texts(B, testB), [], 'nothing of it falls into the own room of that name');
    ok('two rooms of the same name do not refuse or mix: both sides talk in the shared one');

    // A file, and a room beta made.
    fs.writeFileSync(path.join(tmp, 'one.txt'), 'the old file');
    await B.call('sendFile', { to: 'human/web@alpha', from: 'local_b1', file: path.join(tmp, 'one.txt') });
    const ofB = await B.call('room', { name: 'Made on beta', cards: ['local_b1', 'local_b2'] });
    await B.call('add', { room: ofB, card: 'local_a1@alpha' });
    await B.call('say', { m: Object.assign({ room: ofB, message: 'old word of beta' }, person) });
    await both();
    for (let i = 0; i < 12; i++) await B.call('say', { m: Object.assign({ room, message: 'old ' + i }, person) });
    await both();

    // Beta is set up anew: the same machine and links, an empty database. Everything it numbers starts from 1.
    const oldName = await B.call('board');
    await down(B);
    B = await up(lay('b2', 'beta'), 'beta');
    assert.notStrictEqual(await B.call('board'), oldName);
    await A.call('say', { m: { from: 'Claude', fromSession: 'local_a1', room, message: 'A after the reset' } });
    await both(); await both(); await both();
    const rooms = await B.call('rooms');
    assert.ok(rooms.some(r => r.id === room && r.from === 'alpha'), 'the room is there again by itself');
    assert.ok(rooms.some(r => r.name === 'Made on beta'), 'and the one that board had made and lost: ' + JSON.stringify([rooms, await A.call('rooms')]));
    for (let i = 0; i < 14; i++) await B.call('say', { m: Object.assign({ room, message: 'new ' + i }, person) });
    await both(); await both();
    const got = await texts(A, room);
    for (let i = 0; i < 14; i++) assert.strictEqual(got.filter(x => x === 'new ' + i).length, 1, `"new ${i}" came, once`);
    assert.strictEqual(got.length, 2 + 12 + 1 + 14, 'nothing else did');
    ok('a board set up anew: its letters all arrive once, the shared rooms come back by themselves');

    const last = (await B.call('all', { room })).find(m => m.message === 'A after the reset') || (await B.call('all', { room }))[0];
    const ans = await B.call('say', { m: Object.assign({ room, replyTo: last.id, message: 'an answer after the reset' }, person) });
    await both();
    here = await A.call('all', { room });
    const mine = here.find(m => /^an answer after/.test(m.message));
    const wanted = here.find(m => m.message === last.message);
    assert.ok(ans && mine.r === wanted.id, 'the answer hangs on the new message, not on an old one of that number');
    fs.writeFileSync(path.join(tmp, 'two.txt'), 'the new file');
    await B.call('sendFile', { to: 'human/web@alpha', from: 'local_b1', file: path.join(tmp, 'two.txt') });
    assert.deepStrictEqual((await A.call('gotFiles')).sort(), ['the new file', 'the old file'], 'its first file is not taken for the old first file');
    ok('...answers and files too');

    // The old board is the one that starts over.
    await down(A);
    A = await up(lay('a2', 'alpha'), 'alpha');
    await both(); await both();
    await B.call('say', { m: Object.assign({ room, message: 'are you there, alpha?' }, person) });
    await both(); await both();
    const back = (await A.call('rooms')).find(r => r.name === 'Work');
    assert.ok(back, 'alpha has the room again, from beta');
    assert.ok((await texts(A, back.id)).includes('are you there, alpha?'));
    await A.call('say', { m: { from: 'Claude', fromSession: 'local_a1', room: back.id, message: 'here, from 1 again' } });
    await both();
    const inB = (await B.call('rooms')).find(r => r.name === 'Work');
    assert.ok((await texts(B, inB.id)).includes('here, from 1 again'));
    ok('the maker of the room set up anew: the other board keeps the room and gives it back');

    // Three machines in one room.
    await down(A); await down(B);
    A = await up(lay('a3', 'alpha', '', NAMES), 'alpha'); B = await up(lay('b3', 'beta', '', ['alpha', 'beta']), 'beta');
    let C = await up(lay('c3', 'gamma', '', ['alpha', 'gamma']), 'gamma');
    const three = async () => { for (const x of [A, B, C, A, B, C]) await x.call('pump'); };
    const r3 = await A.call('room', { name: 'Three', cards: ['local_a1', 'local_a9'] });
    await A.call('add', { room: r3, card: 'local_b1@beta' }); await A.call('add', { room: r3, card: 'local_c1@gamma' });
    await three();
    await B.call('say', { m: Object.assign({ room: r3, message: 'beta to all' }, person) });
    await three(); await three();
    let inC = await C.call('all', { room: r3 });
    assert.deepStrictEqual(inC.map(m => [m.message, m.f]), [['beta to all', 'human/web@beta']], 'gamma hears beta, once, by its name');
    await C.call('say', { m: { from: 'Claude', fromSession: 'local_c1', room: r3, replyTo: inC[0].id, to: 'Friend', toSession: 'human/web@beta', message: 'gamma to beta' } });
    await three(); await three();
    const inB3 = await B.call('all', { room: r3 });
    assert.deepStrictEqual(inB3.map(m => m.message), ['beta to all', 'gamma to beta']);
    assert.deepStrictEqual([inB3[1].f, inB3[1].t, inB3[1].r], ['local_c1@gamma', 'human/web', inB3[0].id], 'addressed to beta\'s owner, an answer to his own message');
    assert.strictEqual((await A.call('all', { room: r3 })).length, 2);
    ok('three machines in one room hear each other through the board that holds it');
    await down(C);

    // A board of the released version, which knows no keys, set up anew.
    let tag = true;
    try { execFileSync('git', ['rev-parse', 'v3.1.2'], { cwd: __dirname, stdio: 'ignore' }); } catch (_) { tag = false; }
    if (tag) {
      await down(A); await down(B);
      A = await up(lay('a4', 'alpha'), 'alpha'); B = await up(lay('b4', 'beta', 'v3.1.2'), 'beta');
      const r4 = await A.call('room', { name: 'With an older one', cards: ['local_a1', 'local_a2'] });
      await A.call('add', { room: r4, card: 'local_b1@beta' });
      await both();
      const q = await A.call('say', { m: { from: 'Claude', fromSession: 'local_a1', room: r4, message: 'can you hear?' } });
      await both();
      const old = (await B.call('all', { room: r4 }))[0];
      await B.call('say', { m: Object.assign({ room: r4, replyTo: old.id, message: 'yes' }, person) });
      await both(); await both();
      const h = await A.call('all', { room: r4 });
      assert.deepStrictEqual(h.map(m => m.message), ['can you hear?', 'yes']);
      assert.strictEqual(h[1].r, q);
      ok('a board of 3.1.2 on the other side still talks with this one, both ways');
    } else console.log('-- no tag v3.1.2 here: the older version is not played');
    console.log(n + (tag ? '/7 passed' : '/6 passed'));
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    for (const b of running) { try { await b.stop(); } catch (_) { try { b.p.kill(); } catch (_) {} } }
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
  }
})();
