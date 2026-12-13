'use strict';
// The settings the owner changes on the board page (Settings tab), and the one place their
// defaults live. Each is a key of bridge_config.json; the code that uses one reads it through
// get(), so the page, the default and the behaviour cannot drift apart. Only what really acts is
// listed here: a key that nothing reads would be a switch connected to nothing. The plan and the quota stop
// thresholds of each account are not here: they are per account, in quota-plans.js, with their own block on the page.
// MCP servers loaded on demand are not here either: the machine mod owns that list (one owner per thing).
//
// The owner asked for the page on 24.11.2026, when a limit ("20 GB by default, maxFileGB in
// bridge_config.json") turned out to be something he could change only by editing a file.

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'bridge_config.json');

const SCHEMA = [
  { key: 'adminName', type: 'text', def: 'Owner', max: 60,
    label: 'Your name on the board', help: 'How the board signs what you write, and how agents address you.' },
  { key: 'uiLanguage', type: 'choice', def: 'en', options: (() => { try { return require('./ui-locale').LANGS; } catch (_) { return ['en']; } })(),
    label: 'Language of this page', help: 'The page is written in English. Choose another language and the board has it translated once, on this machine, by your own Claude (Haiku: through the Claude API if a key file is there, else through Claude Code); it takes a minute and a few cents, then reload the page. Service words follow the glossary locales/ui.glossary.json. What agents and you write is never translated.' },
  { key: 'activeWindowMinutes', type: 'number', def: 60, min: 5, max: 1440, unit: 'min',
    label: 'A session counts as active for', help: 'After its last turn. An active session is woken by any message addressed to it. A sleeping one is woken only by a message addressed to it by you or by the lead of a room it is in (tick the lead in the room\'s member list). Nothing else on the board wakes anybody. Applies from each session\'s next turn end.' },
  { key: 'helperProjectId', type: 'text', def: '', max: 120,
    label: 'Antigravity project for new helpers', help: 'The id of an Antigravity project (make one in Antigravity, e.g. "Claude Helpers", once): every helper a lead starts from now on is opened in it, titled "Claude helper \u00b7 <project>: <task>" and tagged claude-helper. Empty: the helpers are loose conversations with that title. Existing ones stay where they are.' },
  { key: 'maxHelpersPerLead', type: 'number', def: 3, min: 1, max: 10,
    label: 'Helpers one lead may keep', help: 'Antigravity conversations a lead may start at once. Each open conversation takes memory on this machine.' },
  { key: 'maxFileGB', type: 'number', def: 20, min: 0.1, max: 500, step: 0.1, unit: 'GB',
    label: 'Largest file between machines', help: 'For send_file, both ways: a larger file is refused here before it is sent, and there before it is kept.' },
  { key: 'dictationEngine', type: 'choice', def: 'browser', options: ['browser', 'whisper'],
    label: 'Dictation engine', help: 'What turns your speech into text when you press the microphone button. browser: the browser\'s own recogniser (Chrome: Google\'s service, Edge: Microsoft\'s); nothing to install, the sound goes to that service, quality and punctuation as that service gives them; Firefox has none worth using. whisper: a model on this machine (dictation/whisper_server.py), in any browser; it puts full stops and commas, takes your glossary, and nothing leaves the machine; it needs the dictation environment installed and is fast on an NVIDIA card. Neither spends agent quota.' },
  { key: 'dictationKeepLoaded', type: 'bool', def: false,
    label: 'Keep the dictation model loaded', help: 'For the whisper engine. On: the model is loaded when the board starts and stays in the video memory (about 1.2 GB), so every phrase is turned into text at once. Off: it is loaded with your first phrase (a few seconds) and unloaded ten minutes after the last one. Leave it off if you need the video memory for something else.' },
  { key: 'dictationLanguage', type: 'choice', def: 'uk-ua', options: ['uk-ua', 'en-us', 'en-gb', 'ru-ru', 'pl-pl', 'de-de', 'es-es', 'fr-fr', 'auto'],
    label: 'Dictation language', help: 'The language you speak when you dictate. auto lets the local model decide (it confuses close languages on short phrases); the browser engine has no auto and takes Ukrainian then.' },
  { key: 'dictationGlossary', type: 'text', def: '', max: 600,
    label: 'Dictation glossary', help: 'Your own words, names and abbreviations, separated by commas, as they should be written (e.g. QF, MCU, wDSP, BitPerfect). The local model is given them as a hint and spells them right more often. The browser engine does not use it.' },
  { key: 'fileKeepDays', type: 'number', def: 14, min: 0, max: 365, unit: 'days', slider: true,
    label: 'A received file is kept for', help: 'A file another machine sent here is deleted when the session it was for has finished with it, when you delete it below, or when nobody has touched it for this many days. 0: never deleted by the board.' },
  { key: 'archiveKeepDays', type: 'number', def: 14, min: 0, max: 365, unit: 'days', slider: true,
    label: 'An archived room is kept for', help: 'The zip of an archived room is deleted when nobody has opened it for this many days. 0: archives are kept for ever. A temporary room is never archived: it is deleted when its members close it.' },
  { key: 'courier', type: 'bool', def: true,
    label: 'Courier: a session that cannot hear is rung', help: 'After Claude Desktop restarts, a session hears nothing until it has a turn, and its mail lies unread. The board then asks one participant that can ring it, in one short message, to ring that session by its id: the lead of the room (the member you ticked), else the sender, else another member of the room that hears. Nobody can ring: the board tries again later and marks the session as not listening.' },
  { key: 'supervisorEffort', type: 'choice', def: 'low', options: ['minimal', 'low', 'medium', 'high'],
    label: 'Supervisor effort (Gemini)', help: 'The board supervisor in Antigravity runs on the cheapest Gemini model offered (Flash while it is offered, else Hydrogen) at this effort: describing pictures, answering you in its room.' },
  { key: 'contextSaveAt', type: 'number', def: 90, min: 0, max: 96, unit: '%',
    label: 'A session saves its work at this context fill', help: 'The per cent is of the window Claude compacts at: the model\'s own, or the smaller autoCompactWindow set in Claude\'s settings, so you do not recount it when you change that. When a Claude session\'s context reaches this per cent it is held once until it rewrites its slice (.agents/HANDOFF.md), documents and commits, and writes the exact next step; a second, last warning comes at 94 %. The board tells you which session and project in the supervisor room. A Claude session compacts itself at about 97 %. 0 switches it off. Applies at the session\'s next turn.' },
  { key: 'listenOnNetwork', type: 'bool', def: true,
    label: 'Other machines can reach this board', help: 'Off: the board answers this machine only, and linked machines lose it. Takes effect when the board restarts.', restart: true }
];

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (_) { return {}; }
}

