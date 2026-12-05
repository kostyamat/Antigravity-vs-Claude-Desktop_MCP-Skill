'use strict';
// Whom a helper's post is for, when the helper did not say.
//
// A helper (an Antigravity window paired with a Claude lead) answers its lead and is
// expected to address it. It regularly does not: it names its own room, writes to "all",
// leaves out replyTo — and the lead's watchman, which wakes a window only for mail
// addressed to it, never fires. The lead sat waiting while the helper had answered its
// question within ten seconds (owner, 18.11: qf_sysapps_repair, #6227 answered by #6228
// "to: all", no replyTo; "Antigravity does this regularly").
//
// So a helper's post in its pair room that names nobody goes to whoever is waiting for it: the
// session whose question to this helper is still open - its lead, or another session that asked it
// by its id - and becomes the reply to that question, addressed to the very window that asked
// (owner, 06.12.2026: a helper woken late no longer knew whom to answer). With no open question it
// goes to its lead. A post that names an addressee, replies to something, or goes to another room
// or the Square is left as the helper wrote it.

// boss: { lead, room } of this helper (router.leadOf); mine: the helper's window;
// toSession / replyTo: what the helper gave; namedRoom: the room it named ('' for none);
// roomName: the pair room's name; recent: the latest messages of the pair room and those to and
// from this helper anywhere, oldest first: { id, fromSession, toSession, status }.
function toLead({ boss, mine, toSession, replyTo, namedRoom, square, roomName, recent, same }) {
  if (!boss || !boss.lead || square === true) return null;
  if (String(toSession || '').trim() && String(toSession).trim() !== 'all') return null;
  if (replyTo) return null;
  const named = String(namedRoom || '').trim();
  if (named && named !== boss.room && named !== String(roomName || '')) return null;
  const eq = same || ((a, b) => a === b);
  let question = null;
  for (const m of recent || []) {
    if (eq(m.fromSession, mine)) question = null;                       // the helper spoke after it
    else if (m.status !== 'question') continue;
    else if (eq(m.toSession, mine)) question = m;                        // asked by its id, by its lead or by anybody else
    else if (eq(m.fromSession, boss.lead) && (!m.toSession || m.toSession === 'all')) question = m;   // the lead, to the pair room
  }
  return { toSession: question ? question.fromSession : boss.lead, replyTo: question ? question.id : null };
}

// The question a reply answers, quoted in the parent's own words, for a reply that quotes nothing: the asker reads
// what it asked beside the answer, however late the answer comes. '' when the reply already quotes, or there is no text.
function quoteOf(parentText, replyText) {
  if (/^\s*>/m.test(String(replyText || ''))) return '';
  const line = String(parentText || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^>/.test(l))[0] || '';
  if (!line) return '';
  return '> ' + (line.length > 200 ? line.slice(0, 200).replace(/\s+\S*$/, '') + '…' : line) + '\n\n';
}

module.exports = { toLead, quoteOf };
