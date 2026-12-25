'use strict';
// node test_quota_watch.js — what the board knows of Claude's limits, the supervisor's quota
// ticker (it stops at the account's own threshold for the window, quota-plans.js; the owner is alerted
// at twice that; a lead hears once, at the stop; go on when the limit is back or at the owner's word),
// and the rescue of a session that was cut off into its project's slice.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'abqw-'));
process.env.BRIDGE_RUN_DIR = path.join(home, 'run');
process.env.USERPROFILE = home;
const claudeQuota = require('./claude-quota');
const { createQuotaWatch, RESUME_WORD } = require('./quota-watch');
const rescue = require('./rescue');
const alertLib = require('./alert');
let n = 0;
const t = (name, fn) => Promise.resolve(fn()).then(() => { n++; console.log('ok ' + name); });

(async () => {
  try {
    // ── what the board knows of Claude's limits ──
    const soon = new Date(Date.now() + 3600e3).toISOString();
    const result = { plan: { status: 'ok', plan: 'Pro', windows: [
      { label: '5-hour limit', percentUsed: 59, resetsAt: soon }, { label: 'Weekly · all models', percentUsed: 93, resetsAt: soon }] },
      context: { tokensUsed: 288000, contextWindow: 1000000, autoCompactsAtPercent: 97 } };
    await t('get_usage is understood as an object and as text around JSON', () => {
      assert.strictEqual(claudeQuota.parseUsage(result).windows.length, 2);
      assert.strictEqual(claudeQuota.parseUsage('Here: ' + JSON.stringify(result) + ' done').context.size, 1000000);
      assert.strictEqual(claudeQuota.parseUsage('nothing'), null);
      assert.strictEqual(claudeQuota.parseUsage({ plan: { status: 'unavailable' } }), null);
    });
    await t('a window is asked once, and not again after it reported', () => {
      assert.strictEqual(claudeQuota.shouldAsk('acc-1'), true);
      assert.strictEqual(claudeQuota.shouldAsk('acc-1'), false, 'another window is not asked a minute later');
      claudeQuota.report({ account: 'acc-1', win: 'local_w1', usage: claudeQuota.parseUsage(result) });
      assert.strictEqual(claudeQuota.shouldAsk('acc-1'), false);
      assert.strictEqual(claudeQuota.shouldAsk(''), false, 'no account, nobody to ask about');
    });
    await t('two measurements give the pace; what is left is what was measured, not a guess from the pace', () => {
      const all = JSON.parse(fs.readFileSync(path.join(home, 'run', 'claude_usage.json'), 'utf8'));
      const ago = m => new Date(Date.now() - m * 60000).toISOString();
      all.accounts['acc-r'] = { at: ago(10), windows: [{ label: '5-hour limit', used: 60, resetsAt: soon }],
                                prev: { at: ago(20), windows: [{ label: '5-hour limit', used: 50, resetsAt: soon }] } };
      fs.writeFileSync(path.join(home, 'run', 'claude_usage.json'), JSON.stringify(all));
      const w = claudeQuota.read().find(x => x.account === 'acc-r').worst;
      assert.strictEqual(w.rate, 1, 'one per cent a minute');
      assert.strictEqual(w.left, 40, 'as the application showed it');
    });
    await t('the limit message names the reset; the same exhaustion seen twice is one event', () => {
      assert.match(claudeQuota.resetFromText("You've hit your 5-hour limit · resets 10pm (Europe/Madrid)", new Date(2026, 10, 17, 21, 7)),
        new RegExp('^' + new Date(2026, 10, 17, 22, 0).toISOString()));
      assert.strictEqual(claudeQuota.resetFromText('rate_limit'), '');
      claudeQuota.exhausted({ account: 'acc-x', win: 'w1', why: 'hit your 5-hour limit · resets 11pm' });
      const first = claudeQuota.read().find(x => x.account === 'acc-x').exhausted;
      claudeQuota.exhausted({ account: 'acc-x', win: 'w2', why: 'hit your 5-hour limit · resets 11pm' });
      assert.strictEqual(claudeQuota.read().find(x => x.account === 'acc-x').exhausted.at, first.at);
      claudeQuota.clearExhausted('acc-x');
      assert.strictEqual(claudeQuota.read().find(x => x.account === 'acc-x').exhausted, null);
    });
    await t('the worst window comes first, as per cent left', () => {
      const a = claudeQuota.read().find(x => x.account === 'acc-1');
      assert.strictEqual(a.worst.label, 'Weekly · all models');
      assert.strictEqual(a.worst.left, 7);
      assert.strictEqual(claudeQuota.sessions()[0].percent, 29);
    });
    await t('a limit whose reset time has passed is not counted', () => {
      const past = new Date(Date.now() - 60000).toISOString();
      claudeQuota.report({ account: 'acc-2', win: 'w', usage: { windows: [{ label: '5-hour limit', used: 99, resetsAt: past }], plan: '' } });
      assert.strictEqual(claudeQuota.read().find(x => x.account === 'acc-2').worst, null);
    });
    await t('a turn that ended on the limit marks the account, until it is measured again', () => {
      claudeQuota.exhausted({ account: 'acc-3', win: 'w', why: 'hit your 5-hour limit' });
      assert.ok(claudeQuota.read().find(x => x.account === 'acc-3').exhausted);
    });
    await t('the status line gives the same figures', () => {
      const u = claudeQuota.fromStatusline({ rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1900000000 } },
        context_window: { context_window_size: 200000, used_percentage: 50 } });
      assert.strictEqual(u.windows[0].label, '5-hour limit');
      assert.strictEqual(u.context.tokens, 100000);
    });

    // ── the ticker ──
    const said = [], shown = [];
    let cfg = { conversation: 'conv-1', room: 'supervisor' };
    const rows = [];                                   // messages the fake database returns
    const active = new Set(['gem-1']);                 // helpers that spoke lately
    let boardDelivered = false;                          // did the board itself deliver a message to the helper a moment before its last input?
    let traj = {};                                       // what Antigravity says about its conversations
    const bridgeDb = {
      readHelpers: () => [{ helper: 'gem-1', lead: 'c:/work/app', room: 'r1' }, { helper: 'gem-2', lead: 'c:/work/app', room: 'r2' },
                          { helper: 'gem-3', lead: 'c:/work/app', room: '' }],
      lineOf: id => ({ local_a1: 'c:/work/app', local_a2: 'c:/work/app', local_b1: 'c:/work/b' })[id] || '',
      getDb: () => ({ prepare: sql => ({
        get: id => (/MAX\(ts\)/.test(sql) ? { t: active.has(id) ? 'now' : null } : /SELECT 1 x/.test(sql) ? (boardDelivered ? { x: 1 } : null) : null),
        all: () => rows.slice() }) })
    };
    const cardsLib = { claudeCardsEverywhere: () => [
      { id: 'local_a1', account: 'acc-1', activeAt: new Date().toISOString() },
      { id: 'local_a2', account: 'acc-1', activeAt: new Date().toISOString() },
      { id: 'local_b1', account: 'acc-1', activeAt: new Date(Date.now() - 9 * 3600e3).toISOString() },   // long idle
      { id: 'local_c1', account: 'acc-9', activeAt: new Date().toISOString() }] };                       // another account
    const router = { agentOf: () => 'Gemini', nameOf: s => 'N:' + s, leadOf: () => null };
    let pool = { remaining: 0.5, reset: 'R1', labels: ['Pro', 'Flash'], stale: false };
    const gemini = { read: async () => ({ account: ['owner', 'example.org'].join('@'), pools: [pool] }), remember: () => ({}),
                     alternatives: () => [], poolName: p => p.labels.join(', ') };
    let claudeNow = [];
    // The stop thresholds in force, per kind of account: per cent left for the 5-hour, weekly and monthly window (quota-plans.js).
    const PRO = { session: 5, weekly: 5, monthly: 5 }, MAX = { session: 1, weekly: 1, monthly: 1 }, ULTRA = { session: 0, weekly: 1, monthly: 1 };
    const stops = { claude: PRO, antigravity: PRO };
    const mk = (over) => createQuotaWatch(Object.assign({ thresholds: kind => stops[kind], bridgeDb, cardsLib, router, gemini, claude: { read: () => claudeNow },
      say: m => { said.push(m); return said.length; }, alert: { t: alertLib.t, when: () => 'soon', show: (h, l) => { shown.push({ h, l }); return ''; } },
      config: () => cfg, save: p => { cfg = Object.assign({}, cfg, p); return cfg; }, isHuman: s => /^human/.test(s), trajectories: async () => traj }, over || {}));
    const watch = mk();
    const to = who => said.filter(m => m.toSession === who);

    await t('a helper the owner is talking to himself is not stopped (owner, 4.12: the Stop reached it mid-answer and it never answered)', () => {
      const ago = min => new Date(Date.now() - min * 60000).toISOString();
      const h = { helper: 'gem-1' };
      watch.setTrajectories({ 'gem-1': { lastUserInputTime: ago(2) } });
      boardDelivered = false;
      assert.strictEqual(watch.ownerIsTalking(h), true, 'he typed to it two minutes ago, the board sent it nothing: it is his');
      boardDelivered = true;
      assert.strictEqual(watch.ownerIsTalking(h), false, 'the board delivered a message to it just before: that input was the board\'s');
      boardDelivered = false;
      watch.setTrajectories({ 'gem-1': { lastUserInputTime: ago(30) } });
      assert.strictEqual(watch.ownerIsTalking(h), false, 'half an hour ago: he is not in the middle of an answer');
      watch.setTrajectories({});
      assert.strictEqual(watch.ownerIsTalking(h), false, 'unknown to the application: stopped as before');
      watch.setTrajectories(null);
      assert.strictEqual(watch.ownerIsTalking(h), false);
    });

    await t('thresholds per plan: Pro stops at 5 %, Max at 1 %, Ultra at 1 % of a week and never on the 5-hour window (owner, 06.12)', () => {
      const wk = left => watch.claudeLevel({ label: 'Weekly · all models', left, rate: 0 }, 'acc-1');
      const ss = left => watch.claudeLevel({ label: '5-hour limit', left, rate: 0 }, 'acc-1');
      stops.claude = PRO;
      assert.deepStrictEqual([wk(21), wk(11), wk(10), wk(6), wk(5), wk(0)], [0, 0, 1, 1, 2, 2], 'Pro: the owner is alerted at 10 %, the stop is at 5 %');
      assert.deepStrictEqual([ss(11), ss(8), ss(5)], [0, 1, 2]);
      stops.claude = MAX;
      assert.deepStrictEqual([wk(8), wk(3), wk(2), wk(1)], [0, 0, 1, 2], 'Max: nothing before 2 %, the stop at 1 %; 8 % of a week is nobody\'s business');
      assert.deepStrictEqual([ss(8), ss(2), ss(1)], [0, 1, 2], 'Max: 1 % is enough even at the end of a 5-hour window');
      stops.claude = ULTRA;
      assert.deepStrictEqual([ss(8), ss(1), ss(0)], [0, 0, 0], 'Ultra: the 5-hour window never stops anybody');
      assert.deepStrictEqual([wk(3), wk(2), wk(1)], [0, 1, 2], 'Ultra: 1 % of the week');
      assert.strictEqual(watch.claudeLevel({ label: 'Monthly limit', left: 1, rate: 0 }, 'acc-1'), 2, 'the monthly window has its own threshold');
      assert.strictEqual(watch.claudeLevel({ label: 'Weekly · all models', left: 8, rate: 9 }, 'acc-1'), 0, 'the pace decides nothing (owner, 4.12: it stopped three lines at 8 % of a week)');
      stops.claude = PRO;
      const fable = left => watch.claudeLevel({ label: 'Weekly · Fable', left, rate: 0 }, 'acc-1');
      assert.deepStrictEqual([fable(48), fable(5), fable(0)], [0, 1, 1], 'one model\'s limit: told, never stopped');
      stops.antigravity = PRO;
      assert.deepStrictEqual([70, 25, 11, 10, 6, 5].map(l => watch.geminiLevel(l, 'session', 'a')), [0, 0, 0, 1, 1, 2], 'Antigravity Pro: 70 % and 25 % are the normal working state');
      stops.antigravity = ULTRA;
      assert.deepStrictEqual([3, 2, 1].map(l => watch.geminiLevel(l, 'weekly', 'a')), [0, 1, 2]);
      assert.strictEqual(watch.geminiLevel(0, 'session', 'a'), 0, 'Antigravity Ultra: a 5-hour pool never stops the helpers');
      stops.antigravity = PRO;
    });
    await t('a weekly limit is not a session, a monthly one is its own, and one model\'s limit is a model\'s', () => {
      const { limitKind } = require('./quota-watch');
      assert.strictEqual(limitKind('5-hour limit'), 'session');
      assert.strictEqual(limitKind('Weekly · all models'), 'weekly');
      assert.strictEqual(limitKind('Weekly · Fable'), 'model');
      assert.strictEqual(limitKind('You hit your weekly limit'), 'weekly');
      assert.strictEqual(limitKind('Fable weekly limit reached'), 'model');
      assert.strictEqual(limitKind('Monthly limit'), 'monthly');
    });

    await t('plenty left: nothing is said and nothing is shown', async () => {
      await watch.tick('supervisor');
      pool = Object.assign({}, pool, { remaining: 0.25 });
      await watch.tick('supervisor');
      assert.strictEqual(said.length + shown.length, 0, '50 % and 25 % of Gemini: nobody hears anything');
    });
    await t('9 % of Gemini on Pro: the owner is alerted once; no helper is stopped and no lead is told', async () => {
      pool = Object.assign({}, pool, { remaining: 0.09 });
      await watch.tick('supervisor');
      assert.strictEqual(shown.length, 1);
      assert.strictEqual(to('human/web').length, 1);
      assert.match(to('human/web')[0].text, /At 5 % \(the session threshold of this account/);
      assert.strictEqual(to('gem-1').length, 0);
      assert.strictEqual(to('c:/work/app').length, 0, 'a session is not poked about a quota that is merely low');
      await watch.tick('supervisor');
      assert.strictEqual(shown.length, 1, 'not alerted twice for the same level');
    });
    await t('5 % of Gemini: working helpers are stopped, their lead is told ONCE in one message, the owner is asked to switch', async () => {
      pool = Object.assign({}, pool, { remaining: 0.05 });
      const r = await watch.tick('supervisor');
      assert.strictEqual(r.gemini.stopped, 1);
      assert.match(to('gem-1')[0].text, /STOP/);
      assert.strictEqual(to('gem-1')[0].room, 'r1');
      assert.strictEqual(to('gem-2').length, 0, 'a helper silent for hours is not woken to be stopped');
      assert.ok(watch.workingHelpers().some(h => h.helper === 'gem-1'));
      assert.strictEqual(cfg.paused.gemini.helpers.length, 1);
      assert.strictEqual(shown.length, 2);
      assert.match(to('human/web').pop().text, /The leads go on working/);
      const lead = to('c:/work/app');
      assert.strictEqual(lead.length, 1, 'one message to the lead that owns the helper');
      assert.match(lead[0].text, /quota ran out \(5 % left.*stopped your helper: "N:gem-1" \(room r1\)/);
      assert.match(lead[0].text, /not yours to take over/);
      assert.strictEqual(lead[0].topic, 'quota', 'the one supervisor message that reaches a session');
      assert.notStrictEqual(lead[0].priority, 'fyi');
      await watch.tick('supervisor'); await watch.tick('supervisor');
      assert.strictEqual(to('c:/work/app').length, 1, 'told once, not at every round');
      assert.strictEqual(to('gem-1').length, 1);
    });
    await t('the owner\'s word in the supervisor room sets them going again, and the lead hears once that they are back', async () => {
      rows.push({ id: 7, message: 'thanks', from_session: 'human/web', room: 'supervisor' });
      assert.strictEqual((await watch.tick('supervisor', { wordsOnly: true })).resumed, null, 'any word is not the word');
      rows.push({ id: 8, message: alertLib.words('resume')[3] + ' gemini', from_session: 'human/web', room: 'supervisor' });
      const r = await watch.tick('supervisor', { wordsOnly: true });
      assert.strictEqual(r.resumed.by, 8);
      assert.match(to('gem-1').pop().text, /go on/);
      const back = to('c:/work/app').pop();
      assert.match(back.text, /your helper is back: "N:gem-1"/, 'the lead is told its helper is back');
      assert.strictEqual(back.topic, 'quota');
      assert.strictEqual(to('c:/work/app').length, 2);
      assert.strictEqual(cfg.paused.gemini, undefined);
      assert.ok(RESUME_WORD.test('Resume') && !RESUME_WORD.test('do not resume yet'));
    });
    await t('the Antigravity quota coming back sets the helpers going without a word', async () => {
      rows.length = 0;                                 // no word of the owner's this time
      pool = Object.assign({}, pool, { remaining: 0.04 });
      cfg.quotaLevel = {};
      await watch.tick('supervisor');
      assert.ok(cfg.paused.gemini);
      cfg.paused.gemini.at = new Date(Date.now() - 120000).toISOString();
      pool = Object.assign({}, pool, { remaining: 0.9 });
      const r = await watch.tick('supervisor');
      assert.ok(r.gemini.recovered && r.gemini.recovered.length);
      assert.match(to('gem-1').pop().text, /quota is back — go on/);
      assert.strictEqual(cfg.paused.gemini, undefined);
    });
    await t('8 % of Claude on Pro: the owner is alerted, no lead is told anything', async () => {
      said.length = 0; shown.length = 0;
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, worst: { label: '5-hour limit', left: 8, resetsAt: soon } }];
      await watch.tick('supervisor');
      assert.strictEqual(to('c:/work/app').length + to('c:/work/b').length, 0, 'a lead is not poked about a quota that is merely low');
      assert.strictEqual(to('human/web').length, 1);
      assert.match(to('human/web')[0].text, /Nobody is told or slowed\. At 5 %/);
      assert.strictEqual(shown.length, 1);
    });
    await t('3 % of Claude on Pro: each lead at work is told to stop, once per project; resume tells them to go on', async () => {
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, worst: { label: '5-hour limit', left: 3, resetsAt: soon } }];
      await watch.tick('supervisor');
      assert.strictEqual(to('c:/work/app').length, 1, 'one message per project, not per window');
      assert.match(to('c:/work/app')[0].text, /STOP/);
      assert.strictEqual(to('c:/work/app')[0].topic, 'quota');
      assert.strictEqual(to('c:/work/b').length, 0, 'an idle project is not disturbed');
      assert.match(to('gem-1').pop().text, /Do NOT wait for it/, 'the stopped lead\'s helper carries on');
      assert.strictEqual(cfg.paused.claude.leads.length, 1);
      assert.deepStrictEqual(watch.resume('claude', 'supervisor'), ['1 lead(s)']);
      assert.match(to('c:/work/app').pop().text, /account was switched/);
      assert.strictEqual(cfg.paused.claude, undefined);
    });
    await t('the same 3 % on Max stops nobody: 1 % does', async () => {
      said.length = 0; shown.length = 0; cfg.quotaLevel = {};
      stops.claude = MAX;
      await watch.tick('supervisor');
      assert.strictEqual(said.length + shown.length, 0, '3 % of a Max window: nothing');
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, worst: { label: '5-hour limit', left: 1, resetsAt: soon } }];
      await watch.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /STOP/);
      watch.resume('claude', 'supervisor');
      stops.claude = PRO;
    });
    await t('after the owner\'s resume an exhausted limit does not stop the leads again a minute later; a limit that was hit stops even where the threshold is 0', async () => {
      said.length = 0;
      let cleared = 0;
      const ex = { at: new Date().toISOString(), why: 'hit your 5-hour limit', resetsAt: soon };
      let now = [{ account: 'acc-1', stale: false, ageMin: 2, worst: null, exhausted: ex }];
      stops.claude = ULTRA;                              // the 5-hour threshold is 0: the limit was hit all the same
      const w2 = mk({ claude: { read: () => now, clearExhausted: () => { cleared++; now = []; } }, trajectories: undefined });
      await w2.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /STOP/);
      w2.resume('claude', 'supervisor');
      assert.strictEqual(cleared, 1, 'the mark is cleared');
      const before = to('c:/work/app').length;
      await w2.tick('supervisor');
      assert.strictEqual(to('c:/work/app').length, before, 'not stopped again');
      stops.claude = PRO;
    });
    await t('the stopped limit reaching its reset time sets the leads going without a word', async () => {
      said.length = 0;
      cfg.quotaLevel = {};
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, worst: { label: '5-hour limit', left: 3, rate: 0, resetsAt: soon } }];
      await watch.tick('supervisor');
      assert.ok(cfg.paused.claude);
      cfg.paused.claude.resetsAt = new Date(Date.now() - 1000).toISOString();
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, worst: null }];
      await watch.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /limit is back — go on/);
      assert.strictEqual(cfg.paused.claude, undefined);
    });
    await t('after a stop, a measurement above the threshold sets the leads going, and the real stop is told again', async () => {
      said.length = 0;
      cfg.quotaLevel = {}; cfg.paused = {};
      const at = left => [{ account: 'acc-1', stale: false, ageMin: 7, at: new Date(Date.now() + 1000).toISOString(),
                            worst: { label: '5-hour limit', left, rate: 0, resetsAt: soon } }];
      claudeNow = at(3);
      await watch.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /at 3 % \(5-hour limit, measured 7 min ago\) — STOP/);
      claudeNow = at(8);                                 // low, but above the threshold of 5
      await watch.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /go on/);
      assert.ok(!(cfg.paused || {}).claude);
      claudeNow = at(4);
      await watch.tick('supervisor');
      assert.match(to('c:/work/app').pop().text, /at 4 % .*STOP/);
      cfg.quotaLevel = {}; cfg.paused = {};
    });
    await t('an old measurement is not acted on', async () => {
      said.length = 0;
      claudeNow = [{ account: 'acc-5', stale: true, ageMin: 300, worst: { label: '5-hour limit', left: 1, resetsAt: soon } }];
      await watch.tick('supervisor');
      assert.strictEqual(said.length, 0);
    });
    await t('weekly 21 % and Fable 48 % (the owner\'s screen, 20.11): nobody is told anything', async () => {
      stops.claude = MAX;
      said.length = 0; shown.length = 0; cfg.quotaLevel = {};
      const ws = [{ label: 'Weekly · all models', left: 21, rate: 0, resetsAt: '' }, { label: 'Weekly · Fable', left: 48, rate: 0, resetsAt: '' }];
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, windows: ws, worst: ws[0] }];
      await watch.tick('supervisor');
      stops.claude = PRO;
      assert.strictEqual(said.length + shown.length, 0);
    });
    await t('Fable running out: the owner is told once, no lead is stopped', async () => {
      const ws = [{ label: 'Weekly · Fable', left: 2, rate: 0, resetsAt: soon }, { label: '5-hour limit', left: 70, rate: 0, resetsAt: soon }];
      claudeNow = [{ account: 'acc-1', stale: false, ageMin: 2, windows: ws, worst: ws[0] }];
      await watch.tick('supervisor'); await watch.tick('supervisor');
      assert.strictEqual(to('human/web').length, 1);
      assert.match(to('human/web')[0].text, /Nobody was stopped/);
      assert.strictEqual(to('c:/work/app').length, 0);
      assert.strictEqual(cfg.paused.claude, undefined);
    });
    await t('an Antigravity pool running out while another has room stops no helper and tells no lead', async () => {
      said.length = 0; shown.length = 0; cfg.quotaLevel = {}; cfg.geminiPace = null;
      const low = { remaining: 0.05, reset: 'R1', labels: ['Claude Opus'], stale: false };
      const roomy = { remaining: 0.8, reset: 'R1b', labels: ['Gemini Flash'], stale: false };
      const g2 = { read: async () => ({ account: 'a@b', pools: [low, roomy] }), remember: () => ({}), alternatives: () => [], poolName: p => p.labels.join(', ') };
      const w3 = mk({ gemini: g2, claude: { read: () => [] }, trajectories: undefined });
      const r = await w3.tick('supervisor');
      assert.ok(!r.gemini.stopped);
      assert.strictEqual(to('gem-1').length, 0);
      assert.match(to('human/web')[0].text, /Gemini Flash \(80 %\)/);
      assert.strictEqual(to('c:/work/app').length, 0, 'nobody was stopped, so no lead is told');
      assert.ok(!(cfg.paused || {}).gemini);
    });

    // ── a session cut off ──
    const proj = path.join(home, 'work', 'MyApp');
    fs.mkdirSync(path.join(proj, '.agents'), { recursive: true });
    const slice = path.join(proj, '.agents', 'HANDOFF.md');
    fs.writeFileSync(slice, '# Slice — MyApp\n\nThe lead\'s own words.\n');
    const line = o => JSON.stringify(o) + '\n';
    const tr = path.join(home, 'session.jsonl');
    const head = line({ type: 'user', message: { content: 'port the parser to the new format' } }) +
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Parser ported, running the tests now' },
        { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm test' } }] } });
    await t('a turn that stops inside a tool call is cut off; one that ends in words is not', () => {
      fs.writeFileSync(tr, head);
      const e = rescue.ending(tr);
      assert.ok(e.cut && !e.certain);
      assert.match(e.inFlight, /Bash — npm test/);
      assert.strictEqual(e.lastOwner, 'port the parser to the new format');
      fs.writeFileSync(tr, head + line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } }) +
        line({ type: 'assistant', message: { content: [{ type: 'text', text: 'All green. Done.' }] } }));
      assert.strictEqual(rescue.ending(tr).cut, false);
    });
    await t('a turn that ends on the limit is cut off for certain', () => {
      fs.writeFileSync(tr, head + line({ type: 'assistant', isApiErrorMessage: true,
        message: { content: [{ type: 'text', text: 'You\'ve hit your 5-hour limit · resets 6:50am' }] } }));
      const e = rescue.ending(tr);
      assert.ok(e.cut && e.certain);
      assert.match(e.why, /5-hour limit/);
    });
    await t('it is written at the top of the slice, the lead\'s words untouched, and replaced, not repeated', () => {
      const r = rescue.rescueProject(proj, { transcript: tr, force: true });
      assert.ok(r.written);
      let s = fs.readFileSync(slice, 'utf8');
      assert.ok(s.startsWith('# Slice — MyApp\n\n' + rescue.START));
      assert.match(s, /port the parser to the new format/);
      assert.match(s, /The lead's own words\./);
      assert.strictEqual(rescue.rescueProject(proj, { transcript: tr, force: true, seen: r.key }), null, 'the same ending is not written twice');
      const future = Date.now() / 1000 + 5;
      fs.utimesSync(tr, future, future);
      rescue.rescueProject(proj, { transcript: tr, force: true, why: 'the usage limit was reached' });
      s = fs.readFileSync(slice, 'utf8');
      assert.strictEqual(s.split(rescue.START).length, 2, 'one block');
      assert.match(s, /the usage limit was reached/);
    });
    await t('a transcript that may still be working, or a slice written after it, is left alone', () => {
      assert.strictEqual(rescue.rescueProject(proj, { transcript: tr }), null, 'young transcript');
      const old = Date.now() / 1000 - 3 * 3600;
      fs.utimesSync(tr, old, old);
      assert.strictEqual(rescue.rescueProject(proj, { transcript: tr }), null, 'the slice is newer than the transcript');
      fs.utimesSync(slice, old - 600, old - 600);
      assert.ok(rescue.rescueProject(proj, { transcript: tr }).written);
    });
    console.log(n + ' passed');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
})();
