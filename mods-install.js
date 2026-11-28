'use strict';
// The installer's step for Claude Code mods: puts the mod in claude-mod/ (agent-bridge-board) into the user's Claude Code, once,
// for every session of that account — through a local marketplace named "agent-bridge" that points at this folder.
//
// Nothing here is fatal: a machine without the `claude` command, or with a Claude Code too old to have mods (2.1.287), gets one
// line saying how to do it later. Running it again changes nothing when the mod is already there and read from this folder.
// A bridge moved to another folder re-points the marketplace (only the marketplace "agent-bridge", which is ours).

const path = require('path');
const { spawnSync } = require('child_process');

const MIN = [2, 1, 287];
const MARKET = 'agent-bridge';
const PLUGIN = 'agent-bridge-board';

const parseVersion = text => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const atLeast = (v, min) => {
  for (let i = 0; i < 3; i++) { if (v[i] !== min[i]) return v[i] > min[i]; }
  return true;
};
const norm = p => String(p || '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();

// What `claude plugin list` and `claude plugin marketplace list` say about us.
function stateOf(listText, marketsText, modDir) {
  const plugin = new RegExp(`${PLUGIN}@${MARKET}\\s+Version:[^\\n]*\\s+(?:Read from|Path):\\s*([^\\n]+)\\s+Scope:\\s*(\\w+)\\s+Status:[^\\n]*?(enabled|disabled)`, 'i').exec(listText || '');
  const market = new RegExp(`>\\s*${MARKET}\\s+Source:\\s*Folder \\(([^)]+)\\)`, 'i').exec(marketsText || '');
  return {
    pluginPath: plugin ? plugin[1].trim() : '', pluginEnabled: plugin ? /enabled/i.test(plugin[3]) : false,
    marketPath: market ? market[1].trim() : '', here: norm(modDir)
  };
}

// exec(args) → { code, out }: the real one runs `claude`; a test hands its own.
const realExec = args => {
  const r = spawnSync('claude', args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  return { code: r.error ? -1 : r.status, out: String(r.stdout || '') + String(r.stderr || '') };
};

function install(home, opts) {
  const o = opts || {};
  const exec = o.exec || realExec;
  const log = o.log || console.log;
  const modDir = path.join(home, 'claude-mod');
  const how = `claude plugin marketplace add "${modDir}"  then  claude plugin install ${PLUGIN}@${MARKET} --scope user`;

  const ver = exec(['--version']);
  const v = ver.code === 0 ? parseVersion(ver.out) : null;
  if (!v) { log('  - Claude Code (the `claude` command) was not found: the mod is not installed. Later: ' + how); return { state: 'no-claude' }; }
  if (!atLeast(v, MIN)) { log(`  - Claude Code ${v.join('.')} has no mods yet (needs ${MIN.join('.')}): update it (claude update), then: ` + how); return { state: 'old-claude' }; }

  const st = stateOf(exec(['plugin', 'list']).out, exec(['plugin', 'marketplace', 'list']).out, modDir);
  const pointsHere = st.marketPath && norm(st.marketPath) === st.here;
  if (pointsHere && st.pluginEnabled && norm(st.pluginPath) === st.here) {
    log(`  ✅ The Claude mod ${PLUGIN} is installed and read from this folder.`);
    return { state: 'present' };
  }
  if (st.marketPath && !pointsHere) {                                          // the bridge moved: re-point our own marketplace only
    exec(['plugin', 'marketplace', 'remove', MARKET]);
  }
  if (!pointsHere) {
    const add = exec(['plugin', 'marketplace', 'add', modDir]);
    if (add.code !== 0) { log('  ⚠️ The mod marketplace could not be added (' + add.out.trim().slice(0, 100) + '). Later: ' + how); return { state: 'failed' }; }
  }
  const inst = exec(['plugin', 'install', `${PLUGIN}@${MARKET}`, '--scope', 'user']);
  if (inst.code !== 0) { log('  ⚠️ The mod could not be installed (' + inst.out.trim().slice(0, 100) + '). Later: ' + how); return { state: 'failed' }; }
  log(`  ✅ Claude mod ${PLUGIN} installed for every session of this Claude account. In an open session: /reload-plugins; /plugin shows it.`);
  return { state: 'installed' };
}

module.exports = { install, parseVersion, atLeast, stateOf, MIN };
