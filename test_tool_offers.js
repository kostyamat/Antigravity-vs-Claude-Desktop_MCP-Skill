'use strict';
// node test_tool_offers.js — the bridge offers a missing tool once, never installs it, and stays quiet after the owner's no.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { linesFor } = require('./tool-offers');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offers-'));
const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };

// not an Android project: nothing
assert.deepStrictEqual(linesFor(dir), []);
// Android, no JUnit: the offer, asking the owner
w('settings.gradle', 'include ":app"');
w('app/build.gradle', 'dependencies { implementation "androidx.core:core:1.12.0" }');
let l = linesFor(dir);
assert.strictEqual(l.length, 1);
assert.ok(/Offer \(JUnit/.test(l[0]) && /Ask the owner once/.test(l[0]));
// the owner said no: never again
w('.agents/tool-offers.json', JSON.stringify({ junit: 'no: not now' }));
assert.deepStrictEqual(linesFor(dir), []);
// JUnit present (version catalogue): the use line, whatever was answered
w('gradle/libs.versions.toml', '[versions]\njunit = "4.13.2"\n');
l = linesFor(dir);
assert.strictEqual(l.length, 1);
assert.ok(/JUnit is set up here/.test(l[0]));
// a broken answers file or a missing folder never throws
w('.agents/tool-offers.json', '{bad');
assert.ok(Array.isArray(linesFor(dir)));
assert.deepStrictEqual(linesFor(path.join(dir, 'no-such')), []);
fs.rmSync(dir, { recursive: true, force: true });
console.log('tool offers: ok');
