'use strict';
// What a lead needs to decide for itself about its helpers' quota (owner, 28.11.2026: «Claude can see its helper's quota
// directly and needs no hooks, hacks and shooting from the bridge: it can work out whether the next task fits, stop the
// helper in time for me to switch the account, and not go round asking it to continue where it stopped»).
//
// The bridge measures the pace (quota-watch.js keeps it in bridge_config.json → geminiPace) and shows the figures;
// the lead stops and resumes its helper with set_helper({ helper, stop / resume }) and judges the rest.

const fs = require('fs');
const path = require('path');

const FLOOR = 5;                 // per cent: what the pace is counted down to when a lead is shown how long is left
const FRESH_MS = 30 * 60e3;      // a pace measured longer ago than this says nothing about now

const readCfg = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'bridge_config.json'), 'utf8')) || {}; } catch (_) { return {}; } };

// The measured pace, or null: { rate: per cent a minute, left, at, reset, account }.
function readPace(cfg) {
  const p = (cfg || readCfg()).geminiPace;
  return p && p.rate > 0 && Date.now() - Date.parse(p.at) < FRESH_MS ? p : null;
}

// Minutes until `left` per cent reaches the floor at `rate` per cent a minute; null when it is not falling.
const minToFloor = (left, rate) => (rate > 0 && left > FLOOR ? Math.round((left - FLOOR) / rate) : null);

const human = min => min == null ? '' : min < 90 ? `${min} min` : `${(min / 60).toFixed(1)} h`;
const mask = acc => String(acc || '').replace(/^(.{2})[^@]*(@.*)$/, '$1…$2');

// The report: pools with what is left, when each resets, the pace and what it means, and the lead's helpers with their state.
// q: antigravity-quota.read() → { account, pools: [{ remaining 0..1, reset, labels }] }; helpers: [{ name, helper, state, stopped }].
function report(q, helpers, opts) {
  const o = opts || {};
  const pace = readPace(o.cfg);
  const lines = [`Antigravity quota${q && q.account ? ' (account ' + mask(q.account) + ')' : ''}${o.plan ? `, plan ${o.plan.plan}` : ''}:`];
  const pools = (q && q.pools) || [];
  const gem = pools.filter(p => (p.labels || []).some(l => /^Gemini/i.test(l)) && typeof p.remaining === 'number');
  const low = gem.length ? gem.reduce((a, b) => (b.remaining < a.remaining ? b : a)) : null;
  for (const p of pools) {
    const left = Math.round(p.remaining * 100);
    const names = (p.labels || []).slice(0, 3).join(', ') + ((p.labels || []).length > 3 ? ' …' : '');
    const mins = p === low && pace ? minToFloor(left, pace.rate) : null;
    const reset = p.reset ? ` resets ${p.reset.slice(11, 16)}Z${Date.parse(p.reset) > Date.now() ? ' (in ' + human(Math.round((Date.parse(p.reset) - Date.now()) / 60000)) + ')' : ''}` : '';
    lines.push(`- ${names}: ${left} % left,${reset}` + (mins != null ? `; spending ${pace.rate} % a minute, about ${human(mins)} to the ${FLOOR} % floor` : ''));
  }
  if (!pools.length) lines.push('- no figure (is Antigravity running?)');
  if (low && !pace) lines.push('Pace: not measured now (nobody is spending it, or it was measured over half an hour ago).');
  const stops = o.plan ? `at this account's thresholds: 5-hour ${o.plan.session} %, weekly ${o.plan.weekly} %, monthly ${o.plan.monthly} % left (0 = never)` : 'at the thresholds of this account\'s plan';
  lines.push(`The board stops helpers by itself only ${stops}, and tells you once when it does. Before that it is yours: see how much the next task needs against ` +
    'the pace above, stop your helper with set_helper({ helper, stop: true, why }) while the owner can still switch the account, ' +
    'and set_helper({ helper, resume: true }) goes on from where it stopped.');
  if (helpers && helpers.length) {
    lines.push('Your helpers:');
    for (const h of helpers) lines.push(`- "${h.name}" [${h.helper}]: ${h.stopped ? 'STOPPED by you ' + h.stopped.at.slice(11, 16) + 'Z' + (h.stopped.why ? ' (' + h.stopped.why + ')' : '') : h.state || 'idle'}`);
  }
  return lines.join('\n');
}

module.exports = { readPace, minToFloor, report, FLOOR };
