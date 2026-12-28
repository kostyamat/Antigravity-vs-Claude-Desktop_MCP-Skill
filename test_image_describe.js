'use strict';
// node test_image_describe.js - a picture nobody described is described by Haiku on API credits (image-describe.js),
// and WHEN the board does that (supervisor.js sweepDescriptions): the supervisor off, its model out of quota, or
// asked and silent. The Claude API is faked; the key is a fake one in a temporary file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-describe-'));
process.env.ANTHROPIC_KEY_FILE = path.join(home, 'key.txt');
process.env.API_SPEND_DIR = path.join(home, 'spend');      // never the person's own count
const stub = (file, exports) => { require.cache[require.resolve(file)] = { id: file, filename: file, loaded: true, exports }; };
const conversations = [];
stub('./antigravity-api', { create: async o => { conversations.push(o); return 'conv-1'; }, send: () => {}, locate: () => ({}) });
stub('./antigravity-quota', { read: async () => { throw new Error('not asked here'); }, remember: () => ({}), warning: () => null });
stub('./db-guard', { createGuard: () => ({ check: () => ({ ok: true, problem: '' }), live: () => ({}), sound: () => '', repair: () => ({}) }) });

const calls = [];
let answer = 'A dark panel titled "Supervisor". Text: "Quota: 98%".';
const realFetch = global.fetch;
global.fetch = async (url, o) => {
  calls.push({ url, key: o.headers['x-api-key'], body: JSON.parse(o.body) });
  if (answer === null) return { ok: false, status: 529, json: async () => ({ error: { message: 'overloaded' } }) };
  return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: answer }], usage: { input_tokens: 1600, output_tokens: 300 } }) };
};

const img = require('./image-describe');
const { createSupervisor } = require('./supervisor');

