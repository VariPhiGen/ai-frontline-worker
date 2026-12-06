"""AI Frontline Worker – code sandbox.

Runs Python for workflow code steps, custom steps and the workers' own analysis, and builds report
files (Excel, Word, PDF, PowerPoint). It runs on the platform, on-premise, with no internet: the
container has no outside network, runs as a non-root user, and every run is a separate process with
CPU-time, memory, file-size and wall-clock limits, in a workspace folder per conversation.

Only the worker engine talks to it (Bearer SANDBOX_TOKEN).
"""
import json, os, re, resource, shutil, subprocess, sys, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

PORT = int(os.environ.get("PORT", "8100"))
TOKEN = os.environ.get("SANDBOX_TOKEN", "")
WORK = os.environ.get("SANDBOX_DIR", "/work")
HERE = os.path.dirname(os.path.abspath(__file__))
MAX_SECONDS = int(os.environ.get("SANDBOX_MAX_SECONDS", "60"))
MEMORY_MB = int(os.environ.get("SANDBOX_MEMORY_MB", "1536"))
FILE_MB = int(os.environ.get("SANDBOX_FILE_MB", "50"))
KEEP_DAYS = float(os.environ.get("SANDBOX_KEEP_DAYS", "7"))
SAFE = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")
RUN_AS = int(os.environ.get("SANDBOX_RUN_UID", "65534"))  # code runs as "nobody", not as this server
DROP = os.getuid() == 0
os.makedirs(WORK, exist_ok=True)
if DROP: os.chmod(WORK, 0o711)

PRELUDE = r'''
import json as _json, math, statistics, datetime, re, os
_d = _json.load(open("{infile}", encoding="utf-8"))
steps, trigger, vars, input = _d.get("steps", {{}}), _d.get("trigger", {{}}), _d.get("vars", {{}}), _d.get("input")
OUTPUT_DIR = os.getcwd()
def _flat(a):
    return a[0] if len(a) == 1 and isinstance(a[0], (list, tuple)) else a
def value(step_id, default=None):
    v = (steps.get(step_id) or {{}}).get("value", default)
    try: return float(v)
    except (TypeError, ValueError): return v
def total(*a): return sum(float(x or 0) for x in _flat(a))
def avg(*a):
    f = [float(x) for x in _flat(a) if x is not None]
    return sum(f) / len(f) if f else 0
def _conv(o):
    if hasattr(o, "item") and callable(o.item):
        try: return o.item()
        except Exception: pass
    if hasattr(o, "to_dict"):
        try: return o.to_dict(orient="records") if hasattr(o, "columns") else o.to_dict()
        except Exception: pass
    if hasattr(o, "tolist"): return o.tolist()
    if isinstance(o, (set, tuple)): return list(o)
    return str(o)
result = None
'''


def session_dir(session):
    if not SAFE.match(session or ""):
        raise ValueError("bad session id")
    d = os.path.join(WORK, session)
    if not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
        if DROP: os.chmod(d, 0o700); os.chown(d, RUN_AS, RUN_AS)
    return d


def snapshot(d):
    out = {}
    for n in os.listdir(d):
        p = os.path.join(d, n)
        if os.path.isfile(p) and not n.startswith("_"):
            st = os.stat(p)
            out[n] = (st.st_mtime_ns, st.st_size)
    return out


def limits(seconds):
    def apply():
        os.setsid()
        resource.setrlimit(resource.RLIMIT_CPU, (seconds + 1, seconds + 2))
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY_MB * 1024 * 1024, MEMORY_MB * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_MB * 1024 * 1024, FILE_MB * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if DROP:  # the code cannot read this server's settings or stop it
            os.setgroups([]); os.setgid(RUN_AS); os.setuid(RUN_AS)
    return apply


