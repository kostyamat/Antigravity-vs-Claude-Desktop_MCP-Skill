'use strict';
// A model dearer than Haiku is asked only after Haiku. The written reason ("why") did not hold: 126 Sonnet questions in a week, 23.59 USD
// of 36.86, 25 of them pictures, some with a reason that only repeats the task, some from the command line with none (owner, 25.12.2026:
// "you said Haiku copes, so why Sonnet?"). This gate stands in the tools themselves, so a script and the mod meet the same one.
//   1. A picture always goes to Haiku.
//   2. Anything else: Haiku has answered about at least one of these files in the last two days.
//   0. `dearPerDay` 0 closes them altogether and `dearInstead` says whom to ask then (this owner's machine, 26.12.2026: a Gemini helper,
//      whose quota stood unused all day).
//   3. At most `dearPerDay` USD a day on dearer models (config.json beside the spend ledger; 1 by default, counted by UTC day).
const fs = require('fs');
const path = require('path');
const spend = require('./spend');

const SEEN = path.join(path.dirname(spend.FILE), 'haiku-seen.json');
const KEEP_MS = 2 * 864e5;
const isDear = model => !/haiku/i.test(String(model));
const key = file => path.resolve(file).toLowerCase();

function seen(now) {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(SEEN, 'utf8')); } catch (_) {}
  return Object.fromEntries(Object.entries(m).filter(([, t]) => now - t < KEEP_MS));
}

// Haiku answered about these files: a dearer model may now be asked about them.
function answered(model, files, now = Date.now()) {
  if (isDear(model)) return;
  const m = seen(now);
  for (const f of files) m[key(f)] = now;
  try {
    fs.mkdirSync(path.dirname(SEEN), { recursive: true });
    const tmp = `${SEEN}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(m));
    fs.renameSync(tmp, SEEN);
  } catch (_) {}
}

function gate(model, files, pictures, estimateUsd, now = Date.now()) {
  if (!isDear(model)) return;
  const c = spend.config();
  const max = Number(c.dearPerDay ?? 1);
  if (max <= 0) throw new Error(`${model} is closed on this machine. ${c.dearInstead || 'Leave the model out: Haiku answers.'}`);
  if (pictures) throw new Error(`a picture goes to Haiku, not to ${model}: leave the model out`);
  const m = seen(now);
  if (!files.some(f => m[key(f)])) throw new Error(`ask Haiku about these files first (leave the model out, cut the file to what matters); ${model} costs about 20 times more and is for what Haiku has answered wrongly`);
  const used = Object.entries(spend.status(now).todayBy).filter(([k]) => isDear(k)).reduce((a, [, v]) => a + v, 0);
  if (used + estimateUsd > max) throw new Error(`dearer models have ${max} USD a day, ${used.toFixed(2)} is spent, this needs about ${estimateUsd.toFixed(2)}: split the question and ask Haiku`);
}

module.exports = { gate, answered, isDear, SEEN };
