'use strict';
// The settings the owner changes on the board page (Settings tab), and the one place their
// defaults live. Each is a key of bridge_config.json; the code that uses one reads it through
// get(), so the page, the default and the behaviour cannot drift apart. Only what really acts is
// listed here: a key that nothing reads would be a switch connected to nothing.
//
// The owner asked for the page on 24.11.2026, when a limit ("20 GB by default, maxFileGB in
// bridge_config.json") turned out to be something he could change only by editing a file.

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'bridge_config.json');

const SCHEMA = [
  { key: 'adminName', type: 'text', def: 'Owner', max: 60,
    label: 'Your name on the board', help: 'How the board signs what you write, and how agents address you.' },
  { key: 'activeWindowMinutes', type: 'number', def: 60, min: 5, max: 1440, unit: 'min',
    label: 'A session counts as active for', help: 'After its last turn. An active session is woken by any message addressed to it. A sleeping one is woken only by a message addressed to it by you or by the lead of a room it is in (tick the lead in the room\'s member list). Nothing else on the board wakes anybody. Applies from each session\'s next turn end.' },
  { key: 'maxHelpersPerLead', type: 'number', def: 3, min: 1, max: 10,
    label: 'Helpers one lead may keep', help: 'Antigravity conversations a lead may start at once. Each open conversation takes memory on this machine.' },
  { key: 'maxFileGB', type: 'number', def: 20, min: 0.1, max: 500, step: 0.1, unit: 'GB',
    label: 'Largest file between machines', help: 'For send_file, both ways: a larger file is refused here before it is sent, and there before it is kept.' },
  { key: 'courier', type: 'bool', def: true,
    label: 'Courier: the room\'s lead rings a session that cannot hear', help: 'After Claude Desktop restarts, a session hears nothing until it has a turn, and mail addressed to it lies unread. The board then asks the lead of the room (the member you ticked) in one short message to ring that session by its id. No lead ticked, or the lead cannot hear either: the board only marks the session as not listening.' },
  { key: 'supervisorEffort', type: 'choice', def: 'low', options: ['minimal', 'low', 'medium', 'high'],
    label: 'Supervisor effort (Gemini)', help: 'The board supervisor in Antigravity runs on the cheapest Gemini model offered (Flash while it is offered, else Hydrogen) at this effort: describing pictures, rescue notes, catch-ups, answering you in its room.' },
  { key: 'claudePlan', type: 'choice', def: 'pro', options: ['pro', 'max5', 'max20'],
    label: 'Claude plan of your leads', help: 'Pro, Max 5x or Max 20x. The same per cent of a bigger plan is more work: 1 % of Max 20x is about 20 % of Pro. The board warns and stops leads by what is left in Pro-equivalent per cent, so a lead on Max 20x is not frightened at 3 % and one on Pro is stopped in time.' },
  { key: 'antigravityPlan', type: 'choice', def: 'pro', options: ['pro', 'ultra'],
    label: 'Antigravity plan of your helpers', help: 'Pro or Ultra. Ultra is counted as 4 times Pro until it is measured (an estimate: correct it in settings.js PLANS). The board warns and stops helpers by what is left in Pro-equivalent per cent; the last 5 % is a floor for every plan.' },
  { key: 'quotaTellsLeads', type: 'bool', def: false,
    label: 'The board messages leads about their helpers\' quota', help: 'Off (recommended): a lead sees the quota in its status line, asks with set_helper({quota: true}), stops its helper itself (set_helper({helper, stop: true})) and resumes it. On: the board also writes to every lead at the warning and at the stop. The board still stops helpers by itself at the floor.' },
  { key: 'heldMcpServers', type: 'text', def: '', max: 600,
    label: 'MCP servers loaded on demand', help: 'Names as /mcp lists them, separated by commas; a trailing * is a wildcard (claude.ai *). A server on this list is not started with a session, so its tools do not cost every start; a session loads one with the `use` tool of the Claude mod when it needs it. Applies to sessions started after the change.' },
  { key: 'contextSaveAt', type: 'number', def: 90, min: 0, max: 96, unit: '%',
    label: 'A session saves its work at this context fill', help: 'When a Claude session\'s context reaches this per cent it is held once until it rewrites its slice (.agents/HANDOFF.md), documents and commits, and writes the exact next step; a second, last warning comes at 94 %. The board tells you which session and project in the supervisor room. A Claude session compacts itself at about 97 %. 0 switches it off. Applies at the session\'s next turn.' },
  { key: 'listenOnNetwork', type: 'bool', def: true,
    label: 'Other machines can reach this board', help: 'Off: the board answers this machine only, and linked machines lose it. Takes effect when the board restarts.', restart: true }
];

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (_) { return {}; }
}

const spec = key => SCHEMA.find(s => s.key === key);

// How many times larger than a Pro plan: Claude's are published (Max 5x, Max 20x); Antigravity's Ultra is an estimate.
const PLANS = { claude: { pro: 1, max5: 5, max20: 20 }, antigravity: { pro: 1, ultra: 4 } };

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

// The factor of the plan chosen for 'claude' (leads) or 'antigravity' (helpers).
function planFactor(kind, cfg) {
  const key = kind === 'claude' ? 'claudePlan' : 'antigravityPlan';
  return (PLANS[kind] || {})[get(key, cfg)] || 1;
}

module.exports = { SCHEMA, PLANS, get, list, set, planFactor };