def run_python(session, argv_script, seconds):
    """Runs a script file in the session folder. Returns stdout, stderr, exit code and changed files."""
    d = session_dir(session)
    before = snapshot(d)
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": d, "MPLBACKEND": "Agg", "PYTHONDONTWRITEBYTECODE": "1",
           "OUTPUT_DIR": d, "MPLCONFIGDIR": os.path.join(d, ".mpl"), "XDG_CACHE_HOME": os.path.join(d, ".cache"), "LANG": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}
    t0 = time.time()
    try:
        p = subprocess.run([sys.executable, "-I", "-X", "utf8", *argv_script], cwd=d, env={**env}, capture_output=True,
                           timeout=seconds + 2, preexec_fn=limits(seconds), stdin=subprocess.DEVNULL)
        out, err, code = p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace"), p.returncode
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace"); err = f"took longer than {seconds} s"; code = -9
    after = snapshot(d)
    files = [{"name": n, "size": after[n][1]} for n in sorted(after) if before.get(n) != after[n]]
    if code in (-24, -9) and "longer than" not in err:
        err = (err + f"\ntook longer than {seconds} s").strip()
    elif code < 0 and "longer than" not in err:
        err = (err + f"\nstopped (signal {-code}: memory limit)").strip()
    return {"stdout": out[-20000:], "stderr": err[-8000:], "exit_code": code, "files": files, "ms": int((time.time() - t0) * 1000)}


def do_run(body):
    session = body.get("session") or "scratch"
    seconds = max(1, min(int(body.get("timeout_s") or 20), MAX_SECONDS))
    code = str(body.get("code") or "")
    if not code.strip():
        return {"ok": False, "error": "no code"}
    d = session_dir(session)
    rid = uuid.uuid4().hex[:10]
    marker = f"__AFW_{rid}__"
    infile = f"_in_{rid}.json"
    with open(os.path.join(d, infile), "w", encoding="utf-8") as f:
        json.dump({k: body.get(k) for k in ("steps", "trigger", "vars", "input")}, f, default=str)
    os.chmod(os.path.join(d, infile), 0o644)
    src = code.replace("\r", "")
    single = "\n" not in src.strip() and not re.search(r"\bresult\s*=", src) and not re.match(r"\s*(import|from|print|for|while|if|def|class|with|try)\b", src)
    if single:
        # One line can be just the answer: try it as an expression first.
        try:
            compile(src.strip(), "<code>", "eval")
            src = f"result = ({src.strip()})"
        except SyntaxError:
            pass
    script = PRELUDE.format(infile=infile) + "\ntry:\n" + "\n".join("    " + l for l in src.split("\n")) + \
        f"\n    print({marker!r} + _json.dumps({{'ok': True, 'value': result}}, default=_conv))\n" + \
        "except Exception as _e:\n" + \
        f"    print({marker!r} + _json.dumps({{'ok': False, 'error': type(_e).__name__ + ': ' + str(_e)}}))\n"
    sfile = f"_run_{rid}.py"
    with open(os.path.join(d, sfile), "w", encoding="utf-8") as f:
        f.write(script)
    os.chmod(os.path.join(d, sfile), 0o644)
    try:
        r = run_python(session, [sfile], seconds)
    finally:
        for n in (infile, sfile):
            try: os.remove(os.path.join(d, n))
            except OSError: pass
    res = {"ok": False, "error": (r["stderr"].strip().splitlines() or ["the code did not finish"])[-1][:300]}
    lines = r["stdout"].split("\n")
    for line in reversed(lines):
        if marker in line:
            try: res = json.loads(line[line.index(marker) + len(marker):])
            except ValueError: pass
            break
    shown = "\n".join(l for l in lines if marker not in l).strip()
    return {**res, "stdout": shown[-8000:], "stderr": r["stderr"][-4000:] if not res.get("ok") else "", "files": r["files"], "ms": r["ms"]}


def do_report(body):
    session = body.get("session") or "scratch"
    spec = body.get("spec") or {}
    d = session_dir(session)
    rid = uuid.uuid4().hex[:10]
    sfile = f"_spec_{rid}.json"
    with open(os.path.join(d, sfile), "w", encoding="utf-8") as f:
        json.dump(spec, f, default=str)
    os.chmod(os.path.join(d, sfile), 0o644)
    try:
        r = run_python(session, [os.path.join(HERE, "reports.py"), sfile], 60)
    finally:
        try: os.remove(os.path.join(d, sfile))
        except OSError: pass
    if r["exit_code"] != 0:
        return {"ok": False, "error": (r["stderr"].strip().splitlines() or ["report failed"])[-1][:300], "files": r["files"]}
    try: info = json.loads(r["stdout"].strip().splitlines()[-1])
    except (ValueError, IndexError): info = {}
    return {"ok": True, **info, "files": r["files"]}


