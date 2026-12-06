'use strict';
// The page in the person's language. The page itself is written in English; when a language is chosen on the
// Settings tab and its file locales/ui.<lang>.json exists, the board hands the translation in window.UI_LOCALE
// (a script the board builds, loaded before this one) and this file shows it:
//   - every WHOLE text of the page and every title / placeholder / aria-label that the translation knows is
//     replaced where it stands, now and after each change of the page;
//   - T('Sentence with {n} in it', { n }) is the page's call for a sentence with a value inside.
// What a person or an agent wrote is never touched: message texts, quotes, code, what is typed into a field, and
// the options of a list (their text is their value). An unknown text stays English. With no language chosen
// nothing here runs at all.

(function () {
  const L = window.UI_LOCALE || {};
  const map = L.strings || {};
  const on = Boolean(L.lang && L.lang !== 'en' && Object.keys(map).length);
  const norm = s => String(s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

  window.UI_LANG = on ? L.lang : 'en';
  window.T = function (text, values) {
    let out = (on && map[norm(text)]) || text;
    if (values) out = out.replace(/\{(\w+)\}/g, (m, k) => (values[k] === undefined ? m : String(values[k])));
    return out;
  };
  if (!on || typeof document === 'undefined') return;

  // Never looked into: what people and agents wrote, code, and a list's options (an option's text is its value).
  // A field (input, textarea) is not in the list: its placeholder and title are the page's, and what is typed into
  // it is a value, not a text of the page.
  const SKIP = 'option, code, pre, script, style, .msg-text, .quote, [data-keep]';
  const ATTRS = ['title', 'placeholder', 'aria-label'];
  const done = new WeakMap();        // text node -> the translation put there, so it is not looked up again

  function text(node) {
    const raw = node.nodeValue;
    if (!raw || done.get(node) === raw) return;
    const key = norm(raw);
    const to = key && map[key];
    if (!to || to === key) return;
    const lead = /^\s*/.exec(raw)[0], tail = /\s*$/.exec(raw)[0];
    const next = lead + to + tail;
    done.set(node, next);
    node.nodeValue = next;
  }

  function attrs(el) {
    for (const a of ATTRS) {
      const v = el.getAttribute && el.getAttribute(a);
      if (!v) continue;
      const to = map[norm(v)];
      if (to && to !== v) el.setAttribute(a, to);
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { if (!root.parentElement || !root.parentElement.closest(SKIP + ', textarea')) text(root); return; }
    if (root.nodeType !== 1 || root.closest(SKIP)) return;
    attrs(root);
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = tw.nextNode(); n; n = tw.nextNode()) { if (n.nodeType === 1) attrs(n); else if (!n.parentElement || n.parentElement.tagName !== 'TEXTAREA') text(n); }
  }

  function start() {
    document.documentElement.lang = L.lang;
    walk(document.body);
    new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') walk(m.target);
        else if (m.type === 'attributes') { if (!m.target.closest(SKIP)) attrs(m.target); }
        else for (const n of m.addedNodes) walk(n);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
