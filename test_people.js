'use strict';
// node test_people.js - a person of another machine in a room (people.js): the room is shared by his being in it alone, he talks and is
// answered, and what his word weighs is the choice of the owner of the machine whose agents hear it. Two boards in temporary
// folders, over HTTP on loopback; the live board is not touched.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-people-'));
for (const k of ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA']) process.env[k] = tmp;
process.env.AGENT_BRIDGE_NO_WAKE = '1';
const base = 19500 + Math.floor(Math.random() * 400) * 2;
function side(name, other, port, otherPort, adminName) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.cpSync(path.join(__dirname, 'locales'), path.join(dir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ machineName: name, adminName, peers: [{ name: other, url: `http://127.0.0.1:${otherPort}` }] }));
  const need = f => require(path.join(dir, f));
  const db = need('bridge-db.js'), peer = need('peer-link.js'), cards = need('cards.js');
  const router = need('room-routing.js').createRouter(db, cards);
  const deps = { bridgeDb: db, cardsLib: cards, router, projectSlice: null, skillReader: null };
  const server = http.createServer((req, res) => peer.handle(req, res, deps)).listen(port, '127.0.0.1');
  return { db, peer, deps, server, people: need('people.js'), delivery: need('delivery.js'), mailbox: need('mailbox.js').createMailbox(db, router), courier: need('courier.js'), haiku: need('supervisor-haiku.js') };
}
let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
const win = (d, l) => 'local_' + d.repeat(8) + '-0000-4000-8000-' + l.repeat(12);
const S1 = win('1', 'a'), S2 = win('2', 'b'), FRIEND = 'human/web@beta', HERE = 'human/web';

