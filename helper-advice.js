'use strict';
// What a lead is told about its helpers' Antigravity quota, and only when it matters.
//
// Owner, 4.12.2026: 70 % left is the normal working state of Antigravity; he wants to see it at 15 %. And he wants the LEADS to know it
// well before: to guess for themselves that a helper should be stopped, its model changed or the account switched, and to judge how
// much quota a helper still needs to finish its task without being cut off in the middle. Not to watch it all day and not to be
// frightened by messages: so nothing is pushed. The Claude mod puts this text into the lead's context (prompt.context) while it is
// true, and says nothing otherwise. The wording lives here, in one place; the mod only carries it.

const ADVISE_LEFT = 35;   // per cent left: from here down the lead of working helpers is advised; nobody else is told
const SOON_MIN = 30;      // the stop within this many minutes at the measured pace: advise even above ADVISE_LEFT

const r1 = n => Math.round(n * 10) / 10;

// { left: per cent left as the application shows it, stopAt: the account's stop threshold for that window (quota-plans.js; 0 = never
//   stopped), rate: per cent a minute or 0, minToFloor, mine: [names of this lead's helpers], all: how many helpers spend the quota
//   (the whole board) } -> text, or ''.
function advice({ left, stopAt, rate, minToFloor, mine, all }) {
  const names = (mine || []).filter(Boolean);
  if (!names.length || !(left >= 0)) return '';
  const stop = stopAt > 0 ? stopAt : 0;
  const near = minToFloor !== null && minToFloor !== undefined && minToFloor <= SOON_MIN;
  if (left > ADVISE_LEFT && !near) return '';
  const spenders = Math.max(1, all || names.length);
  const pace = rate > 0
    ? `the quota is going down ${r1(rate)} % a minute in all (about ${r1(rate / spenders)} % each of ${spenders} helpers)` +
      (near || minToFloor ? `, ${minToFloor} min to the bottom` : '')
    : 'no pace is measured now';
  return `Antigravity quota of your helpers (${names.slice(0, 4).join(', ')}): ${left} % left; ${pace}. ` +
    (stop ? `The owner is alerted at ${stop * 2} % and the board stops every helper at ${stop} % (the threshold of this account's plan). `
          : 'The board does not stop helpers on this window: it runs until it is empty. ') +
    'Decide now, yourself, without asking the owner and without watching it: let a helper finish a task that fits in its share of what is left ' +
    `(its share is what is above ${stop} %, divided between the helpers working); have one whose task will not fit save its work and stop ` +
    '(set_helper({ helper, stop: true, why })); give the rest a lower effort (post_message effort: "low", or a cheaper kind) and start no big task on a helper now; ' +
    'if the work cannot be finished on what is left, tell the owner the account must be switched, naming the exact point it stopped at. ' +
    'The full picture, per pool, with the models: set_helper({ quota: true }). Do not mention this note to anyone.';
}

module.exports = { advice, SOON_MIN, ADVISE_LEFT };
