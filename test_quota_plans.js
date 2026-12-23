'use strict';
// node test_quota_plans.js - the quota stop thresholds per account and plan (quota-plans.js; owner, 06.12.2026):
// Pro 5 % everywhere, Max 1 %, Ultra 1 % weekly and monthly and never on the 5-hour window; each editable per
// account (the sliders of the Settings tab); an account with none takes the plan chosen before. Run in a copy.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-plans-'));
fs.copyFileSync(path.join(__dirname, 'quota-plans.js'), path.join(dir, 'quota-plans.js'));
fs.copyFileSync(path.join(__dirname, 'config-file.js'), path.join(dir, 'config-file.js'));
const cfgFile = path.join(dir, 'bridge_config.json');
const write = o => fs.writeFileSync(cfgFile, JSON.stringify(o));
const read = () => JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
write({ adminName: 'x', claudePlan: 'max20', antigravityPlan: 'ultra' });
const qp = require(path.join(dir, 'quota-plans.js'));
const ACC = ['owner', 'example.org'].join('@');

try {
  // The defaults of each plan.
  assert.deepStrictEqual([qp.PLANS.pro.session, qp.PLANS.pro.weekly, qp.PLANS.pro.monthly], [5, 5, 5]);
  assert.deepStrictEqual([qp.PLANS.max.session, qp.PLANS.max.weekly, qp.PLANS.max.monthly], [1, 1, 1]);
  assert.deepStrictEqual([qp.PLANS.ultra.session, qp.PLANS.ultra.weekly, qp.PLANS.ultra.monthly], [0, 1, 1]);
  console.log('ok defaults: Pro 5 %, Max 1 %, Ultra 1 % weekly and never on the 5-hour window');

  // An account with no entry of its own takes the plan chosen before (Max 5x / Max 20x are both Max now).
  let a = qp.forAccount('claude', 'acc-1');
  assert.deepStrictEqual([a.plan, a.session, a.weekly, a.monthly, a.set], ['max', 1, 1, 1, false]);
  a = qp.forAccount('antigravity', ACC);
  assert.deepStrictEqual([a.plan, a.session, a.weekly, a.set], ['ultra', 0, 1, false]);
  write({ adminName: 'x' });
  assert.strictEqual(qp.forAccount('claude', 'acc-1').plan, 'pro', 'nothing chosen anywhere: Pro');
  // The plan the account's own application names decides before the old page-wide choice; the owner's own entry decides over both.
  assert.deepStrictEqual([qp.namedPlan('Ultra'), qp.namedPlan('Max 20x'), qp.namedPlan('Pro'), qp.namedPlan('')], ['ultra', 'max', 'pro', '']);
  a = qp.forAccount('claude', 'acc-9', null, 'Ultra');
  assert.deepStrictEqual([a.plan, a.session, a.weekly], ['ultra', 0, 1], 'Claude says Ultra: the 5-hour window never stops, the week at 1 %');
  console.log('ok an account without its own entry takes the plan its application names, else the one chosen before, else Pro');

  // Per account: one account's plan does not touch another's.
  let r = qp.set('claude', 'acc-1', { plan: 'max' });
  assert.deepStrictEqual([r.plan, r.weekly, r.set], ['max', 1, true]);
  assert.strictEqual(qp.forAccount('claude', 'acc-2').plan, 'pro');
  assert.strictEqual(qp.forAccount('antigravity', 'acc-1').plan, 'pro', 'a Claude account and an Antigravity one of the same name are two');
  // A slider: any figure from 0 to 50, in halves; the rest of the config is kept.
  r = qp.set('claude', 'acc-1', { weekly: 2.5, session: 0 });
  assert.deepStrictEqual([r.session, r.weekly, r.monthly], [0, 2.5, 1]);
  assert.strictEqual(read().adminName, 'x', 'the rest of the config is untouched');
  assert.ok(qp.set('claude', 'acc-1', { weekly: 77 }).error);
  assert.ok(qp.set('claude', 'acc-1', { plan: 'enterprise' }).error);
  assert.ok(qp.set('claude', '', { plan: 'pro' }).error);
  assert.strictEqual(qp.forAccount('claude', 'ACC-1').weekly, 2.5, 'an account is the same in any letter case; a refused change changed nothing');
  // Another plan: its defaults replace the old figures.
  r = qp.set('claude', 'acc-1', { plan: 'pro' });
  assert.deepStrictEqual([r.session, r.weekly, r.monthly], [5, 5, 5]);
  r = qp.set('claude', 'acc-1', { reset: true });
  assert.strictEqual(r.set, false);
  console.log('ok per account: plan and three thresholds, validated, kept apart, reset to the default');

  // What the page lists: the accounts the board has measured, and those already set.
  qp.set('antigravity', ACC, { plan: 'ultra' });
  const l = qp.list([{ kind: 'claude', account: 'acc-1' }]);
  assert.deepStrictEqual(l.accounts.map(x => x.kind + ':' + x.plan).sort(), ['antigravity:ultra', 'claude:pro']);
  assert.deepStrictEqual(l.windows, ['session', 'weekly', 'monthly']);

  // The level: nothing, the owner's alert at twice the threshold, the stop. 0 never acts.
  assert.deepStrictEqual([11, 10, 6, 5, 0].map(x => qp.level(x, 5)), [0, 1, 1, 2, 2]);
  assert.deepStrictEqual([3, 2, 1].map(x => qp.level(x, 1)), [0, 1, 2]);
  assert.deepStrictEqual([5, 0].map(x => qp.level(x, 0)), [0, 0]);
  // Which window an Antigravity pool is.
  const inH = h => new Date(Date.now() + h * 3600e3).toISOString();
  assert.deepStrictEqual([qp.poolWindow(inH(3)), qp.poolWindow(inH(100)), qp.poolWindow(inH(24 * 20)), qp.poolWindow('')], ['session', 'weekly', 'monthly', 'session']);
  console.log('ok the level against a threshold, and the window of a pool');
  console.log('4/4 passed');
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}