(async () => {
  const A = side('alpha', 'beta', base, base + 1, 'Kostia'), B = side('beta', 'alpha', base + 1, base, 'Friend');
  const both = async () => { for (const x of [A, B, A]) await x.peer.pump(x.deps); };
  const say = (x, m) => x.db.addMessage(Object.assign({ ts: new Date().toISOString(), to: 'all', toSession: '', replyTo: null, topic: '', priority: 'normal', status: 'info', progress: '', file: null, readBy: [] }, m));
  const all = (x, room) => x.db.getDb().prepare('SELECT id FROM messages WHERE room = ? ORDER BY id').all(room).map(r => x.db.getMessageById(r.id));
  try {
    const room = A.db.createRoom('Talk', [{ card: S1, agent: 'Claude' }, { card: S2, agent: 'Claude' }], '').id;
    A.db.addRoomMember(room, FRIEND, 'human', { owner: true });
    await both();
    const copy = B.db.getRoom(room);
    assert.ok(copy, 'the room is on his board');
    assert.deepStrictEqual(copy.members.map(m => m.card).sort(), [HERE, S1 + '@alpha', S2 + '@alpha'].sort(), 'with no session of his');
    ok('a person alone in the room shares it with his machine: no session of his is needed');

    say(B, { room, from: 'Friend', fromSession: HERE, message: 'hello all' });
    await both();
    let got = all(A, room);
    assert.deepStrictEqual(got.map(m => [m.message, m.from, m.fromSession]), [['hello all', 'Friend', FRIEND]]);
    assert.deepStrictEqual(got[0].recipients.map(r => r.card).sort(), [S1, S2].sort(), 'the sessions of the room hear him');
    say(A, { room, from: 'Claude', fromSession: S1, to: 'Friend', toSession: FRIEND, replyTo: got[0].id, status: 'answer', message: 'hello, Friend' });
    const ask = say(A, { room, from: 'Claude', fromSession: S2, status: 'question', message: 'a question to the room' });
    assert.ok(ask.recipients ? ask.recipients.some(r => r.card === FRIEND) : A.db.getMessageById(ask.id).recipients.some(r => r.card === FRIEND), 'a question to the room is for him too');
    await both(); await both();
    const his = all(B, room);
    assert.deepStrictEqual(his.map(m => m.message), ['hello all', 'hello, Friend', 'a question to the room']);
    assert.deepStrictEqual([his[1].toSession, his[1].replyTo], [HERE, his[0].id], 'the answer is to him, under his words');
    ok('he talks and is answered, by name');

    // What his word weighs.
    const box = A.mailbox.open('Claude', S1, S1);
    assert.strictEqual(A.people.roleOf(A.db, room, FRIEND), 'guest', 'a guest unless the owner says more');
    say(B, { room, from: 'Friend', fromSession: HERE, to: 'Claude', toSession: S1 + '@alpha', priority: 'wake', message: 'wake up' });
    say(B, { room, from: 'Friend', fromSession: HERE, priority: 'P0', message: 'stop everything' });
    await both();
    got = all(A, room);
    const wake = got.find(m => m.message === 'wake up'), p0 = got.find(m => m.message === 'stop everything');
    assert.deepStrictEqual([wake.priority, p0.priority], ['normal', 'normal'], 'a guest rings no alarm');
    assert.ok(box.isMail(wake) && !box.wakesDormant(wake), 'his word is mail, and wakes no sleeper');
    assert.match(A.people.tag(wake, A.db), /GUEST/);
    A.people.setRole(A.db, room, FRIEND, 'owner', 'Kostia');
    say(B, { room, from: 'Friend', fromSession: HERE, to: 'Claude', toSession: S1 + '@alpha', priority: 'wake', message: 'wake up now' });
    await both();
    const wake2 = all(A, room).find(m => m.message === 'wake up now');
    assert.ok(wake2.priority === 'wake' && box.wakesDormant(wake2) && A.people.hasOwnersWord(wake2, A.db));
    assert.match(A.people.tag(wake2, A.db), /own say/);
    const other = A.db.createRoom('Another', [{ card: S1, agent: 'Claude' }], '').id;
    assert.strictEqual(A.people.roleOf(A.db, other, FRIEND), 'guest', 'in that room only');
    ok('a guest wakes nobody and sends no P0; with the owner\'s say, given for one room, he does');

    const cfg = { enabled: true, who: 'haiku', room };
    assert.strictEqual(A.haiku.takes(cfg, { room, fromSession: FRIEND }), false, 'orders to the supervisor are the owner\'s here, whatever the role');
    assert.strictEqual(A.haiku.takes(cfg, { room, fromSession: HERE }), true);
    assert.deepStrictEqual([A.people.isOwnerHere(FRIEND), A.people.isOwnerHere(HERE), A.people.hasOwnersWord({ fromSession: HERE }, A.db)], [false, true, true]);
    ok('what is the owner\'s of this machine alone stays his');

    await A.peer.refreshCards();
    const card = A.peer.neighbourCards().find(c => c.id === FRIEND);
    assert.deepStrictEqual([card.agent, card.name], ['human', 'Friend @ beta'], 'offered in the list by the name his own board gives');
    assert.deepStrictEqual(A.people.inRoom(A.db, A.db.getRoom(room), ['beta']).map(p => [p.name, p.role, p.member]), [['Friend', 'owner', true]]);
    const byWindow = A.db.createRoom('By a window', [{ card: S1, agent: 'Claude' }, { card: 'local_x@beta', agent: 'Claude' }], '');
    assert.deepStrictEqual(A.people.inRoom(A.db, byWindow, ['beta']).map(p => [p.name, p.role, p.member]), [['Friend', 'guest', false]], 'there through a session: shown too, and a guest');
    ok('the page can name him, and shows him also where he is only through a session of his');

    // Unlinked on his side for a while: what is said meanwhile waits, and arrives when he links again.
    const links = B.peer.readConfig().peers;
    B.peer.writeConfig(Object.assign(B.peer.readConfig(), { peers: [] }));
    say(A, { room, from: 'Claude', fromSession: S1, to: 'Friend', toSession: FRIEND, status: 'answer', message: 'said while unlinked' });
    await A.peer.pump(A.deps);
    assert.ok(!all(B, room).some(m => m.message === 'said while unlinked'));
    await A.peer.refreshCards();
    assert.deepStrictEqual((B.peer.readConfig().peerRequests || []).map(r => r.name), ['alpha'], 'this board asks to be linked again by itself: Allow is on his page');
    await B.peer.allow(B.peer.readConfig().peerRequests[0].url);
    B.peer.writeConfig(Object.assign(B.peer.readConfig(), { peers: links }));
    await both();
    assert.ok(all(B, room).some(m => m.message === 'said while unlinked'));
    ok('unlinked and linked again: the letters of the time between arrive');

    // The page is told what was last seen, at once; once a machine has answered it is no longer marked as being asked.
    await A.peer.overview(); await A.peer.overviewNow(); await new Promise(r => setTimeout(r, 300));
    const seen = (await A.peer.overviewNow()).linked[0];
    assert.deepStrictEqual([seen.name, seen.answers, seen.knowsUs, Boolean(seen.asking)], ['beta', true, true, false]);
    ok('the panel shows the linked machine as last seen, without waiting for it');

    A.db.setRoomTemporary(other, true); A.db.addRoomMember(other, FRIEND, 'human', { owner: true });
    assert.strictEqual(A.db.voteCloseRoom(other, S1).all, true, 'a person does not keep a temporary room open');
    A.db.removeRoomMember(room, FRIEND, { by: 'Kostia' });
    A.db.addRoomMember(room, 'local_x@beta', 'Claude', { owner: true });
    await both();
    say(B, { room, from: 'Friend', fromSession: HERE, message: 'still here?' });
    await both(); await both();
    assert.ok(!all(A, room).some(m => m.message === 'still here?'), 'taken out by the owner: not heard, though a session of his is there');
    A.db.addRoomMember(room, FRIEND, 'human', { owner: true });
    say(B, { room, from: 'Friend', fromSession: HERE, message: 'back again' });
    await both(); await both();
    assert.ok(all(A, room).some(m => m.message === 'back again'));
    ok('taken out, he is not heard; let in again, he is');

    // Where such a person talked before roles were kept, nothing changes under him.
    A.db.getDb().exec('DROP TABLE room_people');
    delete require.cache[require.resolve(path.join(tmp, 'alpha', 'people.js'))];
    const later = require(path.join(tmp, 'alpha', 'people.js'));
    assert.deepStrictEqual([later.roleOf(A.db, room, FRIEND), later.roleOf(A.db, byWindow.id, FRIEND)], ['owner', 'guest']);
    ok('an update keeps his say where he already talked, and is a guest elsewhere');
    console.log(n + '/9 passed');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    for (const x of [A, B]) { x.server.close(); try { x.db.getDb().close(); } catch (_) {} }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    setTimeout(() => process.exit(), 50).unref();
  }
})();
