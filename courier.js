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
// Now the courier asks the one participant that can ring: the LEAD of the room, the member the owner
// ticked there (bridge-db.js setRoomLead). One short message addressed to the lead's listening
// window, naming the deaf window's id and the message number; the lead rings it and goes on. No
// model is started by the board, and nobody but that lead is touched.
//
// What is relayed, and nothing else (the one rule of mailbox.js):
//   a message addressed to the window by its own id;
//   a message to its project: only the project's window that worked last;
//   a sleeping window only for the owner's or a lead's message;
//   never a message to a room, never the board's own notes, never fyi, ack or "working".
// Only when the window does not listen (no watchman, not in a turn: listening.js), has not read it,
// and two minutes have passed. Once per message and window, at most RATE_PER_HOUR an hour. With no
// lead ticked, or none that listens, nothing is sent: the board page marks the window as not
// listening, and the row in courier_rings says why.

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

// Who is to be rung now: [{ msg, win, name }]. deps: { bridgeDb, router, mailbox, listening, settings }.
function due(deps, now) {
  const { bridgeDb, router, mailbox, listening, settings } = deps;
  ensureTable(bridgeDb);
  const t = now || Date.now();
  const db = bridgeDb.getDb();
  const since = new Date(t - LOOK_BACK_MS).toISOString();
  const rows = db.prepare(`SELECT id FROM messages WHERE ts > ? AND to_session NOT IN ('', 'all') AND to_session NOT LIKE 'human%'
    AND to_session NOT LIKE '%@%' AND from_session NOT LIKE 'board/%' AND from_session NOT LIKE 'supervisor/%' ORDER BY id`).all(since);
  const activeMs = settings.get('activeWindowMinutes') * 60e3;
  const lastPost = w => { try { const r = db.prepare('SELECT ts FROM messages WHERE from_session = ? ORDER BY ts DESC LIMIT 1').get(w); return r ? Date.parse(r.ts) : 0; } catch (_) { return 0; } };
  const out = [];
  for (const { id } of rows) {
    const m = bridgeDb.getMessageById(id);
    if (!m || t - Date.parse(m.ts) < WAIT_MS) continue;
    if (m.priority === 'fyi' || ['ack', 'working'].includes(m.status)) continue;
    const to = String(m.toSession).trim();
    let win = '';
    if (/^local_/.test(to)) win = to;
    else {
      // A project: its window that worked last.
      let members = [];
      try { members = bridgeDb.lineMembers(to).map(x => x.member).filter(x => /^local_/.test(x)); } catch (_) {}
      const best = members.map(w => ({ w, at: lastPost(w) })).sort((a, b) => b.at - a.at)[0];
      if (best) win = best.w;
    }
    if (!win || win === m.fromSession) continue;
    if (db.prepare('SELECT 1 FROM courier_rings WHERE msg_id = ? AND window = ?').get(id, win)) continue;
    if (listening(win) !== false) continue;
    try {
      const box = mailbox.open('Claude', win, win);
      if (!box.isUrgent(m)) continue;
      if (t - lastPost(win) >= activeMs && !box.wakesDormant(m)) continue;      // asleep: only the owner or a lead
    } catch (_) { continue; }
    let read = null;
    try { read = mailbox.ownCursor('Claude', win); } catch (_) {}
    if (read !== null && Number(read) >= id) continue;
    out.push({ msg: m, win, name: norm(router.nameOf ? router.nameOf(win) : win) || win });
  }
  return out;
}

// The lead that can ring `win` for message `m`: a Claude window that listens, is neither the deaf window nor the
// sender, and leads a room the deaf window is in - the room of the message first. '' when there is none.
function ringer(deps, m, win) {
  const { bridgeDb, listening } = deps;
  let cards = [win];
  try { cards = [...bridgeDb.resolveSessionAliases(win, { agent: 'Claude' })]; } catch (_) {}
  let leads = [];
  try { leads = bridgeDb.leadsOver(cards); } catch (_) {}
  leads.sort((a, b) => (b.room === m.room) - (a.room === m.room));
  for (const l of leads) {
    let ids = [l.card];
    try { ids = [...bridgeDb.resolveSessionAliases(l.card, { agent: l.agent || 'Claude' })]; } catch (_) {}
    for (const w of ids) {
      if (!/^local_/.test(w) || w === win || w === m.fromSession || cards.includes(w)) continue;
      if (listening(w) === true) return w;
    }
  }
  return '';
}

// One round: who is due, one relay per deaf window (its newest message), recorded once per message.
// deps also: { say(rec) }.
function tick(deps) {
  const { bridgeDb, settings } = deps;
  if (!settings.get('courier')) return Promise.resolve(null);
  ensureTable(bridgeDb);
  const db = bridgeDb.getDb();
  let room = RATE_PER_HOUR - db.prepare("SELECT COUNT(*) n FROM courier_rings WHERE at > ? AND result LIKE 'relayed%'").get(new Date(Date.now() - 3600e3).toISOString()).n;
  const rings = due(deps);
  if (!rings.length) return Promise.resolve(null);
  const byWin = new Map();
  for (const r of rings) byWin.set(r.win, (byWin.get(r.win) || []).concat(r));
  const results = [];
  const mark = db.prepare('INSERT OR REPLACE INTO courier_rings (msg_id, window, at, result) VALUES (?, ?, ?, ?)');
  for (const [win, list] of byWin) {
    const last = list[list.length - 1];
    const lead = room > 0 ? ringer(deps, last.msg, win) : '';
    const result = lead ? 'relayed to ' + lead : (room > 0 ? 'no lead listening' : 'rate limit');
    for (const r of list) { mark.run(r.msg.id, win, new Date().toISOString(), result); results.push({ id: r.msg.id, win, result }); }
    if (!lead) continue;
    room--;
    const ids = list.map(r => '#' + r.msg.id).join(', ');
    try {
      deps.say({ from: 'Board', fromSession: 'board/courier', to: 'Claude', toSession: lead, room: last.msg.room || '', replyTo: last.msg.id,
        topic: 'courier', priority: 'normal', status: 'question',
        message: `Board courier, for the lead of this room: "${last.name}" cannot hear the board (no turn since its client restarted) and has ` +
          `unread mail addressed to it: ${ids}. Ring it once, by its id: mcp__ccd_session_mgmt__send_message({session_id: "${win}", ` +
          `message: "Board ${ids} for you: read with get_messages."}). Then go on with your work; do not answer this.` });
    } catch (_) {}
  }
  try { fs.appendFileSync(path.join(__dirname, 'bridge_mcp.log'), `${new Date().toISOString()} courier: ${JSON.stringify(results)}\n`); } catch (_) {}
  return Promise.resolve(results);
}

module.exports = { due, tick, ringer, ensureTable, WAIT_MS, RATE_PER_HOUR };
