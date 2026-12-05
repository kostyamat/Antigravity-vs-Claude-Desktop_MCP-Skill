'use strict';
// The courier: gets direct mail to a Claude window that cannot hear the board.
//
// A Claude window hears the board through its watchman, which its own hooks start when a turn ends.
// When Claude Desktop restarts, every watchman is gone, and a window hears nothing until it has a
// turn. The board cannot write into a Claude session; only a live Claude Desktop session can, with
// mcp__ccd_session_mgmt__send_message by the window's id, which also starts a session that has not
// run since the restart.
//
// Until 06.12.2026 the courier was a one-off `claude -p` on Haiku told to ring the window with
// SendMessage. Measured on the owner's board over seven days: nine rings, nine "not found" - a
// window that has not run since the restart is not among the sessions such a process sees. It spent
// quota and delivered nothing, while the owner walked from window to window saying "read the board".
//
// Now the courier asks a participant that can ring: the LEAD of the room first (the member the owner
// ticked there, bridge-db.js setRoomLead); in a room of peers with no lead, the sender itself if it is
// a listening Claude window, else another listening Claude member of that room. One short message
// addressed to that window, naming each deaf window's id, the message numbers and the room they came
// from; it rings and goes on. No model is started by the board, and nobody else is touched.
// The other direction needs no courier: an Antigravity conversation is given its mail by the board
// itself (wake-antigravity.js), by the same rule.
//
// What is relayed, and nothing else (the one rule of mailbox.js):
//   mail addressed to the window by its own id, or to its project (the window that worked last);
//   room mail (the owner, the room's lead, a member who is waiting) for the room's Claude members;
//   to a window at work now; to a sleeping one only what may wake a sleeper (the owner's Wake, a
//   lead's direct mail); never the board's own notes, never fyi, ack or "working".
// Only when the window does not listen (no watchman, not in a turn: listening.js), has not read it,
// and two minutes have passed. Once per message and window, at most RATE_PER_HOUR windows an hour.
// With nobody able to ring, nothing is sent and the next round tries again; the board page marks
// the window as not listening.

const fs = require('fs');
const path = require('path');

const WAIT_MS = 2 * 60e3;
const LOOK_BACK_MS = 6 * 3600e3;
const RATE_PER_HOUR = 20;

function ensureTable(bridgeDb) {
  bridgeDb.getDb().exec(`CREATE TABLE IF NOT EXISTS courier_rings (
    msg_id INTEGER NOT NULL, window TEXT NOT NULL, at TEXT, result TEXT DEFAULT '',
    PRIMARY KEY (msg_id, window))`);
}

const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const lastPostOf = (db, w) => { try { const r = db.prepare('SELECT ts FROM messages WHERE from_session = ? ORDER BY ts DESC LIMIT 1').get(w); return r ? Date.parse(r.ts) : 0; } catch (_) { return 0; } };

// Who is to be rung now: [{ msg, win, name }]. deps: { bridgeDb, router, mailbox, listening, settings }.
function due(deps, now) {
  const { bridgeDb, router, mailbox, listening, settings } = deps;
  ensureTable(bridgeDb);
  const t = now || Date.now();
  const db = bridgeDb.getDb();
  const since = new Date(t - LOOK_BACK_MS).toISOString();
  const rows = db.prepare(`SELECT id FROM messages WHERE ts > ? AND to_session NOT LIKE 'human%' AND to_session NOT LIKE '%@%'
    AND (to_session NOT IN ('', 'all') OR room != '')
    AND from_session NOT LIKE 'board/%' AND from_session NOT LIKE 'supervisor/%' ORDER BY id`).all(since);
  const activeMs = settings.get('activeWindowMinutes') * 60e3;
  const lastPost = w => lastPostOf(db, w);
  // A project, or a room member that is a project: its window that worked last.
  const windowOf = card => {
    if (/^local_/.test(card)) return card;
    let members = [];
    try { members = bridgeDb.lineMembers(card).map(x => x.member).filter(x => /^local_/.test(x)); } catch (_) {}
    const best = members.map(w => ({ w, at: lastPost(w) })).sort((a, b) => b.at - a.at)[0];
    return best ? best.w : '';
  };
  const out = [];
  for (const { id } of rows) {
    const m = bridgeDb.getMessageById(id);
    if (!m || t - Date.parse(m.ts) < WAIT_MS) continue;
    if (m.priority === 'fyi' || ['ack', 'working'].includes(m.status)) continue;
    const to = String(m.toSession || '').trim();
    let wins = [];
    if (to && to !== 'all') wins = [windowOf(to)];
    else {
      let room = null;
      try { room = bridgeDb.getRoom(m.room); } catch (_) {}
      wins = ((room && room.members) || []).filter(x => x.agent === 'Claude' || /^local_/.test(x.card)).map(x => windowOf(String(x.card)));
    }
    for (const win of [...new Set(wins.filter(Boolean))]) {
      if (win === m.fromSession) continue;
      if (db.prepare('SELECT 1 FROM courier_rings WHERE msg_id = ? AND window = ?').get(id, win)) continue;
      if (listening(win) !== false) continue;
      try {
        const box = mailbox.open('Claude', win, win);
        if (!box.isUrgent(m)) continue;
        if (t - lastPost(win) >= activeMs && !box.wakesDormant(m)) continue;      // asleep: only what may wake a sleeper
      } catch (_) { continue; }
      let read = null;
      try { read = mailbox.ownCursor('Claude', win); } catch (_) {}
      if (read !== null && Number(read) >= id) continue;
      out.push({ msg: m, win, name: norm(router.nameOf ? router.nameOf(win) : win) || win });
    }
  }
  return out;
}

