'use strict';
// node tools/test_waits.js - waits.js: the two questions to the cheap model (does the sender wait? which waits does a reply settle?) with the
// API faked: a message that waits, one that does not, and a reply that closes one wait and not an unknown id. No real key is read.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waits-'));
process.env.API_SPEND_DIR = dir;
process.env.ANTHROPIC_KEY_FILE = path.join(dir, 'key.txt');
fs.writeFileSync(process.env.ANTHROPIC_KEY_FILE, 'sk-ant-test-0000\n');
const { judgeWait, judgeClose, parseJson } = require('./waits');

const answering = text => {
  const sent = [];
  const api = async (url, o) => { sent.push(JSON.parse(o.body));
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 300, output_tokens: 30 } }) }; };
  return { api, sent };
};

(async () => {
  try {
    // waits: an install on the stand
    let f = answering('{"waits": true, "what": "install of wDSP 1.5.28 on stand 198"}');
    let r = await judgeWait({ from: 'wDSP', text: 'Build 1.5.28 is ready. Please book 198 and install it; I wait for the smoke result.' }, f.api);
    assert.deepStrictEqual(r, { waits: true, what: 'install of wDSP 1.5.28 on stand 198' });
    assert.match(f.sent[0].system, /BLOCKED WAITING/);
    assert.match(f.sent[0].messages[0].content, /^From: wDSP\n\nBuild 1\.5\.28/);
    assert.strictEqual(f.sent[0].max_tokens, 1400, 'room for a little thinking before the short answer');
    assert.deepStrictEqual(f.sent[0].output_config, { effort: 'low' });
    assert.strictEqual(f.sent[0].thinking, undefined, 'between_tools is a 400 on Haiku 5.5');

    // does not wait: a done note (the model may wrap JSON in prose)
    f = answering('Sure. {"waits": false, "what": ""}');
    r = await judgeWait({ from: 'QFPlayer', text: 'Done: committed and pushed e68a257.' }, f.api);
    assert.strictEqual(r.waits, false);

    // closed by reply: only known ids come back
    f = answering('{"closes": [{"id": 7, "how": "installed and smoke passed"}, {"id": 99, "how": "x"}]}');
    r = await judgeClose({ reply: 'Installed 1.5.28 on 198, smoke passed.', waits: [{ id: 7, what: 'wDSP waits: install' }, { id: 8, what: 'wDSP waits: owner decision' }] }, f.api);
    assert.deepStrictEqual(r.closes, [{ id: 7, how: 'installed and smoke passed' }]);
    assert.match(f.sent[0].messages[0].content, /#7: wDSP waits: install\n#8: wDSP waits: owner decision/);

    // nothing open: no call at all
    f = answering('{}');
    assert.deepStrictEqual(await judgeClose({ reply: 'x', waits: [] }, f.api), { closes: [] });
    assert.strictEqual(f.sent.length, 0);

    assert.throws(() => parseJson('no json here'), /no JSON/);
    // the cost is recorded under its own label
    const spent = fs.readdirSync(dir).filter(n => n !== 'key.txt');
    assert.ok(spent.length > 0, 'spend record written');
    console.log('test_waits: all passed');
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();
