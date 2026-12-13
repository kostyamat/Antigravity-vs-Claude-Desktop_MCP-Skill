'use strict';
// What is addressed to a window, what it wrote itself, and what it must not
// leave unread. One rule, used by get_messages, by the Stop hook that will not
// let a Claude session go idle over unread mail, by the background watcher
// that wakes an idle one, by the courier and by the session-start brief.
//
// The rule (owner, 06.12.2026: "every session re-reads every message that was not
// addressed to it" - the board burned quota for nothing):
//   MAIL of a window is
//     - direct mail: toSession names this window, or its project;
//     - room mail: a word to a room it is a member of, addressed to nobody in
//       particular - from the owner or the room's lead always, from any other
//       member only a question or a "blocked" (somebody waits) or a P0.
//   Only mail wakes a session, holds it at the end of a turn, is put into its
//   prompt, or is returned by a plain get_messages. A status note, a "done" or
//   an answer to the room, an fyi, a receipt, a reply addressed to somebody else,
//   anything on the Square with no address (but a P0 of the owner or of the supervisor
//   carrying his order: every window's mail, isSquareCall): nothing. They stay on the board, are
//   counted, and are read on demand: get_messages({room}).
//   Mail reaches the sessions that are AT WORK NOW. A SLEEPING session (idle
//   longer than activeWindowMinutes) is woken only by:
//     - the owner's "Wake" (his message with priority 'wake'), to it or to its room;
//     - direct mail from the lead of a room it is in (the member he ticked);
//     - the courier's relay of one of those.
//   bridge-hook.js, courier.js and wake-antigravity.js apply the sleeping part.
//
// Two sets, because they answer different questions. Whether a message is for a
// window follows its line of work - the project: sent to the line, it is the
// project's, and one window of it answers. Whether a message is the window's own
// echo, and how far it has read, does not: another window of the project posting
// is somebody else talking, and what that window read this one has not seen.

