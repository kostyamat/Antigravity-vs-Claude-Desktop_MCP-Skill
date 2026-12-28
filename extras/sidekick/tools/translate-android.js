#!/usr/bin/env node
'use strict';
// Translate an Android app's strings (res/values/strings.xml) into any number of languages with Claude on API credits, as ONE Message
// Batch (half the price; the answer comes minutes to hours later), with an optional second pass by a proofreader.
//
//   node tools/translate-android.js --to uk,de,pt-rBR RES/values/strings.xml           dry run: what would be sent and what it would cost
//   node tools/translate-android.js --to uk,de,pt-rBR --proof --go RES/values/strings.xml   start it (a batch; --direct for a quick small run)
//   node tools/translate-android.js --collect JOB                                      take the results (starts the proofreading pass if asked)
//
// --to: Android resource qualifiers, as many as you like: the result goes to RES/values-<qualifier>/strings.xml.
// --glossary FILE: JSON { "keep": ["Name", ...], "terms": { "source term": "what it means here" }, "<qualifier>": { "term": "fixed translation" } }.
// --overwrite: translate every string again. Without it a translation already in the target file is kept, and only the missing keys are sent.
//
// The standing rules of the translator (PROMPT below) are the owner's: UI space is fixed, so the shortest wording a native speaker expects,
// names people use in English left in English, and the abbreviations that are standard among the language's speakers where it is wordy.
// A translation that lost a placeholder or a tag is not written: that string is left out of the target file (Android then shows the
// default one) and reported. Only the named file's strings leave the machine. The key: ~/.claude/anthropic_api_key.txt or ANTHROPIC_KEY_FILE.

const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('./prices');
const spend = require('./spend');

const API = 'https://api.anthropic.com';
const VERSION = '2026-10-21';
const PER_REQUEST = 50;          // strings in one request
const MAX_TOKENS = 8192;
const RETRY_PER_REQUEST = 10;     // strings in one request of the retry
const RETRY_WHY = /failed or was cut|not JSON|missing in the answer/;
const STATE_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), 'translate-batches');

// ── pure parts (tested in test_translate_android.js) ────────────────────────────────────────

// values-<qualifier> -> the language's English name, for the prompt: pt-rBR -> Brazilian Portuguese, b+sr+Latn -> Serbian (Latin).
function languageName(q) {
  const tag = String(q).replace(/^b\+/, '').replace(/\+/g, '-').replace(/-r([A-Z]{2})\b/, '-$1');
  try { const n = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag); if (n && n !== tag) return n; } catch (_) {}
  return q;
}
const validQualifier = q => /^(b\+[A-Za-z0-9+]+|[a-z]{2,3}(-r[A-Z]{2})?)$/.test(String(q));

// Owner 12.12.2026 (ledger #8231): the names used in English all over the world are never translated, in every batch, whatever the
// line's glossary says; and Serbian (values-sr) is Cyrillic, as in Android's own framework-res. Only b+sr+Latn is Latin.
const KEEP = ['CoD OS', 'BitPerfect', 'wDSP', 'NetworkBurst', 'Bluetooth', 'BT', 'Wi-Fi', 'LTE', 'GPS', 'SUPL', 'USB', 'AUX', 'ACC', 'MCU', 'DSP', 'SIM',
  'VoIP', 'FM', 'AM', 'RDS', 'DAB', 'CAN', 'OBD', 'TPMS', 'APN', 'IMEI', 'SMS', 'PIN', 'OK', 'dB', 'Hz', 'kHz', 'MHz', 'EQ', 'HDMI', 'DVR'];
