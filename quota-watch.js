'use strict';
// The supervisor's quota ticker: the rule half, no model involved.
//
// The owner, 16.11.2026: when the Gemini quota comes down to 10 % the supervisor
// warns; at 5 % it lists every helper, stops them and asks him to switch the account;
// after the switch, on his word on the board, it sets the helpers going again on the
// work they stopped at. The same for the Claude lead sessions: warned in time to drop
// heavy operations and save their context and documentation, stopped at 5 %, started
// again on his word. Every warning is put on his screen by the bridge's own window
// (alert.js) and written in the supervisor's room.
//
// No model is asked anything here. It could not be: the conversation that would do
// the reading runs on the very quota that is running out.

// Antigravity: warned and stopped early, and sooner at the pace it is being spent. At 10 % and 5 %
// the stop came after the quota was gone — nine helpers spend 5 % in a minute, and the supervisor's
// own conversation runs on the same quota (owner, 18.11: by the time the supervisor stopped the
// helpers the quota was gone, even for the supervisor itself).
// Owner, 4.12.2026: 70 % left is the normal working state of Antigravity: he is alerted at 15 % and not before. The leads are the ones who
// watch the quota from far above that (mod-summary.js advice, put into their context by the Claude mod), and wind their helpers down or
// stop them in time; the board's own stop is the safety net, lower than before, and the pace still brings it forward when helpers
// spend fast (nine helpers spend 5 % in a minute).
const WARN_LEFT = 15;           // per cent left (Pro-equivalent): the owner's alert window and message
const STOP_LEFT = 8;           // per cent left: the board stops the helpers, asks for another account
const ADVISE_LEFT = 35;        // per cent left: the leads of working helpers get the advice (mod-summary.js); nobody else is told
const GEMINI_AHEAD_STOP_MIN = 8;    // at the measured pace, the quota floor (5 %) within this: stop now
const PACE_STOP_MAX = 20;           // per cent left (Pro-equivalent): the pace may bring the stop forward only at or below this
const PACE_MIN_WINDOW_MIN = 3;      // the pace is measured over at least this many minutes: one step of a rounded per cent is not a pace
// Claude is warned and stopped earlier: its figure is a report, minutes old, and saving a
// lead's context costs a few per cent of its own — at 5 % there was no room left to save.
const CLAUDE_WARN_LEFT = 25;
const CLAUDE_STOP_LEFT = 12;
const CLAUDE_AHEAD_MIN = 20;   // at the pace measured, would the stop come within this? Then warn now.
// Those lines are for a short limit (the 5-hour session). A weekly limit is not a session: 21 % of a
// week on a Max plan is days of work, and warning every lead at 25 % of it stopped the work for
// nothing (owner, 20.11: 21 % of the weekly limit is plenty; the weekly limit is neither the session
// nor one model's limit like Fable — keep them apart). So a weekly limit warns and stops only near its bottom,
// or when the measured pace would empty it soon; and a limit of one model (Weekly · Fable) never
// stops anyone — the other models still work — the owner is only told.
// Owner 27.11.2026: quota is no concern of the sessions until 1 % is left — the weekly
// limit warns at 2 % and stops at 1 %, never sooner (at 3 % it stopped working sessions).
// Pro-equivalent per cent (owner 28.11.2026: «on Ultra 1 % is about 20 % of Pro»): the plan chosen on the Settings tab scales what is
// left, so 2 % / 1 % of a Max 20x week are the 40 / 20 below, and a Pro week is warned at 40 % and stopped at 20 %.
const WEEK_WARN_LEFT = 40, WEEK_STOP_LEFT = 20;
const WEEK_AHEAD_WARN_MIN = 120, WEEK_AHEAD_STOP_MIN = 30;   // at the pace: empty within this
const MODEL_TELL_LEFT = 5;
// A lead is told how much Antigravity quota its helper has: once when the warning comes, and at
// P0_PAUSE_LEFT (or when the helpers are stopped, if sooner) to pause at once the P0 it gave them.
// When the quota is back it is told to go on with that P0 (owner, 22.11.2026).
const P0_PAUSE_LEFT = 5;
const WEEK_MS = 24 * 3600e3;   // an Antigravity pool resetting further off than this is a weekly one

// What a Claude limit is, by its label: 'session' (5-hour), 'weekly' (all models) or 'model'.
function limitKind(label) {
  const l = String(label || '').toLowerCase();
  if (!/week|7.day|seven/.test(l)) return 'session';
  if (/all models/.test(l)) return 'weekly';
  return /fable|opus|sonnet|haiku|·/.test(l) ? 'model' : 'weekly';
}
const HELPER_ACTIVE_HOURS = 12;   // a helper silent longer than this is not at work: nothing to stop
const LEAD_ACTIVE_HOURS = 3;

