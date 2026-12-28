'use strict';
// The board's page in the person's language: the board's side.
//
// The page is English (ui/index.html, ui/board.js). The setting uiLanguage names another language; its
// translation is the file locales/ui.<lang>.json, which is MADE ON THIS MACHINE and never shipped: the first time
// the language is chosen (on the Settings tab, or `install-bridge --language uk`), a cheap model translates the
// page's words (ui-strings.js) with the glossary of service words (locales/ui.glossary.json), so that a room does
// not become a hotel room and the supervisor does not become a director. The model is the person's own Haiku:
// through the Claude API when a key file is there (ANTHROPIC_KEY_FILE, or ~/.claude/anthropic_api_key.txt), else
// through their Claude Code (`claude -p --model haiku`). A few cents, once; after an update only the new words.
//
// The page takes the translation as a script (/api/ui-locale.js -> window.UI_LOCALE) and shows it (ui/i18n.js).
// A word the file does not have stays English. English itself needs no file.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DIR = path.join(__dirname, 'locales');
const GLOSSARY = path.join(DIR, 'ui.glossary.json');
const MODEL = 'claude-haiku-5-5';
const BATCH = 60;

// The languages offered on the Settings tab: code -> its English name (what the model is told to translate into).
const NAMES = {
  en: 'English', uk: 'Ukrainian', pl: 'Polish', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese',
  cs: 'Czech', sk: 'Slovak', ro: 'Romanian', bg: 'Bulgarian', lt: 'Lithuanian', lv: 'Latvian', et: 'Estonian', tr: 'Turkish',
  nl: 'Dutch', sv: 'Swedish', fi: 'Finnish', el: 'Greek', hu: 'Hungarian', ka: 'Georgian', ru: 'Russian', zh: 'Chinese (Simplified)',
  ja: 'Japanese', ko: 'Korean',
};
const LANGS = Object.keys(NAMES);

const valid = lang => /^[a-z]{2}$/.test(String(lang || '')) && Boolean(NAMES[lang]);
const fileOf = lang => path.join(DIR, `ui.${lang}.json`);

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }

// The translation of a language: { lang, strings: { english: translated } }; empty for English or a missing file.
function load(lang) {
  if (!valid(lang) || lang === 'en') return { lang: 'en', strings: {} };
  const j = readJson(fileOf(lang));
  return { lang, strings: (j && j.strings && typeof j.strings === 'object') ? j.strings : {} };
}

function glossary(lang) {
  const g = readJson(GLOSSARY) || {};
  return { terms: g.terms || {}, keep: g.keep || [], fixed: (g.languages && g.languages[lang]) || {} };
}

// What the page loads before its own code: the chosen language's translation, or nothing for English.
function script(lang) {
  const l = load(lang);
  return 'window.UI_LOCALE = ' + JSON.stringify(l.lang === 'en' ? { lang: 'en', strings: {} } : l).replace(/</g, '\\u003c') + ';\n';
}

// How much of the page a language covers now: { lang, total, have, missing: [...] }.
function status(lang) {
  const { strings } = require('./ui-strings').listStrings();
  const have = load(lang).strings;
  const missing = lang === 'en' || !valid(lang) ? [] : strings.filter(s => !have[s]);
  return { lang: valid(lang) ? lang : 'en', name: NAMES[lang] || '', total: strings.length, have: strings.length - missing.length, missing };
}

// ── the translation itself ───────────────────────────────────────────────────────────────────

function prompt(lang, batch) {
  const g = glossary(lang);
  const terms = Object.entries(g.terms).map(([w, what]) => `- "${w}": ${what}${g.fixed[w] ? ` Translate it as "${g.fixed[w]}".` : ''}`).join('\n');
  return [
    `Translate the interface texts of a web page into ${NAMES[lang]}. The page is "Agent Bridge": a message board where a person and`,
    'several AI coding agents (Claude, Gemini / Antigravity) pass tasks, answers and documents to each other.',
    '',
    'Words of this page with a meaning of their own. Keep one translation for each through all the texts:',
    terms,
    '',
    `Never translate, leave exactly as written: ${g.keep.join(', ')}; anything in {curly braces}; file names, commands, code,`,
    'keys (tskey-…), search forms like agent:claude, numbers, units, symbols and emoji, and punctuation at the start or the end of a',
    'text (a text that ends with a colon, an opening quote or a bracket keeps it: it is continued by a value).',
    'Keep the tone: short, plain, the way a good application speaks. A one-word text is a button or a label: translate it as one.',
    'Lower-case one-word texts are states or small tags (done, blocked, lead, urgent): keep them lower-case.',
    '',
    'Answer with ONE JSON object and nothing else: each key is the English text exactly as given, its value the translation.',
    '',
    JSON.stringify(batch, null, 0),
  ].join('\n');
}

// The translations a model's answer holds for this batch: a text is taken only if its {values} survived.
function accept(batch, answer) {
  const out = {};
  let obj = null;
  const m = /\{[\s\S]*\}/.exec(String(answer || ''));
  try { obj = m ? JSON.parse(m[0]) : null; } catch (_) { obj = null; }
  if (!obj || typeof obj !== 'object') return out;
  const marks = s => (String(s).match(/\{\w+\}/g) || []).sort().join(' ');
  for (const en of batch) {
    const t = obj[en];
    if (typeof t !== 'string' || !t.trim() || marks(t) !== marks(en)) continue;
    out[en] = t.replace(/\s+/g, ' ').trim();
  }
  return out;
}