// The lead that can ring `win` for message `m`: a Claude window that listens, is neither the deaf window nor the
// sender, and leads a room the deaf window is in - the room of the message first. '' when there is none.
function ringer(deps, m, win) {
  const { bridgeDb, listening } = deps;
  const db = bridgeDb.getDb();
  let own = [win];
  try { own = [...bridgeDb.resolveSessionAliases(win, { agent: 'Claude' })]; } catch (_) {}
  const can = w => /^local_/.test(w) && w !== win && !own.includes(w) && listening(w) === true;
  const windowsOf = card => { try { return [...bridgeDb.resolveSessionAliases(card, { agent: 'Claude' })]; } catch (_) { return [card]; } };
  // The lead of the message's room first, then a lead of any other room the deaf window is in.
  let leads = [];
  try { leads = bridgeDb.leadsOver(own); } catch (_) {}
  leads.sort((a, b) => (b.room === m.room) - (a.room === m.room));
  for (const l of leads) for (const w of windowsOf(l.card)) if (can(w)) return w;
  // A room of peers: the sender, if it is a Claude window that listens; else the member that spoke last.
  if (can(String(m.fromSession || ''))) return String(m.fromSession);
  let room = null;
  try { room = m.room ? bridgeDb.getRoom(m.room) : null; } catch (_) {}
  const peers = [];
  for (const mem of (room && room.members) || []) for (const w of windowsOf(String(mem.card))) if (can(w)) peers.push(w);
  peers.sort((a, b) => lastPostOf(db, b) - lastPostOf(db, a));
  return peers[0] || '';
}

// One round: who is due, one relay per deaf window (its newest message), recorded once per message.
// deps also: { say(rec) }.
function tick(deps) {
  const { bridgeDb, settings } = deps;
  if (!settings.get('courier')) return Promise.resolve(null);
  ensureTable(bridgeDb);
  const db = bridgeDb.getDb();
  let left = RATE_PER_HOUR - db.prepare("SELECT COUNT(DISTINCT window) n FROM courier_rings WHERE at > ? AND result LIKE 'relayed%'").get(new Date(Date.now() - 3600e3).toISOString()).n;
  const rings = due(deps);
  if (!rings.length) return Promise.resolve(null);
  const byWin = new Map();
  for (const r of rings) byWin.set(r.win, (byWin.get(r.win) || []).concat(r));
  const results = [];
  const mark = db.prepare('INSERT OR REPLACE INTO courier_rings (msg_id, window, at, result) VALUES (?, ?, ?, ?)');
  const byRinger = new Map();           // the window asked to ring -> [{ win, name, list }]
  for (const [win, list] of byWin) {
    const last = list[list.length - 1];
    const who = left > 0 ? ringer(deps, last.msg, win) : '';
    const result = who ? 'relayed to ' + who : (left > 0 ? 'nobody listening can ring' : 'rate limit');
    // Nobody can ring now: nothing is recorded, so the next round tries again when somebody listens.
    for (const r of list) { if (who) mark.run(r.msg.id, win, new Date().toISOString(), result); results.push({ id: r.msg.id, win, result }); }
    if (!who) continue;
    left--;
    byRinger.set(who, (byRinger.get(who) || []).concat({ win, name: last.name, list }));
  }
  for (const [who, deaf] of byRinger) {
    const lastMsg = deaf[deaf.length - 1].list[deaf[deaf.length - 1].list.length - 1].msg;
    const lines = deaf.map(d => {
      const ids = d.list.map(r => '#' + r.msg.id).join(', ');
      const rooms = [...new Set(d.list.map(r => r.msg.room).filter(Boolean))];
      const where = rooms.length ? ` in room ${rooms.join(', ')}` : '';
      return `- "${d.name}": mcp__ccd_session_mgmt__send_message({session_id: "${d.win}", message: "Board ${ids}${where} for you: read with get_messages."})`;
    });
    try {
      deps.say({ from: 'Board', fromSession: 'board/courier', to: 'Claude', toSession: who, room: lastMsg.room || '', replyTo: lastMsg.id,
        topic: 'courier', priority: 'normal', status: 'question',
        message: 'Board courier: these sessions cannot hear the board (no turn since their client restarted) and have unread mail. ' +
          'Ring each once, by its id, then go on with your work; do not answer this.\n' + lines.join('\n') });
    } catch (_) {}
  }
  if (byRinger.size) { try { fs.appendFileSync(path.join(__dirname, 'bridge_mcp.log'), `${new Date().toISOString()} courier: ${JSON.stringify(results)}\n`); } catch (_) {} }
  return Promise.resolve(results);
}

module.exports = { due, tick, ringer, ensureTable, WAIT_MS, RATE_PER_HOUR };
