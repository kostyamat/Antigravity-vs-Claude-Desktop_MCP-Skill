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

// WHEN it stops is the owner's, per account and per plan (quota-plans.js, sliders on the Settings tab; owner,
// 06.12.2026): a threshold in per cent left for the 5-hour, the weekly and the monthly window of each account, 0
// meaning that window stops nobody. Before that, every session was stopped by one figure in "Pro-equivalent per
// cent" plus a measured pace, and it was wrong for every plan but one. The pace decides nothing any more: it is
// measured only to be shown to a lead that asks (helper-quota.js).
//
// WHO is told (the same order): a session is never poked about a quota that is merely low. The owner is alerted at
// twice the threshold. At the threshold the helpers (Antigravity) or the leads (Claude) are stopped, and each lead
// that owns a line gets ONE message: its own stop, or "your helper ran out and was stopped". One more when it is back.
// A limit of one model (Weekly · Fable) never stops anyone - the other models still work - the owner is only told.
const quotaPlans = require('./quota-plans');
const MODEL_TELL_LEFT = 5;
const PACE_MIN_WINDOW_MIN = 3;      // the pace is measured over at least this many minutes: one step of a rounded per cent is not a pace

// What a Claude limit is, by its label: 'session' (5-hour), 'weekly' (all models), 'monthly' or 'model'.
function limitKind(label) {
  const l = String(label || '').toLowerCase();
  if (/month|30.day/.test(l)) return 'monthly';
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

function createQuotaWatch({ bridgeDb, cardsLib, router, say, alert, gemini, claude, config, save, isHuman, thresholds, trajectories }) {
  // The stop thresholds of an account: { session, weekly, monthly } in per cent left (quota-plans.js); a test passes its own.
  // The plan Claude itself names for an account (its usage report) decides while the owner has chosen none on the Settings tab.
  const reported = new Map();
  const stopsOf = (kind, account) => {
    try { return (thresholds ? thresholds(kind, account) : quotaPlans.forAccount(kind, account, null, reported.get(kind + ':' + account))) || {}; } catch (_) { return {}; }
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

  // Which window an Antigravity pool is, by how far off its reset is.
  const poolKind = p => quotaPlans.poolWindow(p && p.reset);
  // 0 nothing, 1 the owner is alerted, 2 stop: what is left against the account's threshold for that window.
  function geminiLevel(left, kind, account) {
    return quotaPlans.level(left, stopsOf('antigravity', account)[kind || 'session']);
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
  function claudeLevel(w, account) {
    const kind = limitKind(w.label);
    if (kind === 'model') return w.left <= MODEL_TELL_LEFT ? 1 : 0;   // told, never stopped
    return quotaPlans.level(w.left, stopsOf('claude', account)[kind]);
  }
  const claudeStopAt = (w, account) => stopsOf('claude', account)[limitKind(w.label)] || 0;
  // How old the figure is, said wherever somebody is stopped by it. A turn that ended on the limit is of this moment.
  const measuredAgo = a => (!a.exhausted && a.ageMin >= 1 && Number.isFinite(a.ageMin) ? `, measured ${a.ageMin} min ago` : '');
  // The limit that matters now: the highest level, the least left among equals.
  function claudeTop(a) {
    const list = (a.windows && a.windows.length ? a.windows : [a.worst]).filter(Boolean);
    let top = null, lvl = 0;
    for (const w of list) {
      const l = claudeLevel(w, a.account);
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
      const kind = poolKind(p);
      return { p, left: l, rate: r, kind, weekly: kind !== 'session', lvl: geminiLevel(l, kind, q.account) };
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
    if (!lvl || !due('gemini', q.account, lvl, pool.reset)) return res;

    const what = gemini.poolName(pool), acc = mask(q.account);
    const others = gemini.alternatives(config().quotaKnown, q.account).slice(0, 4)
      .map(a => `${mask(a.account)} — ${a.note}`).join('; ');
    const lines = [alert.t('left', { who: 'Gemini (Antigravity)', account: acc, left, what }), alert.t('resets', { when: alert.when(pool.reset) }), ''];
    if (lvl === 1) {
      const stopAt = stopsOf('antigravity', q.account)[top.kind] || 0;
      lines.push(alert.t('next', { stop: stopAt }));
      say({ to: 'all', toSession: 'human/web', room, status: 'question',
        text: `Supervisor: Antigravity quota is at ${left} % for account ${acc} (${what}${top.weekly ? ', ' + top.kind : ''}; resets ${pool.reset || 'time unknown'}). ` +
          (spare ? 'Nobody is stopped while other models have room.' + spareNote
                 : `At ${stopAt} % (the ${top.kind} threshold of this account, Settings tab) I stop the helpers and ask you to switch the account.`) +
          (others ? ` Other accounts: ${others}.` : '') });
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
      // Each lead that owns stopped helpers is told ONCE, in one message (owner, 06.12.2026: sessions missed the moment
      // their helper ran out of quota, and learned of it late, from a helper that no longer knew whom to answer).
      const byLead = new Map();
      for (const h of helpers) byLead.set(h.lead, (byLead.get(h.lead) || []).concat(h));
      for (const [lead, hs] of byLead) {
        say({ to: 'Claude', toSession: lead, room, status: 'blocked', topic: 'quota',
          text: `Supervisor: the Antigravity quota ran out (${left} % left, ${what}; resets ${pool.reset || 'time unknown'}) and I stopped your ` +
            `helper${hs.length > 1 ? 's' : ''}: ` + hs.map(h => `"${h.name}" (room ${h.room})`).join(', ') + '. Each saved its step and waits; its task ' +
            'is not lost and is not yours to take over. Go on with your own work. I tell you once more when they are set going again. Do not answer this.' });
      }
      res.leads = byLead.size;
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

  // ── Claude ───────────────────────────────────────────────────────────────────────────────

  function watchClaude(room) {
    const out = [];
    for (const a of claude.read()) {
      if (a.plan) reported.set('claude:' + a.account, a.plan);
      const w = a.exhausted ? { label: a.exhausted.why || 'usage limit', left: 0, rate: 0, resetsAt: a.exhausted.resetsAt || '' } : claudeTop(a);
      const pc = (config().paused || {}).claude;
      // Back: the stopped account's limit refilled (its reset time passed, or a measurement after
      // the stop is above the threshold) — the leads are told to go on without waiting for the owner's word.
      // A limit merely low again (level 1) counts too: while the stop stood, its mark would hide the real one.
      if (pc && pc.account === a.account && !a.exhausted) {
        const fresh = w && !a.stale && Date.parse(a.at) > Date.parse(pc.at) && claudeLevel(w, a.account) < 2;
        const reset = pc.resetsAt && Date.parse(pc.resetsAt) <= Date.now();
        if (fresh || reset) out.push({ account: a.account, recovered: resume('claude', room, null, 'the Claude limit is back') });
      }
      if (!w || (a.stale && !a.exhausted)) { out.push({ account: a.account, left: null, ageMin: a.ageMin }); continue; }
      // A turn that ended on the limit is the stop itself, whatever the threshold says.
      const lvl = a.exhausted ? 2 : claudeLevel(w, a.account);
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
      const stopAt = claudeStopAt(w, a.account);

      const leads = workingLeads(a.account);
      const names = leads.map(l => l.name).slice(0, 12).join(', ');
      const acc = short(a.account);
      const lines = [alert.t(w.left ? 'left' : 'out', { who: 'Claude', account: acc, left: w.left, what: w.label }),
                     alert.t('resets', { when: alert.when(w.resetsAt) }), ''];
      if (lvl === 1) {
        // The owner alone is told: a session is not poked about a quota that is merely low (owner, 06.12.2026).
        lines.push(alert.t('next', { stop: stopAt }));
        say({ to: 'all', toSession: 'human/web', room, status: 'question',
          text: `Supervisor: Claude quota is at ${w.left} % for account ${acc} (${w.label}; resets ${w.resetsAt || 'time unknown'}). ` +
            `Nobody is told or slowed. At ${stopAt} % (the ${kind} threshold of this account, Settings tab) I tell ` +
            (leads.length ? `the ${leads.length} lead(s) at work (${names})` : 'the leads at work') + ' to save and stop, and ask you to switch the account.' });
      } else {
        for (const l of leads) {
          say({ to: 'Claude', toSession: l.line, room, status: 'blocked', topic: 'quota',
            text: `Supervisor, for the owner: the Claude quota of this account is at ${w.left} % (${w.label}${measuredAgo(a)}) — STOP. Finish only the step ` +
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
          text: `Supervisor: Claude quota is ${w.left ? 'at ' + w.left + ' %' : 'used up'} for account ${acc} (${w.label}${measuredAgo(a)}; resets ${w.resetsAt || 'time unknown'}). ` +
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
        say({ to: 'Claude', toSession: lead, room, status: 'info', topic: 'quota',
          text: `Supervisor: ${because || 'the Antigravity account was switched'} — your helper${hs.length > 1 ? 's are' : ' is'} back: ` +
            hs.map(h => `"${h.name}" (room ${h.room})`).join(', ') + '. Each goes on with the task it stopped at. Read its last report in its ' +
            'room now and hand out the work at once: the next task to any that has finished, the rest of the plan to any that waits on ' +
            'you. Anything of theirs you took over while they were paused goes back to them. Do not answer this message.' });
      }
      done.push(`${(paused.gemini.helpers || []).length} helper(s)`);
      delete paused.gemini;
    }
    if (paused.claude && only !== 'gemini') {
      for (const l of paused.claude.leads || []) {
        say({ to: 'Claude', toSession: l.line, room, status: 'question', topic: 'quota',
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
    const word = rows.find(m => require('./people').isOwnerHere(m.from_session) && RESUME_WORD.test(String(m.message || '').replace(/^(>.*\n)+\s*/, '')) &&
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

  return { tick, resume, workingHelpers, workingLeads, geminiLevel, claudeLevel, ownerIsTalking, setTrajectories: t => { trajNow = t; } };
}

module.exports = { createQuotaWatch, limitKind, RESUME_WORD };