const PLACEHOLDER = '_Not described yet. This file carries nothing a parser can read as text; the board has asked the supervisor to describe it here._';
let seq = 0;
function picture(ext) {
  const source = path.join(home, `p${++seq}${ext || '.png'}`), md = path.join(home, `p${seq}.md`);
  fs.writeFileSync(source, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(md, `# shot\n\n> Converted by the board.\n\n## Description\n\n${PLACEHOLDER}\n`);
  return { source, md };
}
const minutesAgo = m => new Date(Date.now() - m * 60000).toISOString();

const rooms = new Map();
function board(queue) {
  return {
    bridgeDb: {
      readLines: () => new Map(), readStands: () => [], readAllMessages: () => [],
      readDescriptions: state => queue.filter(q => !state || q.state === state),
      setDescriptionState: (md, state) => { queue.find(q => q.md === md).state = state; },
      getDb: () => ({ prepare: () => ({ get: () => ({ n: 0 }) }) }),
      getRoom: id => rooms.get(id) || null, createRoom: (name, members) => { const r = { id: 'supervisor', name, members }; rooms.set(r.id, r); return r; },
      addMessage: () => ({ id: 1 }), touchRoom: () => {}
    },
    cardsLib: { claudeCardsEverywhere: () => [], geminiCards: () => [] }, router: { nameOf: s => s }, home
  };
}
const setConfig = sup => fs.writeFileSync(path.join(home, 'bridge_config.json'), JSON.stringify({ supervisor: sup }));

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    // No key: nothing can be described here, and nothing is sent.
    const a = picture();
    assert.strictEqual(img.cannot(a.source), 'no API key on this machine');
    assert.deepStrictEqual(await img.describe(a.source, a.md), { written: false, why: 'no API key on this machine' });
    fs.writeFileSync(process.env.ANTHROPIC_KEY_FILE, 'sk-ant-test-0000\n');
    assert.strictEqual(img.cannot(a.source), '');
    assert.strictEqual(img.cannot(path.join(home, 'clip.mp4')), 'not a picture this model takes');
    const big = picture(); fs.writeFileSync(big.source, Buffer.alloc(img.MAX_BYTES + 1));
    assert.match(img.cannot(big.source), /larger than 3\.7 MB/);
    assert.strictEqual(calls.length, 0);

    // The description replaces the placeholder only, says who wrote it and why, and the picture went as a picture.
    const r = await img.describe(a.source, a.md, { reason: 'the supervisor is off' });
    assert.deepStrictEqual(r, { written: true, chars: answer.length });
    // counted under its own name; on a full day nothing is sent and the picture keeps waiting
    const spend = require('./extras/sidekick/tools/spend');
    const row = JSON.parse(fs.readFileSync(spend.FILE, 'utf8').trim());
    assert.ok(row.tool === 'image-describe' && row.usd > 0 && row.note === path.basename(a.source));
    fs.writeFileSync(path.join(process.env.API_SPEND_DIR, 'config.json'), JSON.stringify({ perDay: 0.0001 }));
    const full = picture(), sent = calls.length;
    await assert.rejects(img.describe(full.source, full.md), /daily limit/);
    assert.ok(calls.length === sent && img.waiting(full.md));
    fs.unlinkSync(path.join(process.env.API_SPEND_DIR, 'config.json'));
    const text = fs.readFileSync(a.md, 'utf8');
    assert.strictEqual(text, `# shot\n\n> Converted by the board.\n\n## Description\n\n${answer}\n\n_Described by Claude Haiku on API credits (the supervisor is off)._\n`);
    const c = calls[0].body.messages[0].content;
    assert.deepStrictEqual([calls[0].url, calls[0].key, calls[0].body.model, c[0].type, c[0].source.media_type, c[1].type],
      ['https://api.anthropic.com/v1/messages', 'sk-ant-test-0000', 'claude-haiku-5-5', 'image', 'image/png', 'text']);
    assert.match(c[1].text, /every piece of visible text word for word/);
    // described already: not asked again, never overwritten
    assert.deepStrictEqual(await img.describe(a.source, a.md), { written: false, why: 'already described' });
    assert.strictEqual(calls.length, 1);
    // somebody wrote it while the model was answering: theirs stays
    const b = picture();
    const slow = global.fetch;
    global.fetch = async (u, o) => { fs.writeFileSync(b.md, '# shot\n\n## Description\n\nWritten by the supervisor.\n'); return slow(u, o); };
    assert.deepStrictEqual(await img.describe(b.source, b.md), { written: false, why: 'already described' });
    assert.match(fs.readFileSync(b.md, 'utf8'), /Written by the supervisor\./);
    global.fetch = slow;
    answer = null;
    const e = picture();
    await assert.rejects(img.describe(e.source, e.md), /the Claude API answered 529: overloaded/);
    assert.ok(img.waiting(e.md), 'a refusal leaves the file as it was');
    answer = 'A photo of a head unit screen.';
    ok('Haiku writes the description into the placeholder; no key, a video, a big file, a described file: nothing is sent or changed');

    // WHEN the board uses it.
    calls.length = 0;
    const fresh = picture(), asked = picture(), stale = picture(), late = picture(), video = picture('.mp4');
    const queue = [
      { md: fresh.md, source: fresh.source, state: 'pending', created: minutesAgo(0) },
      { md: asked.md, source: asked.source, state: 'asked', created: minutesAgo(2), asked_at: minutesAgo(1) },
      { md: stale.md, source: stale.source, state: 'asked', created: minutesAgo(9), asked_at: minutesAgo(5) },
      { md: late.md, source: late.source, state: 'pending', created: minutesAgo(15) },
      { md: video.md, source: video.source, state: 'pending', created: minutesAgo(60) },
    ];
    const states = () => queue.map(q => q.state).join(' ');
    // The supervisor is on and has quota: it gets its time. Only what it left undone is taken over.
    setConfig({ enabled: true, everyMinutes: 10 });
    let sv = createSupervisor(board(queue));
    assert.deepStrictEqual(await sv.sweepDescriptions(), [late.md, stale.md]);
    assert.strictEqual(states(), 'pending asked done done pending');
    assert.match(fs.readFileSync(stale.md, 'utf8'), /A photo of a head unit screen\.\n\n_Described by Claude Haiku on API credits \(the supervisor did not write it\)\._/);
    assert.match(fs.readFileSync(late.md, 'utf8'), /\(the supervisor was not reached\)/);
    assert.ok(img.waiting(fresh.md) && img.waiting(asked.md) && img.waiting(video.md));
    assert.strictEqual(calls.length, 2);
    ok('with the supervisor at work, only a description it did not write in its time is taken over; a video is left to it');

    // Its model is out of quota: at once, the fresh one too.
    setConfig({ enabled: true, paused: { gemini: { at: minutesAgo(3) } } });
    sv = createSupervisor(board(queue));
    assert.deepStrictEqual(await sv.sweepDescriptions(), [fresh.md, asked.md]);
    assert.match(fs.readFileSync(fresh.md, 'utf8'), /\(the supervisor's model is out of quota\)/);
    assert.strictEqual(states(), 'done done done done pending');
    // The supervisor is off: at once; and the round itself does it, though it does nothing else.
    const off = picture();
    queue.push({ md: off.md, source: off.source, state: 'pending', created: minutesAgo(0) });
    setConfig({ enabled: false });
    sv = createSupervisor(board(queue));
    await sv.tick(false);
    assert.match(fs.readFileSync(off.md, 'utf8'), /\(the supervisor is off\)/);
    assert.strictEqual(calls.length, 5);
    // The owner's switch: on Haiku a fresh picture is described at once, and no Antigravity conversation is started or
    // asked; the supervisor still gets its room. Only the three known names are taken.
    const mine = picture();
    queue.push({ md: mine.md, source: mine.source, state: 'pending', created: minutesAgo(0) });
    setConfig({ enabled: false });
    sv = createSupervisor(board([]));
    assert.strictEqual(sv.view().who, 'antigravity');
    assert.strictEqual(sv.configure({ who: 'gpt' }).who, 'antigravity');
    assert.strictEqual(sv.configure({ who: 'auto' }).who, 'auto');
    assert.strictEqual(sv.configure({ who: 'haiku' }).who, 'haiku');
    assert.deepStrictEqual([sv.view().who, sv.view().haikuKey], ['haiku', true]);
    setConfig({ enabled: true, who: 'haiku' });
    sv = createSupervisor(board(queue));
    conversations.length = 0; rooms.clear();
    const round = await sv.tick(false);
    assert.match(fs.readFileSync(mine.md, 'utf8'), /\(the supervisor runs on Haiku\)/);
    assert.deepStrictEqual([conversations.length, rooms.has('supervisor'), rooms.get('supervisor').members.length, round.lastError], [0, true, 1, '']);
    assert.strictEqual(calls.length, 6);
    // No key: the board leaves everything as it is.
    fs.unlinkSync(process.env.ANTHROPIC_KEY_FILE);
    const none = picture();
    queue.push({ md: none.md, source: none.source, state: 'pending', created: minutesAgo(0) });
    assert.deepStrictEqual(await sv.sweepDescriptions(), []);
    assert.ok(img.waiting(none.md));
    assert.strictEqual(calls.length, 6);
    assert.strictEqual(sv.view().haikuKey, false);
    ok('out of quota, switched off, or switched to Haiku: described at once; with no API key the board does nothing');
  } finally {
    global.fetch = realFetch;
    delete process.env.ANTHROPIC_KEY_FILE;
    try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/3 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
