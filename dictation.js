'use strict';
// Local dictation: the board's side of dictation/whisper_server.py.
//
// The page records the owner's voice and posts the sound to /api/dictate; this module hands it to the local
// service and returns the text. The service is a Python process with faster-whisper; it is started here the
// first time somebody dictates and unloads its model by itself when nobody does. Nothing is sent off the
// machine and no agent quota is spent.
//
// It is one of two engines (setting dictationEngine): "browser" is the browser's own recogniser, which needs
// nothing installed and works on any machine with Chrome or Edge; "whisper" is this one, for a machine with a
// suitable card (or patience: it also runs on the processor), any browser, Firefox included. Both stay
// available (owner, 06.12.2026: "leave all the options possible").
//
// The service lives in its own Python environment, dictation/.venv, so the machine's Python is not touched:
//   python -m venv dictation/.venv
//   dictation/.venv/Scripts/python -m pip install faster-whisper nvidia-cublas-cu12 "nvidia-cudnn-cu12>=9,<10"
// (the two nvidia packages only for an NVIDIA card). The model, about 1.6 GB, is downloaded at the first use.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.BRIDGE_DICTATION_PORT) || 8788;
const DIR = path.join(__dirname, 'dictation');
const START_WAIT_MS = 30000;
const FIRST_TEXT_MS = 20 * 60000;      // the first request downloads and loads the model

// The Python of the dictation environment, or '' when it has not been installed.
function python() {
  for (const p of [path.join(DIR, '.venv', 'Scripts', 'python.exe'), path.join(DIR, '.venv', 'bin', 'python')]) {
    try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
  }
  return '';
}

// The same interpreter without a console window, where there is one (Windows: pythonw.exe beside python.exe).
function windowless(py) {
  const w = path.join(path.dirname(py), 'pythonw.exe');
  try { if (/python\.exe$/i.test(py) && fs.statSync(w).isFile()) return w; } catch (_) {}
  return py;
}

function call(method, pathname, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: headers || {}, timeout: timeoutMs || 5000 }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { let json = {}; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) {} resolve({ status: res.statusCode, json }); });
    });
    req.on('timeout', () => req.destroy(new Error('the dictation service did not answer in time')));
    req.on('error', reject);
    if (body) req.end(body); else req.end();
  });
}

const health = () => call('GET', '/health', null, null, 2000).then(r => (r.status === 200 ? r.json : null), () => null);

let starting = null;
// The service, running: started if it is not. Resolves to its health, rejects with what is missing.
function ensure() {
  if (starting) return starting;
  starting = (async () => {
    let h = await health();
    if (h) return h;
    const py = python();
    if (!py) throw new Error('local dictation is not installed on this machine (no dictation/.venv): choose the browser engine on the Settings tab, or install it as dictation.js says');
    // Without a window: python.exe is a console program, and started from the board (which has no console of its own)
    // Windows opened a terminal window for it on the owner's screen at every start (06.12.2026). pythonw.exe is the same
    // interpreter with no console at all.
    const child = spawn(windowless(py), [path.join(DIR, 'whisper_server.py')], { cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true,
      env: Object.assign({}, process.env, { BRIDGE_DICTATION_PORT: String(PORT) }) });
    child.on('error', () => {});
    child.unref();
    const until = Date.now() + START_WAIT_MS;
    while (Date.now() < until) {
      await new Promise(r => setTimeout(r, 500));
      h = await health();
      if (h) return h;
    }
    throw new Error('the dictation service did not start');
  })();
  const done = () => { starting = null; };
  starting.then(done, done);
  return starting;
}

// 'uk-ua' (the setting) -> 'uk' (Whisper's code); 'auto' -> '' (the model decides).
const whisperLang = v => { const s = String(v || '').toLowerCase(); return s === 'auto' ? '' : s.slice(0, 2); };

// audio: a Buffer with the recording as the browser made it. -> { text, language, seconds, took, device }.
async function transcribe(audio, { language, glossary } = {}) {
  if (!audio || !audio.length) throw new Error('nothing was recorded');
  await ensure();
  const r = await call('POST', '/transcribe?lang=' + encodeURIComponent(whisperLang(language)),
    { 'Content-Type': 'application/octet-stream', 'Content-Length': String(audio.length),
      'X-Prompt': encodeURIComponent(String(glossary || '').replace(/\s+/g, ' ').trim().slice(0, 600)) }, audio, FIRST_TEXT_MS);
  if (r.status !== 200) throw new Error(r.json.error || 'the dictation service answered ' + r.status);
  return r.json;
}

