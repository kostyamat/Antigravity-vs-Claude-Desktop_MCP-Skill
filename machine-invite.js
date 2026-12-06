'use strict';
// An invitation: one line the owner sends to a member of his team, which links that person's machine to this board.
//
// Linking a machine far away used to be a ritual: make a one-time key in Tailscale's admin console, send it, the
// other person installs Tailscale, joins, finds this board's address, links, and then the owner presses Allow here.
// An invitation carries all of it:
//   - a one-time Tailscale auth key, so the other machine can join the owner's tailnet. The board makes it itself
//     through Tailscale's API when the owner has put an API access token in a file on this machine; without the
//     token he pastes a one-time key he made by hand, and the rest is the same;
//   - this board's addresses and port;
//   - a one-time pass: the board that knocks with it is linked at once, without Allow (peer-link.js knocked()).
// The other person pastes the line into the Machines block of their board and presses Join. That is all.
//
// What the owner should know (said on the page too): the key makes that machine a member of HIS tailnet, as his
// own device. So an invitation is for a member of his team, not for a stranger. The pass and the key are both for
// one use and die after a day; an invitation that was not used can be withdrawn.
//
// The API token is the owner's secret: it is typed into the page by him, kept in a file beside the board
// (tailscale_api_key.txt, never in the database, never in git, never shown again), and sent nowhere but to
// api.tailscale.com.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREFIX = 'abinvite1.';
const HOURS = 24;
const API = 'https://api.tailscale.com/api/v2/tailnet/-/keys';

function tokenFile() { return process.env.TAILSCALE_API_KEY_FILE || path.join(__dirname, 'tailscale_api_key.txt'); }
function apiToken() { try { const t = fs.readFileSync(tokenFile(), 'utf8').trim(); return /^tskey-api-[\w-]+$/.test(t) ? t : ''; } catch (_) { return ''; } }
function hasApiToken() { return Boolean(apiToken()); }
function saveApiToken(text) {
  const t = String(text || '').trim();
  if (!t) { try { fs.unlinkSync(tokenFile()); } catch (_) {} return false; }
  if (!/^tskey-api-[\w-]+$/.test(t)) throw new Error('that is not a Tailscale API access token (it starts with "tskey-api-"): make one in the Tailscale admin console, Settings, Keys, "Generate access token"');
  fs.writeFileSync(tokenFile(), t + '\n', { encoding: 'utf8', mode: 0o600 });
  return true;
}

// A one-time, pre-approved auth key from Tailscale's API, valid for a day. fetchImpl is replaced in tests.
async function createAuthKey(forWhom, fetchImpl) {
  const token = apiToken();
  if (!token) throw new Error('no Tailscale API access token on this machine');
  const description = ('Agent Bridge invite ' + String(forWhom || '')).replace(/[^A-Za-z0-9 -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
  const res = await (fetchImpl || fetch)(API, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ keyType: 'auth', description, expirySeconds: HOURS * 3600,
      capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true } } } }),
  });
  let j = {};
  try { j = await res.json(); } catch (_) {}
  if (!res.ok || !/^tskey-/.test(String(j.key || ''))) {
    throw new Error('Tailscale did not make a key (' + res.status + (j.message ? ': ' + String(j.message).slice(0, 160) : '') + '). An API access token lives 90 days at most: make a new one if this one is old.');
  }
  return String(j.key);
}

const b64 = s => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function encode(inv) { return PREFIX + b64(JSON.stringify(inv)); }

// -> { key, addresses, port, pass, machine } or throws with what is wrong, in words for the person who pasted it.
function decode(text) {
  const t = String(text || '').replace(/\s+/g, '');
  if (!t.startsWith(PREFIX)) throw new Error('that is not an invitation (it starts with "' + PREFIX + '")');
  let j;
  try { j = JSON.parse(unb64(t.slice(PREFIX.length))); } catch (_) { throw new Error('the invitation is damaged: copy the whole line again'); }
  const addresses = (Array.isArray(j.a) ? j.a : []).map(String).filter(a => /^[\w.:-]+$/.test(a)).slice(0, 8);
  if (!addresses.length || !/^[0-9a-f]{32}$/.test(String(j.t || ''))) throw new Error('the invitation is damaged: copy the whole line again');
  const key = /^tskey-[\w-]+$/.test(String(j.k || '')) ? String(j.k) : '';
  return { key, addresses, port: Number(j.p) || 8787, pass: String(j.t), machine: String(j.m || '').slice(0, 60) };
}

// ── on the inviting board ────────────────────────────────────────────────────────────────────

