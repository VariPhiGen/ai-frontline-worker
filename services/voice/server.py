"""AI Frontline Worker – voice service.

Speech to text and text to speech on the platform's own server, free and offline once the models
are downloaded:

  POST /stt   body = audio (any format ffmpeg reads: webm, ogg/opus, mp3, wav, m4a)
              query: engine=whisper|indic, language=auto|hi|en|ta|…, model=<whisper size>
              → {"text", "language", "seconds", "engine"}
  POST /tts   JSON {"text", "language": "hi"|"en"|…, "voice": optional piper voice, "format": "wav"|"ogg"}
              → audio bytes
  GET  /healthz, GET /info

Engines
  whisper  faster-whisper (default model large-v3-turbo, int8 on CPU, float16 on GPU)
  indic    AI4Bharat IndicConformer 600M (22 Indian languages). Needs the image built with
           WITH_INDIC=1 and HF_TOKEN for the gated model; otherwise /stt answers 501 and the
           platform falls back to Whisper.
  piper    local text to speech, one voice per language (downloaded on first use).

Only the worker engine talks to it (Bearer VOICE_TOKEN when set).
"""
import io, json, os, subprocess, tempfile, threading, time, urllib.request, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np

PORT = int(os.environ.get("PORT", "8110"))
TOKEN = os.environ.get("VOICE_TOKEN", "")
MODELS = os.environ.get("VOICE_MODELS", "/models")
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("VOICE_DEVICE", "auto")  # auto | cpu | cuda
MAX_SECONDS = int(os.environ.get("VOICE_MAX_SECONDS", "120"))
PIPER_BASE = os.environ.get("PIPER_VOICES_URL", "https://huggingface.co/rhasspy/piper-voices/resolve/main")
# One default local voice per language (Piper voice ids). Override with PIPER_VOICES='{"hi":"hi_IN-pratham-medium"}'.
PIPER_VOICES = {"en": "en_US-lessac-medium", "hi": "hi_IN-rohan-medium", **json.loads(os.environ.get("PIPER_VOICES", "{}") or "{}")}
os.makedirs(MODELS, exist_ok=True)
TMP = os.environ.get("VOICE_TMP", "/tmp")
WHISPER_SIZES = {"tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "turbo", "distil-large-v3"}
# What the platform shows in Settings → Voice while the models are prepared.
STATE = {"whisper": "starting", "piper": "starting"}

_lock = threading.Lock()
_whisper, _indic, _piper = {}, None, {}


def cuda():
    if DEVICE != "auto": return DEVICE == "cuda"
    try:
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0
    except Exception:
        return False


def pcm16k(data: bytes) -> np.ndarray:
    """Any audio → mono 16 kHz float32, through ffmpeg (WhatsApp/Telegram opus, browser webm, Safari mp4, wav).
    Read from a temporary file, not a pipe: MP4 from Safari keeps its index at the end and can't be read from a pipe."""
    if not data or len(data) < 100:
        raise ValueError("the recording is empty")
    with tempfile.NamedTemporaryFile(suffix=".audio", dir=TMP) as f:
        f.write(data); f.flush()
        p = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", f.name, "-t", str(MAX_SECONDS),
                            "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"], capture_output=True, timeout=60)
    if p.returncode != 0 or not p.stdout:
        raise ValueError("could not read the audio: " + p.stderr.decode(errors="ignore")[-200:])
    return np.frombuffer(p.stdout, np.int16).astype(np.float32) / 32768.0


def whisper(name):
    if name not in WHISPER_SIZES: name = WHISPER_MODEL
    with _lock:
        if name not in _whisper:
            from faster_whisper import WhisperModel
            gpu = cuda()
            STATE["whisper"] = f"downloading or loading {name} (first time only)"
            try:
                _whisper[name] = WhisperModel(name, device="cuda" if gpu else "cpu", compute_type="float16" if gpu else "int8",
                                              download_root=os.path.join(MODELS, "whisper"))
            except Exception as e:
                STATE["whisper"] = f"error: {type(e).__name__}: {e}"[:300]
                raise
            STATE["whisper"] = "ready"
        return _whisper[name]


def stt_whisper(audio, language, model):
    m = whisper(model or WHISPER_MODEL)
    lang = None if language in (None, "", "auto", "unknown") else language.split("-")[0]
    segs, info = m.transcribe(audio, language=lang, vad_filter=True, beam_size=5,
                              # Plant words people say often; helps short commands.
                              initial_prompt="Conveyor, crane, alert, acknowledge, shift, status, EV-0012.")
    return " ".join(s.text.strip() for s in segs).strip(), info.language


def stt_indic(audio, language):
    global _indic
    try:
        import torch
        from transformers import AutoModel
    except ImportError:
        raise NotImplementedError("IndicConformer is not installed in this voice image (build with WITH_INDIC=1)")
    with _lock:
        if _indic is None:
            _indic = AutoModel.from_pretrained("ai4bharat/indic-conformer-600m-multilingual", trust_remote_code=True,
                                               cache_dir=os.path.join(MODELS, "indic"), token=os.environ.get("HF_TOKEN") or None)
    lang = (language or "hi").split("-")[0]
    if lang in ("auto", "unknown", ""): lang = "hi"
    wav = torch.from_numpy(audio).unsqueeze(0)
    return str(_indic(wav, lang, "ctc")).strip(), lang


