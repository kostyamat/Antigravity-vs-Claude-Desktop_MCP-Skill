'use strict';
// Who receives a board message: the ONE rule (owner, 13.12.2026: "this is a direct breach of single source of truth … do it in
// one go, I do not want to come back to it"). Decided once, when the message is posted (bridge-db.js addMessage stores the list
// in messages.recipients); the mailbox, the hooks, the watchmen, the Antigravity waker and the P0 banner only read the list.
// A message stored before this rule existed is resolved by the same function on its first read.
//
// Before, the question was answered at read time in six places that disagreed (mailbox.js, wake-antigravity.js roomTargets,
// bridge-hook.js toWake, p0.js, watch_gemini.py, courier.js), and a replay of three days found an agent's word to "all" in a
// room reaching nobody (an answer to the owner's own question among them), and the owner's own word on the Square too.
//
// Who receives (agents; the owner reads everything on the page and is a recipient only when named):
//   1. toSession names a window or an Antigravity conversation -> that one.
//   2. toSession names a project -> ONE window of it: the one the owner ticked lead of the message's room, else of any room,
//      else the one active last. (Every window of a folder used to get it: eight lines share one folder.)
//   3. a room, to nobody in particular -> every other member of the room of the agent kind named in `to` (all, Claude, Gemini),
//      when the word counts (roomWordCounts: the owner, the room lead, a helper's own room, a question / blocked / P0).
//   4. the Square (no room), to nobody in particular -> only from the owner, or the supervisor carrying his order: every Claude
//      window at work (active within activeWindowMinutes). An agent's word on the Square reaches nobody (post_message refuses it).
//   5. toSession is the owner (human/...) -> the owner.
// The sender never receives its own message.
//
// What a recipient does with it (quietFor(), the same for every reader): fyi, ack and working are stored and readable on demand,
// mail of nobody, unless P0 - or unless the message names that recipient's own window id: then ack, working and info are its mail
// too (owner 20.12.2026, through the Android 14 line: a window that gave a task did not hear the «working» reports addressed to it).
// fyi stays quiet even then: the sender chose it to wake nobody.

const fs = require('fs');
const path = require('path');

const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || '').trim());
const isWindow = s => /^local_/i.test(String(s || '').trim()) || isUuid(s);
const isHumanId = s => /^human/i.test(String(s || '').trim());
const kindOf = card => (isUuid(card) ? 'Gemini' : 'Claude');
const QUIET_STATUSES = ['ack', 'working'];
const WAITING = ['question', 'blocked'];

// Stored, readable, but nobody's mail (and so never wakes or interrupts anybody).
function quiet(m) {
  if (m.priority === 'P0') return false;
  return m.priority === 'fyi' || QUIET_STATUSES.includes(m.status);
}

// Quiet for this recipient? exact: the message names the recipient's own window id (not its project, not a room).
function quietFor(m, exact) {
  if (!quiet(m)) return false;
  return !(exact && m.priority !== 'fyi');
}

function activeMs() {
  try { return require('./settings').get('activeWindowMinutes') * 60e3; } catch (_) { return 60 * 60e3; }
}

// When a window or conversation last did anything on the board: posted, or was seen by the server.
function lastActive(db, card) {
  try {
    const a = db.prepare('SELECT MAX(ts) t FROM messages WHERE from_session = ?').get(card);
    const b = db.prepare('SELECT MAX(last_seen) t FROM sessions WHERE session_id = ?1 OR canonical_id = ?1').get(card);
    return Math.max(Date.parse((a && a.t) || 0) || 0, Date.parse((b && b.t) || 0) || 0);
  } catch (_) { return 0; }
}

function wantsKind(m, card) {
  const to = String(m.to || 'all').trim().toLowerCase();
  if (!to || to === 'all') return true;
  if (to === 'claude' || to === 'gemini') return kindOf(card).toLowerCase() === to;
  return true;                                         // a name (the owner's, a label): toSession decides
}

// The windows (and conversations) a project answers with.
function windowsOf(bridgeDb, project) {
  return [...bridgeDb.resolveSessionAliases(project)].filter(isWindow);
}

// ONE window of a project for a message said to the project.
function oneOfProject(bridgeDb, m, wins) {
  if (wins.length <= 1) return wins;
  const leads = bridgeDb.leadsOver ? bridgeDb.leadsOver(wins) : [];
  const set = new Set(wins.map(w => w.toLowerCase()));
  const ticked = room => leads.filter(l => (!room || l.room === room) && set.has(String(l.card).toLowerCase())).map(l => l.card);
  const inRoom = m.room ? ticked(String(m.room)) : [];
  if (inRoom.length) return [inRoom[0]];
  const any = ticked(null);
  if (any.length) return [any[0]];
  const db = bridgeDb.getDb();
  let best = wins[0], t = -1;
  for (const w of wins) { const x = lastActive(db, w); if (x > t) { t = x; best = w; } }
  return [best];
}

function convOf(name) {
  try {
    const f = path.join(__dirname, 'gemini_convs.json');
    const convs = JSON.parse(fs.readFileSync(f, 'utf8'));
    const v = convs[name] || convs[String(name).toLowerCase()];
    return isUuid(v) ? v : null;
  } catch (_) { return null; }
}

