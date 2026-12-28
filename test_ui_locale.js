'use strict';
// node test_ui_locale.js - the page's language: what is collected as the page's words (ui-strings.js), what a model's
// answer is accepted for (ui-locale.js), that a translation is written batch by batch and completed after an update,
// and that the page's own translator (ui/i18n.js) touches the page's words only. No model is called: `ask` is faked.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-ui-'));
for (const f of ['ui-locale.js', 'ui-strings.js', 'settings.js']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
fs.mkdirSync(path.join(dir, 'ui'));
fs.mkdirSync(path.join(dir, 'locales'));
fs.copyFileSync(path.join(__dirname, 'locales', 'ui.glossary.json'), path.join(dir, 'locales', 'ui.glossary.json'));
fs.writeFileSync(path.join(dir, 'ui', 'index.html'),
  '<button title="Copy the room id">Copy id</button><input placeholder="Find a room"><h1 id="n">Square</h1><script>var x = "Not a text";</script>');
fs.writeFileSync(path.join(dir, 'ui', 'board.js'), [
  "// a comment with 'Quoted words here' is not a text",
  "const a = '<div class=\"muted\">No documents yet.</div>';",
  "const b = '<span>to ' + name + '</span>';",
  "el.textContent = 'Nothing on the square.';",
  "box.innerHTML = '<div>A long help text ' +\n    'written on two lines.</div>' + (x ? '<i>Shown sometimes</i>' : '');",
  "el.className = 'room-head';",
  "const c = T('{n} unread in {room}', { n, room });",
  "const d = `<b title=\"Wake everyone\">${esc(x)}</b><i>Pinned</i>`;",
  "if (/['\"]/.test(s)) el.dataset.key = 'adminName';",
].join('\n'));

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    const { listStrings } = require(path.join(dir, 'ui-strings.js'));
    const got = listStrings();
    for (const s of ['Copy id', 'Copy the room id', 'Find a room', 'Square', 'No documents yet.', 'Nothing on the square.', '{n} unread in {room}', 'Wake everyone', 'Pinned', 'Language of this page', 'A long help text written on two lines.', 'Shown sometimes'])
      assert.ok(got.strings.includes(s), 'collected: ' + s);
    for (const s of ['Not a text', 'Quoted words here', 'room-head', 'adminName', 'to']) assert.ok(!got.strings.includes(s), 'not collected: ' + s);
    assert.ok(got.partial.includes('to'), 'a glued piece is reported, not translated');
    ok('the page\'s whole texts are collected from the markup, the code and the settings; glued pieces are reported');

    const ui = require(path.join(dir, 'ui-locale.js'));
    assert.deepStrictEqual([ui.valid('uk'), ui.valid('en'), ui.valid('xx'), ui.valid('../x')], [true, true, false, false]);
    // Claude Code prints its errors on stdout: the reason is shown, and an expired sign-in says what to do (owner, 10.12.2026).
    assert.match(ui.cliFailure(1, '', 'Failed to authenticate: OAuth session expired and could not be refreshed'),
      /not signed in \(Failed to authenticate[^]*run claude and sign in[^]*by itself within 5 minutes[^]*anthropic_api_key\.txt/);
    assert.strictEqual(ui.cliFailure(2, '', 'rate limited'), 'Claude Code ended with 2: rate limited');
    assert.strictEqual(ui.cliFailure(1, '', ''), 'Claude Code ended with 1 and said nothing');
    const p = ui.prompt('uk', ['Wake everyone', '{n} unread in {room}']);
    assert.match(p, /into Ukrainian/);
    assert.match(p, /"room": a named conversation[^\n]*Never a hotel room[^\n]*Translate it as "/);
    assert.match(p, /"supervisor":[^\n]*not a director/);
    assert.match(p, /Never translate[^\n]*Agent Bridge, Claude/);
    // An answer: prose around the JSON is fine; a text that lost a {value}, an empty one and an unasked one are not taken.
    const acc = ui.accept(['A', '{n} unread in {room}', 'C', 'D'],
      'Here it is:\n{"A": "AA", "{n} unread in {room}": "{n} new in room", "C": "", "Z": "ZZ", "D": "  two\\n words "}');
    assert.deepStrictEqual(acc, { A: 'AA', D: 'two words' });
    assert.deepStrictEqual(ui.accept(['A'], 'no json at all'), {});
    ok('the model is told what each service word means here; an answer is taken text by text, only with its {values} whole');

    // A translation is made in batches and written after each; a failure keeps what was done; a second run does the rest.
    const asked = [];
    let fail = false;
    const ask = async text => {
      const batch = JSON.parse(text.slice(text.lastIndexOf('\n[')));
      asked.push(batch.length);
      if (fail) throw new Error('the model is down');
      return JSON.stringify(Object.fromEntries(batch.map(s => [s, 'UK ' + s])));
    };
    assert.strictEqual(ui.status('uk').have, 0);
    assert.strictEqual(ui.script('uk').trim(), 'window.UI_LOCALE = {"lang":"uk","strings":{}};');
    const total = ui.status('uk').total;
    const first = await ui.translate('uk', { ask });
    assert.deepStrictEqual([first.added, first.have, first.total], [total, total, total]);
    assert.ok(asked.every(k => k <= 60) && asked.reduce((a, b) => a + b, 0) === total);
    const file = JSON.parse(fs.readFileSync(ui.fileOf('uk'), 'utf8'));
    assert.strictEqual(file.strings['Wake everyone'], 'UK Wake everyone');
    assert.match(ui.script('uk'), /^window\.UI_LOCALE = \{"lang":"uk","strings":\{/);
    assert.strictEqual(ui.script('en').trim(), 'window.UI_LOCALE = {"lang":"en","strings":{}};');
    // an update adds a text: only it is asked for
    fs.appendFileSync(path.join(dir, 'ui', 'board.js'), "\nel.textContent = 'A text of the next version.';\n");
    asked.length = 0;
    const second = await ui.translate('uk', { ask });
    assert.deepStrictEqual([asked, second.added], [[1], 1]);
    asked.length = 0;
    assert.strictEqual((await ui.translate('uk', { ask })).added, 0);
    assert.deepStrictEqual(asked, [], 'nothing missing: no model call');
    fail = true;
    await assert.rejects(ui.translate('pl', { ask }), /the model is down/);
    await assert.rejects(ui.translate('en', { ask }), /other than English/);
    await assert.rejects(ui.translate('xx', { ask }), /other than English/);
    ok('a translation is written batch by batch, an update asks only for the new texts, English and unknown codes are refused');

    // Through the API: counted under its own name; on a full day nothing is sent.
    process.env.API_SPEND_DIR = path.join(dir, 'spend');
    const { askApi } = require(path.join(__dirname, 'ui-locale.js')), spend = require(path.join(__dirname, 'extras/sidekick/tools/spend.js'));
    const realFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{}' }], usage: { input_tokens: 3000, output_tokens: 2000 } }) }; };
    try {
      assert.strictEqual(await askApi('some texts', 'sk-ant-test-0000'), '{}');
      const row = JSON.parse(fs.readFileSync(spend.FILE, 'utf8').trim());
      assert.ok(row.tool === 'ui-locale' && row.usd > 0);
      fs.writeFileSync(path.join(process.env.API_SPEND_DIR, 'config.json'), JSON.stringify({ perDay: 0.0001 }));
      await assert.rejects(askApi('some texts', 'sk-ant-test-0000'), /daily limit/);
      assert.strictEqual(calls, 1);
    } finally { global.fetch = realFetch; }
    ok('the page translation is counted with the other credits and stops at the limit of the day');

    // The page's translator: whole texts and the three attributes; never a message, a quote, an option or a field.
    const made = [];
    const node = (text, parentSkip) => ({ nodeType: 3, nodeValue: text, parentElement: { closest: () => (parentSkip ? {} : null) } });
    const el = (attrs, skip) => ({ nodeType: 1, attrs, closest: () => (skip ? {} : null), matches: () => Boolean(skip),
      getAttribute(a) { return this.attrs[a] || null; }, setAttribute(a, v) { this.attrs[a] = v; } });
    let observer;
    const sandbox = {
      window: { UI_LOCALE: { lang: 'uk', strings: { 'Wake everyone': 'Rozbudyty vsikh', 'Square': 'Maidan', '{n} unread in {room}': '{n} neprochytanykh u {room}' } } },
      document: { body: el({}), documentElement: {}, addEventListener() {},
        createTreeWalker: () => ({ nextNode: () => null }) },
      NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 },
      WeakMap, MutationObserver: class { constructor(fn) { observer = fn; } observe() {} },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui', 'i18n.js'), 'utf8'), sandbox);
    const T = sandbox.window.T;
    assert.strictEqual(T('{n} unread in {room}', { n: 3, room: 'X' }), '3 neprochytanykh u X');
    assert.strictEqual(T('Unknown text {n}', { n: 1 }), 'Unknown text 1');
    assert.strictEqual(sandbox.document.documentElement.lang, 'uk');
    const plain = node('  Wake everyone\n'), inMessage = node('Wake everyone', true), other = node('Wake everyone now');
    const button = el({ title: 'Square', placeholder: 'Type here' }), option = el({ title: 'Square' }, true);
    observer([{ type: 'childList', addedNodes: [plain, inMessage, other] }, { type: 'attributes', target: button }, { type: 'attributes', target: option }]);
    made.push(plain.nodeValue, inMessage.nodeValue, other.nodeValue, button.attrs.title, button.attrs.placeholder, option.attrs.title);
    assert.deepStrictEqual(made, ['  Rozbudyty vsikh\n', 'Wake everyone', 'Wake everyone now', 'Maidan', 'Type here', 'Square']);
    // English chosen: nothing runs, T gives the text back
    const en = { window: { UI_LOCALE: { lang: 'en', strings: {} } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui', 'i18n.js'), 'utf8'), en);
    assert.strictEqual(en.window.T('Wake {who}', { who: 'all' }), 'Wake all');
    ok('the page shows a translation for its own whole texts and attributes, and leaves what people and agents wrote');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/5 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