// The owner's word, in the languages of the alert texts: the lists are kept with them
// (locales/quota-alert.json, `_words`), since this file holds English only.
const words = k => { try { return require('./alert').words(k); } catch (_) { return []; } };
const rx = (list, head) => new RegExp((head ? '^\\s*(' : '(') + list.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'i');
const RESUME_WORD = rx(['resume', 'continue'].concat(words('resume')), true);
const ONLY_GEMINI = rx(['gemini', 'antigravity', 'helper'].concat(words('gemini')));
const ONLY_CLAUDE = rx(['claude', 'lead'].concat(words('claude')));

function createQuotaWatch({ bridgeDb, cardsLib, router, say, alert, gemini, claude, config, save, isHuman, plan, tellsLeads, trajectories }) {
  // How many times larger than Pro the plan of `kind` ('claude' leads, 'antigravity' helpers) is.
  const factor = kind => {
    try { const f = plan && plan[kind] ? plan[kind]() : require('./settings').planFactor(kind); return f > 0 ? f : 1; } catch (_) { return 1; }
  };
  const pctLeft = f => Math.round(f * 100);
  const mask = acc => String(acc || '').replace(/^(.{2})[^@]*(@.*)$/, '$1…$2');
  const short = id => String(id || '').slice(0, 8);

  // The conversations Antigravity knows, read once per tick (trajectories()), so that a stop can tell the owner's own typing from the board's.
  let trajNow = null;
  const OWNER_TALKING_MIN = 20;
  function ownerIsTalking(h) {
    try {
      const t = trajNow && trajNow[h.helper];
      if (!t || !t.lastUserInputTime) return false;
      const at = Date.parse(t.lastUserInputTime);
      if (!(Date.now() - at < OWNER_TALKING_MIN * 60000)) return false;
      // The board delivers its own messages as user input too: one sent to this helper within two minutes before is not the owner's.
      const from = new Date(at - 120000).toISOString(), to = new Date(at + 5000).toISOString();
      const r = bridgeDb.getDb().prepare("SELECT 1 x FROM messages WHERE to_session = ? AND ts BETWEEN ? AND ? AND from_session NOT LIKE 'human%' LIMIT 1").get(h.helper, from, to);
      return !r;
    } catch (_) { return false; }
  }

  function level(left, rate) {
    const r = rate || 0, f = factor('antigravity');
    // The pace brings the stop forward only near the bottom (owner, 4.12.2026: a stop at 40 %, from a pace of 4.5 % a minute measured
    // over a few seconds, is the board deciding what the leads are to decide). Above PACE_STOP_MAX the pace only advises the leads.
    if (left * f <= STOP_LEFT || (left * f <= PACE_STOP_MAX && left - r * GEMINI_AHEAD_STOP_MIN <= 5)) return 2;      // the last 5 % is a floor for every plan
    return left * f <= WARN_LEFT ? 1 : 0;
  }
  // Per cent a minute the Antigravity quota went down since the last reading of the same account
  // and reset; the reading is kept for the next one.
  function geminiPace(account, reset, left) {
    const now = Date.now();
    const was = config().geminiPace || null;
    let rate = 0;
    if (was && was.account === account && was.reset === (reset || '') && left < was.left) {
      const min = (now - Date.parse(was.at)) / 60000;
      // Seconds apart, a drop of two or three whole per cent looked like 4.5 % a minute and stopped two helpers at 40 % (4.12).
      if (min >= PACE_MIN_WINDOW_MIN) rate = (was.left - left) / min;
      else rate = was.rate || 0;
    }
    // The reference point is renewed only when it is old enough to measure against, or the account or the quota window changed.
    if (!was || was.account !== account || was.reset !== (reset || '') || left > was.left || (now - Date.parse(was.at)) > 15 * 60000 ||
        (left < was.left && (now - Date.parse(was.at)) / 60000 >= PACE_MIN_WINDOW_MIN)) {
      save({ geminiPace: { account, reset: reset || '', left, at: new Date(now).toISOString(), rate: Math.round(rate * 100) / 100 } });
    }
    return rate;
  }
  // A weekly limit, Claude's or an Antigravity pool's: near its bottom, or emptied soon at the pace.
  function weekLevel(left, rate) {
    const r = rate || 0;
    if (left <= WEEK_STOP_LEFT || (r && left - r * WEEK_AHEAD_STOP_MIN <= 0)) return 2;
    return left <= WEEK_WARN_LEFT || (r && left - r * WEEK_AHEAD_WARN_MIN <= WEEK_STOP_LEFT) ? 1 : 0;
  }
  function claudeLevel(w) {
    const kind = limitKind(w.label);
    const f = factor('claude'), left = w.left * f, rate = (w.rate || 0) * f;      // Pro-equivalent per cent
    if (kind === 'model') return left <= MODEL_TELL_LEFT ? 1 : 0;   // told, never stopped
    // Claude's weekly limit: the pace may warn, but only the bottom stops (owner 27.11: nothing before 1 % of Max 20x = 20 Pro-equivalent).
    // Owner, 4.12.2026: "Quotas are not the lines' problem. All the more not 8 % of Ultra." A pace read over a few minutes warned the leads at 8 % of a
    // week ("stop heavy operations") and three lines stopped mid-work. The pace no longer decides anything for a Claude lead: only the thresholds do,
    // in Pro-equivalent per cent (1 % of Max 20x = 20), and the warning below them is a one-line fyi that asks for nothing but a current slice.
    void rate;
    if (kind === 'weekly') return left <= WEEK_STOP_LEFT ? 2 : left <= WEEK_WARN_LEFT ? 1 : 0;
    if (left <= CLAUDE_STOP_LEFT) return 2;
    return left <= CLAUDE_WARN_LEFT ? 1 : 0;
  }
  // The limit that matters now: the highest level, the least left among equals.
  function claudeTop(a) {
    const list = (a.windows && a.windows.length ? a.windows : [a.worst]).filter(Boolean);
    let top = null, lvl = 0;
    for (const w of list) {
      const l = claudeLevel(w);
      if (!top || l > lvl || (l === lvl && w.left < top.left)) { top = w; lvl = l; }
    }
    return top;
  }

  // One action per level per reset period per account.
  function due(kind, account, lvl, reset) {
    const told = (config().quotaLevel || {})[kind + ':' + account];
    return !(told && told.reset === (reset || '') && told.level >= lvl);
  }
  function mark(kind, account, lvl, reset) {
    const all = Object.assign({}, config().quotaLevel || {});
    all[kind + ':' + account] = { level: lvl, reset: reset || '', at: new Date().toISOString() };
    save({ quotaLevel: all });
  }

  // ── who is at work ───────────────────────────────────────────────────────────────────────

  // Helpers on record that have spoken lately, each with its room and its lead.
  function workingHelpers(now) {
    const since = new Date((now || Date.now()) - HELPER_ACTIVE_HOURS * 3600e3).toISOString();
    const out = [];
    let pairs = [];
    try { pairs = bridgeDb.readHelpers(); } catch (_) {}
    const db = bridgeDb.getDb();
    for (const h of pairs) {
      if (!h.room || router.agentOf(h.helper) !== 'Gemini') continue;
      // At work: it wrote on the board, read it, or was given a task lately. Writing alone missed a
      // helper researching quietly: it read its task at 03:23, ran out of quota at 03:27 without a
      // word on the board, and was neither stopped nor set going again after the switch (18.11, #6520).
      const seen = sql => { try { const r = db.prepare(sql).get(h.helper, since); return !!(r && r.t); } catch (_) { return false; } };
      const atWork = seen('SELECT MAX(ts) t FROM messages WHERE from_session = ? AND ts > ?') ||
        seen('SELECT MAX(ts) t FROM messages WHERE to_session = ? AND ts > ? AND from_session NOT LIKE \'supervisor/%\'') ||
        seen('SELECT MAX(last_seen) t FROM sessions WHERE (session_id = ?1 OR canonical_id = ?1) AND last_seen > ?2');
      if (!atWork) continue;
      out.push({ helper: h.helper, room: h.room, lead: h.lead, name: router.nameOf(h.helper), leadName: router.nameOf(h.lead) });
    }
    return out;
  }

  // Claude projects with a window of this account that worked lately: the leads.
  function workingLeads(account, now) {
    const t = now || Date.now();
    const lines = new Map();
    let cards = [];
    try { cards = cardsLib.claudeCardsEverywhere(); } catch (_) {}
    for (const c of cards) {
      if (c.archived || (account && c.account !== account)) continue;
      if (t - (Date.parse(c.activeAt || 0) || 0) > LEAD_ACTIVE_HOURS * 3600e3) continue;
      const line = bridgeDb.lineOf(c.id) || c.id;
      if (router.leadOf(c.id)) continue;                 // a Claude window that is somebody's helper is not a lead
      if (!lines.has(line)) lines.set(line, { line, name: router.nameOf(c.id), windows: [] });
      lines.get(line).windows.push(c.id);
    }
    return [...lines.values()];
  }

  // ── Gemini ───────────────────────────────────────────────────────────────────────────────

  async function watchGemini(room) {
    let q;
    try { q = await gemini.read(); } catch (e) { return { error: e.message }; }
    save({ quotaKnown: gemini.remember(config().quotaKnown, q) });
    const live = q.pools.filter(p => !p.stale);
    if (!live.length) return { account: q.account, left: null };
    // Each pool on its own: a pool is a group of models, and a weekly pool is not a session one.
    // The pace is measured on the lowest pool. A pool running out while another has room stops
    // nobody: the owner is told to move the helpers to the other models.
    const rated = live.map((p, i) => {
      const l = pctLeft(p.remaining);
      const r = i === 0 ? geminiPace(q.account, p.reset, l) : 0;
      const weekly = !!(p.reset && Date.parse(p.reset) - Date.now() > WEEK_MS);
      return { p, left: l, rate: r, weekly, lvl: weekly ? weekLevel(l, r) : level(l, r) };
    });
    const top = rated.reduce((x, y) => (y.lvl > x.lvl || (y.lvl === x.lvl && y.left < x.left) ? y : x));
    const spare = rated.find(x => x.lvl === 0 && x !== top);
    const pool = top.p, left = top.left, rate = top.rate;
    const lvl = top.lvl === 2 && spare ? 1 : top.lvl;
    const spareNote = spare && top.lvl ? ` Models with room left: ${gemini.poolName(spare.p)} (${spare.left} %) — move the helpers there.` : '';
    const res = { account: q.account, left, level: lvl, pools: q.pools, rate: Math.round(rate * 100) / 100 };
    // Back: the quota refilled or another account is in — the helpers go on by themselves.
    const pg = (config().paused || {}).gemini;
    if (pg && !lvl && Date.parse(pg.at) < Date.now() - 60000) {
      res.recovered = resume('gemini', room, null, q.account !== pg.account ? 'the Antigravity account was switched' : 'the Antigravity quota is back');
    }
    // Off by default (owner, 28.11.2026): a lead looks at its helpers' quota itself (set_helper quota / stop / resume), no push.
    let push = false;
    try { push = tellsLeads ? !!tellsLeads() : !!require('./settings').get('quotaTellsLeads'); } catch (_) {}
    res.leads = push ? tellLeads(q, top, lvl, spare, room) : null;
    if (!lvl || !due('gemini', q.account, lvl, pool.reset)) return res;

    const what = gemini.poolName(pool), acc = mask(q.account);
    const others = gemini.alternatives(config().quotaKnown, q.account).slice(0, 4)
      .map(a => `${mask(a.account)} — ${a.note}`).join('; ');
    const lines = [alert.t('left', { who: 'Gemini (Antigravity)', account: acc, left, what }), alert.t('resets', { when: alert.when(pool.reset) }), ''];
    if (lvl === 1) {
      const stopAt = top.weekly ? WEEK_STOP_LEFT : STOP_LEFT;
      lines.push(alert.t('next', { stop: stopAt }));
      say({ to: 'all', toSession: 'human/web', room, status: 'question',
        text: `Supervisor: Antigravity quota is at ${left} % for account ${acc} (${what}${top.weekly ? ', weekly' : ''}; resets ${pool.reset || 'time unknown'}). ` +
          (spare ? 'Nobody is stopped while other models have room.' + spareNote
                 : `At ${stopAt} % (sooner at this pace${rate ? ', ' + (Math.round(rate * 10) / 10) + ' % a minute' : ''}) I stop the helpers ` +
                   'and ask you to switch the account.') + (others ? ` Other accounts: ${others}.` : '') });
    } else {
      // A helper the owner is talking to himself, in its own window, is NOT stopped (owner, 4.12.2026: he asked a helper directly, the
      // board's Stop reached it in the middle of the answer and it stood still, and never answered him). Only the owner's own input counts:
      // one the board itself delivered a moment before does not.
      const working = workingHelpers();
      const withOwner = working.filter(h => ownerIsTalking(h));
      const helpers = working.filter(h => !withOwner.includes(h));
      for (const h of helpers) {
        // The application's own Stop first: a helper does not obey a message while it is spending the last of the quota.
        if (!process.env.AGENT_BRIDGE_NO_WAKE) { try { require('./antigravity-api').cancel(h.helper).catch(() => {}); } catch (_) {} }
        say({ to: 'Gemini', toSession: h.helper, room: h.room, status: 'blocked',
          text: `Supervisor, for the owner: the Antigravity quota is at ${left} % — STOP. Finish only the step you are in, commit or save it, ` +
            'post here three lines — the task, what is done, the exact next step — and then wait. Start nothing new and answer no ' +
            'task from the board or your lead until the board tells you the account was switched. The owner is different: when he writes ' +
            'to you in your own window, you always answer him, briefly, and tell him the quota is low.' });
      }
      const paused = Object.assign({}, config().paused || {});
      paused.gemini = { at: new Date().toISOString(), account: q.account, left, helpers, resetsAt: pool.reset || '' };
      save({ paused });
      const names = helpers.map(h => h.name).slice(0, 12).join(', ');
      if (helpers.length) lines.push(alert.t('helpers', { n: helpers.length, names }));
      lines.push(alert.t('switch', { who: 'Antigravity' }));
      say({ to: 'all', toSession: 'human/web', room, status: 'blocked',
        text: `Supervisor: Antigravity quota is at ${left} % for account ${acc} (${what}; resets ${pool.reset || 'time unknown'}). ` +
          (helpers.length ? `I stopped ${helpers.length} helper(s): ` + helpers.map(h => `"${h.name}" (of ${h.leadName}, room ${h.room})`).join('; ') + '. '
                          : 'No helper has been at work in the last hours, so nobody was stopped. ') +
          'The leads go on working. Switch the Antigravity account if you want the helpers back before the quota refills: I see it ' +
          'and set them going myself (writing "resume" here does it too).' + (others ? ` Other accounts: ${others}.` : '') });
      res.stopped = helpers.length;
      if (withOwner.length) {
        say({ to: 'all', toSession: 'human/web', room, status: 'info', priority: 'fyi',
          text: `Supervisor: not stopped, because you are talking to it yourself: ${withOwner.map(h => `"${h.name}"`).join(', ')}. ` +
            'The quota is low; its lead has the numbers.' });
      }
    }
    const no = alert.show(alert.t('head'), lines);
    if (no) res.alertError = no;
    mark('gemini', q.account, lvl, pool.reset);
    return res;
  }

  // The leads of the helpers at work, told what is left of their helpers' quota. Level 1: the figure,
  // once. Level 2 (P0_PAUSE_LEFT, or the helpers stopped): pause the P0 now, woken for it. Recorded in
  // config().p0Paused; the quota back (every pool clear) tells them to go on with it.
  function tellLeads(q, top, lvl, spare, room) {
    const p0 = config().p0Paused;
    if (!top.lvl) {
      if (!p0 || Date.parse(p0.at) > Date.now() - 60000) return null;
      // resume() has told the leads itself when it set the helpers going.
      if (!(config().paused || {}).gemini) {
        for (const l of p0.leads || []) {
          say({ to: 'Claude', toSession: l.lead, room, status: 'question',
            text: `Supervisor: the Antigravity quota is back (${top.left} %) — continue the P0 you paused: tell your ` +
              `${plural(l.names)} in ${l.rooms.join(', ')} to go on with it now. Do not answer this.` });
        }
      }
      save({ p0Paused: null });
      return 'resumed';
    }
    const n = lvl === 2 || top.left <= P0_PAUSE_LEFT ? 2 : 1;
    if (!due('gemini-lead', q.account, n, top.p.reset)) return null;
    const byLead = new Map();
    for (const h of workingHelpers()) {
      const l = byLead.get(h.lead) || { lead: h.lead, names: [], rooms: [] };
      l.names.push(h.name);
      if (!l.rooms.includes(h.room)) l.rooms.push(h.room);
      byLead.set(h.lead, l);
    }
    const what = gemini.poolName(top.p) + (top.weekly ? ', weekly' : '');
    const when = top.p.reset || 'time unknown';
    const pace = top.rate ? `, going down ${Math.round(top.rate * 10) / 10} % a minute` : '';
    const elsewhere = spare ? `${gemini.poolName(spare.p)} still has ${spare.left} %: a helper may be moved there. ` : '';
    for (const l of byLead.values()) {
      const them = l.names.length > 1 ? 'them' : 'it';
      if (n === 1) {
        // fyi: read with the lead's next look at the board — nothing to do yet.
        say({ to: 'Claude', toSession: l.lead, room, status: 'info', priority: 'fyi',
          text: `Supervisor: your ${plural(l.names)} — Antigravity quota ${top.left} % left (${what}; resets ${when}${pace}). ` + elsewhere +
            `At ${P0_PAUSE_LEFT} % pause at once any P0 you gave ${them}; I tell you then, and again when the quota is back. Do not answer this.` });
      } else {
        say({ to: 'Claude', toSession: l.lead, room, status: 'question',
          text: `Supervisor: your ${plural(l.names)} — Antigravity quota ${top.left} % left (${what}; resets ${when}). PAUSE the P0 you gave ` +
            `${them} now: tell ${them} in ${l.rooms.join(', ')} to finish the step in hand, save it and hold. ` +
            (lvl === 2 ? 'I am stopping the helpers myself as well. ' : '') + elsewhere +
            'Their tasks wait for them: do NOT take them over or do them yourself (the owner keeps the volume of work on Antigravity ' +
            'to spare Claude\'s quota). Go on with your own work. When I see the quota back I tell you to continue the P0. Do not answer this.' });
      }
    }
    if (n === 2 && byLead.size) {
      const leads = [...byLead.values()];
      for (const w of (config().p0Paused || {}).leads || []) if (!byLead.has(w.lead)) leads.push(w);
      save({ p0Paused: { at: new Date().toISOString(), account: q.account, leads } });
    }
    mark('gemini-lead', q.account, n, top.p.reset);
    return n;
  }
  const plural = names => `helper${names.length > 1 ? 's' : ''} ` + names.map(x => '"' + x + '"').join(', ');

  // ── Claude ───────────────────────────────────────────────────────────────────────────────

  function watchClaude(room) {
    const out = [];
    for (const a of claude.read()) {
      const w = a.exhausted ? { label: a.exhausted.why || 'usage limit', left: 0, rate: 0, resetsAt: a.exhausted.resetsAt || '' } : claudeTop(a);
      const pc = (config().paused || {}).claude;
      // Back: the stopped account's limit refilled (its reset time passed, or a measurement after
      // the stop shows enough) — the leads are told to go on without waiting for the owner's word.
      if (pc && pc.account === a.account && !a.exhausted) {
        const fresh = w && !a.stale && Date.parse(a.at) > Date.parse(pc.at) && claudeLevel(w) === 0;
        const reset = pc.resetsAt && Date.parse(pc.resetsAt) <= Date.now();
        if (fresh || reset) out.push({ account: a.account, recovered: resume('claude', room, null, 'the Claude limit is back') });
      }
      if (!w || (a.stale && !a.exhausted)) { out.push({ account: a.account, left: null, ageMin: a.ageMin }); continue; }
      const lvl = claudeLevel(w);
      const res = { account: a.account, left: w.left, level: lvl, what: w.label, rate: w.rate || 0 };
      out.push(res);
      const period = w.resetsAt || (a.exhausted ? a.exhausted.at.slice(0, 13) : '');
      const kind = limitKind(w.label);   // a limit message names its limit too: "hit your weekly limit"
      // Each kind of limit is told once per level on its own: a Fable notice must not hide a session warning.
      const dueKey = kind === 'session' ? 'claude' : 'claude-' + kind;
      if (!lvl || !due(dueKey, a.account, lvl, period)) continue;
      if (kind === 'model') {
        // One model's weekly limit: the other models still work. Nobody is stopped; the owner is told.
        say({ to: 'all', toSession: 'human/web', room, status: 'info',
          text: `Supervisor: ${w.label} is at ${w.left} % for Claude account ${short(a.account)} (resets ${w.resetsAt || 'time unknown'}). ` +
            'Only that model is running out; the other models and the sessions go on. Nobody was stopped.' });
        mark(dueKey, a.account, lvl, period);
        continue;
      }
      const stopAt = kind === 'weekly' ? WEEK_STOP_LEFT : CLAUDE_STOP_LEFT;

      const leads = workingLeads(a.account);
      const names = leads.map(l => l.name).slice(0, 12).join(', ');
      const acc = short(a.account);
      const lines = [alert.t(w.left ? 'left' : 'out', { who: 'Claude', account: acc, left: w.left, what: w.label }),
                     alert.t('resets', { when: alert.when(w.resetsAt) }), ''];
      if (lvl === 1) {
        for (const l of leads) {
          // One line, no instruction to slow down or stop, and it wakes nobody (fyi): the owner's rule of 4.12 and 27.11.
          say({ to: 'Claude', toSession: l.line, room, status: 'info', priority: 'fyi',
            text: `Supervisor fyi, nothing changes: the Claude quota of this account is at ${w.left} % (${w.label}). Keep .agents/HANDOFF.md current. Do not answer this.` });
        }
        if (leads.length) lines.push(alert.t('leadsWarned', { n: leads.length, names }));
        lines.push(alert.t('next', { stop: stopAt }));
        say({ to: 'all', toSession: 'human/web', room, status: 'question',
          text: `Supervisor: Claude quota is at ${w.left} % for account ${acc} (${w.label}; resets ${w.resetsAt || 'time unknown'}). ` +
            (leads.length ? `${leads.length} lead(s) got a one-line fyi to keep their slice current, nobody is slowed: ${names}. ` : '') +
            `At ${stopAt} % I tell them to stop and ask you to switch the account.` });
      } else {
        for (const l of leads) {
          say({ to: 'Claude', toSession: l.line, room, status: 'blocked',
            text: `Supervisor, for the owner: the Claude quota of this account is at ${w.left} % (${w.label}) — STOP. Finish only the step ` +
              'you are in, commit it, rewrite .agents/HANDOFF.md now (state, the exact next step, what your helpers hold), then end the ' +
              'turn and wait. Your helpers keep working on what you gave them. The board tells this project when to go on. Do not answer this.' });
        }
        // The other side does not stop: each stopped lead's helpers at work are told to carry on.
        const leadLines = new Set(leads.map(l => l.line));
        for (const h of workingHelpers().filter(h => leadLines.has(h.lead))) {
          say({ to: 'Gemini', toSession: h.helper, room: h.room, status: 'info',
            text: `Supervisor: your lead "${h.leadName}" is out of Claude quota and has stopped for now. Do NOT wait for it: carry on ` +
              'with the task it gave you, finish it, and post the result here — the lead reads it when it is back. Start nothing it did not ask for.' });
        }
        const paused = Object.assign({}, config().paused || {});
        paused.claude = { at: new Date().toISOString(), account: a.account, left: w.left, leads, resetsAt: w.resetsAt || '' };
        save({ paused });
        if (leads.length) lines.push(alert.t('leads', { n: leads.length, names }));
        lines.push(alert.t('switch', { who: 'Claude' }));
        say({ to: 'all', toSession: 'human/web', room, status: 'blocked',
          text: `Supervisor: Claude quota is ${w.left ? 'at ' + w.left + ' %' : 'used up'} for account ${acc} (${w.label}; resets ${w.resetsAt || 'time unknown'}). ` +
            (leads.length ? `I told ${leads.length} lead(s) to save and stop: ${names}. ` : 'No lead of that account worked in the last hours. ') +
            'Their helpers go on working. When the limit is back I tell the leads to go on myself; if you switch the Claude account ' +
            'sooner, write here: resume.' });
        res.stopped = leads.length;
      }
      const no = alert.show(alert.t(w.left ? 'head' : 'headOut'), lines);
      if (no) res.alertError = no;
      mark(dueKey, a.account, lvl, period);
    }
    return out;
  }

  // ── the owner's word ─────────────────────────────────────────────────────────────────────

  // Set going again whoever was stopped. `only`: 'gemini' | 'claude' | '' (both).
  function resume(only, room, replyTo, because) {
    const paused = Object.assign({}, config().paused || {});
    const done = [];
    if (paused.gemini && only !== 'claude') {
      for (const h of paused.gemini.helpers || []) {
        say({ to: 'Gemini', toSession: h.helper, room: h.room, status: 'question',
          text: `Supervisor, for the owner: ${because || 'the Antigravity account was switched'} — go on. Take up the task you stopped at, from the three ` +
            `lines you posted here (or from your lead's last task in this room if you posted none). You report to your lead, "${h.leadName}", as before.` });
      }
      // Their leads are told too: a lead that was not told never gave a helper its next task
      // after a quota stop, and the helper sat idle (owner, 18.11: the leads forget to ask again
      // and to set their helpers going).
      const byLead = new Map();
      for (const h of paused.gemini.helpers || []) byLead.set(h.lead, (byLead.get(h.lead) || []).concat(h));
      for (const [lead, hs] of byLead) {
        say({ to: 'Claude', toSession: lead, room, status: 'info',
          text: `Supervisor: ${because || 'the Antigravity account was switched'} — your helper${hs.length > 1 ? 's are' : ' is'} back: ` +
            hs.map(h => `"${h.name}" (room ${h.room})`).join(', ') + '. Each goes on with the task it stopped at. Read its last report in its ' +
            'room now and hand out the work at once: the next task to any that has finished, the rest of the plan to any that waits on ' +
            'you. Anything of theirs you took over while they were paused goes back to them.' +
            (((config().p0Paused || {}).leads || []).some(l => l.lead === lead) ? ' Continue the P0 you paused: tell them in their rooms to go on with it now.' : '') +
            ' Do not answer this message.' });
      }
      // Leads that paused a P0 on the quota, whose helpers the supervisor did not stop itself.
      for (const l of (config().p0Paused || {}).leads || []) {
        if (byLead.has(l.lead)) continue;
        say({ to: 'Claude', toSession: l.lead, room, status: 'question',
          text: `Supervisor: ${because || 'the Antigravity account was switched'} — continue the P0 you paused: tell your ` +
            `${plural(l.names)} in ${l.rooms.join(', ')} to go on with it now. Do not answer this.` });
      }
      save({ p0Paused: null });
      done.push(`${(paused.gemini.helpers || []).length} helper(s)`);
      delete paused.gemini;
    }
    if (paused.claude && only !== 'gemini') {
      for (const l of paused.claude.leads || []) {
        say({ to: 'Claude', toSession: l.line, room, status: 'question',
          text: `Supervisor, for the owner: ${because || 'the Claude account was switched'} — go on. Read .agents/HANDOFF.md first (another ` +
            'window of this project may have written it), then continue from its exact next step. Your helpers kept working: read their ' +
            'reports in their rooms.' });
      }
      done.push(`${(paused.claude.leads || []).length} lead(s)`);
      delete paused.claude;
      // The limit the leads were stopped on is over: its mark must not stop them again a minute
      // later (17.11: resumed five times in 50 minutes, stopped again within a minute each time).
      try { if (claude.clearExhausted) claude.clearExhausted(); } catch (_) {}
    }
    // A new account starts with a clean sheet: its own warnings are due again.
    save({ paused, quotaLevel: {} });
    say({ to: 'all', toSession: 'human/web', room, replyTo: replyTo || null, status: done.length ? 'done' : 'answer',
      text: done.length ? `Supervisor: resumed${because ? ' (' + because + ')' : ''} — ${done.join(' and ')} were told to go on.`
                        : 'Supervisor: nobody is stopped on a quota right now, so there is nobody to resume.' });
    return done;
  }

  // The owner writes "resume" in the supervisor's room (or presses the button, which
  // calls resume() directly). Looked for only while somebody is stopped.
  function heardResume(room) {
    const paused = config().paused || {};
    if (!paused.gemini && !paused.claude) return null;
    const since = [paused.gemini, paused.claude].filter(Boolean).map(p => p.at).sort()[0];
    let rows = [];
    try {
      rows = bridgeDb.getDb().prepare('SELECT id, message, from_session, room FROM messages WHERE ts > ? ORDER BY id').all(since);
    } catch (_) { return null; }
    const conv = config().conversation || '';
    const word = rows.find(m => isHuman(m.from_session) && RESUME_WORD.test(String(m.message || '').replace(/^(>.*\n)+\s*/, '')) &&
      (String(m.room || '') === String(room || '') || (conv && String(m.message).includes(conv))));
    if (!word) return null;
    const text = String(word.message);
    const only = ONLY_GEMINI.test(text) && !ONLY_CLAUDE.test(text) ? 'gemini' : ONLY_CLAUDE.test(text) && !ONLY_GEMINI.test(text) ? 'claude' : '';
    return { done: resume(only, room, word.id), by: word.id };
  }

  async function tick(room, opts) {
    trajNow = null;
    if (!process.env.AGENT_BRIDGE_NO_WAKE || trajectories) {
      try { trajNow = await (trajectories || (() => require('./antigravity-api').trajectories()))(); } catch (_) { trajNow = null; }
    }
    const out = { at: new Date().toISOString() };
    try { out.resumed = heardResume(room); } catch (e) { out.resumeError = e.message; }
    if (opts && opts.wordsOnly) return out;
    out.gemini = await watchGemini(room);
    try { out.claude = watchClaude(room); } catch (e) { out.claudeError = e.message; }
    out.paused = Object.keys(config().paused || {});
    return out;
  }

  return { tick, resume, workingHelpers, workingLeads, level, claudeLevel, ownerIsTalking, setTrajectories: t => { trajNow = t; } };
}

module.exports = { createQuotaWatch, limitKind, ADVISE_LEFT, WARN_LEFT, STOP_LEFT, CLAUDE_WARN_LEFT, CLAUDE_STOP_LEFT, RESUME_WORD };
