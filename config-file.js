'use strict';
// bridge_config.json is written by many: the board, every MCP server, the installer. Each read the whole file, changed its own part
// and wrote the whole back, so two at the same moment lost one's change: a machine just linked was gone seconds later, because
// somebody noting a quota wrote back the file as it was before (20.12.2026). And a reader that met a half-written file took it for an
// empty one. So there is one way to write it: patch(). Under a lock it reads the file as it is NOW, changes only the keys it was given,
// and puts the new file in place in one move.

const fs = require('fs');

const pause = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const LOCK_WAIT_MS = 8000, LOCK_STALE_MS = 6000;

// The file as it is now. {} when there is none; an unreadable one is asked again for a moment, then it is an error, never "empty".
function readNow(file) {
  let last = null;
  for (let i = 0; i < 25; i++) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; last = e; pause(20); continue; }
    try { return JSON.parse(raw.replace(/^\uFEFF/, '')) || {}; } catch (e) { last = e; pause(20); }
  }
  throw new Error(`${file} cannot be read (${last && last.message}); nothing was written to it`);
}

function locked(file, fn) {
  const lock = file + '.lock', until = Date.now() + LOCK_WAIT_MS;
  let held = false;
  while (!held) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); held = true; }
    catch (e) {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lock); continue; } } catch (_) {}
      if (Date.now() > until) break;                         // somebody died holding it, or the folder takes no lock: write all the same
      pause(15);
    }
  }
  try { return fn(); } finally { if (held) { try { fs.unlinkSync(lock); } catch (_) {} } }
}

// changes: { key: value, key2: undefined (removed) }, or a function of the file as it is now that returns such an object (or nothing).
// -> the whole config after the write.
function patch(file, changes) {
  return locked(file, () => {
    const cfg = readNow(file);
    const ch = typeof changes === 'function' ? changes(cfg) : changes;
    if (!ch) return cfg;
    for (const [k, v] of Object.entries(ch)) { if (v === undefined) delete cfg[k]; else cfg[k] = v; }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
    // Windows refuses the move while anybody reads the file, an instant each. Refused for two seconds on end, it is written in place:
    // readNow asks a half-written file again.
    for (const until = Date.now() + 2000; ;) {
      try { fs.renameSync(tmp, file); break; }
      catch (e) {
        if (Date.now() < until) { pause(5 + Math.floor(Math.random() * 15)); continue; }
        fs.copyFileSync(tmp, file);
        try { fs.unlinkSync(tmp); } catch (_) {}
        break;
      }
    }
    return cfg;
  });
}

// What differs between the file as it was read (its text) and the object changed since: the keys to patch.
function changed(rawBefore, cfg) {
  let was = {};
  try { was = JSON.parse(rawBefore) || {}; } catch (_) {}
  const out = {};
  for (const k of new Set([...Object.keys(was), ...Object.keys(cfg)])) if (JSON.stringify(was[k]) !== JSON.stringify(cfg[k])) out[k] = cfg[k];
  return out;
}

module.exports = { patch, readNow, changed };