const cyrillicOnly = q => /^sr(-r[A-Z]{2})?$/.test(String(q)) || /^b\+sr(\+(?!Latn)[A-Za-z0-9]+)*$/.test(String(q));
// '' or why a values-sr answer is in the wrong script: Latin words left after the keep names and the placeholders are taken out.
function wrongScript(q, text, keep) {
  if (!cyrillicOnly(q)) return '';
  let t = String(text).replace(/%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[a-zA-Z%]|\{\w+\}|<[^>]*>|\\[nt'"]|&[a-zA-Z#0-9]+;/g, ' ');
  for (const k of keep) t = t.split(k).join(' ');
  return /[A-Za-z]{3,}/.test(t) && !/[\u0400-\u04FF]/.test(t) ? 'Serbian must be Cyrillic, the answer is Latin' : '';
}

const attr = (attrs, name) => { const m = new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"').exec(attrs || ''); return m ? m[1] : ''; };
const ITEM = /<item(?=[\s>])([^>]*?)(?<!\/)>([\s\S]*?)<\/item>/g;
// The tag name ends at a space or '>' (not at \b: '<string-array' is not '<string', 16.12.2026), and a self-closing '<string .../>' is no element.
const ELEMENT = /<(string|string-array|plurals)(?=[\s>])([^>]*?)(?<!\/)>([\s\S]*?)<\/\1>/g;
const translatableText = t => { const s = t.trim(); return Boolean(s) && !/^@[\w.:]*\w+\/[\w.]+$/.test(s) && !/^\?[\w.:/]+$/.test(s); };

// The translatable units of a strings.xml: { key, text } for a string and each item of an array, { key, plural: { quantity: text } }.
function parse(xml) {
  const units = [];
  for (const m of String(xml).matchAll(ELEMENT)) {
    const [, tag, attrs, inner] = m;
    const name = attr(attrs, 'name');
    if (!name || attr(attrs, 'translatable') === 'false') continue;
    if (tag === 'string') { if (translatableText(inner)) units.push({ key: name, text: inner }); continue; }
    const items = [...inner.matchAll(ITEM)];
    if (tag === 'string-array') items.forEach((it, i) => { if (translatableText(it[2])) units.push({ key: `${name}[${i}]`, text: it[2] }); });
    else {
      const plural = {};
      for (const it of items) { const q = attr(it[1], 'quantity'); if (q && translatableText(it[2])) plural[q] = it[2]; }
      if (plural.other) units.push({ key: name, plural });
    }
  }
  return units;
}

// What must come through a translation unchanged: placeholders and tags, as a sorted list.
function tokens(text) {
  return (String(text).match(/%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[a-zA-Z%]|\{\w+\}|<\/?[A-Za-z][^>]*>/g) || []).sort();
}
// Android's own escaping: an apostrophe or a quote that is not escaped breaks the build, a bare & or < breaks the XML.
function escapeValue(text) {
  let t = String(text).trim();
  if (/^".*"$/s.test(t) || /^<!\[CDATA\[/.test(t)) return t;
  t = t.replace(/&(?!(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;').replace(/<(?!\/?[A-Za-z!])/g, '&lt;');
  return t.replace(/(?<!\\)'/g, "\\'").replace(/(?<!\\)"/g, '\\"');
}
// '' when the translation may be written, else why not.
function refuse(source, translated) {
  if (typeof translated !== 'string' || !translated.trim()) return 'empty';
  const a = tokens(source), b = tokens(translated);
  if (a.join('\u0001') !== b.join('\u0001')) return 'placeholders or tags differ: ' + (a.join(' ') || 'none') + ' / ' + (b.join(' ') || 'none');
  return '';
}
const QUANTITIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
function refusePlural(source, translated) {
  if (!translated || typeof translated !== 'object' || Array.isArray(translated) || typeof translated.other !== 'string') return 'no "other" form';
  const allowed = new Set(tokens(source.other).concat(tokens(source.one || '')));
  for (const [q, text] of Object.entries(translated)) {
    if (!QUANTITIES.includes(q)) return 'unknown quantity ' + q;
    if (typeof text !== 'string' || !text.trim()) return 'empty ' + q;
    if (tokens(text).some(t => !allowed.has(t))) return 'a placeholder or tag that the source does not have, in ' + q;
  }
  if (tokens(source.other).some(t => !tokens(translated.other).includes(t))) return '"other" lost a placeholder or tag';
  return '';
}

// A model's answer for the units it was asked: { taken: { key: text | plural }, refused: [{ key, why }] }. Prose around the JSON is fine.
function accept(units, answer, q, keep) {
  const out = { taken: {}, refused: [] };
  let j = null;
  const s = String(answer || ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { j = JSON.parse(s.slice(a, b + 1)); } catch (_) {} }
  if (!j || typeof j !== 'object') { for (const u of units) out.refused.push({ key: u.key, why: 'the answer was not JSON' }); return out; }
  for (const u of units) {
    if (!(u.key in j)) { out.refused.push({ key: u.key, why: 'missing in the answer' }); continue; }
    const why = (u.plural ? refusePlural(u.plural, j[u.key]) : refuse(u.text, j[u.key]))
      || wrongScript(q, u.plural ? Object.values(j[u.key] || {}).join(' ') : j[u.key], keep || KEEP);
    if (why) { out.refused.push({ key: u.key, why }); continue; }
    out.taken[u.key] = u.plural ? Object.fromEntries(QUANTITIES.filter(q => j[u.key][q]).map(q => [q, escapeValue(j[u.key][q])])) : escapeValue(j[u.key]);
  }
  return out;
}

// The target file: the source's own structure and comments, each unit's text replaced; a unit with no translation is left out.
function build(xml, map) {
  const dropLine = /^[ \t]*\u0000[ \t]*\r?\n/gm;
  const out = String(xml).replace(ELEMENT, (whole, tag, attrs, inner) => {
    const name = attr(attrs, 'name');
    if (tag === 'string') return typeof map[name] === 'string' ? `<string${attrs}>${map[name]}</string>` : '\u0000';
    if (tag === 'plurals') {
      const p = map[name];
      if (!p || typeof p !== 'object') return '\u0000';
      const pad = (/\n([ \t]*)<item/.exec(inner) || [, '        '])[1], end = (/\n([ \t]*)$/.exec(inner) || [, '    '])[1];
      return `<plurals${attrs}>` + QUANTITIES.filter(q => p[q]).map(q => `\n${pad}<item quantity="${q}">${p[q]}</item>`).join('') + `\n${end}</plurals>`;
    }
    let i = 0, all = true;
    const body = inner.replace(ITEM, (item, a, text) => { const t = map[`${name}[${i++}]`]; if (typeof t === 'string') return `<item${a}>${t}</item>`; if (translatableText(text)) all = false; return item; });
    return all ? `<string-array${attrs}>${body}</string-array>` : '\u0000';      // a half-translated array would shift its items: all or nothing
  });
  return out.replace(dropLine, '').replace(/\u0000/g, '');
}

// What is already translated in an existing target file, in the shape of `map`.
function existing(xml) {
  const map = {};
  for (const u of parse(xml)) map[u.key] = u.plural || u.text;
  return map;
}

const PROMPT = (lang, q, glossary) => {
  const g = glossary || {};
  const fixed = Object.entries(g[q] || {}).map(([k, v]) => `"${k}" -> "${v}"`).join('; ');
  const terms = Object.entries(g.terms || {}).map(([k, v]) => `"${k}": ${v}`).join('; ');
  return [
    `You translate the user-interface strings of an Android app from English into ${lang} (Android resource folder values-${q}). ` +
      'You are a native speaker who writes interfaces for a living. The rules, in this order:',
    '1. Brevity. The space on a screen is fixed and was laid out for the English text. Use the shortest natural wording a native speaker expects ' +
      `on a button, a menu or a setting; prefer a short synonym to a long literal translation. Where ${lang} is wordier than English, use the short ` +
      'forms and abbreviations that are standard among its speakers and that they read without thinking, never invented ones. Aim at no more ' +
      'characters than the English has; go past about 1.3 times its length only when the language leaves no other correct choice.',
    '2. Names stay. Do not translate what speakers themselves say in English: product and brand names, the names of technologies and standards ' +
      '(Bluetooth, Wi-Fi, USB, GPS, FM, DSP and the like), units, file formats, and everything in the keep list.',
    '3. Keep exactly as they are: placeholders (%s, %1$d, {name}), escapes (\\n, \\\', \\"), XML and HTML tags, entities, and whether the string ' +
      `ends with punctuation or an ellipsis. Follow the capitalisation ${lang} interfaces use, not the English one.`,
    '4. One meaning, one translation: the key says what a string is for; the same English text in the same role gets the same translation.',
    `5. A value that is an object is a plural: answer with an object holding every quantity form ${lang} needs (zero, one, two, few, many, other ` +
      'as its grammar requires; "other" always), each with the count placeholder of the source.',
    'Keep list (never translated, written exactly so): ' + [...new Set(KEEP.concat(g.keep || []))].join(', ') + '.',
    cyrillicOnly(q) ? 'Script: write Serbian in the CYRILLIC alphabet, as Android itself does in values-sr. Never Latin letters, ' +
      'except the names in the keep list.' : '',
    'No word-for-word machine translation: say what a native interface says in that place, understanding what the control does.',
    terms ? 'What these words mean in this app: ' + terms + '.' : '',
    fixed ? `Fixed translations for ${lang}: ${fixed}.` : '',
    'Answer with one JSON object and nothing else: the same keys, each with its translation.',
  ].filter(Boolean).join('\n');
};
const PROOF = (lang, q, glossary) => PROMPT(lang, q, glossary).replace(/^You translate[^\n]*\n/, `You are the proofreader of an Android app's ${lang} interface ` +
  `(values-${q}): a native speaker checking another translator's work against the English source, by the rules the translator had:\n`)
  .replace(/Answer with one JSON object[^\n]*$/, 'Each key comes as { "en": source, "t": translation }. Change a translation only when it is wrong, ' +
    'unnatural, inconsistent with the others, or longer than it has to be. Answer with one JSON object and nothing else: ONLY the keys you change, ' +
    'each with its corrected translation (a plural as its whole object). If everything is right, answer {}.');

const valueOf = u => (u.plural ? u.plural : u.text);
// The requests of a pass: [{ id, q, units, params }]. translated: { q: map } for the proofreading pass.
function requests(units, langs, glossary, model, translated) {
  const out = [];
  for (const q of langs) {
    const mine = translated ? units.filter(u => translated[q] && translated[q][u.key] !== undefined) : units;
    for (let i = 0; i < mine.length; i += PER_REQUEST) {
      const part = mine.slice(i, i + PER_REQUEST);
      const body = Object.fromEntries(part.map(u => [u.key, translated ? { en: valueOf(u), t: translated[q][u.key] } : valueOf(u)]));
      out.push({ id: `${q.replace(/[^A-Za-z0-9]/g, '_')}-${i / PER_REQUEST}`, q, units: part,
        params: { model, max_tokens: MAX_TOKENS, system: (translated ? PROOF : PROMPT)(languageName(q), q, glossary), messages: [{ role: 'user', content: JSON.stringify(body, null, 1) }] } });
    }
  }
  return out;
}

// ── the job: state on disk, so a batch started now is collected later, by any session ───────

function readKey() {
  const file = process.env.ANTHROPIC_KEY_FILE || path.join(os.homedir(), '.claude', 'anthropic_api_key.txt');
  let key = '';
  try { key = fs.readFileSync(file, 'utf8').trim(); } catch (_) {}
  if (!/^sk-ant-/.test(key)) throw new Error(`no API key in ${file} (one line, starting with sk-ant-)`);
  return key;
}
async function api(method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : API + url, { method,
    headers: { 'x-api-key': readKey(), 'anthropic-version': VERSION, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`API ${res.status}: ${text.slice(0, 300)}`);
  return text;
}
const answerOf = msg => (msg.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
const jobFile = id => path.join(STATE_DIR, id + '.json');
const save = job => { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(jobFile(job.id), JSON.stringify(job)); };

// Send a pass. direct: one request after another at the full price; else one batch. -> answers { id: text } when direct.
async function send(job, reqs, call) {
  if (job.direct) {
    const answers = {};
    for (const r of reqs) {
      const msg = JSON.parse(await call('POST', '/v1/messages', r.params));
      job.tin += msg.usage.input_tokens; job.tout += msg.usage.output_tokens;
      if (msg.stop_reason !== 'max_tokens') answers[r.id] = answerOf(msg);
    }
    return answers;
  }
  job.batch = JSON.parse(await call('POST', '/v1/messages/batches', { requests: reqs.map(r => ({ custom_id: r.id, params: r.params })) })).id;
  return null;
}
// The answers of the job's batch, or null while it is still being worked on.
async function fetchBatch(job, call) {
  const b = JSON.parse(await call('GET', `/v1/messages/batches/${job.batch}`));
  if (b.processing_status !== 'ended') { job.progress = JSON.stringify(b.request_counts || {}); return null; }
  const answers = {};
  for (const line of (await call('GET', b.results_url)).split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (!r.result || r.result.type !== 'succeeded') continue;
    const m = r.result.message;
    job.tin += m.usage.input_tokens; job.tout += m.usage.output_tokens;
    if (m.stop_reason !== 'max_tokens') answers[r.custom_id] = answerOf(m);
  }
  return answers;
}

// The units whose request was cut, failed or answered in non-JSON, asked once more: directly (they are few), RETRY_PER_REQUEST at a
// time, so a long answer is not cut again. Before 16.12.2026 they silently stayed English (NetworkBurst: kn/lo/or/pa, 37 fr keys).
async function retry(job, units, call, log) {
  const again = {};
  job.refused = job.refused.filter(r => { if (!RETRY_WHY.test(r.why)) return true; (again[r.q] = again[r.q] || new Set()).add(r.key); return false; });
  const keep = KEEP.concat((job.glossary && job.glossary.keep) || []);
  let n = 0;
  for (const q of Object.keys(again)) {
    const mine = units.filter(u => again[q].has(u.key));
    for (let i = 0; i < mine.length; i += RETRY_PER_REQUEST) {
      const part = mine.slice(i, i + RETRY_PER_REQUEST);
      const r = requests(part, [q], job.glossary, job.model, null)[0];
      let answer;
      try {
        const msg = JSON.parse(await call('POST', '/v1/messages', r.params));
        job.rtin = (job.rtin || 0) + msg.usage.input_tokens; job.rtout = (job.rtout || 0) + msg.usage.output_tokens;
        if (msg.stop_reason !== 'max_tokens') answer = answerOf(msg);
      } catch (_) {}
      const res = accept(part, answer, q, keep);
      job.done[q] = Object.assign(job.done[q] || {}, res.taken);
      n += Object.keys(res.taken).length;
      for (const x of res.refused) job.refused.push({ q, key: x.key, why: (answer === undefined ? 'the request failed or was cut' : x.why) + ' (asked twice)' });
    }
  }
  const total = Object.values(again).reduce((a, k) => a + k.size, 0);
  if (total) log(`${total} translation(s) whose request was cut or not JSON were asked again: ${n} came through.`);
}

// Take a pass's answers into job.done ({ q: map }) and job.refused.
function take(job, units, answers, proof) {
  const translated = proof ? job.done : null;
  for (const r of requests(units, job.langs, job.glossary, job.model, translated)) {
    const res = accept(r.units, answers[r.id], r.q, KEEP.concat((job.glossary && job.glossary.keep) || []));
    if (proof) {
      // The proofreader names only what it changes; a change that breaks a placeholder is not taken, the translator's stays.
      for (const [k, v] of Object.entries(res.taken)) { job.done[r.q][k] = v; job.changed++; }
    } else {
      job.done[r.q] = Object.assign(job.done[r.q] || {}, res.taken);
      for (const x of res.refused) job.refused.push({ q: r.q, key: x.key, why: answers[r.id] === undefined ? 'the request failed or was cut' : x.why });
    }
  }
}

function write(job, log) {
  const xml = fs.readFileSync(job.source, 'utf8');
  for (const q of job.langs) {
    // The same file name as the source (strings_voice.xml -> values-<q>/strings_voice.xml): writing strings.xml here wiped an
    // app's whole UI translation when the source was another file (CoD AI 13.12, lead ledger #8701).
    const file = path.join(job.res, 'values-' + q, path.basename(job.source));
    const map = Object.assign({}, job.kept[q] || {}, job.done[q] || {});
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, build(xml, map), 'utf8');
    log(`written ${file}: ${Object.keys(map).length} string(s)` + (job.kept[q] ? `, ${Object.keys(job.kept[q]).length} of them kept as they were` : ''));
  }
  const bad = job.refused;
  const perLang = Object.entries(bad.reduce((a, b) => (a[b.q] = (a[b.q] || 0) + 1, a), {})).map(([q, n]) => `${q} ${n}`).join(', ');
  if (bad.length) log(`${bad.length} translation(s) NOT written (left to the default language; by language: ${perLang}):\n` + bad.slice(0, 40).map(b => `  ${b.q} ${b.key}: ${b.why}`).join('\n') + (bad.length > 40 ? '\n  ...' : ''));
  const usd = prices.cost(job.model, job.tin, job.tout, !job.direct, 0) + prices.cost(job.model, job.rtin || 0, job.rtout || 0, false, 0);
  log(`used ${job.tin} in / ${job.tout} out tokens: ${usd.toFixed(4)} USD at the ${job.direct ? 'direct' : 'batch'} price` + (job.proof ? `; the proofreader changed ${job.changed} string(s)` : ''));
  spend.record('translate-android', job.model, usd, job.id);
}

// Go on with a job as far as it can go now. -> true when it is finished and written. deps: { call, log, wait }.
async function advance(job, deps) {
  const call = deps.call || api, log = deps.log || console.log;
  const units = parse(fs.readFileSync(job.source, 'utf8'));
  const todo = q => units.filter(u => !(job.kept[q] && job.kept[q][u.key] !== undefined));
  const pass = async (proof) => {
    // Each language is asked only for what it lacks: the requests are built per language over its own missing units.
    const reqs = job.langs.flatMap(q => requests(todo(q), [q], job.glossary, job.model, proof ? job.done : null));
    if (!reqs.length) return {};
    return send(job, reqs, call);
  };
  for (;;) {
    if (job.stage === 'new') { const a = await pass(false); job.stage = 'translating'; job.answers = a; save(job); }
    if (job.stage === 'translating' || job.stage === 'proofing') {
      const proof = job.stage === 'proofing';
      let answers = job.answers;
      if (!answers) {
        answers = await fetchBatch(job, call);
        if (!answers) { save(job); if (!deps.wait) { log(`job ${job.id}: the batch is still being worked on ${job.progress}. Collect it later: --collect ${job.id}`); return false; } await new Promise(r => setTimeout(r, deps.pollMs || 20000)); continue; }
      }
      // Per language, over the same units its requests were built from; the maps and the list are the job's own.
      for (const q of job.langs) {
        const view = { langs: [q], glossary: job.glossary, model: job.model, done: job.done, refused: job.refused, changed: 0 };
        take(view, todo(q), answers, proof);
        job.changed += view.changed;
      }
      job.answers = null; job.batch = '';
      if (!proof && !job.retried) { job.retried = true; await retry(job, units, call, log); save(job); }
      if (!proof && job.proof) { job.stage = 'proofing'; job.answers = await pass(true); save(job); continue; }
      job.stage = 'done'; write(job, log); save(job);
      return true;
    }
    if (job.stage === 'done') { log(`job ${job.id} is finished; its files were written.`); return true; }
    throw new Error('unknown stage ' + job.stage);
  }
}

// A new job from the command's words. -> { job, report } (nothing is sent here).
function plan({ source, langs, glossaryFile, overwrite, proof, model, direct }) {
  const src = path.resolve(source);
  if (!fs.existsSync(src)) throw new Error('not a file: ' + source);
  if (!/^values$/i.test(path.basename(path.dirname(src)))) throw new Error('the source must be RES/values/<file>.xml: the translations go to RES/values-<language>/ beside it');
  const bad = langs.filter(q => !validQualifier(q));
  if (bad.length) throw new Error('not Android resource qualifiers: ' + bad.join(', ') + ' (examples: uk, de, pt-rBR, zh-rCN, b+sr+Latn)');
  const res = path.dirname(path.dirname(src));
  const units = parse(fs.readFileSync(src, 'utf8'));
  if (!units.length) throw new Error('no translatable strings in ' + source);
  const known = new Set(units.map(u => u.key));
  const kept = {};
  if (!overwrite) for (const q of langs) {
    const file = path.join(res, 'values-' + q, path.basename(src));
    if (fs.existsSync(file)) kept[q] = Object.fromEntries(Object.entries(existing(fs.readFileSync(file, 'utf8'))).filter(([k]) => known.has(k)));
  }
  let glossary = null;
  if (glossaryFile) glossary = JSON.parse(fs.readFileSync(glossaryFile, 'utf8'));
  const job = { id: 'android-' + Date.now().toString(36), source: src, res, langs, glossary, kept, proof: Boolean(proof), model: prices.resolve(model || 'haiku'),
    direct: Boolean(direct), stage: 'new', batch: '', answers: null, done: {}, refused: [], changed: 0, tin: 0, tout: 0 };
  const missing = langs.map(q => units.filter(u => !(kept[q] && kept[q][u.key] !== undefined)).length);
  const strings = missing.reduce((a, b) => a + b, 0);
  const chars = units.reduce((a, u) => a + JSON.stringify(valueOf(u)).length + u.key.length + 8, 0) / units.length;
  const nReq = missing.reduce((a, n) => a + Math.ceil(n / PER_REQUEST), 0);
  // Measured on a live run: the rules cost about 900 tokens a request, and an answer about three times the source (keys, JSON, longer words).
  const tin = Math.ceil((strings * chars) / 3.5) + nReq * 900, tout = Math.ceil((strings * chars * 3) / 3.5);
  const passes = proof ? 2.3 : 1;
  const report = { units: units.length, langs: langs.length, strings, requests: nReq,
    batchUsd: prices.cost(job.model, tin, tout, true, 0) * passes, directUsd: prices.cost(job.model, tin, tout, false, 0) * passes };
  return { job, report };
}

// An app is translated only when its lead approved it, in one batch (owner via the head lead, 13.12.2026: about 50 USD went in a
// day, much of it on repeated batches of apps that were still changing). The approval is a file in the app's repository,
// .agents/TRANSLATE_APPROVED (the versionName and the lead's ledger id; only the lead writes it); a batch that was sent uses it up.
const APPROVAL = path.join('.agents', 'TRANSLATE_APPROVED');
const REFUSED = 'refused: an app is translated only after its lead approves it, in one batch (the owner\'s rule, 13.12.2026). ' +
  'Translations: write en/uk/ru only; ask the head lead for approval. He writes ' + APPROVAL + ' in the app\'s repository (versionName and his ledger id).';
function repoOf(source) {
  let d = path.dirname(path.resolve(source));
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, '.agents'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}
const APPROVAL_HOURS = 12;
// -> { file, text, used: [source names started under it] }, or null: no approval, or its first use is older than APPROVAL_HOURS
// (then it is used up and deleted).
function approval(source, now) {
  const root = repoOf(source);
  const file = root ? path.join(root, APPROVAL) : null;
  if (!file || !fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const started = [...text.matchAll(/^started (\S+) (\S+) (.+)$/gm)];
  if (started.length && (now || Date.now()) - Date.parse(started[0][1]) > APPROVAL_HOURS * 3600e3) { fs.rmSync(file, { force: true }); return null; }
  return { file, text: text.replace(/^started .*$/gm, '').trim(), used: started.map(m => m[3].trim()) };
}
// The approval records each file started under it; a file is never translated twice under one approval.
function useApproval(ok, source, jobId, now) {
  const name = path.relative(path.dirname(ok.file), path.resolve(source)).replace(/\\/g, '/');
  if (ok.used.includes(name)) return false;
  fs.appendFileSync(ok.file, `\nstarted ${new Date(now || Date.now()).toISOString()} ${jobId} ${name}\n`);
  ok.used.push(name);
  return true;
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  const flag = n => a.includes(n);
  const valued = new Set(['--to', '--collect', '--model', '--glossary']);
  const wait = !flag('--no-wait');
  if (opt('--collect')) {
    const file = jobFile(opt('--collect'));
    if (!fs.existsSync(file)) throw new Error('no such job: ' + opt('--collect'));
    await advance(JSON.parse(fs.readFileSync(file, 'utf8')), { wait });
    return;
  }
  const files = a.filter((x, i) => !x.startsWith('--') && !valued.has(a[i - 1]));
  const langs = String(opt('--to', '')).split(/[,\s]+/).filter(Boolean);
  if (!files.length || !langs.length) { console.log('usage: node tools/translate-android.js --to uk,de,pt-rBR [--proof] [--glossary FILE] [--overwrite] [--model haiku|sonnet] [--go] [--direct] [--no-wait] RES/values/strings.xml [RES/values/strings_more.xml ...]\n       node tools/translate-android.js --collect JOB [--no-wait]'); return; }
  // Every string file of one app, under one approval.
  const roots = [...new Set(files.map(f => repoOf(f) || ''))];
  if (roots.length > 1) throw new Error('these files belong to different apps; one app per command: ' + roots.join(', '));
  const planned = files.map(f => plan({ source: f, langs, glossaryFile: opt('--glossary'), overwrite: flag('--overwrite'), proof: flag('--proof'), model: opt('--model'), direct: flag('--direct') }));
  let total = 0, usdAll = 0;
  for (const [i, { job, report }] of planned.entries()) {
    console.log(`${path.basename(files[i])}: ${report.units} translatable string(s), ${report.langs} language(s): ${report.strings} translation(s) to make in ${report.requests} request(s)` + (job.proof ? ', then a proofreading pass' : ''));
    total += report.strings; usdAll += job.direct ? report.directUsd : report.batchUsd;
  }
  console.log(`estimated cost: ${usdAll.toFixed(4)} USD (${planned[0].job.model}, ${planned[0].job.direct ? 'direct' : 'batch'})`);
  if (!total) { console.log('nothing is missing: every language has every string. --overwrite translates them again.'); return; }
  if (!flag('--go')) { console.log(`dry run: nothing was sent. Add --go to start it (${planned[0].job.direct ? 'direct' : 'a batch'}).`); return; }
  const ok = approval(files[0]);
  if (!ok) throw new Error(REFUSED);
  spend.guard(usdAll, { tool: 'translate-android', model: planned[0].job.model });
  for (const [i, { job, report }] of planned.entries()) {
    if (!report.strings) continue;
    if (!useApproval(ok, files[i], job.id)) { console.log(`${path.basename(files[i])}: already translated under this approval; skipped (a new batch of it needs a new approval).`); continue; }
    job.approval = ok.text.slice(0, 200);
    save(job);
    console.log(`job ${job.id} started for ${path.basename(files[i])} (approval: ${job.approval.replace(/\s+/g, ' ')}).`);
    await advance(job, { wait });
  }
  console.log(`the approval stays for the other string files of this app for ${APPROVAL_HOURS} h from its first use; each file is translated once under it.`);
}

module.exports = { approval, useApproval, APPROVAL_HOURS, retry, repoOf, REFUSED, parse, build, tokens, refuse, refusePlural, accept, escapeValue, existing, languageName, validQualifier, requests, plan, advance, write, PROMPT, PROOF, PER_REQUEST };
if (require.main === module) main().catch(e => { console.error('error: ' + e.message); process.exitCode = 1; });
