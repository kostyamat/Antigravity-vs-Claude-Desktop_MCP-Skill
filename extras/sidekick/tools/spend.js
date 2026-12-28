#!/usr/bin/env node
'use strict';
// What these tools spend of your API credits: one JSON-lines file, written by every tool after a run, read before a run.
// The guard is the billing cycle, not the day: a run that would take the cycle past the limit minus a reserve is refused. The defaults
// (200 USD a cycle, 10 kept in reserve, the cycle starts on the 1st) are only a starting point: set your own with the options below.
//
//   node tools/spend.js                       the report: today, this cycle, by tool and model, by day and tool, what is left
//   node tools/spend.js --limit 200 --reserve 10 --cycle-day 12     keep these in %LOCALAPPDATA%/api-spend/config.json
//
// The true balance is the Console's (platform.claude.com, Billing): this file only counts what these tools asked for.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.API_SPEND_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'api-spend');
const FILE = path.join(DIR, 'spend.jsonl');
const CONFIG = path.join(DIR, 'config.json');
const DEFAULTS = { limit: 200, reserve: 10, cycleDay: 1 };

function config() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (_) {}
  return Object.assign({}, DEFAULTS, c);
}

// The first moment of the billing cycle that `now` is in: the cycleDay-th of this month, or of the last one if it has not come yet.
function cycleStart(now, cycleDay) {
  const d = new Date(now);
  const day = Math.min(28, Math.max(1, Number(cycleDay) || 1));
  const y = d.getUTCDate() >= day ? d.getUTCFullYear() : (d.getUTCMonth() === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear());
  const m = d.getUTCDate() >= day ? d.getUTCMonth() : (d.getUTCMonth() === 0 ? 11 : d.getUTCMonth() - 1);
  return new Date(Date.UTC(y, m, day)).toISOString();
}

function read() {
  try { return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); } catch (_) { return []; }
}

// failed: why a billed run gave nothing (no text, a refusal), so that money spent for nothing can be counted.
function record(tool, model, usd, note, failed) {
  if (!(usd >= 0)) return;
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(FILE, JSON.stringify({ at: new Date().toISOString(), tool, model, usd: Number(usd.toFixed(6)), from: path.basename(process.cwd()), ...(note ? { note: String(note).slice(0, 120) } : {}), ...(failed ? { failed: String(failed).slice(0, 120) } : {}) }) + '\n');
}

function status(now) {
  const t = now === undefined ? Date.now() : now;
  const c = config();
  const start = cycleStart(t, c.cycleDay);
  const rows = read();
  const cyc = rows.filter(r => r.at >= start);
  const today = new Date(t).toISOString().slice(0, 10);
  const sum = list => list.reduce((a, r) => a + (Number(r.usd) || 0), 0);
  const by = {};
  for (const r of cyc) { const k = `${r.tool} / ${r.model}`; by[k] = (by[k] || 0) + (Number(r.usd) || 0); }

  const todayBy = {};
  for (const r of cyc) if (r.at.startsWith(today)) todayBy[`${r.tool} / ${r.model}`] = (todayBy[`${r.tool} / ${r.model}`] || 0) + (Number(r.usd) || 0);

  // Where the money goes, day by day (owner, 13.12.2026): the last seven days, by tool.
  const days = {};
  const since = new Date(t - 7 * 864e5).toISOString();
  for (const r of rows.filter(x => x.at >= since)) {
    const d = r.at.slice(0, 10);
    days[d] = days[d] || {};
    days[d][r.tool] = (days[d][r.tool] || 0) + (Number(r.usd) || 0);
  }
  return { limit: c.limit, reserve: c.reserve, start, cycle: sum(cyc), today: sum(cyc.filter(r => r.at.startsWith(today))), left: c.limit - sum(cyc), by, days, todayBy, failed: sum(cyc.filter(r => r.failed)), failedCount: cyc.filter(r => r.failed).length };
}

// Refuse a run that would take the cycle past the limit minus the reserve (the reserve is for the leads' own high-value calls).
function guard(estimateUsd, now) {
  const s = status(now);
  if (s.cycle + estimateUsd > s.limit - s.reserve) {
    throw new Error(`the monthly budget: ${s.cycle.toFixed(2)} of ${s.limit} USD spent in this cycle (a reserve of ${s.reserve} is kept), this run needs about ${estimateUsd.toFixed(2)}; change the limit with tools/spend.js --limit`);
  }
  return s;
}

module.exports = { record, status, guard, cycleStart, config, FILE };

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = n => { const i = a.indexOf(n); return i >= 0 ? Number(a[i + 1]) : undefined; };
  if (opt('--limit') !== undefined || opt('--reserve') !== undefined || opt('--cycle-day') !== undefined) {
    const c = config();
    if (opt('--limit') !== undefined) c.limit = opt('--limit');
    if (opt('--reserve') !== undefined) c.reserve = opt('--reserve');
    if (opt('--cycle-day') !== undefined) c.cycleDay = opt('--cycle-day');
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(CONFIG, JSON.stringify(c));
  }
  const s = status();
  console.log(`cycle since ${s.start.slice(0, 10)}: ${s.cycle.toFixed(4)} of ${s.limit} USD counted (reserve ${s.reserve}); today ${s.today.toFixed(4)}; left ${s.left.toFixed(2)}`);
  for (const [k, v] of Object.entries(s.by).sort((x, y) => y[1] - x[1])) console.log(`  ${v.toFixed(4)}  ${k}`);
  if (s.failedCount) console.log(`  spent on ${s.failedCount} failed answer(s) in this cycle: ${s.failed.toFixed(4)}`);
  console.log('by day and tool (last 7 days):');
  for (const [d, tools] of Object.entries(s.days).sort()) {
    const total = Object.values(tools).reduce((a, b) => a + b, 0);
    console.log(`  ${d}: ${total.toFixed(2)} USD = ` + Object.entries(tools).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' \u00b7 '));
  }
  console.log('The true balance is in the Console (Billing); this counts what these tools asked for.');
}
