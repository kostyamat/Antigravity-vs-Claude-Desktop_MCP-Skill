'use strict';
// node test_dictation.js - the board's side of local dictation (dictation.js): the language it hands the model, what
// it says on a machine where the local engine is not installed, and that it forwards a recording to the service and
// returns its text. The service is faked with a small HTTP server: the model itself is not part of this test.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-dict-'));
fs.copyFileSync(path.join(__dirname, 'dictation.js'), path.join(dir, 'dictation.js'));
fs.copyFileSync(path.join(__dirname, 'dictation-install.js'), path.join(dir, 'dictation-install.js'));

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/health') { res.end(JSON.stringify({ ok: true, loaded: true, device: 'cuda', model: 'm' })); return; }
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, prompt: decodeURIComponent(req.headers['x-prompt'] || ''), bytes: Buffer.concat(chunks).length });
      res.end(JSON.stringify({ text: 'one, two.', language: 'uk', seconds: 2, took: 0.1, device: 'cuda' }));
    });
  });
  try {
    // Nothing listens and nothing is installed: said plainly, with what to do.
    process.env.BRIDGE_DICTATION_PORT = '1';            // a port nothing answers on
    let d = require(path.join(dir, 'dictation.js'));
    assert.deepStrictEqual([d.whisperLang('uk-ua'), d.whisperLang('en-GB'), d.whisperLang('auto'), d.whisperLang('')], ['uk', 'en', '', '']);
    assert.strictEqual(d.python(), '', 'no dictation environment in this copy');
    const st = await d.state();
    assert.deepStrictEqual([st.installed, st.running, st.loaded, st.verdict], [false, false, false, 'missing']);
    // What switching the local engine on means on a machine: said in words, by what the machine has.
    assert.match(d.advise(false, null).text, /NOT installed.*browser engine/);
    assert.deepStrictEqual([d.advise(true, null).verdict, d.advise(true, { name: 'GT 1030', memoryMB: 2048 }).verdict, d.advise(true, { name: 'RTX 3050', memoryMB: 4096 }).verdict], ['slow', 'slow', 'ok']);
    assert.match(d.advise(true, null).text, /No NVIDIA card.*processor/);
    assert.match(d.advise(true, { name: 'RTX 3050', memoryMB: 4096 }).text, /RTX 3050 \(4 GB\).*starts with your first phrase, not with the board/);
    await assert.rejects(d.transcribe(Buffer.from('x'), {}), /not installed on this machine.*browser engine/);
    await assert.rejects(d.transcribe(Buffer.alloc(0), {}), /nothing was recorded/);
    ok('the language for the model; a machine without the local engine is told so and pointed at the browser engine');

    // The installer's step: without the person's consent nothing is installed, and they are told what it is and how to ask.
    const inst = require(path.join(dir, 'dictation-install.js'));
    const lines = [];
    assert.strictEqual(inst.installed(), false);
    assert.strictEqual(inst.step({ want: false, log: l => lines.push(l) }).state, 'skipped');
    assert.match(lines.join('\n'), /optional and is NOT installed[^]*install-bridge --dictation[^]*browser's own recogniser/);
    assert.ok(!fs.existsSync(path.join(dir, 'dictation', '.venv')), 'nothing was created');
    lines.length = 0;
    assert.strictEqual(inst.step({ want: true, dry: true, log: l => lines.push(l) }).state, 'skipped');
    assert.match(lines.join('\n'), /would create dictation\/\.venv and install faster-whisper|needs Python 3\.9/);
    assert.strictEqual(await d.keepLoaded(true), false, 'keeping the model loaded does nothing where the engine is not installed');
    ok('the installer installs local dictation only when asked, and says what this machine can expect');

    // The board installs it in the background when "whisper" is chosen (owner, 10.12.2026): the page is told it is being
    // installed, with the last line of the install; a second choice while it runs starts nothing; an install whose process
    // died is reported as failed, with how to retry.
    const ddir = path.join(dir, 'dictation');
    fs.mkdirSync(ddir, { recursive: true });
    const status = s => fs.writeFileSync(path.join(ddir, 'install-status.json'), JSON.stringify(s));
    assert.deepStrictEqual(inst.status(), {}, 'no install was ever started');
    status({ state: 'installing', pid: process.pid, started: new Date().toISOString() });
    fs.writeFileSync(path.join(ddir, 'install.log'), 'creating dictation/.venv\nCollecting faster-whisper\n');
    let s2 = await d.state();
    assert.deepStrictEqual([s2.verdict, s2.installing, s2.installed], ['installing', true, false]);
    assert.match(s2.text, /being installed[^]*browser engine[^]*Now: Collecting faster-whisper/);
    assert.strictEqual(inst.startBackground().pid, process.pid, 'an install that runs is not started twice');
    status({ state: 'installing', pid: 999999999 });
    s2 = await d.state();
    assert.strictEqual(s2.verdict, 'missing');
    assert.match(s2.text, /Installing local dictation failed: the install stopped before it finished[^]*"whisper" again to retry/);
    fs.rmSync(ddir, { recursive: true, force: true });
    ok('the board installs local dictation in the background, tells the page how it goes, and never starts it twice');

    // A service that answers: the recording goes to it with the language and the glossary, its text comes back.
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    delete require.cache[require.resolve(path.join(dir, 'dictation.js'))];
    process.env.BRIDGE_DICTATION_PORT = String(srv.address().port);
    d = require(path.join(dir, 'dictation.js'));
    const r = await d.transcribe(Buffer.from('sound'), { language: 'uk-ua', glossary: ' QF,  MCU,\n wDSP ' });
    assert.strictEqual(r.text, 'one, two.');
    assert.deepStrictEqual(seen, [{ url: '/transcribe?lang=uk', prompt: 'QF, MCU, wDSP', bytes: 5 }]);
    assert.strictEqual((await d.state()).running, true);
    ok('a recording is handed to the running service with the language and the glossary, and its text is returned');
  } finally {
    srv.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/4 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
