'use strict';
// The words of the board's page, collected from its source: the English template a translation is made from.
//
// The page is written in English. A person may choose another language on the Settings tab; the translation is a
// file locales/ui.<lang>.json made on THEIR machine by a cheap model (ui-translate.js), from this template and
// the glossary of service words (locales/ui.glossary.json). Nothing translated ships in the package.
//
// How the page uses it (ui/i18n.js): after every change of the page it looks at each text and each title /
// placeholder / aria-label, and where the whole of it is in the translation, shows the translation. So what is
// collected here is every WHOLE text the page can show:
//   - in ui/index.html: a text between tags and those three attributes;
//   - in ui/board.js, inside each string literal: the same, when the tag closes within the literal; a literal with
//     no tag in it that reads as a label or a sentence (it may become a whole text through textContent);
//     and every literal handed to T('...'), the page's own call for a sentence with a value inside ("{n} unread");
//   - the labels, helps and option names of the settings (settings.js), which the page shows as they come.
// A text glued from pieces ('to ' + name) is not a whole text and stays English until it is written with T():
// `partial` lists those pieces, so the count of what is still untranslatable is known and tested.

const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const ATTR = /\b(?:title|placeholder|aria-label)="([^"]*)"/g;
const TEXT = />([^<>]+)</g;

// Worth translating: has a word of two letters or more, and is not a bare value, an entity or a symbol.
const wordy = s => /[A-Za-z]{2,}/.test(s) && !/^&\w+;$/.test(s);
const clean = s => s.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// Every string literal of a JavaScript source, comments and regular expressions skipped: [{ text, call }], where
// call is the name of the function the literal is the first argument of ('T' for T('...')). A template literal
// gives its fixed pieces, one entry each, marked piece: true when a ${...} stands beside it.
function literals(src) {
  const out = [];
  let i = 0, last = '';
  const n = src.length;
  const ident = () => { let j = i - 1; while (j >= 0 && /\s/.test(src[j])) j--; if (src[j] !== '(') return ''; j--; while (j >= 0 && /\s/.test(src[j])) j--; let k = j; while (k >= 0 && /[\w$.]/.test(src[k])) k--; return src.slice(k + 1, j + 1); };
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? n : i + 2; continue; }
    if (c === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^\n'.includes(last) || /\b(return|typeof|case|in|of)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
      let j = i + 1, cls = false;
      for (; j < n; j++) { const d = src[j]; if (d === '\\') { j++; continue; } if (d === '\n') break; if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break; }
      if (src[j] === '/') { i = j + 1; while (/[a-z]/.test(src[i] || '')) i++; last = '/'; continue; }
    }
    if (c === '\'' || c === '"') {
      const call = ident();
      let j = i + 1, s = '';
      for (; j < n && src[j] !== c; j++) { if (src[j] === '\\') { const e = src[++j]; s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'u' ? String.fromCharCode(parseInt(src.slice(j + 1, j + 5), 16)) : e; if (e === 'u') j += 4; } else s += src[j]; }
      // 'one text ' + 'written on two lines' is one text: a literal that follows another with only a plus between them joins it.
      const prev = out[out.length - 1];
      if (prev && !prev.glued && prev.end !== undefined && /^\s*\+\s*$/.test(src.slice(prev.end, i))) { prev.text += s; prev.end = j + 1; }
      else out.push({ text: s, call, end: j + 1 });
      i = j + 1; last = c; continue;
    }
    if (c === '`') {
      const call = ident();
      let j = i + 1, s = '', pieces = [], had = false;
      for (; j < n && src[j] !== '`'; j++) {
        if (src[j] === '\\') { s += src[++j] === 'n' ? '\n' : src[j]; continue; }
        if (src[j] === '$' && src[j + 1] === '{') {
          pieces.push(s); s = ''; had = true;
          let depth = 1; j += 2;
          const from = j;
          for (; j < n && depth; j++) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; }
          for (const inner of literals(src.slice(from, j - 1))) out.push(inner);
          j--;
          continue;
        }
        s += src[j];
      }
      pieces.push(s);
      if (!had) out.push({ text: pieces[0], call });
      else out.push({ text: pieces.join('\u0000'), call, glued: true });
      i = j + 1; last = '`'; continue;
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

