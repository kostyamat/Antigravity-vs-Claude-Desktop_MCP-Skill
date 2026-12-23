'use strict';
// node test_config_file.js - bridge_config.json has many writers in many processes (config-file.js): nobody's change is lost, and nobody
// ever reads half a file. On 20.12.2026 a machine just linked vanished from it seconds later.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const store = require('./config-file');

if (process.argv[2] === 'writer') {
  const [, , , file, me, times] = process.argv;
  for (let i = 1; i <= Number(times); i++) store.patch(file, now => ({ ['k' + me]: i, all: (now.all || 0) + 1 }));
  process.exit(0);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-config-')), file = path.join(dir, 'bridge_config.json');
let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    fs.writeFileSync(file, JSON.stringify({ peers: [{ name: 'beta', url: 'http://1.2.3.4:8787' }], big: 'x'.repeat(200000) }));
    const W = 4, N = 40;
    let bad = 0, reads = 0;
    const watch = setInterval(() => { reads++; try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (!c.peers || c.peers.length !== 1) bad++; } catch (e) { if (e instanceof SyntaxError) bad++; } }, 15);
    await Promise.all(Array.from({ length: W }, (_, i) => new Promise((res, rej) => spawn(process.execPath, [__filename, 'writer', file, String(i), String(N)], { stdio: 'inherit', windowsHide: true })
      .on('exit', c => (c ? rej(new Error('writer ' + i + ' failed')) : res())))));
    clearInterval(watch);
    const end = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(end.all, W * N, 'every write of every process is in');
    for (let i = 0; i < W; i++) assert.strictEqual(end['k' + i], N);
    assert.deepStrictEqual(end.peers.map(p => p.name), ['beta'], 'and the linked machine is still there');
    assert.ok(reads > 5 && bad === 0, `no reader met a broken file (${reads} reads)`);
    assert.deepStrictEqual(fs.readdirSync(dir), ['bridge_config.json'], 'no lock and no temporary file is left');
    ok(`${W} processes, ${W * N} writes at once: none lost, the file never half-written`);

    const raw = JSON.stringify({ a: 1, b: [1], c: 'x' });
    assert.deepStrictEqual(store.changed(raw, { a: 1, b: [1, 2], d: 5 }), { b: [1, 2], c: undefined, d: 5 });
    store.patch(file, { big: undefined, all: undefined });
    assert.ok(!('big' in store.readNow(file)) && store.readNow(file).peers);
    ok('only the keys that changed are written, a removed one goes');

    fs.writeFileSync(file, '{ "peers": [');
    assert.throws(() => store.patch(file, { x: 1 }), /nothing was written/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ "peers": [', 'a broken file is an error, not an empty one to be written over');
    fs.writeFileSync(file, '{}'); fs.writeFileSync(file + '.lock', ''); fs.utimesSync(file + '.lock', new Date(0), new Date(0));
    store.patch(file, { x: 2 });
    assert.deepStrictEqual(store.readNow(file), { x: 2 });
    ok('a broken file is never written over; a lock left by a dead process holds nobody');
    console.log(n + '/3 passed');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
})();