const { isHuman } = require('./room-routing');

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
    // Direct mail: toSession names this window or its project (never empty, never 'all').
    const isDirect = m => {
      const to = named(m);
      if (!sid || !to || to === 'all') return false;
      return lowerLine.has(to) && addressed(m);
    };
    // Named by this window's own id (or a label tied to it), not by its project.
    const isExact = m => { const to = named(m); return !!to && lowerWindow.has(to); };

    // The leads of the rooms this window is in (bridge-db.js setRoomLead), by room and all together, under every
    // name each answers to. A lead is whoever the owner ticked: a Claude window or an Antigravity conversation.
    let leadSets = null;
    const leadsNow = () => {
      if (leadSets) return leadSets;
      // byRoom / any: every name the lead answers to, its project included (whose word counts); exactByRoom / exactAny: the lead's
      // own window only, never its siblings in the same folder (which window answers shared mail: owners below).
      leadSets = { any: new Set(), byRoom: new Map(), exactAny: new Set(), exactByRoom: new Map() };
      try {
        for (const l of bridgeDb.leadsOver([...myLine, ...cards])) {
          const set = leadSets.byRoom.get(l.room) || new Set();
          for (const a of bridgeDb.resolveSessionAliases(l.card, { agent: l.agent || '' })) {
            const k = String(a).trim().toLowerCase();
            set.add(k); leadSets.any.add(k);
          }
          leadSets.byRoom.set(l.room, set);
          const exact = leadSets.exactByRoom.get(l.room) || new Set();
          for (const a of [l.card, ...bridgeDb.resolveSessionAliases(l.card, { agent: l.agent || '', lines: false })]) {
            const k = String(a).trim().toLowerCase();
            exact.add(k); leadSets.exactAny.add(k);
          }
          leadSets.exactByRoom.set(l.room, exact);
        }
      } catch (_) {}
      return leadSets;
    };
    const sender = m => String(m.fromSession || '').trim().toLowerCase();
    let helperRoomSet = null;
    const helperRooms = () => helperRoomSet || (helperRoomSet = new Set((bridgeDb.readHelpers ? bridgeDb.readHelpers() : []).map(h => String(h.room || '')).filter(Boolean)));

    // Room mail: said to a room this window is a member of, to nobody in particular, by somebody whose word counts.
    const isRoomMail = m => {
      const to = named(m);
      if (!sid || !m.room || (to && to !== 'all') || !addressed(m)) return false;
      if (isHuman(m.fromSession)) return true;
      // A helper's own room (set_helper): only the lead's windows and its helper are in it, so every word of the other side is
      // mail (13.12.2026: a lead's task said there to "all" never reached its helper, as nobody was ticked lead of that room).
      if (helperRooms().has(String(m.room))) return m.status !== 'working';
      const lead = leadsNow().byRoom.get(String(m.room));
      if (lead && lead.has(sender(m))) return m.status !== 'working';
      return m.priority === 'P0' || WAITING_STATUSES.includes(m.status);
    };
    // A call to everyone at work: a P0 on the Square, addressed to nobody in particular, from the owner or from the supervisor
    // carrying his order (owner, 13.12.2026: "I looked for how to send a P0 to the Square so that everyone at work hears it: the
    // button is gone, and nobody reads the Square"). Every window gets it as mail; it interrupts a session at work and never
    // wakes a sleeping one (only the owner's Wake does that).
    const isSquareCall = m => {
      const to = named(m);
      if (!sid || m.room || (to && to !== 'all') || m.priority !== 'P0') return false;
      if (m.to && m.to !== 'all' && m.to !== reader) return false;
      return isHuman(m.fromSession) || /^supervisor\//.test(String(m.fromSession || ''));
    };
    // Mail said to the project or to a room is ONE window's to answer, not every window's of that folder (CoD StatusBar, 13.12.2026:
    // eight lines share D:\HeadUnitRomBuilder, and every one of them was held at Stop and prompted for the lead's mail, for
    // qf001's room notices and for stand answers meant for others). The window that answers: of this project's windows, the one
    // the owner ticked as lead of the message's room, else one that leads any room. When none of them leads, null: the hook's
    // old rule decides (the window of the line that signed last), and the count stays as it was.
    const lineWindows = [...myLine].map(x => String(x).trim().toLowerCase()).filter(x => /^local_|^[0-9a-f]{8}-[0-9a-f]{4}-/.test(x));
    const owners = m => {
      if (lineWindows.length < 2) return null;
      const leads = leadsNow();
      const pick = set => set ? lineWindows.filter(w => set.has(w)) : [];
      const inRoom = m.room ? pick(leads.exactByRoom.get(String(m.room))) : [];
      const any = inRoom.length ? inRoom : pick(leads.exactAny);
      return any.length ? any : null;
    };
    // Is this shared mail (to the project or to a room) this window's to answer.
    const ownedHere = m => {
      if (isExact(m)) return true;
      const who = owners(m);
      return !who || [...lowerWindow].some(w => who.includes(w));
    };
    // This window's mail: what a plain get_messages returns and what the brief counts.
    const isMail = m => ((isDirect(m) || isRoomMail(m)) && ownedHere(m)) || isSquareCall(m);

    // Worth interrupting a session AT WORK for: its mail, and of that never a receipt, an fyi, an agent's
    // "working" ("I took the task" needs no reaction: owner, 11.11.2026) or mail older than a day.
    const isUrgent = m => {
      if (isMyOwn(m) || m.status === 'ack' || m.priority === 'fyi') return false;
      if (Date.now() - new Date(m.ts).getTime() > URGENT_HOURS * 3600e3) return false;
      if (isSquareCall(m)) return true;
      if (!ownedHere(m)) return false;
      // The supervisor never pokes a session: of all it writes, only the quota stop to the lead of a line interrupts
      // (and the owner's call to everyone, above, when he has it sent).
      if (/^supervisor\//.test(String(m.fromSession || '')) && m.topic !== 'quota') return false;
      if (isDirect(m)) return m.priority === 'P0' || isHuman(m.fromSession) || m.status !== 'working';
      return isRoomMail(m);
    };

    // May this message wake a SLEEPING session.
    const wakesDormant = m => {
      if (sender(m) === 'board/courier') return true;
      if (isHuman(m.fromSession)) return m.priority === 'wake';        // the owner pressed Wake (board page)
      return isDirect(m) && leadsNow().any.has(sender(m));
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
  return `#${m.id} ${m.from}${m.room ? ' [' + m.room + ']' : ''}${m.status && m.status !== 'info' ? ' ' + m.status : ''}: ` +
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
        toSession: m.toSession || '', fromSession: m.fromSession || '',
        message: String(m.message || '').replace(/\s+/g, ' ').slice(0, 150) }));
      process.stdout.write(JSON.stringify({ list }));
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }));
  }
}
