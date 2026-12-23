'use strict';
// What is addressed to a window, what it wrote itself, and what it must not
// leave unread. One rule, used by get_messages, by the Stop hook that will not
// let a Claude session go idle over unread mail, by the background watcher
// that wakes an idle one, by the courier and by the session-start brief.
//
// WHO receives a message is decided once, when it is posted, by delivery.js (owner, 13.12.2026: one source of truth); this
// file only asks it. Mail of a window = it is a recipient, it did not write it, and it is not a quiet note (fyi, ack,
// working; a P0 is never quiet). Mail reaches sessions AT WORK; a SLEEPING one (idle longer than activeWindowMinutes)
// is woken only by the owner's Wake, a lead's direct word, or the courier's relay of one (wakesDormant): bridge-hook.js,
// courier.js and wake-antigravity.js apply that part.
//
// Two sets, because they answer different questions. Whether a message is for a
// window follows its line of work - the project: sent to the line, it is the
// project's, and one window of it answers. Whether a message is the window's own
// echo, and how far it has read, does not: another window of the project posting
// is somebody else talking, and what that window read this one has not seen.

const people = require('./people');
const delivery = require('./delivery');

const URGENT_STATUSES = ['question', 'blocked', 'done', 'answer'];
// Of those, the two that mean the sender cannot go on until somebody reacts.
const WAITING_STATUSES = ['question', 'blocked'];
// Mail nobody read in a day is no longer a reason to interrupt anybody: it is
// still on the board, and get_messages still shows it.
const URGENT_HOURS = 24;

