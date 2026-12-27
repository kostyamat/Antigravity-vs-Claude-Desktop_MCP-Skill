'use strict';
// node test_shared_rooms.js — a room with a window of another machine in it is that machine's
// room too: it appears there under the same id, what is said in it travels both ways, and a
// copy's owner changes its members through the machine that made it. Two boards, "alpha" and
// "beta", each a copy of the bridge in a temporary folder with its own database, talk over HTTP
// on this machine's loopback; the live board is not touched.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-shared-'));
process.env.USERPROFILE = tmp;
process.env.HOME = tmp;
process.env.AGENT_BRIDGE_NO_WAKE = '1';

function side(name, other, port, otherPort) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(__dirname)) if (/\.js$/.test(f) && !/^test_/.test(f)) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  if (fs.existsSync(path.join(__dirname, 'locales'))) fs.cpSync(path.join(__dirname, 'locales'), path.join(dir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ machineName: name, peers: [{ name: other, url: `http://127.0.0.1:${otherPort}` }] }));
  const db = require(path.join(dir, 'bridge-db.js'));
  const peer = require(path.join(dir, 'peer-link.js'));
  const cards = require(path.join(dir, 'cards.js'));
  const router = require(path.join(dir, 'room-routing.js')).createRouter(db, cards);
  const deps = { bridgeDb: db, cardsLib: cards, router, projectSlice: null, skillReader: null,
    roomMember: async (action, id, card, agent, by) => action === 'add'
      ? db.addRoomMember(id, card, agent, { owner: true }) : db.removeRoomMember(id, card, { by }) };
  const server = http.createServer((req, res) => peer.handle(req, res, deps)).listen(port, '127.0.0.1');
  return { db, peer, deps, server };
}

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok ' + name); };
const msgs = (s, room) => s.db.getDb().prepare('SELECT * FROM messages WHERE room = ? ORDER BY id').all(room);
const cardsOf = (s, room) => (s.db.getRoom(room).members || []).map(m => m.card).sort();

