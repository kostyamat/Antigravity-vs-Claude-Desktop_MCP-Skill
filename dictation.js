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
    const child = spawn(py, [path.join(DIR, 'whisper_server.py')], { cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true,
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

// For the page: is the local engine there, and is it running now.
async function state() {
  const h = await health();
  return { installed: !!python(), running: !!h, loaded: !!(h && h.loaded), device: (h && h.device) || '', model: (h && h.model) || '' };
}

module.exports = { transcribe, state, ensure, python, whisperLang, PORT };