// A literal with no tag: is it something a person reads (a label, a sentence), not a selector, a path or a key?
function readsAsText(s) {
  const t = clean(s);
  if (t.length < 3 || t.length > 400 || !wordy(t)) return false;
  if (/^[a-z][\w-]*$/.test(t)) return false;                              // one lower-case word: a key, a class, an event
  if (/^[.#[]|^\/|^https?:|^[\w-]+(\.[\w-]+)+$|[{}<>=;]|=>|^[\w-]+: /.test(t) && !/[.!?]$/.test(t)) return false;
  if (/^[A-Z][a-z]+$/.test(t)) return true;                                // one capitalised word: a button
  return /[A-Za-z]{2,} [A-Za-z]{2,}/.test(t) && /^[A-Z+←-⇿✀-➿(]/.test(t);
}

function fromMarkup(src, out) {
  let m;
  for (const re of [ATTR, TEXT]) {
    re.lastIndex = 0;
    // A piece that starts or ends in the middle of a tag (" title=") is markup, not a text.
    while ((m = re.exec(src))) { const s = clean(m[1]); if (wordy(s) && !/^"|="$|="/.test(s)) out.add(s); }
  }
}

function fromSettings(out) {
  let fields = [];
  try { fields = require('./settings').SCHEMA || []; } catch (_) {}
  for (const f of fields) {
    for (const k of ['label', 'help', 'group', 'unit']) if (typeof f[k] === 'string' && wordy(f[k])) out.add(clean(f[k]));
    for (const o of f.options || []) { const t = typeof o === 'string' ? '' : (o && o.label) || ''; if (wordy(t)) out.add(clean(t)); }
  }
}

// -> { strings: the page's whole English texts, sorted; partial: pieces of glued texts, which stay English }
function listStrings() {
  const out = new Set(), partial = new Set();
  const html = fs.readFileSync(path.join(DIR, 'ui', 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '');
  fromMarkup(html, out);
  for (const file of ['board.js', 'i18n.js']) {
    let js = '';
    try { js = fs.readFileSync(path.join(DIR, 'ui', file), 'utf8'); } catch (_) { continue; }
    for (const lit of literals(js)) {
      if (lit.call === 'T') { const s = clean(lit.text); if (wordy(s) && !lit.glued) out.add(s); continue; }
      if (lit.glued) { for (const p of lit.text.split('\u0000')) { const s = clean(p.replace(/<[^<>]*>/g, ' ')); if (readsAsText(s) || / [a-z]{3,} /.test(' ' + s + ' ')) partial.add(s); } fromMarkup(lit.text.replace(/\u0000/g, '<>'), out); continue; }
      if (/[<>]/.test(lit.text) || /\b(title|placeholder|aria-label)="/.test(lit.text)) {
        fromMarkup(lit.text, out);
        const head = /^([^<>]*)</.exec(lit.text), tail = />([^<>]*)$/.exec(lit.text);
        for (const piece of [head && head[1], tail && tail[1]]) { const s = clean(piece || ''); if (s && wordy(s) && /[A-Za-z]{2,}\s|\s[A-Za-z]{2,}/.test(piece)) partial.add(s); }
      } else if (readsAsText(lit.text)) out.add(clean(lit.text));
    }
  }
  fromSettings(out);
  return { strings: [...out].sort((a, b) => a.localeCompare(b)), partial: [...partial].sort() };
}

module.exports = { listStrings, literals, readsAsText, wordy, clean };

if (require.main === module) {
  const r = listStrings();
  console.log((process.argv.includes('--partial') ? r.partial : r.strings).join('\n'));
  console.error(`${r.strings.length} whole texts, ${r.partial.length} pieces of glued texts`);
}
