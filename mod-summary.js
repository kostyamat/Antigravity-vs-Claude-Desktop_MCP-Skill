'use strict';
// A small summary of the board for the Claude mod that draws it (the mod "agent-bridge-board",
// written 28.11.2026 from the owner's ask to try Claude's mods). The board page's /api/board is
// ~10 MB and cannot be polled from a pane every few seconds; this is a few hundred bytes: what a
// window needs to see beside its chat — its own unread mail, who holds which stand, whether the
// board is stopped, how the courier did, how much quota is left.
//
// Read-only. Served on /api/mod/summary, which the board lets in from this machine only, like
// every /api/ route that is not /api/peer/.

const { STALE_HOURS } = require('./stands');

const norm = s => String(s || '').replace(/\s+/g, ' ').trim();

// deps: { bridgeDb, router, mailbox, listening, settings, quota }. quota: the last /api/quota answer or null.
// win: the window asking (local_…), or ''.
// A quota answer is stale when a pool of it was due to reset in the past: it describes a window that is over (owner, 4.12.2026: the
// status line showed 82 % from such an answer while Antigravity said 31 %). An answer with no pools (an error) is not usable either.
function staleQuota(q, now) {
  if (!q || !Array.isArray(q.pools)) return true;
  const t = now === undefined ? Date.now() : now;
  return q.pools.some(p => p && p.reset && Date.parse(p.reset) < t);
}

// A window's unread figures, kept until a message is written or the window reads: every session's status line asks three times a minute,
// and a window that has not read for a week made the board read that week each time.
const figures = new Map();
const KEEP_MS = 60000;
function figuresOf({ bridgeDb, mailbox }, win) {
  const cur = mailbox.ownCursor('Claude', win);
  if (cur === null) return { unread: 0, urgent: [], rooms: 0 };       // never read: nothing is counted against it
  const key = cur + ':' + bridgeDb.lastMessageId(), was = figures.get(win);
  if (was && was.key === key && Date.now() - was.at < KEEP_MS) return was.value;
  const box = mailbox.open('Claude', win, win);
  const since = bridgeDb.readAllMessages({ since: cur, brief: true });
  const list = since.filter(box.isUrgent);
  const value = { unread: list.length,
    urgent: list.slice(-3).map(m => ({ id: m.id, from: norm(m.from).slice(0, 24), status: m.status, topic: norm(m.topic).slice(0, 24) })),
    // What was said in its rooms since it last read and is not its mail: a quiet figure for the status line.
    rooms: since.filter(m => box.isForMe(m) && !box.isMail(m) && !box.isMyOwn(m)).length };
  figures.set(win, { key, at: Date.now(), value });
  return value;
}

function summary(deps, win) {
  const { bridgeDb, router, mailbox, listening } = deps;
  const out = { at: new Date().toISOString(), paused: false, window: null, stands: [], helpers: 0, courier: { lastHour: 0, failed: 0 }, quota: null };
  try { out.paused = !!bridgeDb.boardPaused(); } catch (_) {}

  if (/^local_[\w-]+$/.test(String(win || ''))) {
    let unread = 0, urgent = [], rooms = 0;
    try { ({ unread, urgent, rooms } = figuresOf(deps, win)); } catch (_) {}
    out.window = { id: win, name: norm(router.nameOf(win)).slice(0, 60), unread, rooms, urgent, listening: listening(win) };
  }

  try {
    out.stands = bridgeDb.readStands().map(r => ({
      stand: r.stand, holder: norm(router.nameOf(r.holder)).slice(0, 40), mine: !!win && router.same(r.holder, win),
      minutes: Math.max(0, Math.round((Date.now() - Date.parse(r.since)) / 60000)),
      stale: (Date.now() - Date.parse(r.since)) / 3600e3 >= STALE_HOURS, note: norm(r.note).slice(0, 60)
    }));
  } catch (_) {}

  try { out.helpers = bridgeDb.readHelpers().length; } catch (_) {}

  try {
    const db = bridgeDb.getDb();
    const since = new Date(Date.now() - 3600e3).toISOString();
    const rows = db.prepare('SELECT result FROM courier_rings WHERE at > ?').all(since);
    out.courier = { lastHour: rows.length, failed: rows.filter(r => !/^relayed/.test(r.result || '')).length };
  } catch (_) {}

  // The lowest Gemini pool of the signed-in Antigravity account, from the answer /api/quota already holds.
  try {
    const pools = deps.quota && !staleQuota(deps.quota) ? deps.quota.pools : [];
    const gem = pools.filter(p => (p.labels || []).some(l => /^Gemini/i.test(l)) && typeof p.remaining === 'number');
    if (gem.length) {
      const low = gem.reduce((a, b) => (b.remaining < a.remaining ? b : a));
      out.quota = { leftPct: Math.round(low.remaining * 100), reset: low.reset || '' };
      try {
        const hq = require('./helper-quota'), pace = hq.readPace();
        if (pace) out.quota.minToFloor = hq.minToFloor(out.quota.leftPct, pace.rate);
      } catch (_) {}
    }
  } catch (_) {}

  // For a lead with helpers: what to do about their quota, only while it matters (helper-advice.js); the Claude mod puts it in the
  // lead's context. Nothing is pushed, nobody is woken, a lead without helpers hears nothing.
  try {
    if (out.quota && /^local_[\w-]+$/.test(String(win || ''))) {
      const hq = require('./helper-quota'), pace = hq.readPace();
      const rows = (bridgeDb.readHelpers() || []).filter(h => !h.stopped && router.agentOf(h.helper) === 'Gemini');
      const mine = rows.filter(h => router.same(h.lead, win)).map(h => norm(router.nameOf(h.helper)).slice(0, 30));
      let stopAt = 0;
      try { const qp = require('./quota-plans'); stopAt = qp.forAccount('antigravity', deps.quota.account)[qp.poolWindow(out.quota.reset)]; } catch (_) {}
      const text = require('./helper-advice').advice({ left: out.quota.leftPct, stopAt, rate: pace ? pace.rate : 0,
        minToFloor: out.quota.minToFloor, mine, all: rows.length });
      if (text) out.advice = text;
    }
  } catch (_) {}
  return out;
}

module.exports = { summary, staleQuota };
