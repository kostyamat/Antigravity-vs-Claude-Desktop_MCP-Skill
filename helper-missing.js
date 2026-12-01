'use strict';
// A message for a helper that Antigravity does not know.
//
// "Antigravity answered 404: trajectory not found" was written to the log and nothing else: the message was lost, the
// retry "on its own model" asked the same missing conversation again, and the sender never learned that its helper
// could not hear it (three helpers in a day, one of them after an account switch: the conversation is still in
// ~/.gemini/antigravity/brain, but the application signed in to the other account does not list it).
//
// Two cases, told apart by the folder of conversations (antigravity-gone.js):
//   * the folder is gone  -> the conversation was deleted. The board's sweep (board-ui.js, every minute) ends the pair and tells
//     the lead; nothing is said twice here.
//   * the folder is there -> the application does not list it on this account (or has not loaded it). The sender is told once
//     per half hour, in plain words, with what to do. A quiet `fyi`: it wakes nobody.

const THROTTLE_MS = 30 * 60e3;
const told = new Map();

const short = id => String(id || '').slice(0, 8);

// Pure: what the sender reads.
function text(convId, rec, why) {
  const n = rec && rec.id ? `Your message #${rec.id}` : 'Your message';
  return `Board: ${n} was NOT delivered: Antigravity does not know the conversation ${short(convId)}… (${String(why || 'not found').slice(0, 80)}). ` +
    'Its folder is still on this machine, so it most likely belongs to the other Antigravity account (sign in to that account again) ' +
    'or was not loaded yet. If the helper is not needed: set_helper({ start: true, task, brief }) opens a new one.';
}

// deps: { bridgeDb, gone(id) -> true|false|null, now() }. Returns what it did: 'deleted' | 'told' | 'throttled' | 'nobody'.
function report(convId, rec, why, deps) {
  const gone = deps.gone ? deps.gone(convId) : null;
  if (gone === true) return 'deleted';
  const now = (deps.now || Date.now)();
  if (told.has(convId) && now - told.get(convId) < THROTTLE_MS) return 'throttled';
  if (!rec || !rec.fromSession || /^human\//.test(String(rec.fromSession)) || rec.fromSession === 'supervisor/board') return 'nobody';
  told.set(convId, now);
  deps.bridgeDb.addMessage({ ts: new Date(now).toISOString(), from: 'Supervisor', fromSession: 'supervisor/board', room: rec.room || '',
    to: rec.from || 'all', toSession: rec.fromSession, replyTo: rec.id || null, topic: 'helper-missing', priority: 'fyi', status: 'info',
    progress: '', file: null, readBy: [], message: text(convId, rec, why) });
  try { if (rec.room) deps.bridgeDb.touchRoom(rec.room); } catch (_) {}
  return 'told';
}

const forget = () => told.clear();

module.exports = { report, text, forget, isMissing: msg => /answered 404|not_found|trajectory not found/i.test(String(msg || '')) };
