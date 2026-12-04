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

// The MCP servers the owner keeps out of a session's start (Settings tab): a comma / line separated list of names.
const heldList = text => String(text || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean).slice(0, 60);

// deps: { bridgeDb, router, mailbox, listening, settings, quota }. quota: the last /api/quota answer or null.
// win: the window asking (local_…), or ''.
// A quota answer is stale when a pool of it was due to reset in the past: it describes a window that is over (owner, 4.12.2026: the
// status line showed 82 % from such an answer while Antigravity said 31 %). An answer with no pools (an error) is not usable either.
function staleQuota(q, now) {
  if (!q || !Array.isArray(q.pools)) return true;
  const t = now === undefined ? Date.now() : now;
  return q.pools.some(p => p && p.reset && Date.parse(p.reset) < t);
}

function summary(deps, win) {
  const { bridgeDb, router, mailbox, listening } = deps;
  const out = { at: new Date().toISOString(), paused: false, window: null, stands: [], helpers: 0, courier: { lastHour: 0, failed: 0 }, quota: null, hold: [] };
  try { out.hold = heldList(deps.settings.get('heldMcpServers')); } catch (_) {}
  try { out.paused = !!bridgeDb.boardPaused(); } catch (_) {}

  if (/^local_[\w-]+$/.test(String(win || ''))) {
    let unread = 0, urgent = [];
    try {
      const box = mailbox.open('Claude', win, win);
      const cur = mailbox.ownCursor('Claude', win);
      const list = mailbox.urgentFor('Claude', win, win, cur === null ? Number.MAX_SAFE_INTEGER : cur);
      urgent = list.slice(-3).map(m => ({ id: m.id, from: norm(m.from).slice(0, 24), status: m.status, topic: norm(m.topic).slice(0, 24) }));
      unread = list.length;
      void box;
    } catch (_) {}
    out.window = { id: win, name: norm(router.nameOf(win)).slice(0, 60), unread, urgent, listening: listening(win) };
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
    out.courier = { lastHour: rows.length, failed: rows.filter(r => /^(failed|not found)/.test(r.result || '')).length };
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
      let factor = 1;
      try { factor = deps.settings.planFactor('antigravity'); } catch (_) {}
      const text = require('./helper-advice').advice({ left: out.quota.leftPct, factor, rate: pace ? pace.rate : 0,
        minToFloor: out.quota.minToFloor, mine, all: rows.length });
      if (text) out.advice = text;
    }
  } catch (_) {}
  return out;
}

module.exports = { summary, heldList, staleQuota };
