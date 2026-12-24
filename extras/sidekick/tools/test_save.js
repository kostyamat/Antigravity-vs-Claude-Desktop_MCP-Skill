// node tools/test_save.js — a file is replaced whole: a reader never meets it empty, and parallel writers lose nothing.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const TOOL = path.join(__dirname, 'save.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'save-'));
const f = path.join(dir, 'L.jsonl');
const run = (args, input) => spawnSync('node', [TOOL, ...args], { input }).status;
const stamp = () => { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; };

assert.strictEqual(run([f, 'absent'], 'a\n'), 0);
assert.strictEqual(run([f, 'absent'], 'x\n'), 9, 'a file taken for missing is never overwritten');
assert.strictEqual(run([f, '0:0'], 'x\n'), 9, 'a file taken for empty is never overwritten');
assert.strictEqual(fs.readFileSync(f, 'utf8'), 'a\n');
assert.strictEqual(run([f, stamp()], 'a\nb\n'), 0);

// 4 programs add 5 lines each to a 4 MB file by read + conditional save, while this one keeps reading.
const base = Array.from({ length: 6000 }, (_, i) => `${i} ${'\u00e9'.repeat(340)}`).join('\n') + '\n';
fs.writeFileSync(f, base);
const worker = `const fs=require('fs');const {save}=require(${JSON.stringify(TOOL)});const f=process.argv[1];
for(let n=0;n<5;){const s=fs.statSync(f);const t=fs.readFileSync(f,'utf8');if(save(f,t+process.argv[2]+'-'+n+'\\n',s.size+':'+s.mtimeMs))n++}`;
let left = 4, reads = 0, small = 0;
for (let w = 0; w < 4; w++) spawn('node', ['-e', worker, f, 'w' + w], { stdio: 'inherit' }).on('exit', c => { assert.strictEqual(c, 0); left--; });
(function look() {
  try { const n = fs.statSync(f).size; reads++; if (n < Buffer.byteLength(base)) small++; }
  catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; }
  if (left) return void setTimeout(look, 1);
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 6020);
  assert.strictEqual(new Set(lines).size, 6020);
  assert.strictEqual(small, 0);
  assert.deepStrictEqual(fs.readdirSync(dir), ['L.jsonl'], 'no temporary file or lock is left');
  fs.unlinkSync(f); fs.rmdirSync(dir);
  console.log(`save: ok (20 parallel additions, ${reads} looks, never short)`);
})();
