'use strict';
// When the board stops work on a quota: per account, by its plan (owner, 06.12.2026).
//
// Every session used to be stopped by one figure scaled in "Pro-equivalent per cent", and it was wrong for every
// plan but one. The plans are not linear (the owner's figures):
//   Pro    5 % of the weekly limit is about half an hour of work: enough to finish, commit and push.
//   Max    1 % is enough, even at the end of a 5-hour window.
//   Ultra  the 5-hour windows never bind in practice, and 1 % of the weekly limit closes all the work.
// So each account has a plan and three stop thresholds, in per cent LEFT of that account's own limit as its
// application shows it: the 5-hour (session) window, the weekly one and the monthly one. 0 means that window never
// stops anybody. The owner is alerted at twice the threshold; nobody else hears anything before the stop.
//
// Kept in bridge_config.json -> quotaPlans: { "<kind>:<account>": { plan, session?, weekly?, monthly? } }, kind being
// 'claude' or 'antigravity'. An account with no entry takes the plan chosen before this file existed (claudePlan,
// antigravityPlan), else Pro, and that plan's defaults. The Settings tab edits them as sliders (/api/quota-plans).

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'bridge_config.json');

const PLANS = {
  pro: { label: 'Pro', session: 5, weekly: 5, monthly: 5 },
  max: { label: 'Max', session: 1, weekly: 1, monthly: 1 },
  ultra: { label: 'Ultra', session: 0, weekly: 1, monthly: 1 }
};
const WINDOWS = ['session', 'weekly', 'monthly'];
const MAX_PCT = 50;

const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (_) { return {}; } };
const keyOf = (kind, account) => `${kind === 'claude' ? 'claude' : 'antigravity'}:${String(account || '').trim().toLowerCase()}`;

// The plan an account had before it was given one of its own: the old page-wide choice.
function legacyPlan(kind, cfg) {
  const v = String((cfg || {})[kind === 'claude' ? 'claudePlan' : 'antigravityPlan'] || '').toLowerCase();
  if (/^max/.test(v)) return 'max';
  return PLANS[v] ? v : 'pro';
}

// The plan an application names for the account (Claude's own usage report says "Pro", "Max 20x", "Ultra"): '' when it names none.
function namedPlan(name) {
  const n = String(name || '').toLowerCase();
  return /ultra/.test(n) ? 'ultra' : /max/.test(n) ? 'max' : /pro/.test(n) ? 'pro' : '';
}

// { plan, session, weekly, monthly, set } in force for an account. set: it has an entry of its own.
// reported: the plan the account's application names for it; it decides while the owner has chosen none.
function forAccount(kind, account, cfg, reported) {
  const c = cfg || readConfig();
  const e = ((c.quotaPlans || {})[keyOf(kind, account)]) || null;
  const plan = e && PLANS[e.plan] ? e.plan : (namedPlan(reported) || legacyPlan(kind, c));
  const out = { plan, set: !!e };
  for (const w of WINDOWS) {
    const v = e ? Number(e[w]) : NaN;
    out[w] = Number.isFinite(v) && v >= 0 && v <= MAX_PCT ? v : PLANS[plan][w];
  }
  return out;
}

// One account changed from the page. patch: { plan?, session?, weekly?, monthly? }. A new plan without thresholds
// takes that plan's defaults; patch.reset drops the entry. The file is written whole through a temporary file.
function set(kind, account, patch) {
  if (!String(account || '').trim()) return { error: 'no account named' };
  const p = patch || {};
  const cfg = readConfig();
  const all = Object.assign({}, cfg.quotaPlans || {});
  const key = keyOf(kind, account);
  if (p.reset) delete all[key];
  else {
    const was = all[key] || {};
    const next = Object.assign({}, was);
    if (p.plan !== undefined) {
      const plan = String(p.plan).toLowerCase();
      if (!PLANS[plan]) return { error: 'plan: one of ' + Object.keys(PLANS).join(', ') };
      if (plan !== was.plan) for (const w of WINDOWS) delete next[w];
      next.plan = plan;
    }
    if (!next.plan) next.plan = legacyPlan(kind, cfg);
    for (const w of WINDOWS) {
      if (p[w] === undefined) continue;
      const v = Number(p[w]);
      if (!Number.isFinite(v) || v < 0 || v > MAX_PCT) return { error: `${w}: a per cent from 0 to ${MAX_PCT}` };
      next[w] = Math.round(v * 2) / 2;
    }
    all[key] = next;
  }
  cfg.quotaPlans = all;
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
  return Object.assign({ kind: kind === 'claude' ? 'claude' : 'antigravity', account: String(account).trim() }, forAccount(kind, account, cfg));
}

// For the page: every account the board knows (known: [{ kind, account, note? }]) and every one already set.
function list(known, cfg) {
  const c = cfg || readConfig();
  const seen = new Map();
  for (const k of known || []) if (k && k.account) seen.set(keyOf(k.kind, k.account), { kind: k.kind === 'claude' ? 'claude' : 'antigravity', account: String(k.account).trim(), note: k.note || '' });
  for (const key of Object.keys(c.quotaPlans || {})) {
    if (seen.has(key)) continue;
    const i = key.indexOf(':');
    seen.set(key, { kind: key.slice(0, i), account: key.slice(i + 1), note: '' });
  }
  return { plans: PLANS, windows: WINDOWS, max: MAX_PCT,
    accounts: [...seen.values()].map(a => Object.assign(a, forAccount(a.kind, a.account, c, a.note), { defaults: PLANS[forAccount(a.kind, a.account, c, a.note).plan] })) };
}

// 0 nothing, 1 the owner is alerted (twice the threshold), 2 stop. A threshold of 0 never acts.
function level(left, threshold) {
  const t = Number(threshold) || 0;
  if (!(t > 0)) return 0;
  return left <= t ? 2 : left <= t * 2 ? 1 : 0;
}

// Which window an Antigravity pool is, by how far off its reset is: within a day a session (5-hour) one, within
// eight days a weekly one, further off a monthly one.
function poolWindow(reset) {
  const off = reset ? Date.parse(reset) - Date.now() : 0;
  return off > 8 * 24 * 3600e3 ? 'monthly' : off > 24 * 3600e3 ? 'weekly' : 'session';
}

module.exports = { PLANS, WINDOWS, MAX_PCT, forAccount, set, list, level, legacyPlan, namedPlan, poolWindow };
