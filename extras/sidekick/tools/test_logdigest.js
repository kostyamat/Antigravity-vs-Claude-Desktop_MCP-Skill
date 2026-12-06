'use strict';
// node tools/test_logdigest.js — the log digest: both logcat formats, folded numbers, stack frames not counted as messages, events found.
const assert = require('assert');
const { parse, signature, ingest, render } = require('./logdigest');

assert.deepStrictEqual(parse('11-27 16:01:06.422  7488  8329 E mcu_services: APP2MCU - write'), { ts: '11-27 16:01:06.422', pid: '7488', lvl: 'E', tag: 'mcu_services', msg: 'APP2MCU - write' });
assert.deepStrictEqual(parse('11-27 16:01:06.422 E/Telecom( 1234): CallAnomalyWatchdog'), { ts: '11-27 16:01:06.422', pid: '1234', lvl: 'E', tag: 'Telecom', msg: 'CallAnomalyWatchdog' });
assert.strictEqual(parse('--------- beginning of main'), null);
assert.strictEqual(signature('took 31 ms at 0x7f12ab, id 123e4567-e89b-12d3-a456-' + '426614174000'), 'took # ms at <hex>, id <uuid>');

const t = n => `11-27 16:01:0${n}.000  100  200 `;
const lines = [
  t(1) + 'I ActivityManager: start proc 11',
  t(2) + 'E AndroidRuntime: FATAL EXCEPTION: main',
  t(2) + 'E AndroidRuntime: java.lang.NullPointerException: x',
  t(2) + 'E AndroidRuntime: \tat com.a.B.c(B.java:10)',
  t(2) + 'E AndroidRuntime: \tat com.a.B.d(B.java:20)',
  t(3) + 'I am_proc_died: [0,100,com.a,900,19]',
  t(4) + 'W auditd: avc: denied { read } for pid=1 comm="x" scontext=u:r:shell:s0 tcontext=u:object_r:proc_tty_drivers:s0 tclass=file permissive=0',
  t(5) + 'E mcu: write [ff 01 02]',
  t(6) + 'E mcu: write [ff 01 09]',
  'java.lang.IllegalStateException: no prefix',
  '--------- beginning of crash'
];
const d = ingest(lines);
assert.strictEqual(d.lines, 11);
assert.strictEqual(d.frames, 2, 'stack frames are folded');
assert.strictEqual(d.unparsed, 2);
assert.deepStrictEqual(d.eventCount, { crash: 1, 'process death': 1, selinux: 1 });
assert.strictEqual(d.avc.size, 1);
assert.strictEqual(d.errs.get('mcu: write [#ff #, #]') || d.errs.get([...d.errs.keys()].find(k => k.startsWith('mcu: write'))).n, 2, 'two messages that differ in numbers are one');
assert.ok(d.exc.get('java.lang.NullPointerException') === 1 && d.exc.get('java.lang.IllegalStateException') === 1);
const text = render(d, 'x/logcat.txt', 9000);
assert.match(text, /^# Log digest: logcat\.txt/);
assert.match(text, /## crash \(1\)\nline 2 /);
assert.match(text, /read shell -> proc_tty_drivers \(file\)/);
assert.ok(render(d, 'x', 200).length < 300, 'a small budget cuts the page and says so');
console.log('ok logdigest');