const spec = key => SCHEMA.find(s => s.key === key);

// The value in force: the configured one when it is valid, else the default.
function get(key, cfg) {
  const s = spec(key);
  const v = (cfg || readConfig())[key];
  if (!s) return v;
  const c = coerce(s, v);
  return c.error || c.value === undefined ? s.def : c.value;
}

function coerce(s, v) {
  if (v === undefined || v === null || v === '') return { value: undefined };
  if (s.type === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) return { error: `${s.label}: a number` };
    if (n < s.min || n > s.max) return { error: `${s.label}: from ${s.min} to ${s.max}` };
    return { value: n };
  }
  if (s.type === 'choice') {
    const t = String(v).trim().toLowerCase();
    return s.options.includes(t) ? { value: t } : { error: `${s.label}: one of ${s.options.join(', ')}` };
  }
  if (s.type === 'bool') {
    if (v === true || v === 'true') return { value: true };
    if (v === false || v === 'false') return { value: false };
    return { error: `${s.label}: on or off` };
  }
  const t = String(v).trim();
  if (!t) return s.def === '' ? { value: undefined } : { error: `${s.label}: cannot be empty` };
  if (t.length > s.max) return { error: `${s.label}: ${s.max} characters at most` };
  return { value: t };
}

// For the page: every setting with its value in force and its default.
function list() {
  const cfg = readConfig();
  return SCHEMA.map(s => Object.assign({}, s, { value: get(s.key, cfg), set: cfg[s.key] !== undefined }));
}

// One setting changed from the page. null / '' puts the default back (the key is removed).
// The file is written whole through a temporary file, so a crash never leaves half a config.
function set(key, value) {
  const s = spec(key);
  if (!s) return { error: `"${key}" is not a setting of this page` };
  const c = coerce(s, value);
  if (c.error) return { error: c.error };
  const cfg = readConfig();
  if (c.value === undefined) delete cfg[key]; else cfg[key] = c.value;
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
  return { key, value: get(key, cfg), restart: !!s.restart };
}

module.exports = { SCHEMA, get, list, set };
