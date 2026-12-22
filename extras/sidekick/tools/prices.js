'use strict';
// Which Claude models these tools may use on API credits, and what they cost (USD per million tokens, standard; a batch is half).
// Check the numbers against the pricing page of the Claude Platform docs before you rely on a cost estimate: prices change.
// Pick the model by the work: the cheapest that does it, and the strongest only where it pays.

const TABLE = {
  'claude-haiku-5-5':  { in: 0.10, out: 0.50, long: { over: 100000, in: 0.50, out: 2.50 }, use: 'screens, taps, reading a log digest, translation of plain text, classification, extraction' },
  'claude-sonnet-5-6': { in: 2,    out: 10,   use: 'translation that must be exact, summaries of long material, research notes, review of a small change' },
  'claude-opus-5-6':   { in: 4,    out: 20,   use: 'long analysis, reading a subsystem, reasoning in a reverse-engineering result' },
  'claude-fable-5-2':  { in: 8,    out: 40,   use: 'the hardest reasoning and research; one run can cost several dollars: set a budget and say why in the task' },
  // The versions before (22.12.2026): still served, so a job saved with one of them can finish; the aliases never pick them.
  'claude-sonnet-5-5': { in: 2,    out: 10,   use: 'previous Sonnet: only by its full name' },
  'claude-opus-5-5':   { in: 4,    out: 20,   use: 'previous Opus: only by its full name' }
};
const ALIAS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6', fable: 'claude-fable-5-2' };

function resolve(name) {
  const n = String(name || 'haiku').toLowerCase();
  const id = ALIAS[n] || n;
  if (!TABLE[id]) throw new Error(`unknown model "${name}"; one of ${Object.keys(ALIAS).join(', ')}`);
  return id;
}

// USD for these tokens on this model; batch = half. Haiku costs five times more for a request whose prompt is over 100 000 tokens.
// prompt: the length of ONE request's prompt, by default tin; a caller that sums several requests passes 0 (each of them is short).
function cost(model, tin, tout, batch, prompt = tin) {
  const row = TABLE[resolve(model)];
  const p = row.long && prompt > row.long.over ? row.long : row;
  return ((tin * p.in + tout * p.out) / 1e6) * (batch ? 0.5 : 1);
}

module.exports = { TABLE, ALIAS, resolve, cost };
