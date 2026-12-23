'use strict';
// The courier: tells the lead about mail lying unread in a Claude window that cannot hear the board.
//
// A Claude window hears the board through its watchman, which its own hooks start when a turn ends.
// When Claude Desktop restarts, every watchman is gone, and a window hears nothing until it has a
// turn. The board cannot write into a Claude session; only a live Claude Desktop session can, with
// mcp__ccd_session_mgmt__send_message by the window's id.
//
// Owner, 13.12.2026 (through the head lead: "pass it to the bridge and let it fix it"): no tool wakes a
// session on its own; only the lead's or the owner's command does. Until then the courier asked a
// lead (or the sender, or any member) to ring every deaf window, with ready calls, as a routine. Now:
//   - unread mail of a deaf window is only REPORTED: one line per window (name, id, how many, the
//     oldest number) to the lead the owner ticked in a room that window is in, and on the board page
//     (it marks the window as not listening). Nobody is asked to ring it.
//   - the owner's Wake (the button on the board page, priority 'wake') is a command: for that, and
//     only that, the lead is asked to ring the window once by its id (topic 'courier-wake', which may
//     wake a sleeping lead: mailbox.js wakesDormant).
// With no ticked lead the report stays on the board page. The other direction needs no courier: an
// Antigravity conversation is given its mail by the board itself (wake-antigravity.js), by the same rule.
//
// What counts (the one rule of mailbox.js): mail the window has not read, addressed to it by its own id,
// or to its project (the window that worked last), or room mail for the room's Claude members; never the
// board's own notes, never fyi, ack or "working". Only when the window does not listen (no watchman, not
// in a turn: listening.js) and two minutes have passed. Once per message and window, at most
// RATE_PER_HOUR windows an hour.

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
// The owner's command to wake it: Wake, or a P0 to that very session (a P0 to a room leaves the sleeping alone).
const isOwnerWake = m => (m.priority === 'wake' || (m.priority === 'P0' && /^(local_|[^@]+$)/.test(String(m.toSession || '')) && !/^(all)?$/i.test(String(m.toSession || '')))) && require('./people').hasOwnersWord(m);
const lastPostOf = (db, w) => { try { const r = db.prepare('SELECT ts FROM messages WHERE from_session = ? ORDER BY ts DESC LIMIT 1').get(w); return r ? Date.parse(r.ts) : 0; } catch (_) { return 0; } };

// Unread mail of deaf windows, to report now: [{ msg, win, name, wake }] (wake: the owner pressed Wake for it). deps: { bridgeDb, router, mailbox, listening, settings }.
function due(deps, now) {
  const { bridgeDb, router, mailbox, listening, settings } = deps;
  ensureTable(bridgeDb);
  const t = now || Date.now();
  const db = bridgeDb.getDb();
  const since = new Date(t - LOOK_BACK_MS).toISOString();
  const rows = db.prepare(`SELECT id FROM messages WHERE ts > ? AND to_session NOT LIKE 'human%' AND to_session NOT LIKE '%@%'
    AND (to_session NOT IN ('', 'all') OR room != '')
    AND from_session NOT LIKE 'board/%' AND from_session NOT LIKE 'supervisor/%' ORDER BY id`).all(since);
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
    if (!m || (t - Date.parse(m.ts) < WAIT_MS && !isOwnerWake(m))) continue;       // the owner's command does not wait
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
      // A window of another machine has its watchman there: this machine cannot see it, and called c030@vpc deaf while it
      // was answering (23.12.2026). Its own board's courier looks after it.
      if (/@/.test(win)) continue;
      if (db.prepare('SELECT 1 FROM courier_rings WHERE msg_id = ? AND window = ?').get(id, win)) continue;
      if (listening(win) !== false) continue;
      try {
        const box = mailbox.open('Claude', win, win);
        if (!box.isUrgent(m)) continue;
      } catch (_) { continue; }
      let read = null;
      try { read = mailbox.ownCursor('Claude', win); } catch (_) {}
      if (read !== null && Number(read) >= id) continue;
      out.push({ msg: m, win, name: norm(router.nameOf ? router.nameOf(win) : win) || win, wake: isOwnerWake(m) });
    }
  }
  return out;
}

// The lead to tell about `win` (message `m`): a Claude window of the lead the owner ticked in a room the deaf window
// is in, the message's room first; one that listens before one that does not. Never the sender or a peer as such.
// '' when no room of it has a lead.
function leadOf(deps, m, win) {
  const { bridgeDb, listening } = deps;
  let own = [win];
  try { own = [...bridgeDb.resolveSessionAliases(win, { agent: 'Claude' })]; } catch (_) {}
  const windowsOf = card => { try { return [...bridgeDb.resolveSessionAliases(card, { agent: 'Claude' })]; } catch (_) { return [card]; } };
  let leads = [];
  try { leads = bridgeDb.leadsOver(own); } catch (_) {}
  leads.sort((a, b) => (b.room === m.room) - (a.room === m.room));
  const wins = [];
  for (const l of leads) for (const w of windowsOf(l.card)) if (/^local_/.test(w) && w !== win && !own.includes(w)) wins.push(w);
  return wins.find(w => listening(w) === true) || wins[0] || '';
}

