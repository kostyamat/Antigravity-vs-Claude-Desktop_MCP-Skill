'use strict';
// Which urgent messages are still pending for a window. One rule, used by the
// MCP banner, the get_messages header and the session-start brief (which calls
// this file from Python).
//
// A P0 is pending for a window when it is a recipient (delivery.js, the one rule), the P0 is not its own, it has not read past
// it nor answered it, and it is less than P0_TTL_HOURS old (a banner that never clears teaches everyone to ignore it).

const P0_TTL_HOURS = 24;

function pendingP0(opts) {
  const { board, agent, myWindow, cursor } = opts;
  const delivery = require('./delivery');
  const now = Date.now();
  const lower = set => new Set([...(set || [])].map(x => String(x).trim().toLowerCase()));
  const win = lower(myWindow);
  const list = board || [];
  // Answered by this window (a reply to it from any of its names): no longer pending, whatever its cursor says
  // (13.12.2026: a P0 answered the day before still showed as unread).
  const answered = new Set(list.filter(m => m.replyTo && win.has(String(m.fromSession || '').trim().toLowerCase())).map(m => Number(m.replyTo)));
  return list.filter(m => {
    if (m.priority !== 'P0') return false;
    if ((m.id || 0) <= (cursor || 0)) return false;
    if (now - new Date(m.ts).getTime() > P0_TTL_HOURS * 3600e3) return false;
    if (m.from === agent && win.has(String(m.fromSession || '').trim().toLowerCase())) return false;
    if (answered.has(Number(m.id))) return false;
    return delivery.receives(m, win, opts.deps);       // the one rule of who receives it (delivery.js)
  });
}

// What the session-start brief needs for one window: how many P0 are pending for it,
// which, and its read cursor (so the brief counts unread from the same place).
function stateFor(agent, session, canonical) {
  const bridgeDb = require('./bridge-db');
  const router = require('./room-routing').createRouter(bridgeDb, require('./cards'));
  const ids = [session, canonical].filter(Boolean);
  const myWindow = new Set(ids), myLine = new Set(ids);
  for (const s of ids) {
    for (const a of bridgeDb.resolveSessionAliases(s, { agent, lines: false })) myWindow.add(a);
    for (const a of bridgeDb.resolveSessionAliases(s, { agent })) myLine.add(a);
  }
  const cursor = session ? bridgeDb.getCursor(agent, session) : bridgeDb.getCursor(agent);
  const board = bridgeDb.readAllMessages().filter(m => m.id > Math.max(0, cursor));   // a reply to a pending P0 comes after it
  const list = pendingP0({ board, agent, myWindow, myLine, cursor, roomAdmits: router.roomAdmits });
  return { count: list.length, ids: list.map(m => m.id), cursor };
}

module.exports = { pendingP0, stateFor, P0_TTL_HOURS };

// CLI for the Python session-start brief (session-brief.js asks the same in one process):
//   node p0.js <agent> <sessionId> [canonicalId]  ->  {"count":N,"ids":[…],"cursor":N}
if (require.main === module) {
  try {
    const [agent, session, canonical] = process.argv.slice(2);
    process.stdout.write(JSON.stringify(stateFor(agent, session, canonical)));
  } catch (e) {
    process.stdout.write(JSON.stringify({ count: 0, ids: [], error: e.message }));
  }
}