def piper_voice(language, voice):
    vid = voice or PIPER_VOICES.get((language or "en").split("-")[0]) or PIPER_VOICES["en"]
    with _lock:
        if vid not in _piper:
            from piper_tts import PiperVoice
            folder = os.path.join(MODELS, "piper"); os.makedirs(folder, exist_ok=True)
            path = os.path.join(folder, vid + ".onnx")
            if not os.path.exists(path):
                loc, region = vid.split("-")[0], vid.split("-")
                lang = loc.split("_")[0]
                url = f"{PIPER_BASE}/{lang}/{loc}/{region[1]}/{region[2]}/{vid}"
                for ext in (".onnx", ".onnx.json"):
                    urllib.request.urlretrieve(url + ext, path.replace(".onnx", ext) if ext != ".onnx" else path)
            _piper[vid] = PiperVoice.load(path)
        return _piper[vid], vid


def tts(text, language, voice, fmt):
    v, vid = piper_voice(language, voice)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        v.synthesize_wav(text, w)
    data = buf.getvalue()
    if fmt == "ogg":  # WhatsApp and Telegram voice notes are Ogg/Opus
        p = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg", "pipe:1"],
                           input=data, capture_output=True, timeout=60)
        if p.returncode != 0: raise ValueError("could not encode audio")
        return p.stdout, "audio/ogg", vid
    return data, "audio/wav", vid


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, (dict, list)): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("content-type", ctype); self.send_header("content-length", str(len(body)))
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)

    def authed(self):
        if TOKEN and self.headers.get("authorization") != f"Bearer {TOKEN}":
            self.send(401, {"error": "unauthorized"}); return False
        return True

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/healthz": return self.send(200, {"ok": True})
        if u.path == "/info":
            try: import transformers  # noqa
            except ImportError: indic = False
            else: indic = True
            return self.send(200, {"whisper_model": WHISPER_MODEL, "gpu": cuda(), "indic": indic, "voices": PIPER_VOICES, "state": STATE,
                                   "ready": STATE["whisper"] == "ready",
                                   "loaded": {"whisper": list(_whisper), "indic": _indic is not None, "piper": list(_piper)}})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if not self.authed(): return
        u = urlparse(self.path); q = {k: v[0] for k, v in parse_qs(u.query).items()}
        n = int(self.headers.get("content-length") or 0)
        if n > 25 * 1024 * 1024: return self.send(413, {"error": "audio too large (25 MB max)"})
        body = self.rfile.read(n)
        t0 = time.time()
        try:
            if u.path == "/stt":
                audio = pcm16k(body)
                engine = q.get("engine", "whisper")
                if engine == "indic": text, lang = stt_indic(audio, q.get("language"))
                else: text, lang = stt_whisper(audio, q.get("language"), q.get("model")); engine = "whisper"
                return self.send(200, {"text": text, "language": lang, "seconds": round(len(audio) / 16000, 2), "engine": engine, "took_s": round(time.time() - t0, 2)})
            if u.path == "/convert":  # e.g. Sarvam WAV → Ogg/Opus for a voice note
                if q.get("format") != "ogg": return self.send(422, {"error": "format must be ogg"})
                p = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg", "pipe:1"],
                                   input=body, capture_output=True, timeout=60)
                if p.returncode != 0: return self.send(422, {"error": "could not convert the audio"})
                return self.send(200, p.stdout, "audio/ogg")
            if u.path == "/tts":
                b = json.loads(body or b"{}")
                text = str(b.get("text", "")).strip()[:2000]
                if not text: return self.send(422, {"error": "text is empty"})
                data, ctype, vid = tts(text, b.get("language"), b.get("voice"), b.get("format", "wav"))
                return self.send(200, data, ctype, {"x-voice": vid})
            self.send(404, {"error": "not found"})
        except NotImplementedError as e: self.send(501, {"error": str(e)})
        except ValueError as e: self.send(422, {"error": str(e)})
        except Exception as e: self.send(500, {"error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    if os.environ.get("VOICE_PRELOAD", "1") == "1":
        # Load Whisper and the English and Hindi voices in the background so the first command is not slow.
        def preload():
            try: whisper(WHISPER_MODEL)
            except Exception as e: print("whisper preload failed:", e, flush=True)
            try:
                STATE["piper"] = "downloading voices"
                for l in ("en", "hi"): piper_voice(l, None)
                STATE["piper"] = "ready"
            except Exception as e:
                STATE["piper"] = f"error: {e}"[:300]; print("voice preload failed:", e, flush=True)
        threading.Thread(target=preload, daemon=True).start()
    print(f"voice service on {PORT}, speech model {WHISPER_MODEL}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
