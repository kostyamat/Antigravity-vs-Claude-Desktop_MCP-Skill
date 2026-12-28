'use strict';
// node tools/test_ask.js - ask.js: what is sent to the model for text files and for pictures, what is refused, and that the cost is
// recorded. The API is faked; no key of the person's is read (a fake one sits in a temporary file).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-'));
process.env.API_SPEND_DIR = dir;
process.env.ANTHROPIC_KEY_FILE = path.join(dir, 'key.txt');
fs.writeFileSync(process.env.ANTHROPIC_KEY_FILE, 'sk-ant-test-0000\n');
const { ask, isImage, IMAGE_MAX } = require('./ask');
const spend = require('./spend');

const log = path.join(dir, 'run.log'), shot = path.join(dir, 'Screen One.PNG'), photo = path.join(dir, 'unit.jpeg');
fs.writeFileSync(log, 'line one\nline two\n');
fs.writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
fs.writeFileSync(photo, Buffer.from([0xff, 0xd8, 0xff, 0, 9]));

(async () => {
  try {
    assert.deepStrictEqual(['a.png', 'b.JPG', 'c.webp', 'd.gif', 'e.bmp', 'f.txt', 'png'].map(isImage), [true, true, true, true, false, false, false]);

    const sent = [];
    const api = async (url, o) => { sent.push({ url, key: o.headers['x-api-key'], body: JSON.parse(o.body) });
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'the answer' }], usage: { input_tokens: 2000, output_tokens: 100 } }) }; };

    // Text only: one string, as before.
    const t = await ask([log], 'what failed?', 'haiku', 400000, api);
    assert.strictEqual(t.text, 'the answer');
    // the files as one cached block, the question after it (13.12.2026: the same canon pages were re-sent dozens of times)
    const c0 = sent[0].body.messages[0].content;
    assert.ok(Array.isArray(c0) && c0.length === 2);
    assert.deepStrictEqual(c0[0].cache_control, { type: 'ephemeral' });
    assert.match(c0[0].text, /=== FILE .*run\.log ===\nline one\nline two\n/);
    assert.strictEqual(c0[1].text, '=== QUESTION ===\nwhat failed?');
    assert.strictEqual(sent[0].key, 'sk-ant-test-0000');

    // Pictures: each goes as a picture with its own type, before the text; a text file beside them is still read as text.
    await ask([shot, log, photo], 'is the button on the right?', undefined, undefined, api);
    const c = sent[1].body.messages[0].content;
    assert.deepStrictEqual(c.map(x => x.type), ['image', 'image', 'text', 'text']);
    assert.deepStrictEqual(c.slice(0, 2).map(x => [x.source.type, x.source.media_type]), [['base64', 'image/png'], ['base64', 'image/jpeg']]);
    assert.strictEqual(Buffer.from(c[0].source.data, 'base64').length, 8);
    assert.match(c[2].text, /=== FILE .*run\.log ===[\s\S]*=== PICTURES \(in this order\) ===\n1\. .*Screen One\.PNG\n2\. .*unit\.jpeg$/);
    assert.strictEqual(c[3].text, '=== QUESTION ===\nis the button on the right?');
    assert.match(sent[1].body.system, /For a picture: answer from what is visible/);
    assert.match(sent[1].body.model, /haiku/);

    // Refused before anything is sent: a picture too big for the API, a binary file that is no picture.
    const big = path.join(dir, 'big.png'), bin = path.join(dir, 'lib.so');
    fs.writeFileSync(big, Buffer.alloc(IMAGE_MAX + 1));
    fs.writeFileSync(bin, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0]));
    await assert.rejects(ask([big], 'q', 'haiku', 400000, api), /3\.7 MB at most: scale it down/);
    await assert.rejects(ask([bin], 'q', 'haiku', 400000, api), /looks binary/);
    assert.strictEqual(sent.length, 2);

    // An API refusal is said; every answered request is in the spend ledger.
    await assert.rejects(ask([shot], 'q', 'haiku', 400000, async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad image' } }) })), /API 400: .*bad image/);
    assert.deepStrictEqual(Object.keys(spend.status(Date.now()).by), ['ask / ' + t.model]);
    assert.ok(spend.status(Date.now()).cycle > 0);
    // A dearer model: never for a picture, only after Haiku has answered about the file, and within the day's money.
    const code = path.join(dir, 'code.txt');
    fs.writeFileSync(code, 'mov r0, r1');
    const n = sent.length;
    await assert.rejects(ask([shot], 'q', 'sonnet', 400000, api), /a picture goes to Haiku/);
    await assert.rejects(ask([code], 'q', 'sonnet', 400000, api), /ask Haiku about these files first/);
    assert.strictEqual(sent.length, n);
    await ask([code], 'q', 'haiku', 400000, api);
    await ask([code], 'q', 'sonnet', 400000, api);
    assert.match(sent[sent.length - 1].body.model, /sonnet/);
    spend.record('ask', t.model, 5, 'a cheap model does not count');
    await ask([code], 'q', 'sonnet', 400000, api);
    spend.record('ask', sent[sent.length - 1].body.model, 0.98, 'the day is nearly spent');
    await assert.rejects(ask([code], 'q', 'sonnet', 400000, api), /1 USD a day/);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ dearPerDay: 0, dearInstead: 'Ask the helper.' }));
    await assert.rejects(ask([code], 'q', 'sonnet', 400000, api), /is closed on this machine\. Ask the helper\./);
    await ask([code], 'q', 'haiku', 400000, api);

    // A failed answer is billed: counted with its reason, and the same request is not sent again for 24 hours.
    let calls = 0;
    const fails = body => async () => { calls++; return { ok: true, status: 200, json: async () => ({ usage: { input_tokens: 2000, output_tokens: 12000 }, ...body }) }; };
    const empty = fails({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }] });
    const failedAsks = require('./failed');
    const before = spend.status(Date.now());
    await assert.rejects(ask([log], 'a long one', 'haiku', 400000, empty), /no text, stop_reason max_tokens.*Do not send it again unchanged/);
    const after = spend.status(Date.now());
    assert.strictEqual(after.failedCount - before.failedCount, 1);
    assert.ok(after.failed > before.failed && after.cycle > before.cycle);
    const row = JSON.parse(fs.readFileSync(spend.FILE, 'utf8').trim().split('\n').pop());
    assert.deepStrictEqual([row.tool, row.note, row.failed], ['ask', 'a long one', 'no text, stop_reason max_tokens']);
    await assert.rejects(ask([log], 'a long one', 'haiku', 400000, empty), /not sent: this very request failed.*split the question.*Helium/);
    assert.strictEqual(calls, 1, 'refused before it is sent');
    assert.strictEqual(spend.status(Date.now()).failedCount, after.failedCount, 'nothing more is billed');
    // changed: another question, limit or thinking goes through, and is sent as asked
    const m = sent.length;
    await ask([log], 'a shorter one', 'haiku', 400000, api);
    await ask([log], 'a long one', 'haiku', 400000, api, { maxTokens: 20000 });
    await ask([log], 'a long one', 'haiku', 400000, api, { thinkingOff: true });
    assert.deepStrictEqual(sent.slice(m).map(x => [x.body.max_tokens, x.body.output_config]), [[12000, undefined], [20000, undefined], [12000, { effort: 'low' }]]);
    await assert.rejects(ask([log], 'forbidden', 'haiku', 400000, fails({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] })), /refusal: cyber/);
    await assert.rejects(ask([log], 'forbidden', 'haiku', 400000, api), /not sent/);
    // a day later it may be tried again
    const old = JSON.parse(fs.readFileSync(failedAsks.FILE, 'utf8'));
    for (const r of Object.values(old)) r.at -= 25 * 36e5;
    fs.writeFileSync(failedAsks.FILE, JSON.stringify(old));
    await ask([log], 'a long one', 'haiku', 400000, api);
    // a script pays under its own name, and the day's limit knows it by that name
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ perDay: 0.01 }));
    await assert.rejects(ask([log], 'news?', 'haiku', 400000, api, { tool: 'german-watch' }), /daily limit/);
    await assert.rejects(ask([log], 'news?', 'haiku', 400000, api), /daily limit/);
    await ask([log], 'does it hold?', 'haiku', 400000, api, { tool: 'canon-check' });
    assert.strictEqual(JSON.parse(fs.readFileSync(spend.FILE, 'utf8').trim().split('\n').pop()).tool, 'canon-check');
    fs.writeFileSync(path.join(dir, 'config.json'), '{}');
    // the logcat question goes the same way
    const digest = require('./logdigest').ask;
    calls = 0;
    await assert.rejects(digest('the digest', 'why?', 'haiku', log, {}, empty), /no text, stop_reason max_tokens/);
    await assert.rejects(digest('the digest', 'why?', 'haiku', log, {}, empty), /not sent/);
    assert.strictEqual(calls, 1);
    assert.strictEqual((await digest('the digest', 'why?', 'haiku', log, { maxTokens: 8000 }, api)).text, 'the answer');
    assert.strictEqual(sent[sent.length - 1].body.max_tokens, 8000);
    console.log('ok ask');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