function keyFile() { return process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt'); }
function apiKey() { try { const k = fs.readFileSync(keyFile(), 'utf8').trim(); return /^sk-ant-/.test(k) ? k : ''; } catch (_) { return ''; } }

async function askApi(text, key) {
  // The one count of the API credits, and its limits. Loaded here: the words of the page need neither.
  const prices = require('./extras/sidekick/tools/prices'), spend = require('./extras/sidekick/tools/spend');
  spend.guard(prices.cost(MODEL, Math.ceil(text.length / 3.5), 4000, false), { tool: 'ui-locale', model: MODEL });
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 8000, messages: [{ role: 'user', content: text }] }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('the Claude API answered ' + res.status + ': ' + String((j.error && j.error.message) || '').slice(0, 200));
  const answer = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const u = j.usage || {};
  spend.record('ui-locale', MODEL, prices.cost(MODEL, u.input_tokens || 0, u.output_tokens || 0, false), '', answer ? '' : 'no text, stop_reason ' + j.stop_reason);
  return answer;
}

// Why Claude Code failed, in words the owner can act on. Claude Code prints its own errors on stdout, so stderr is often
// empty (10.12.2026: "Claude Code ended with 1:" and nothing else, while the reason was an expired sign-in).
function cliFailure(code, err, out) {
  const why = (String(err).trim() || String(out).trim()).slice(-200);
  if (/authenticat|oauth|log ?in|sign ?in|credential|api key/i.test(why)) {
    return 'Claude Code on this machine is not signed in (' + why + '). Open a terminal, run claude and sign in; the board then ' +
      'translates the page by itself within 5 minutes. Or put an Anthropic API key into ' + keyFile() + '.';
  }
  return 'Claude Code ended with ' + code + (why ? ': ' + why : ' and said nothing');
}

// Through the person's own Claude Code: one print-mode request on the cheap model, the prompt on stdin, no tools.
// AGENT_BRIDGE_COURIER makes the board's own hooks leave this one-off session alone (bridge-hook.js): it is no window of the board.
function askCli(text) {
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const child = spawn('claude', ['-p', '--model', MODEL, '--max-turns', '1', '--output-format', 'text'],
      { cwd: os.tmpdir(), shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, { AGENT_BRIDGE_COURIER: '1' }) });
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} reject(new Error('Claude Code did not answer in 4 minutes')); }, 240000);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); reject(new Error('Claude Code could not be started: ' + e.message)); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(cliFailure(code, err, out))); });
    child.stdin.end(text);
  });
}

let running = null;       // { lang, done, total, error } while a translation is being made, for the Settings tab

// Make (or complete) the translation of a language. ask: the model call, replaced in tests.
// -> { lang, added, have, total, via } ; throws with what is missing when nothing can translate.
async function translate(lang, opts) {
  const o = opts || {};
  if (!valid(lang) || lang === 'en') throw new Error('choose a language other than English: ' + LANGS.filter(l => l !== 'en').join(', '));
  const log = o.log || (() => {});
  const st = status(lang);
  const strings = load(lang).strings;
  let ask = o.ask, via = 'test';
  if (!ask) {
    const key = apiKey();
    ask = key ? (t => askApi(t, key)) : askCli;
    via = key ? 'the Claude API' : 'Claude Code';
  }
  if (!st.missing.length) return { lang, added: 0, have: st.have, total: st.total, via };
  running = { lang, done: 0, total: st.missing.length, error: '' };
  let added = 0;
  try {
    for (let i = 0; i < st.missing.length; i += BATCH) {
      const batch = st.missing.slice(i, i + BATCH);
      log(`  … ${NAMES[lang]}: ${i + 1}-${i + batch.length} of ${st.missing.length} through ${via}`);
      const got = accept(batch, await ask(prompt(lang, batch)));
      Object.assign(strings, got);
      added += Object.keys(got).length;
      running.done = Math.min(st.missing.length, i + batch.length);
      // Written after every batch: a failure later keeps what was done.
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(fileOf(lang), JSON.stringify({ lang, name: NAMES[lang], made: new Date().toISOString(), model: MODEL, strings }, null, 1) + '\n');
    }
  } catch (e) { running.error = e.message; throw e; } finally { const r = running; const t = setTimeout(() => { if (running === r) running = null; }, 60000); if (t.unref) t.unref(); }   // must not keep a finished command alive for a minute
  return { lang, added, have: st.have + added, total: st.total, via };
}

// For the Settings tab: the chosen language, what it covers, and whether a translation is being made now.
function state(lang) {
  const st = status(lang);
  return { lang: st.lang, name: st.name, total: st.total, have: st.have, missing: st.missing.length,
    running: running ? { lang: running.lang, done: running.done, total: running.total, error: running.error } : null,
    how: apiKey() ? 'api' : 'claude' };
}

module.exports = { NAMES, LANGS, valid, load, script, status, state, translate, prompt, accept, fileOf, cliFailure, askApi };

if (require.main === module) {
  const a = process.argv.slice(2);
  const lang = a[a.indexOf('--lang') + 1];
  if (!a.includes('--lang')) { console.log('node ui-locale.js --lang <code>     one of: ' + LANGS.join(', ')); process.exit(0); }
  translate(lang, { log: console.log })
    .then(r => console.log(`  ✅ ${NAMES[r.lang]}: ${r.have} of ${r.total} texts translated (${r.added} new, through ${r.via}). Choose it on the board's Settings tab.`))
    .catch(e => { console.error('  ⚠️ ' + e.message); process.exitCode = 1; });
}
