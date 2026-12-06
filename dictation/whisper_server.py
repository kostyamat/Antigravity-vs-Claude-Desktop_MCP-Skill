#!/usr/bin/env python3
"""Local dictation for the Agent Bridge board: speech to text on this machine.

The board page records the owner's voice and posts the sound to the board; the board hands it here
(dictation.js) and puts the text into the message box. Nothing leaves the machine and no agent quota is
spent. The model is faster-whisper's `large-v3-turbo`: multilingual, puts its own full stops and commas,
and takes a short glossary of the owner's own terms as a hint (owner, 06.12.2026: the browsers' services
garble his terms, put no full stops, drop the line, and Firefox has none worth using).

It runs on an NVIDIA card when one is there (about 1.5 GB of video memory in int8_float16) and on the
processor otherwise, slower. The model is loaded at the first request and unloaded after IDLE_S seconds
without one, so the video memory is free when nobody dictates.

Listens on 127.0.0.1 only.
  GET  /health                 -> {"ok": true, "loaded": bool, "device": "cuda" | "cpu" | "", "model": "...", "keep": bool}
  GET  /keep?on=1 | 0          the model is loaded now and kept (1), or unloaded when idle as before (0)
  POST /transcribe?lang=uk     body: the recording (webm, ogg, wav ...); header X-Prompt: url-encoded glossary
                               -> {"text": "...", "language": "uk", "seconds": 7.4, "took": 0.9, "device": "cuda"}
"""
import gc
import glob
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("BRIDGE_DICTATION_PORT", "8788"))
MODEL = os.environ.get("BRIDGE_DICTATION_MODEL", "large-v3-turbo")
MODELS_DIR = os.path.join(HERE, "models")
IDLE_S = 600
MAX_BYTES = 60 * 1024 * 1024

# The CUDA libraries come as pip wheels (nvidia-cublas-cu12, nvidia-cudnn-cu12); on Windows their folders
# must be named before the first use, or the card is not found and everything falls back to the processor.
for _d in glob.glob(os.path.join(sys.prefix, "Lib", "site-packages", "nvidia", "*", "bin")):
    try:
        os.add_dll_directory(_d)
    except Exception:
        pass
    os.environ["PATH"] = _d + os.pathsep + os.environ.get("PATH", "")

_lock = threading.Lock()
_keep = False      # the owner's setting "keep the model loaded": it is never unloaded, and is loaded before he speaks
_model = None
_device = ""
_last = time.time()


def _load():
    """The model, loaded once: on the card if it can be, else on the processor."""
    global _model, _device
    if _model is not None:
        return _model
    from faster_whisper import WhisperModel
    errors = []
    for device, kind in (("cuda", "int8_float16"), ("cpu", "int8")):
        try:
            _model = WhisperModel(MODEL, device=device, compute_type=kind, download_root=MODELS_DIR)
            _device = device
            return _model
        except Exception as e:  # no card, no driver, not enough memory: try the next
            errors.append("%s: %s" % (device, e))
    raise RuntimeError("; ".join(errors))


def _unload_when_idle():
    global _model, _device
    while True:
        time.sleep(30)
        if _model is not None and not _keep and time.time() - _last > IDLE_S and _lock.acquire(blocking=False):
            try:
                _model = None
                _device = ""
                gc.collect()
            finally:
                _lock.release()


def decode(data):
    """The recording as 16 kHz mono float samples. Done here, with PyAV directly: faster-whisper's own reader calls
    av.open() with an argument newer PyAV releases no longer take."""
    import io
    import av
    import numpy as np
    chunks = []
    with av.open(io.BytesIO(data)) as box:
        stream = box.streams.audio[0]
        to16k = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in box.decode(stream):
            for out in to16k.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in to16k.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def transcribe(data, lang, prompt):
    global _last
    with _lock:
        _last = time.time()
        audio = decode(data)
        if audio.size < 1600:          # under a tenth of a second: nothing was said
            return {"text": "", "language": lang, "seconds": 0, "took": 0, "device": _device}
        model = _load()
        t0 = time.time()
        segments, info = model.transcribe(
            audio, language=lang or None, initial_prompt=prompt or None, vad_filter=True,
            beam_size=5, condition_on_previous_text=False)
        text = " ".join(s.text.strip() for s in segments).strip()
        _last = time.time()
        return {"text": text, "language": info.language, "seconds": round(audio.size / 16000.0, 2),
                "took": round(time.time() - t0, 2), "device": _device}


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # the board keeps its own log
        pass

    def do_GET(self):
        global _keep
        if urlparse(self.path).path == "/health":
            return self._send(200, {"ok": True, "loaded": _model is not None, "device": _device, "model": MODEL, "keep": _keep})
        if urlparse(self.path).path == "/keep":
            # /keep?on=1: load the model now and never unload it; /keep?on=0: unload it again after IDLE_S without a phrase.
            _keep = (parse_qs(urlparse(self.path).query).get("on") or ["0"])[0] == "1"
            if _keep and _model is None:
                def warm():
                    with _lock:
                        try:
                            _load()
                        except Exception:
                            pass
                threading.Thread(target=warm, daemon=True).start()
            return self._send(200, {"ok": True, "keep": _keep})
        self._send(404, {"error": "no such door"})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/transcribe":
            return self._send(404, {"error": "no such door"})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BYTES:
            return self._send(413, {"error": "a recording of 1 byte to %d MB" % (MAX_BYTES // 1048576)})
        data = self.rfile.read(n)
        q = parse_qs(u.query)
        lang = (q.get("lang") or [""])[0].strip().lower()[:8]
        if lang in ("auto", "any"):
            lang = ""
        prompt = unquote(self.headers.get("X-Prompt") or "")[:1000]
        try:
            self._send(200, transcribe(data, lang, prompt))
        except Exception as e:
            self._send(500, {"error": str(e)[:400]})


if __name__ == "__main__":
    threading.Thread(target=_unload_when_idle, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