(async () => {
  const A = side('alpha', 'beta', 18931, 18932);
  const B = side('beta', 'alpha', 18932, 18931);
  try {
    // Said before the room was shared stays on this machine.
    const room = A.db.createRoom('Shared work', [{ card: 'local_a1', agent: 'Claude' }, { card: 'local_a2', agent: 'Claude' }], '');
    A.db.addMessage({ from: 'Claude', fromSession: 'local_a1', to: 'all', room: room.id, message: 'before the neighbour came' });
    A.db.addRoomMember(room.id, 'local_b1@beta', 'Claude', { owner: true });
    const letterbox = A.db.createRoom('Machine: beta', [{ card: 'local_a1', agent: 'Claude' }, { card: 'local_b9@beta', agent: 'Claude' }], '');

    await t('the room appears on the other machine, same id, members as it names them', async () => {
      await A.peer.pump(A.deps);
      const copy = B.db.getRoom(room.id);
      assert.ok(copy, 'the copy exists');
      assert.strictEqual(copy.name, 'Shared work');
      assert.deepStrictEqual(cardsOf(B, room.id), ['local_a1@alpha', 'local_a2@alpha', 'local_b1']);
      assert.strictEqual(B.db.roomOrigin(room.id), 'alpha');
      assert.strictEqual(B.db.getRoom(letterbox.id), null, 'a machine\'s letterbox room is not shared');
    });
    await t('what was said before the sharing does not travel', async () => {
      assert.strictEqual(msgs(B, room.id).length, 0);
    });
    await t('said in the room on one machine, it is in the room on the other', async () => {
      A.db.addMessage({ from: 'Claude', fromSession: 'local_a1', to: 'all', room: room.id, message: 'hello from alpha' });
      await A.peer.pump(A.deps);
      const got = msgs(B, room.id);
      assert.strictEqual(got.length, 1);
      assert.strictEqual(got[0].message, 'hello from alpha');
      assert.strictEqual(got[0].from_session, 'local_a1@alpha');
    });
    await t('the answer goes back into the same room, a reply to the same message', async () => {
      const there = msgs(B, room.id)[0];
      B.db.addMessage({ from: 'Claude', fromSession: 'local_b1', to: 'Claude', toSession: 'local_a1@alpha', room: room.id,
        replyTo: there.id, message: 'hello back from beta' });
      await B.peer.pump(B.deps);
      const got = msgs(A, room.id).filter(m => m.message === 'hello back from beta');
      assert.strictEqual(got.length, 1);
      assert.strictEqual(got[0].from_session, 'local_b1@beta');
      assert.strictEqual(got[0].to_session, 'local_a1');
      const orig = msgs(A, room.id).find(m => m.message === 'hello from alpha');
      assert.strictEqual(got[0].reply_to, orig.id);
    });
    await t('nothing comes back as an echo', async () => {
      const before = [msgs(A, room.id).length, msgs(B, room.id).length];
      await A.peer.pump(A.deps); await B.peer.pump(B.deps); await A.peer.pump(A.deps);
      assert.deepStrictEqual([msgs(A, room.id).length, msgs(B, room.id).length], before);
    });
    await t('the owner on the other machine sends a window out: asked of the room\'s maker, the copy follows', async () => {
      await B.peer.changeMember(B.db, room.id, 'local_a2@alpha', 'Claude', 'remove', 'owner');
      assert.deepStrictEqual(cardsOf(A, room.id), ['local_a1', 'local_b1@beta']);
      await A.peer.pump(A.deps);
      assert.deepStrictEqual(cardsOf(B, room.id), ['local_a1@alpha', 'local_b1']);
    });
    await t('mail to a window there, said in the shared room, is delivered into that room', async () => {
      assert.strictEqual(A.peer.sharedRoom(A.db, room.id, 'beta'), room.id);
      assert.strictEqual(A.peer.sharedRoom(A.db, 'Shared work', 'beta'), room.id, 'by its name too');
      assert.strictEqual(A.peer.sharedRoom(A.db, letterbox.id, 'beta'), '', 'the letterbox room is not a shared room');
      A.db.addMessage({ from: 'Owner', fromSession: 'human/web', to: 'Claude', toSession: 'local_b1@beta', room: room.id,
        status: 'question', message: 'Room invitation for local_b1' });
      await A.peer.pump(A.deps);
      const got = msgs(B, room.id).filter(m => m.message === 'Room invitation for local_b1');
      assert.strictEqual(got.length, 1, 'in the room on beta');
      assert.strictEqual(got[0].to_session, 'local_b1');
    });
    await t('said to everyone in a machine\'s letterbox room, it reaches that machine\'s letterbox', async () => {
      A.db.addMessage({ from: 'Owner', fromSession: 'human/web', to: 'all', toSession: '', room: letterbox.id, message: 'to everyone on beta' });
      A.db.addMessage({ from: 'Owner', fromSession: 'human/web', to: 'Claude', toSession: 'local_a1', room: letterbox.id, message: 'to a window here' });
      await A.peer.pump(A.deps);
      const box = (B.db.readRooms() || []).find(r => r.name === 'Machine: alpha');
      assert.ok(box, 'beta has a letterbox for alpha');
      const got = msgs(B, box.id).map(m => m.message);
      assert.deepStrictEqual(got, ['to everyone on beta'], 'only what was said to everyone travels');
      await A.peer.pump(A.deps);
      assert.strictEqual(msgs(B, box.id).length, 1, 'sent once');
    });
    await t('the machine that holds the room is off: this machine\'s own session joins at once, the other hears of it later (owner, 27.12)', async () => {
      const conv = 'abcdef01'.repeat(1) + '-gemini-conversation';
      const port = A.server.address().port;
      A.server.closeAllConnections(); await new Promise(r => A.server.close(r));
      const out = await B.peer.changeMember(B.db, room.id, conv, 'Gemini', 'add', 'owner');
      assert.deepStrictEqual(out, { later: 'alpha' });
      B.db.addRoomMember(room.id, conv, 'Gemini', { owner: true });               // what board-ui.js does on "later"
      B.db.mirrorRoom(room.id, 'Shared work', [{ card: 'local_a1@alpha', agent: 'Claude' }, { card: 'local_b1', agent: 'Claude' }], 'alpha');
      assert.ok(cardsOf(B, room.id).includes(conv), 'an older list from that machine does not put it out');
      await assert.rejects(() => B.peer.changeMember(B.db, room.id, 'local_a1@alpha', 'Claude', 'remove', 'owner'), /did not answer/, 'a window over there is still that machine\'s to change');
      await new Promise(r => A.server.listen(port, '127.0.0.1', r));
      await B.peer.tellMembers(B.db, Date.now() + 10 * 60000);
      assert.ok(cardsOf(A, room.id).includes(conv + '@beta'), 'told when it is back');
      assert.deepStrictEqual(B.db.memberAsks(), []);
      assert.strictEqual(A.db.getRoom(room.id).members.find(m => m.card === conv + '@beta').agent, 'Gemini');
    });
    await t('a new room is never the copy of another machine\'s room, and "New room" always makes one', async () => {
      const copy = B.db.mirrorRoom('lead-alone', 'Lead alone', [{ card: 'local_b7', agent: 'Claude' }], 'alpha');
      const mine = B.db.createRoom('Lead alone', [{ card: 'local_b7', agent: 'Claude' }], '');
      assert.notStrictEqual(mine.id, copy.id);
      assert.strictEqual(B.db.roomOrigin(mine.id), '');
      assert.strictEqual(B.db.createRoom('again', [{ card: 'local_b7', agent: 'Claude' }], '').id, mine.id, 'agents asking twice get the same room');
      assert.notStrictEqual(B.db.createRoom('again', [{ card: 'local_b7', agent: 'Claude' }], '', { fresh: true }).id, mine.id, 'the owner pressed New room');
    });
    await t('a copy is never written over a room of the machine itself', async () => {
      B.db.createRoom('Mine', [{ card: 'local_b5', agent: 'Claude' }], '');
      const c = B.db.mirrorRoom('mine', 'Mine', [{ card: 'local_b6', agent: 'Claude' }], 'alpha');
      assert.strictEqual(c.id, 'mine-alpha', 'it stands beside it');
      assert.deepStrictEqual(cardsOf(B, 'mine'), ['local_b5']);
      assert.strictEqual(B.db.mirrorRoom('mine', 'Mine', [], 'alpha').id, 'mine-alpha', 'the next time it is the same copy');
      assert.strictEqual(B.db.remoteRoom('mine-alpha'), 'mine');
    });
    // 23.12.2026: vpc was installed anew, its letters were numbered from 1 again, and this side threw them away as
    // "already received" because a letter of 04.12 had the same number.
    const old = new Date(Date.now() - 19 * 24 * 3600e3).toISOString();
    const letter = (id, ts, message, more) => A.peer.deliver(A.deps, 'beta', Object.assign({ id, ts, from: 'Friend', fromSession: 'human/web',
      room: room.id, toSession: '', message }, more));
    await t('a board that started its numbers over is heard: a new letter with an old number is not a duplicate', async () => {
      const first = letter(9017, old, 'the letter of the old database').json.id;
      A.db.getDb().prepare('UPDATE peer_refs SET at = ? WHERE local_id = ?').run(old, first);
      const now = new Date().toISOString();
      const fresh = letter(9017, now, 'the new letter');
      assert.ok(!fresh.json.duplicate && fresh.json.id !== first, 'taken as a new letter');
      assert.strictEqual(letter(9017, now, 'the new letter').json.duplicate, true, 'sent again, it is a duplicate');
      assert.strictEqual(letter(9017, now, 'the new letter').json.id, fresh.json.id, '...of the new letter, not of the old one');
    });
    await t('what a window there says to its own owner is not addressed to the owner here', async () => {
      const id = letter(9018, new Date().toISOString(), 'done, owner', { from: 'Claude', fromSession: 'local_b1', toSession: 'human/web', toName: 'Friend' }).json.id;
      const m = A.db.getMessageById(id);
      assert.deepStrictEqual([m.to, m.toSession], ['Friend', 'human/web@beta']);
      const mine = A.db.getMessageById(letter(9019, new Date().toISOString(), 'for you', { fromSession: 'local_b1', toSession: '', target: 'human/web' }).json.id);
      assert.strictEqual(mine.toSession, 'human/web', 'the owner here, named, still gets it');
      const count = msgs(B, room.id).length;
      await A.peer.pump(A.deps);
      assert.strictEqual(msgs(B, room.id).length, count, 'and it is not sent back');
    });
  } finally {
    A.server.close(); B.server.close();
    for (const s of [A, B]) { try { s.db.getDb().close(); } catch (_) {} }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + "/13 passed");
})().catch(e => { console.error(e); process.exit(1); });
