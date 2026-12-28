'use strict';
// A failed answer (the limit spent with no text, a refusal) is billed like a good one. Sent again unchanged it fails and is billed again
// (owner, 28.12.2026: five in a row). So a request that failed is remembered for 24 hours by what was sent (question, content of the files,
// answer limit, thinking), and the same one is refused before it is sent.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const spend = require('./spend');

const FILE = path.join(path.dirname(spend.FILE), 'failed-asks.json');
const KEEP_MS = 864e5;
const WAY_OUT = 'split the question or cut the file, or give the work to a helper on another quota (Antigravity: Gemini Helium, low effort); a higher answer limit (maxAnswer) or thinkingOff also makes it a new request';

// How long an answer may be and how much the model thinks first: what the caller asks for, else the environment, else the tool's own limit.
function settings(opts, limit) {
  const o = opts || {};
  return {
    maxTokens: Number(o.maxTokens) || Number(process.env.ASK_MAX_TOKENS) || limit,
    thinkingOff: o.thinkingOff === undefined ? process.env.ASK_THINKING === 'off' : Boolean(o.thinkingOff),
  };
}

const keyOf = (sent, s) => crypto.createHash('sha256').update(JSON.stringify([sent, s.maxTokens, s.thinkingOff])).digest('hex');

function read(now) {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) {}
  return Object.fromEntries(Object.entries(m).filter(([, r]) => now - r.at < KEEP_MS));
}

function gate(key, now = Date.now()) {
  const r = read(now)[key];
  if (r) throw new Error(`not sent: this very request failed ${Math.max(1, Math.round((now - r.at) / 6e4))} min ago (${r.reason}, ${r.usd.toFixed(4)} USD spent for nothing) and would fail and be billed again. Change it: ${WAY_OUT}`);
}

function remember(key, reason, usd, now = Date.now()) {
  const m = read(now);
  m[key] = { at: now, reason, usd };
  const tmp = `${FILE}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(m));
  fs.renameSync(tmp, FILE);
}

// Why a billed answer is no answer; '' when it is one.
function reasonOf(message, text) {
  if (message.stop_reason === 'refusal') return `refusal: ${(message.stop_details || {}).category || 'no category'}`;
  return text ? '' : `no text, stop_reason ${message.stop_reason}`;
}

module.exports = { settings, keyOf, gate, remember, reasonOf, WAY_OUT, FILE };
