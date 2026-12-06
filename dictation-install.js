'use strict';
// The installer's optional step for local dictation (dictation.js, dictation/whisper_server.py).
//
// It is installed only with the person's consent (owner, 06.12.2026): `install-bridge --dictation`, or the local
// engine already chosen on the Settings tab. It is some 2.5 GB of Python packages on a machine with an NVIDIA card
// (0.5 GB without one) and a 1.6 GB model at the first phrase, so nobody gets it by surprise. Before and after, the
// machine is looked at and the person is told plainly what to expect: a suitable card, a card with too little memory,
// or no card at all (then it runs on the processor, slowly) - so that nobody switches it on and wonders why it is slow.
//
// Nothing of the machine's own Python is touched: everything goes into dictation/.venv beside the board.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = path.join(__dirname, 'dictation');
const VENV = path.join(DIR, '.venv');
const venvPython = () => [path.join(VENV, 'Scripts', 'python.exe'), path.join(VENV, 'bin', 'python')].find(p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }) || '';

const run = (cmd, args, timeout) => spawnSync(cmd, args, { encoding: 'utf8', timeout: timeout || 60000, windowsHide: true });

// A Python 3.9 or newer on this machine: [command, ...first arguments], or null.
function systemPython() {
  for (const c of [['python'], ['py', '-3'], ['python3']]) {
    const r = run(c[0], c.slice(1).concat(['-c', 'import sys;print(sys.version_info[0]*100+sys.version_info[1])']), 15000);
    if (r.status === 0 && Number(String(r.stdout).trim()) >= 309) return c;
  }
  return null;
}

function card() {
  const r = run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], 8000);
  const m = r.status === 0 && /^\s*(.+?),\s*(\d+)\s*$/m.exec(String(r.stdout || ''));
  return m ? { name: m[1].trim(), memoryMB: Number(m[2]) } : null;
}

// Is faster-whisper importable in the dictation environment.
function installed() {
  const py = venvPython();
  return !!py && run(py, ['-c', 'import faster_whisper'], 60000).status === 0;
}

// opts: { want: the person asked for it, log(line), dry: only say what would be done }.
// -> { state: 'installed' | 'installed-now' | 'skipped' | 'failed', advice }
function step(opts) {
  const o = opts || {};
  const log = o.log || (() => {});
  const gpu = card();
  const advise = () => { try { return require('./dictation').advise(installed(), gpu).text; } catch (_) { return ''; } };
  if (installed()) {
    log('  ✅ Local dictation is installed (dictation/.venv). ' + advise());
    return { state: 'installed', advice: advise() };
  }
  if (!o.want) {
    log('  · Local dictation (speech to text on this machine, any browser) is optional and is NOT installed.');
    log('    ' + (gpu ? `This machine has ${gpu.name} (${(gpu.memoryMB / 1024).toFixed(0)} GB)${gpu.memoryMB < 3000 ? ': little video memory, it may run on the processor, slowly' : ': it can run it'}.`
                      : 'No NVIDIA card was found here: it would run on the processor, several seconds for every phrase.'));
    log(`    To install it (about ${gpu ? '2.5' : '0.5'} GB of packages, and a 1.6 GB model at the first phrase): install-bridge --dictation`);
    log('    Without it the microphone button uses the browser\'s own recogniser (Chrome or Edge).');
    return { state: 'skipped', advice: '' };
  }
  const sys = systemPython();
  if (!sys) { log('  ⚠️ Local dictation needs Python 3.9 or newer on PATH; none was found. Nothing was installed.'); return { state: 'failed', advice: '' }; }
  if (o.dry) { log('  (dry run) would create dictation/.venv and install faster-whisper' + (gpu ? ', nvidia-cublas-cu12, nvidia-cudnn-cu12' : '') + '.'); return { state: 'skipped', advice: '' }; }
  log('  … creating dictation/.venv and installing the packages; this takes a few minutes');
  fs.mkdirSync(DIR, { recursive: true });
  let r = run(sys[0], sys.slice(1).concat(['-m', 'venv', VENV]), 180000);
  const py = venvPython();
  if (r.status !== 0 || !py) { log('  ⚠️ The Python environment could not be created: ' + String(r.stderr || r.error || '').trim().slice(0, 300)); return { state: 'failed', advice: '' }; }
  const packages = ['faster-whisper'].concat(gpu ? ['nvidia-cublas-cu12', 'nvidia-cudnn-cu12>=9,<10'] : []);
  r = run(py, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q'].concat(packages), 30 * 60000);
  if (r.status !== 0 || !installed()) { log('  ⚠️ The packages could not be installed: ' + String(r.stderr || r.error || '').trim().slice(-400)); return { state: 'failed', advice: '' }; }
  log('  ✅ Local dictation installed. ' + advise());
  log('    Choose the engine "whisper" on the board\'s Settings tab. The model (1.6 GB) is downloaded at the first phrase.');
  return { state: 'installed-now', advice: advise() };
}

module.exports = { step, installed, card, systemPython, venvPython };

if (require.main === module) step({ want: process.argv.includes('--dictation'), dry: process.argv.includes('--dry'), log: console.log });