// The owner's choice "keep the model loaded" (setting dictationKeepLoaded), applied: with it on, and the local engine
// chosen and installed, the service is started now and loads the model at once, so the first phrase does not wait;
// with it off, a running service goes back to unloading after ten idle minutes. Never throws.
async function keepLoaded(on) {
  try {
    if (on) { if (!python()) return false; await ensure(); }
    else if (!(await health())) return false;
    const r = await call('GET', '/keep?on=' + (on ? '1' : '0'), null, null, 5000);
    return r.status === 200;
  } catch (_) { return false; }
}

// The NVIDIA card of this machine, or null: { name, memoryMB }. Asked of nvidia-smi, which comes with the driver.
function card() {
  return new Promise(resolve => {
    try {
      require('child_process').execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 4000, windowsHide: true }, (err, out) => {
          const m = !err && /^\s*(.+?),\s*(\d+)\s*$/m.exec(String(out || ''));
          resolve(m ? { name: m[1].trim(), memoryMB: Number(m[2]) } : null);
        });
    } catch (_) { resolve(null); }
  });
}

const NEEDS_MB = 3000;      // the model takes about 1.2 GB; under 3 GB in all there is too little left beside the desktop

// What choosing the local engine means on THIS machine, in words for the owner: said when he switches it on, so that
// nobody turns it on and wonders why it does not work (owner, 06.12.2026). verdict: ok | slow | missing.
function advise(installed, gpu) {
  if (!installed) {
    return { verdict: 'missing', text: 'Local dictation is NOT installed on this machine, so the microphone will not work with this engine. ' +
      'Choosing "whisper" on the Settings tab installs it (about 4 GB with the model), or choose the browser engine.' };
  }
  if (!gpu) {
    return { verdict: 'slow', text: 'No NVIDIA card was found on this machine: the model will run on the processor. It works, but expect several ' +
      'seconds for every phrase, and the text will lag behind your speech. The browser engine may suit this machine better.' };
  }
  const gb = (gpu.memoryMB / 1024).toFixed(0);
  if (gpu.memoryMB < NEEDS_MB) {
    return { verdict: 'slow', text: `${gpu.name} has ${gb} GB of video memory: the model may not fit beside what the screen uses, and then it runs on ` +
      'the processor, several seconds for every phrase. Try it; if it is slow, choose the browser engine.' };
  }
  return { verdict: 'ok', text: `Local dictation will run on ${gpu.name} (${gb} GB): about 1.2 GB of video memory while you dictate, freed ten minutes ` +
    'after the last phrase. It starts with your first phrase, not with the board: that first phrase takes a few seconds while the model loads. ' +
    'To have it always ready, tick "Keep the dictation model loaded".' };
}

// For the page: is the local engine there, is it running now, and what to expect of it on this machine. While the board
// installs it (dictation-install.js startBackground) it says so, with the last line of the install.
async function state() {
  const [h, gpu] = await Promise.all([health(), card()]);
  let install = {};
  try { install = require('./dictation-install').status(); } catch (_) {}
  const installing = install.state === 'installing';
  const installed = !!python() && !installing;
  let said = advise(installed, gpu);
  if (installing) {
    said = { verdict: 'installing', text: `Local dictation is being installed on this machine (about ${gpu ? '2.5' : '0.5'} GB, a few minutes; ` +
      'the 1.6 GB model follows at the first phrase). Until it is done the microphone uses the browser engine. Now: ' + (install.last || 'starting') };
  } else if (!installed && install.state === 'failed') {
    said = { verdict: 'missing', text: 'Installing local dictation failed: ' + (install.message || install.last || 'no reason given') +
      '. Switch the engine to "whisper" again to retry, or choose the browser engine.' };
  }
  return Object.assign({ installed, installing, install, running: !!h, loaded: !!(h && h.loaded), device: (h && h.device) || '', model: (h && h.model) || '', gpu }, said);
}

module.exports = { transcribe, state, ensure, keepLoaded, python, whisperLang, advise, card, PORT };
