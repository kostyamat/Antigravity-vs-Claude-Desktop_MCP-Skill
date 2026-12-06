'use strict';
// How full a Claude session's context is, read from its own transcript, and when to make it save.
//
// The owner, 18.11.2026: by the time a session learns it is short of room it has lost the work —
// the slice was not rewritten before the compaction. The bridge knew a session's fill only when
// the session happened to report its usage (report_usage), which is minutes or hours old. The
// transcript knows it after every turn: each assistant entry carries the tokens the model was given
// (input + cache read + cache written), which is the context the session now carries.
//
// At the owner's setting (contextSaveAt, 90 per cent by default) and at 94 the Stop hook holds the session once per step and
// has it rewrite its slice, document and commit, and write the exact next step, before it goes idle. A compaction empties the context and starts the steps again.

const fs = require('fs');
const path = require('path');

const STEPS = [90, 94];   // the default ladder: the owner's setting contextSaveAt (settings.js) and the last warning
const LAST = 94;

// The steps for a first step `at` per cent: that one, and the last warning above it. 0 is off.
const stepsFor = at => {
  const a = Number(at);
  if (!(a > 0)) return [];
  return a >= LAST ? [Math.min(a, 99)] : [a, LAST];
};
const TAIL_BYTES = 2 * 1024 * 1024;

// The window the fill is measured against: the one Claude compacts at. The model's own window (the 5 family carries a
// million tokens), unless the person set a smaller one for auto-compaction in Claude's settings (autoCompactWindow, for
// the model or for all): with 500 000 there, "90 per cent" is 450 000 tokens, not 900 000 that the session never
// reaches (owner, 06.12.2026).
function compactWindow(model) {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude');
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    const per = ((s.modelSettings || {})[String(model || '')] || {}).autoCompactWindow;
    const n = Number(per) > 0 ? Number(per) : Number(s.autoCompactWindow);
    return n > 0 ? n : 0;
  } catch (_) { return 0; }
}
function windowOf(model, reported) {
  const own = Number(reported) > 0 ? Number(reported)
    : /claude-(opus|fable|sonnet|haiku)-5/i.test(String(model || '')) ? 1000000 : 200000;
  const cut = compactWindow(model);
  return cut && cut < own ? cut : own;
}

function tail(file) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift();
    return lines;
  } finally { fs.closeSync(fd); }
}

// { tokens, size, pct, model } of the newest main-thread assistant turn, or null.
function fill(transcript, reportedSize) {
  if (!transcript) return null;
  let lines;
  try { lines = tail(transcript); } catch (_) { return null; }
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || l.indexOf('"usage"') < 0) continue;
    let e;
    try { e = JSON.parse(l); } catch (_) { continue; }
    if (e.type !== 'assistant' || e.isSidechain) continue;
    const u = (e.message && e.message.usage) || null;
    if (!u) continue;
    const tokens = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
    const size = windowOf(e.message.model, reportedSize);
    return { tokens, size, pct: Math.round(100 * tokens / size), model: e.message.model || '' };
  }
  return null;
}

// The step this fill has newly reached for this window (remembered in runDir), or 0.
function due(runDir, win, f, steps) {
  if (!f || !win) return 0;
  const step = (steps || STEPS).filter(s => f.pct >= s).pop() || 0;
  const file = path.join(runDir, 'ctx_' + String(win).replace(/[^\w.-]/g, '_') + '.json');
  let had = 0;
  try { had = JSON.parse(fs.readFileSync(file, 'utf8')).step || 0; } catch (_) {}
  if (step < had) { try { fs.writeFileSync(file, JSON.stringify({ step, at: new Date().toISOString() })); } catch (_) {} return 0; }
  if (!step || step === had) return 0;
  try { fs.mkdirSync(runDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ step, at: new Date().toISOString() })); } catch (_) {}
  return step;
}

function text(f) {
  const k = n => Math.round(n / 1000) + 'k';
  return `the context of this session is at ${f.pct} % (${k(f.tokens)} of ${k(f.size)} tokens); it is compacted at about 97 %. ` +
    'Before anything else: rewrite .agents/HANDOFF.md (state, the exact next step, what your helpers hold), put findings in their canonical ' +
    'places, commit what is verified, and write down in two or three lines where you stopped and what the next step is; then say you are ' +
    'ready for the compaction and go on with small steps.' + (f.pct >= 94 ? ' This is the last warning before the compaction.' : '');
}

module.exports = { fill, due, text, windowOf, stepsFor, STEPS };