function createMailbox(bridgeDb, router) {

  function open(reader, sessionId, canonicalId) {
    const sid = String(sessionId || '').trim();
    const myLine = sid ? bridgeDb.resolveSessionAliases(sid, { agent: reader }) : new Set();
    const myWindow = sid ? bridgeDb.resolveSessionAliases(sid, { agent: reader, lines: false }) : new Set();
    const cards = new Set([...myWindow, canonicalId].filter(Boolean));
    const cursor = reader ? bridgeDb.getCursor(reader, sid) : 0;
    const lowerLine = new Set([...myLine].map(x => String(x).trim().toLowerCase()));
    const lowerWindow = new Set([...myWindow].map(x => String(x).trim().toLowerCase()));

    const addressed = m => {
      if (m.toSession && m.toSession !== 'all') {
        if (!sid) return false;
        if (!lowerLine.has(String(m.toSession).trim().toLowerCase())) return false;
      }
      if (reader && m.to !== reader && m.to !== 'all') return false;
      if (sid && !router.roomAdmits(m, cards)) return false;
      return true;
    };

    // In this window's rooms or sent to it: what get_messages({room}) and `only: "for_me"` show. Not a reason for anything.
    const isForMe = m => addressed(m);

    const isMyOwn = m => {
      if (!reader) return false;
      if (!sid) return m.from === reader;
      return m.from === reader && lowerWindow.has(String(m.fromSession || '').trim().toLowerCase());
    };

    const named = m => String(m.toSession || '').trim().toLowerCase();
    // Named by this window's own id (or a label tied to it), not by its project.
    const isExact = m => { const to = named(m); return !!to && lowerWindow.has(to); };

    // The leads of the rooms this window is in (bridge-db.js setRoomLead), under every name each answers to: whose direct
    // word may wake this window when it sleeps (wakesDormant).
    let leadAny = null;
    const leadsAny = () => {
      if (leadAny) return leadAny;
      leadAny = new Set();
      try {
        for (const l of bridgeDb.leadsOver([...myLine, ...cards]))
          for (const a of bridgeDb.resolveSessionAliases(l.card, { agent: l.agent || '' })) leadAny.add(String(a).trim().toLowerCase());
      } catch (_) {}
      return leadAny;
    };
    const sender = m => String(m.fromSession || '').trim().toLowerCase();

    // Is this window a recipient (delivery.js: decided once, when the message was posted). Nothing below decides it again.
    const names = [...lowerWindow, ...[...cards].map(c => String(c).trim().toLowerCase())];
    const mine = m => !!sid && delivery.receives(m, names, { bridgeDb });

    // The shapes of a recipient's mail, for the callers that word their answer by it.
    const isDirect = m => mine(m) && !!named(m) && named(m) !== 'all';
    const isRoomMail = m => mine(m) && !!m.room && (!named(m) || named(m) === 'all');
    const isSquareCall = m => mine(m) && !m.room && (!named(m) || named(m) === 'all');
    // Kept for callers of the old rule: a recipient is the one window that answers.
    const owners = () => null;
    const ownedHere = m => mine(m);
    // This window's mail: it is a recipient, it did not write it, and it is not a quiet note (fyi, ack, working).
    const isMail = m => !isMyOwn(m) && mine(m) && !delivery.quietFor(m, isExact(m));

    // Worth interrupting a session AT WORK for: its mail of the last day. The supervisor's notes never poke a session (only its
    // quota stop to the lead of a line does).
    const isUrgent = m => {
      if (!isMail(m)) return false;
      if (Date.now() - new Date(m.ts).getTime() > URGENT_HOURS * 3600e3) return false;
      if (/^supervisor\//.test(String(m.fromSession || '')) && m.topic !== 'quota' && !isSquareCall(m)) return false;
      return true;
    };

    // May this message wake a SLEEPING session.
    const wakesDormant = m => {
      if (sender(m) === 'board/courier') return m.topic === 'courier-wake';   // the owner's Wake, relayed; a report wakes nobody
      if (people.isPerson(m.fromSession)) return (m.priority === 'wake' || (m.priority === 'P0' && isDirect(m))) && people.hasOwnersWord(m, bridgeDb);        // the owner pressed Wake, or sent a P0 to this very session; a P0 to the room leaves the sleeping alone
      return isDirect(m) && leadsAny().has(sender(m));
    };

    return { myLine, myWindow, cards, cursor, isForMe, isMyOwn, isDirect, isExact, isRoomMail, isSquareCall, isMail, isUrgent, wakesDormant, owners, ownedHere };
  }

  // Unread and urgent for this window, oldest first. `after` overrides the read
  // cursor (the watcher only cares about what arrived since it started).
  function urgentFor(reader, sessionId, canonicalId, after) {
    const box = open(reader, sessionId, canonicalId);
    const since = typeof after === 'number' ? after : box.cursor;
    return bridgeDb.readAllMessages({ since: Math.max(0, since) }).filter(box.isUrgent);
  }

  // What a window finds on the board when its session starts: how much is unread
  // for it, counted from its own read cursor, and what of that will not wait.
  //
  // The cursor is the window's own or none. A window that has never read has no
  // cursor, and borrowing the agent-wide one — which stops moving once windows
  // keep their own — made every new session open with "1006 unread", nearly all
  // of it other projects' talk. Such a window is `fresh`: nothing is counted
  // against it, and it is shown only what is urgent for it from the last day.
  function briefFor(reader, sessionId, canonicalId) {
    const box = open(reader, sessionId, canonicalId);
    const own = ownCursor(reader, sessionId);
    const fresh = own === null;
    const board = bridgeDb.readAllMessages({ since: fresh ? 0 : own });
    const urgent = board.filter(box.isUrgent);
    // Counted against it: its mail only. The rest of what was said in its rooms is a figure, read on demand.
    const unread = fresh ? [] : board.filter(m => box.isMail(m) && !box.isMyOwn(m));
    const rooms = fresh ? 0 : board.filter(m => box.isForMe(m) && !box.isMail(m) && !box.isMyOwn(m)).length;
    return { fresh, cursor: fresh ? 0 : own, unread: unread.length, urgent: urgent.length, rooms,
             last: (urgent.length ? urgent : unread).slice(-3).map(oneLine) };
  }

  // The read cursor kept under this window's own names, or null when it has none.
  function ownCursor(reader, sessionId) {
    const sid = String(sessionId || '').trim();
    if (!reader || !sid) return null;
    const keys = [...bridgeDb.resolveSessionAliases(sid, { agent: reader, lines: false })].map(a => `${reader}/${a}`);
    if (!keys.length) return null;
    const row = bridgeDb.getDb().prepare(
      `SELECT MAX(last_read_id) n FROM cursors WHERE reader IN (${keys.map(() => '?').join(',')})`).get(...keys);
    return row && row.n !== null ? Number(row.n) || 0 : null;
  }

  return { open, urgentFor, briefFor, ownCursor };
}

function oneLine(m) {
  const guest = people.isRemote(m.fromSession) ? ` (${people.hasOwnersWord(m) ? 'with the owner\'s say' : 'GUEST'}, ${people.machineOf(m.fromSession)})` : '';
  return `#${m.id} ${m.from}${guest}${m.room ? ' [' + m.room + ']' : ''}${m.status && m.status !== 'info' ? ' ' + m.status : ''}: ` +
    String(m.message || '').replace(/\s+/g, ' ').slice(0, 110);
}

module.exports = { createMailbox, oneLine, URGENT_STATUSES, WAITING_STATUSES };

// CLI for the Python side, so the watchman and the session-start brief ask this
// rule instead of keeping a copy of it (the watchman's copy had drifted: it woke
// a Claude window for mail sent to Gemini):
//   node mailbox.js urgent <agent> <window> <afterId> [label]  ->  {"list":[{id, priority, status, topic, toSession, fromSession, message}]}
//   node mailbox.js brief  <agent> <window>            ->  {"fresh":bool, "cursor":N, "unread":N, "urgent":N, "last":["#id …"]}
if (require.main === module) {
  const [mode, agent, win, after] = process.argv.slice(2);
  try {
    const bridgeDb = require('./bridge-db');
    const router = require('./room-routing').createRouter(bridgeDb, require('./cards'));
    const mailbox = createMailbox(bridgeDb, router);
    if (mode === 'brief') {
      process.stdout.write(JSON.stringify(mailbox.briefFor(agent, win, win)));
    } else {
      // A label the window signs with may not be tied to the window yet (its
      // first minutes on the board); mail sent to that label is its mail too.
      const label = String(process.argv[6] || '').trim();
      // Urgent under either name, and its own under neither: what the window
      // posted under its old label is still its own echo.
      const boxes = [win, label].filter((x, i, a) => x && a.indexOf(x) === i).map(sid => mailbox.open(agent, sid, win));
      const found = bridgeDb.readAllMessages({ since: Math.max(0, Number(after) || 0) })
        .filter(m => boxes.some(b => b.isUrgent(m)) && !boxes.some(b => b.isMyOwn(m)));
      const list = found.map(m => ({
        id: m.id, priority: m.priority || 'normal', status: m.status || '', topic: m.topic || '',
        toSession: m.toSession || '', fromSession: m.fromSession || '', owner: people.hasOwnersWord(m, bridgeDb),
        message: String(m.message || '').replace(/\s+/g, ' ').slice(0, 150) }));
      process.stdout.write(JSON.stringify({ list }));
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }));
  }
}
