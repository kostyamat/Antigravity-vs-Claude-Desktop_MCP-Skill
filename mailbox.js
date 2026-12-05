'use strict';
// What is addressed to a window, what it wrote itself, and what it must not
// leave unread. One rule, used by get_messages, by the Stop hook that will not
// let a Claude session go idle over unread mail, by the background watcher
// that wakes an idle one, by the courier and by the session-start brief.
//
// The rule (owner, 06.12.2026: "every session re-reads every message that was not
// addressed to it" - the board burned quota for nothing):
//   DIRECT mail is a message whose toSession names this window, or its project.
//   Only direct mail wakes a session, holds it at the end of a turn, is put into
//   its prompt, or is returned by a plain get_messages.
//   Everything else - a word to a room, `to: all`, a P0 to everyone, a status
//   note, a reply in a thread - does nothing to a session. It stays on the board,
//   is counted, and is read on demand: get_messages({room}).
//   A sleeping session is woken only by direct mail from the owner or from the
//   lead of a room it is in (the member the owner ticked there); bridge-hook.js
//   and courier.js apply that part.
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

    // Worth interrupting for: direct mail only, and of that never a receipt, an fyi, an agent's
    // "working" ("I took the task" needs no reaction: owner, 11.11.2026) or mail older than a day.
    const isUrgent = m => {
      if (!isDirect(m) || isMyOwn(m) || m.status === 'ack') return false;
      if (Date.now() - new Date(m.ts).getTime() > URGENT_HOURS * 3600e3) return false;
      // The supervisor never pokes a session: of all it writes, only the quota stop to the lead of a line interrupts.
      if (/^supervisor\//.test(String(m.fromSession || '')) && m.topic !== 'quota') return false;
      if (m.priority === 'P0') return true;
      if (m.priority === 'fyi') return false;
      if (isHuman(m.fromSession)) return true;
      return m.status !== 'working';
    };

    // May this message wake a SLEEPING session: only the owner's, a lead's, and the courier's relay of one of those.
    // A lead is the member the owner ticked in a room (bridge-db.js setRoomLead): whoever leads a room this window
    // is in may wake it. Not a setting and not a fixed window: Claude or Antigravity, as the owner organised the work.
    let leads = null;
    const wakesDormant = m => {
      const from = String(m.fromSession || '').trim().toLowerCase();
      if (isHuman(m.fromSession) || from === 'board/courier') return true;
      if (leads === null) {
        leads = new Set();
        try {
          for (const l of bridgeDb.leadsOver([...myLine, ...cards])) {
            for (const a of bridgeDb.resolveSessionAliases(l.card, { agent: l.agent || '' })) leads.add(String(a).trim().toLowerCase());
          }
        } catch (_) {}
      }
      return leads.has(from);
    };

    return { myLine, myWindow, cards, cursor, isForMe, isMyOwn, isDirect, isExact, isUrgent, wakesDormant };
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
    // Counted against it: direct mail only. What was said in its rooms is a figure, read on demand.
    const unread = fresh ? [] : board.filter(m => box.isDirect(m) && !box.isMyOwn(m));
    const rooms = fresh ? 0 : board.filter(m => box.isForMe(m) && !box.isDirect(m) && !box.isMyOwn(m)).length;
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