// A word to a whole room is somebody's mail only when it counts (owner, 06.12.2026: sessions re-read every note not meant for
// them and burned quota): the owner's; the room lead's (the member he ticked); anything in a helper's own room (only the lead and
// its helper are there); and anybody's question, "blocked" or P0 (somebody waits). Any other note to the whole room reaches
// nobody, so post_message refuses it: name who should act, or mark it fyi.
function roomWordCounts(bridgeDb, m, from) {
  if (isHumanId(from) || m.priority === 'P0' || WAITING.includes(m.status)) return true;
  try { if ((bridgeDb.readHelpers ? bridgeDb.readHelpers() : []).some(h => String(h.room || '') === String(m.room))) return true; } catch (_) {}
  try {
    const leads = bridgeDb.leadsOver ? bridgeDb.leadsOver([from]) : [];
    const mine = new Set([from.toLowerCase()]);
    for (const a of bridgeDb.resolveSessionAliases(from)) mine.add(String(a).toLowerCase());
    return leads.some(l => l.room === String(m.room) && mine.has(String(l.card).toLowerCase()));
  } catch (_) { return false; }
}

// The recipients of message m: [{card, agent}], the sender left out.
function recipients(m, deps) {
  const bridgeDb = (deps && deps.bridgeDb) || require('./bridge-db');
  const out = new Map();
  const from = String(m.fromSession || '').trim();
  const fromAll = new Set([from.toLowerCase()]);
  try { if (isWindow(from)) for (const a of bridgeDb.resolveSessionAliases(from, { lines: false })) fromAll.add(String(a).toLowerCase()); } catch (_) {}
  const add = (card, agent) => {
    const c = String(card || '').trim();
    if (!c || fromAll.has(c.toLowerCase()) || out.has(c.toLowerCase())) return;
    out.set(c.toLowerCase(), { card: c, agent: agent || (isHumanId(c) ? 'human' : kindOf(c)) });
  };
  const to = String(m.toSession || '').trim();
  if (to && to.toLowerCase() !== 'all') {
    if (isHumanId(to)) { add(to, 'human'); return [...out.values()]; }        // 5. the owner
    if (isWindow(to)) { add(to); return [...out.values()]; }                   // 1. a window / conversation
    const conv = convOf(to);
    if (conv) { add(conv, 'Gemini'); return [...out.values()]; }
    let wins = [];
    try { wins = windowsOf(bridgeDb, to).filter(w => wantsKind(m, w)); } catch (_) {}
    const claude = wins.filter(w => kindOf(w) === 'Claude'), gemini = wins.filter(w => kindOf(w) === 'Gemini');
    for (const w of oneOfProject(bridgeDb, m, claude)) add(w, 'Claude');         // 2. a project: one window of it
    for (const w of gemini) add(w, 'Gemini');                                    //    and its conversations by that name
    return [...out.values()];
  }
  if (m.room) {                                                                 // 3. a room, to nobody in particular
    let room = null;
    try { room = bridgeDb.getRoom(String(m.room).trim()); } catch (_) {}
    if (!roomWordCounts(bridgeDb, m, from)) return [];
    for (const mem of (room && room.members) || []) {
      if (isHumanId(mem.card)) { if (/@/.test(mem.card)) add(mem.card, 'human'); continue; }      // a person of another machine (people.js) hears it too
      if (wantsKind(m, mem.card)) add(mem.card, mem.agent || kindOf(mem.card));
    }
    return [...out.values()];
  }
  // 4. the Square
  if (!(isHumanId(from) || /^supervisor\//i.test(from))) return [];
  const db = bridgeDb.getDb();
  const since = new Date(Date.now() - activeMs()).toISOString();
  let rows = [];
  try { rows = db.prepare('SELECT DISTINCT COALESCE(NULLIF(canonical_id, \'\'), session_id) id FROM sessions WHERE last_seen > ?').all(since); } catch (_) {}
  for (const r of rows) if (/^local_/i.test(String(r.id || '')) && wantsKind(m, r.id)) add(r.id, 'Claude');
  return [...out.values()];
}

// The stored list, or the rule applied now for a message stored before it existed (kept per process).
const cache = new Map();
function of(m, deps) {
  if (Array.isArray(m.recipients)) return m.recipients;
  if (m.id && cache.has(m.id)) return cache.get(m.id);
  if (m.id) {                                   // a caller holding the message as it was before it was stored
    try {
      const stored = ((deps && deps.bridgeDb) || require('./bridge-db')).getMessageById(m.id);
      if (stored && Array.isArray(stored.recipients)) { cache.set(m.id, stored.recipients); return stored.recipients; }
    } catch (_) {}
  }
  const r = recipients(m, deps);
  if (m.id) { if (cache.size > 5000) cache.clear(); cache.set(m.id, r); }
  return r;
}

// Is this card (any of its names) a recipient of m.
function receives(m, names, deps) {
  const lower = new Set([...names].map(x => String(x).trim().toLowerCase()));
  return of(m, deps).some(r => lower.has(String(r.card).toLowerCase()));
}

// Why a post would reach nobody, for the refusal (null when it reaches somebody or is quiet).
function nobody(m, deps) {
  if (quiet(m)) return null;
  if (recipients(m, deps).length) return null;
  if (!m.room && !String(m.toSession || '').trim()) return 'the Square reaches nobody: write in your room, or name the window (toSession)';
  if (m.room) return `a note to the whole room "${m.room}" is nobody's mail unless it is a question, "blocked" or P0, or comes from the room's lead: name who should act (toSession: a window id or a project), or mark it priority "fyi"`;
  return `"${m.toSession}" is no window, conversation or project on the board: name a window id (list_cards) or a project folder name`;
}

module.exports = { recipients, of, receives, quiet, quietFor, nobody, lastActive, activeMs, isUuid, isWindow, kindOf };
