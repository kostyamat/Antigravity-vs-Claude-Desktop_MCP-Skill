#!/usr/bin/env node
// Replace a file whole, never through an empty moment: the text goes to a temporary file beside it, then a rename.
//   node save.js FILE [SIZE:MTIMEMS | absent]   < the whole new text
// With a second argument the file must still be the one that was read (its size and mtime, or not there at all); else nothing is
// written and the exit code is 9 (read again and repeat). Every writer holds FILE.lock meanwhile, so check and rename are one step.
//
// 24.12.2026: a ledger of 6388 entries became one line. A plain write empties the file first; a session that read it in that moment
// (or whose stat failed) took it for an empty ledger, and its own write kept only the new entry.
const fs = require('fs');

const LOCK_STALE_MS = 10000; // a holder needs far less: its rename gives up after 5 s
const LOCK_WAIT_MS = 30000;
const BUSY = ['EPERM', 'EACCES', 'EBUSY']; // Windows, while another program has the file open
const CONFLICT = 9;
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function unlock(l) {
  for (let i = 0; i < 100; i++) {
    try { fs.unlinkSync(l); return; }
    catch (e) { if (!BUSY.includes(e.code)) return; pause(10); }
  }
}

function lock(file) {
  const l = file + '.lock';
  for (const end = Date.now() + LOCK_WAIT_MS; Date.now() < end;) {
    try { fs.closeSync(fs.openSync(l, 'wx')); return () => unlock(l); }
    catch (e) {
      if (e.code !== 'EEXIST' && !BUSY.includes(e.code)) throw e;
      try { if (Date.now() - fs.statSync(l).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(l); } catch (_) { /* its owner removed it */ }
      pause(5 + Math.random() * 20);
    }
  }
  throw new Error(`save: ${l} is held`);
}

function stateOf(file) {
  try { const s = fs.statSync(file); return { size: s.size, mtimeMs: s.mtimeMs }; }
  catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
}

function isSame(file, expected) {
  const now = stateOf(file);
  if (expected === 'absent') return !now;
  const [size, mtime] = expected.split(':').map(Number);
  return Boolean(now) && now.size === size && Math.abs(now.mtimeMs - mtime) < 1; // the engine may round the time
}

function replace(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return; }
      catch (e) { if (i >= 100 || !BUSY.includes(e.code)) throw e; pause(50); }
    }
  } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* not made */ } throw e; }
}

// true when written, false when the file is no longer the expected one
function save(file, text, expected) {
  const free = lock(file);
  try {
    if (expected && !isSame(file, expected)) return false;
    replace(file, text);
    return true;
  } finally { free(); }
}

module.exports = { save, lock, replace };

if (require.main === module) {
  const [file, expected] = process.argv.slice(2);
  if (!file) { console.error('usage: node save.js FILE [SIZE:MTIMEMS | absent] < text'); process.exit(2); }
  process.exitCode = save(file, fs.readFileSync(0), expected) ? 0 : CONFLICT;
}