// Who rings `win` when the owner commands it: the lead if it hears; else a session of the message's room that hears; else any session of
// this machine that does, the last active first. '' when nobody hears.
function ringerFor(deps, m, win) {
  const { bridgeDb, listening } = deps;
  const lead = leadOf(deps, m, win);
  if (lead && listening(lead) === true) return lead;
  let own = new Set([win]);
  try { own = new Set(bridgeDb.resolveSessionAliases(win, { agent: 'Claude' })); own.add(win); } catch (_) {}
  const ok = w => /^local_[\w-]+$/.test(w) && !own.has(w) && listening(w) === true;
  const db = bridgeDb.getDb();
  const room = m.room ? db.prepare('SELECT card FROM room_members WHERE room = ?').all(m.room).map(r => String(r.card)) : [];
  const near = room.filter(ok).sort((a, b) => lastPostOf(db, b) - lastPostOf(db, a))[0];
  if (near) return near;
  let all = [];
  try { all = db.prepare("SELECT DISTINCT COALESCE(NULLIF(canonical_id, ''), session_id) w FROM sessions WHERE session_id LIKE 'local_%' OR canonical_id LIKE 'local_%' ORDER BY last_seen DESC LIMIT 80").all().map(r => String(r.w)); } catch (_) {}
  return all.find(ok) || '';
}

// One round: per deaf window one report line to its lead (or the board page only), recorded once per message.
// The owner's Wake is the one case the lead is asked to ring. deps also: { say(rec) }.
function tick(deps) {
  const { bridgeDb, settings } = deps;
  if (!settings.get('courier')) return Promise.resolve(null);
  ensureTable(bridgeDb);
  const db = bridgeDb.getDb();
  let left = RATE_PER_HOUR - db.prepare("SELECT COUNT(DISTINCT window) n FROM courier_rings WHERE at > ? AND result LIKE 'reported%'").get(new Date(Date.now() - 3600e3).toISOString()).n;
  const items = due(deps);
  if (!items.length) return Promise.resolve(null);
  const byWin = new Map();
  for (const r of items) byWin.set(r.win, (byWin.get(r.win) || []).concat(r));
  const results = [];
  const mark = db.prepare('INSERT OR REPLACE INTO courier_rings (msg_id, window, at, result) VALUES (?, ?, ?, ?)');
  const byLead = new Map();             // lead window -> [{ win, name, list }]
  for (const [win, list] of byWin) {
    const cmd = list.some(r => r.wake);
    if (left <= 0 && !cmd) { for (const r of list) results.push({ id: r.msg.id, win, result: 'rate limit' }); continue; }
    left--;
    const last = list[list.length - 1];
    const lead = cmd ? ringerFor(deps, list.filter(r => r.wake).pop().msg, win) : leadOf(deps, last.msg, win);
    // A command nobody can carry out yet is asked again next round: the page says so meanwhile (halt.js status).
    if (cmd && !lead) { for (const r of list) results.push({ id: r.msg.id, win, result: 'nobody hears to ring it' }); continue; }
    const result = cmd ? 'asked ' + lead : lead ? 'reported to ' + lead : 'reported on the board page';
    for (const r of list) { mark.run(r.msg.id, win, new Date().toISOString(), result); results.push({ id: r.msg.id, win, result }); }
    if (lead) byLead.set(lead, (byLead.get(lead) || []).concat({ win, name: last.name, list }));
  }
  for (const [lead, deaf] of byLead) {
    const lastMsg = deaf[deaf.length - 1].list[deaf[deaf.length - 1].list.length - 1].msg;
    const wakes = deaf.filter(d => d.list.some(r => r.wake));
    const lines = deaf.map(d => `- "${d.name}" (${d.win}): ${d.list.length} unread, oldest #${d.list[0].msg.id}`);
    const quiet = deaf.length > wakes.length;
    let text = !quiet ? 'Board courier.' : 'Board courier, for your information: these sessions cannot hear the board (no turn since their client restarted) ' +
      'and have unread mail. Nobody wakes them unless you or the owner decide to.\n' + lines.join('\n');
    if (wakes.length) text += '\nThe owner orders these woken now: ' + wakes.map(d => `"${d.name}"`).join(', ') + '. Ring each once by its id: ' +
      wakes.map(d => `mcp__ccd_session_mgmt__send_message({session_id: "${d.win}", message: "Board: the owner wrote to you; read it now with get_messages."})`).join('; ');
    try {
      deps.say({ from: 'Board', fromSession: 'board/courier', to: 'Claude', toSession: lead, room: lastMsg.room || '', replyTo: lastMsg.id,
        topic: wakes.length ? 'courier-wake' : 'courier', priority: 'normal', status: 'info', message: text });
    } catch (_) {}
  }
  try { fs.appendFileSync(path.join(__dirname, 'bridge_mcp.log'), `${new Date().toISOString()} courier: ${JSON.stringify(results)}\n`); } catch (_) {}
  return Promise.resolve(results);
}

module.exports = { due, tick, leadOf, ringerFor, ensureTable, WAIT_MS, RATE_PER_HOUR };