def cleanup_loop():
    while True:
        cut = time.time() - KEEP_DAYS * 86400
        for n in os.listdir(WORK):
            p = os.path.join(WORK, n)
            try:
                if os.path.isdir(p) and os.path.getmtime(p) < cut: shutil.rmtree(p, ignore_errors=True)
            except OSError: pass
        time.sleep(3600)


class H(BaseHTTPRequestHandler):
    server_version = "afw-sandbox"
    def log_message(self, *a): pass

    def send(self, code, obj=None, raw=None, ctype="application/json", name=None):
        data = raw if raw is not None else json.dumps(obj, default=str).encode()
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(data)))
        if name: self.send_header("content-disposition", f'attachment; filename="{name}"')
        self.end_headers()
        self.wfile.write(data)

    def authed(self):
        if not TOKEN: return True
        return self.headers.get("authorization", "") == f"Bearer {TOKEN}"

    def body(self):
        n = int(self.headers.get("content-length") or 0)
        if n > 60 * 1024 * 1024: raise ValueError("too large")
        return self.rfile.read(n) if n else b""

    def route(self, method):
        path = urlparse(self.path).path
        if path == "/healthz": return self.send(200, {"ok": True, "python": sys.version.split()[0]})
        if not self.authed(): return self.send(401, {"error": "unauthorized"})
        parts = [unquote(p) for p in path.strip("/").split("/")]
        try:
            if method == "POST" and path == "/run": return self.send(200, do_run(json.loads(self.body() or b"{}")))
            if method == "POST" and path == "/report": return self.send(200, do_report(json.loads(self.body() or b"{}")))
            if parts[0] == "files" and len(parts) == 2 and method == "GET":
                d = session_dir(parts[1]); s = snapshot(d)
                return self.send(200, [{"name": n, "size": s[n][1], "modified": int(s[n][0] / 1e9)} for n in sorted(s)])
            if parts[0] == "files" and len(parts) == 3:
                d = session_dir(parts[1])
                if not SAFE.match(parts[2]) or parts[2].startswith("_"): return self.send(400, {"error": "bad file name"})
                p = os.path.join(d, parts[2])
                if method == "GET":
                    if not os.path.isfile(p): return self.send(404, {"error": "no such file"})
                    with open(p, "rb") as f: data = f.read()
                    return self.send(200, raw=data, ctype=guess(parts[2]), name=parts[2])
                if method == "PUT":
                    data = self.body()
                    with open(p, "wb") as f: f.write(data)
                    if DROP: os.chown(p, RUN_AS, RUN_AS)
                    return self.send(200, {"name": parts[2], "size": len(data)})
                if method == "DELETE":
                    if os.path.isfile(p): os.remove(p)
                    return self.send(200, {"deleted": parts[2]})
            return self.send(404, {"error": "not found"})
        except ValueError as e:
            return self.send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return self.send(500, {"error": f"{type(e).__name__}: {e}"})

    def do_GET(self): self.route("GET")
    def do_POST(self): self.route("POST")
    def do_PUT(self): self.route("PUT")
    def do_DELETE(self): self.route("DELETE")


TYPES = {"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
         "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg",
         "jpeg": "image/jpeg", "svg": "image/svg+xml", "csv": "text/csv", "json": "application/json", "txt": "text/plain", "md": "text/markdown", "html": "text/html"}


def guess(name):
    return TYPES.get(name.rsplit(".", 1)[-1].lower(), "application/octet-stream")


if __name__ == "__main__":
    threading.Thread(target=cleanup_loop, daemon=True).start()
    print(f"sandbox listening on {PORT}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
