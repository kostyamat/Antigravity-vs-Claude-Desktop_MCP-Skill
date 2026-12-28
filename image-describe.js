'use strict';
// A picture described by Claude Haiku on the owner's API credits, when the supervisor's own model cannot do it.
//
// A picture the owner attaches gets a text file beside it, and the supervisor (a Gemini conversation) is asked to
// write the description into it. When that model has no quota, is switched off, or just does not write, the file
// stayed "Not described yet" and the session the message was for looked at the picture itself, on its own quota:
// the dearest model on the machine doing the cheapest work (owner, 06.12.2026). This is the way round: one request
// to Haiku, a fraction of a cent, only if the owner keeps an API key on this machine (the same file the page's
// translation uses: ANTHROPIC_KEY_FILE, or ~/.claude/anthropic_api_key.txt). No key: nothing here runs, and the
// session is told to ask a cheap model itself.
//
// WHEN it runs is the supervisor's decision (supervisor.js sweepDescriptions); this file only knows how.

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./extras/sidekick/tools/prices');
const spend = require('./extras/sidekick/tools/spend');   // the one count of the API credits, and its limits

const MODEL = 'claude-haiku-5-5';
const MARK = /_Not described yet\.[^\n]*_/;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_BYTES = 3.7 * 1024 * 1024;      // the API takes 5 MB of base64 for one picture

// The same words the supervisor's rule sheet asks of its model (SUPERVISOR.md, DESCRIBE).
const PROMPT =
  'Someone attached this picture to a message for a software agent. The agent will read your description instead of ' +
  'opening the picture, so the description must stand in for it. Write what is there, not what you think it means: ' +
  'what the picture shows; every piece of visible text word for word, in its own language; for a screenshot, the ' +
  'application, the screen, the state of each control, any error; numbers, units, file names and versions exactly as ' +
  'shown; where things are when the place matters. Say plainly what cannot be read. 100 to 400 words. No guessing, no ' +
  'advice, no greeting: the description only, in English (quoted text stays in its language).';

function keyFile() { return process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt'); }
function apiKey() { try { const k = fs.readFileSync(keyFile(), 'utf8').trim(); return /^sk-ant-/.test(k) ? k : ''; } catch (_) { return ''; } }

const typeOf = source => TYPES[path.extname(String(source || '')).toLowerCase()] || '';
function waiting(md) { try { return MARK.test(fs.readFileSync(md, 'utf8')); } catch (_) { return false; } }

// Can this file be described here at all? '' when it can, else why not (for the log, not for the owner).
function cannot(source) {
  if (!typeOf(source)) return 'not a picture this model takes';
  if (!apiKey()) return 'no API key on this machine';
  let size = 0;
  try { size = fs.statSync(source).size; } catch (_) { return 'the picture is gone'; }
  if (!size || size > MAX_BYTES) return 'the picture is larger than 3.7 MB';
  return '';
}

// Describe `source` into `md`. -> { written, chars, why } ; throws when the API refuses. The description that somebody
// else wrote meanwhile is never overwritten: the file is looked at again after the answer came.
async function describe(source, md, deps) {
  const why = cannot(source);
  if (why) return { written: false, why };
  if (!waiting(md)) return { written: false, why: 'already described' };
  spend.guard(prices.cost(MODEL, 2000, 1500, false), { tool: 'image-describe', model: MODEL });
  const res = await ((deps && deps.fetch) || fetch)('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey(), 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1500, messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: typeOf(source), data: fs.readFileSync(source).toString('base64') } },
      { type: 'text', text: PROMPT }] }] }),
  });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  if (!res.ok) throw new Error('the Claude API answered ' + res.status + ': ' + String((j.error && j.error.message) || '').slice(0, 200));
  const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('').trim();
  const u = j.usage || {};
  spend.record('image-describe', MODEL, prices.cost(MODEL, u.input_tokens || 0, u.output_tokens || 0, false), path.basename(source), text ? '' : 'no text, stop_reason ' + j.stop_reason);
  if (!text) throw new Error('the Claude API answered with no text');
  let body;
  try { body = fs.readFileSync(md, 'utf8'); } catch (_) { return { written: false, why: 'the text file is gone' }; }
  if (!MARK.test(body)) return { written: false, why: 'already described' };
  const note = '_Described by Claude Haiku on API credits' + (deps && deps.reason ? ' (' + deps.reason + ')' : '') + '._';
  fs.writeFileSync(md, body.replace(MARK, () => text + '\n\n' + note), 'utf8');
  return { written: true, chars: text.length };
}

module.exports = { describe, cannot, waiting, apiKey, typeOf, MODEL, MAX_BYTES };