// Make an invitation. opts: { authKey: a key the owner made by hand (else the API makes one), forWhom: a note,
// tailnetOnly: leave the local addresses out }. deps: { peerLink, tailscale, fetch }.
async function make(opts, deps) {
  const o = opts || {};
  const pl = deps.peerLink;
  let key = String(o.authKey || '').trim();
  if (key && !/^tskey-[\w-]+$/.test(key)) throw new Error('that is not a Tailscale auth key (it starts with "tskey-")');
  if (/^tskey-api-/.test(key)) throw new Error('that is an API access token, not a one-time auth key: save it with "Save token" instead, and the board will make the keys itself');
  const ts = deps.tailscale ? deps.tailscale.status() : {};
  if (!key && hasApiToken()) key = await createAuthKey(o.forWhom, deps.fetch);
  // Tailnet address first: it is the one that works from anywhere. Local addresses follow, for a machine in the same house.
  const mine = pl.myAddresses();
  const addresses = [ts.ip].concat(mine.filter(a => pl.isTailnet(a)), o.tailnetOnly ? [] : mine.filter(a => !pl.isTailnet(a)))
    .filter((a, i, all) => a && all.indexOf(a) === i).slice(0, 6);
  if (!addresses.length) throw new Error('this machine has no address another machine could reach');
  if (!key && !addresses.some(a => !pl.isTailnet(a))) throw new Error('no key: paste a one-time Tailscale auth key, or save an API access token so the board makes one');
  const pass = crypto.randomBytes(16).toString('hex');
  const cfg = pl.readConfig();
  const now = Date.now();
  cfg.peerInvites = (cfg.peerInvites || []).filter(i => Date.parse(i.expires) > now)
    .concat([{ pass, forWhom: String(o.forWhom || '').slice(0, 60), made: new Date(now).toISOString(), expires: new Date(now + HOURS * 3600e3).toISOString() }]).slice(-20);
  pl.writeConfig(cfg);
  return { invite: encode({ k: key, a: addresses, p: pl.myPort(), t: pass, m: pl.machineName() }), withKey: Boolean(key), hours: HOURS, addresses };
}

// The invitations that still wait: { forWhom, made, expires } (the pass itself is never listed).
function pending(peerLink) {
  const now = Date.now();
  return ((peerLink.readConfig().peerInvites) || []).filter(i => Date.parse(i.expires) > now).map(i => ({ forWhom: i.forWhom || '', made: i.made, expires: i.expires, id: String(i.pass).slice(0, 6) }));
}
function withdraw(peerLink, id) {
  const cfg = peerLink.readConfig();
  const before = (cfg.peerInvites || []).length;
  cfg.peerInvites = (cfg.peerInvites || []).filter(i => !String(i.pass).startsWith(String(id || '\u0000')));
  peerLink.writeConfig(cfg);
  return before !== cfg.peerInvites.length;
}

// Does this knock carry a pass that is still good? A good one is used up: cfg is changed, the caller writes it.
function takePass(cfg, pass) {
  const p = String(pass || '');
  if (!/^[0-9a-f]{32}$/.test(p)) return false;
  const now = Date.now();
  const list = (cfg.peerInvites || []).filter(i => Date.parse(i.expires) > now);
  const hit = list.find(i => i.pass.length === p.length && crypto.timingSafeEqual(Buffer.from(i.pass), Buffer.from(p)));
  cfg.peerInvites = list.filter(i => i !== hit);
  return Boolean(hit);
}

// ── on the invited board ─────────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Use an invitation: join the tailnet if it brings a key and this machine is not in one, then link to the board
// that sent it, trying its addresses in turn. -> { name, url, state, joined }
async function accept(text, deps) {
  const inv = decode(text);
  const ts = deps.tailscale, pl = deps.peerLink;
  let joined = false;
  const st = ts ? ts.status() : {};
  if (inv.key && st.state !== 'Running') { await ts.join(inv.key); joined = true; }
  // Right after joining, the tailnet needs a moment before the other machine answers: several rounds.
  const rounds = deps.rounds || (joined ? 8 : 2);
  let last = '';
  for (let round = 0; round < rounds; round++) {
    for (const a of inv.addresses) {
      try {
        const r = await pl.linkTo(a, inv.port, inv.pass);
        return Object.assign(r, { joined });
      } catch (e) { last = e.message; }
    }
    if (round < rounds - 1) await sleep(deps.waitMs === undefined ? 3000 : deps.waitMs);
  }
  throw new Error((joined ? 'this machine joined the tailnet, but ' : '') + 'the inviting board did not answer (' + last + '). Is that machine on, and is its board running? Then press Join again: the invitation is still good.');
}

module.exports = { make, accept, decode, encode, pending, withdraw, takePass, hasApiToken, saveApiToken, createAuthKey, tokenFile, PREFIX, HOURS };
