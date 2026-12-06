"""AI Frontline Worker – code sandbox.

Runs Python for workflow code steps, custom steps and the workers' own analysis, and builds report
files (Excel, Word, PDF, PowerPoint). It runs on the platform, on-premise, with no internet: the
container has no outside network, runs as a non-root user, and every run is a separate process with
CPU-time, memory, file-size and wall-clock limits, in a workspace folder per conversation.

Only the worker engine talks to it (Bearer SANDBOX_TOKEN).
"""
import json, os, re, resource, shutil, subprocess, sys, tempfile, threading, time, uuid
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
SESSION_MB = int(os.environ.get("SANDBOX_SESSION_MB", "500"))
DROP = os.getuid() == 0
os.makedirs(WORK, exist_ok=True)
if DROP: os.chmod(WORK, 0o711)
PRIVATE = os.path.join(WORK, ".server")  # this server's own temp files, out of the runs' reach
os.makedirs(PRIVATE, exist_ok=True)
if DROP: os.chmod(PRIVATE, 0o700)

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
def _clean(o):
    if isinstance(o, float) and (o != o or o in (float("inf"), float("-inf"))): return None
    if isinstance(o, dict): return {{str(k): _clean(v) for k, v in o.items()}}
    if isinstance(o, (list, tuple, set)): return [_clean(v) for v in o]
    return o
result = None
'''


# Each run gets its own throwaway user id (when this server runs as root, as in the container), so a
# run cannot touch another run, its leftover processes can all be found and killed, and a fork bomb
# hits its own process limit. Runs in the same conversation take turns; at most MAX_PARALLEL at once.
UID_BASE = int(os.environ.get("SANDBOX_UID_BASE", "61000"))
MAX_PARALLEL = int(os.environ.get("SANDBOX_MAX_PARALLEL", "4"))
MAX_PROCS = int(os.environ.get("SANDBOX_MAX_PROCS", "64"))
_slots = threading.BoundedSemaphore(MAX_PARALLEL)
_free_uids = list(range(UID_BASE, UID_BASE + MAX_PARALLEL))
_uid_lock = threading.Lock()
_session_locks = {}


def session_lock(session):
    with _uid_lock:
        return _session_locks.setdefault(session, threading.Lock())


def session_dir(session):
    if not SAFE.match(session or "") or session in (".", ".."):
        raise ValueError("bad session id")
    d = os.path.join(WORK, session)
    if not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
        if DROP: os.chmod(d, 0o700)
    return d


def snapshot(d):
    out = {}
    try:
        with os.scandir(d) as it:
            for e in it:
                if len(out) >= 2000: break
                if e.is_file(follow_symlinks=False) and not e.name.startswith("_"):
                    st = e.stat(follow_symlinks=False)
                    out[e.name] = (st.st_mtime_ns, st.st_size)
    except OSError:
        pass
    return out


def give(d, uid):
    """Hands the session folder (and its files) to this run's user id."""
    for root, dirs, files in os.walk(d):
        for n in [root] + [os.path.join(root, x) for x in dirs + files]:
            try: os.lchown(n, uid, uid)
            except OSError: pass


def clean_tmp(uid):
    """Removes what a run left in /tmp."""
    for root in ("/tmp", "/var/tmp", "/dev/shm"):
        try:
            for e in os.scandir(root):
                try:
                    if e.stat(follow_symlinks=False).st_uid == uid:
                        shutil.rmtree(e.path, ignore_errors=True) if e.is_dir(follow_symlinks=False) else os.unlink(e.path)
                except OSError: pass
        except OSError: pass


def du(d):
    total = 0
    for root, _, files in os.walk(d):
        for f in files:
            try: total += os.lstat(os.path.join(root, f)).st_size
            except OSError: pass
    return total


def kill_uid(uid):
    """Kills every process of a run's user id, including ones that left its process group."""
    for _ in range(20):
        found = False
        for pid in os.listdir("/proc"):
            if not pid.isdigit(): continue
            try:
                with open(f"/proc/{pid}/status") as f:
                    if any(l.startswith("Uid:") and l.split()[1] == str(uid) for l in f):
                        os.kill(int(pid), 9); found = True
            except (OSError, ValueError):
                pass
        if not found: return
        time.sleep(0.05)


def limits(seconds, uid):
    def apply():
        os.setsid()
        resource.setrlimit(resource.RLIMIT_CPU, (seconds + 1, seconds + 2))
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY_MB * 1024 * 1024, MEMORY_MB * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_MB * 1024 * 1024, FILE_MB * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if DROP:  # the code cannot read this server's settings, stop it, or reach other runs
            resource.setrlimit(resource.RLIMIT_NPROC, (MAX_PROCS, MAX_PROCS))
            os.setgroups([]); os.setgid(uid); os.setuid(uid)
    return apply


def tail(f, n):
    f.flush(); f.seek(0, 2); size = f.tell(); f.seek(max(0, size - n))
    return f.read().decode("utf-8", "replace"), size


def run_python(session, argv_script, seconds):
    """Runs a script file in the session folder. Returns stdout, stderr, exit code and changed files."""
    d = session_dir(session)
    with session_lock(session), _slots:
        with _uid_lock:
            uid = _free_uids.pop()
        try:
            return _run(d, argv_script, seconds, uid)
        finally:
            if DROP:
                kill_uid(uid)
                give(d, 0)          # back to this server: the next run (another user id) cannot read it
                clean_tmp(uid)
            with _uid_lock:
                _free_uids.append(uid)


def _run(d, argv_script, seconds, uid):
    used = du(d)
    if used > SESSION_MB * 1024 * 1024:
        return {"stdout": "", "stderr": f"this conversation's workspace is full ({used // 1048576} MB of {SESSION_MB} MB); delete files first",
                "exit_code": 1, "files": [], "ms": 0, "full": True}
    if DROP: give(d, uid)
    before = snapshot(d)
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": d, "MPLBACKEND": "Agg", "PYTHONDONTWRITEBYTECODE": "1",
           "OUTPUT_DIR": d, "MPLCONFIGDIR": os.path.join(d, ".mpl"), "XDG_CACHE_HOME": os.path.join(d, ".cache"), "LANG": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1",
           "TZ": os.environ.get("TZ", "Asia/Kolkata")}
    t0 = time.time()
    # Output goes to files, not pipes: a process the code leaves behind cannot keep this server waiting.
    with tempfile.TemporaryFile(dir=PRIVATE) as fo, tempfile.TemporaryFile(dir=PRIVATE) as fe:
        p = subprocess.Popen([sys.executable, "-I", "-X", "utf8", *argv_script], cwd=d, env=env, stdout=fo, stderr=fe,
                             stdin=subprocess.DEVNULL, preexec_fn=limits(seconds, uid), close_fds=True)
        timed_out = False
        try:
            code = p.wait(timeout=seconds + 2)
        except subprocess.TimeoutExpired:
            timed_out = True
        try: os.killpg(p.pid, 9)  # everything the run started in its group
        except OSError: pass
        if timed_out: code = p.wait()
        if DROP: kill_uid(uid)
        out, osize = tail(fo, 20000)
        err, _ = tail(fe, 8000)
    if osize > 20000: out = f"[first {osize - 20000} bytes of output cut]\n" + out
    after = snapshot(d)
    files = [{"name": n, "size": after[n][1]} for n in sorted(after) if before.get(n) != after[n]][:50]
    if timed_out or code == -24:
        err = (err + f"\ntook longer than {seconds} s").strip()
    elif code == -25:
        err = (err + f"\na file grew past {FILE_MB} MB").strip()
    elif code < 0:
        err = (err + f"\nstopped (signal {-code}: memory or process limit, or the code ended itself)").strip()
    elif code != 0 and not err.strip():
        err = f"the code ended with exit code {code}"
    return {"stdout": out, "stderr": err, "exit_code": code, "files": files, "ms": int((time.time() - t0) * 1000)}


def do_run(body):
    session = body.get("session") or "scratch"
    try: seconds = max(1, min(int(float(body.get("timeout_s") or 20)), MAX_SECONDS))
    except (TypeError, ValueError): seconds = 20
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
    # The person's code runs as "<code>", so error line numbers match what they wrote.
    try:
        compile(src, "<code>", "exec")
    except SyntaxError as e:
        try: os.remove(os.path.join(d, infile))
        except OSError: pass
        return {"ok": False, "error": f"SyntaxError: {e.msg} (line {e.lineno})", "stdout": "", "stderr": "", "files": [], "ms": 0}
    script = PRELUDE.format(infile=infile) + f"""
_src = {src!r}
try:
    exec(compile(_src, "<code>", "exec"), globals())
    print({marker!r} + _json.dumps({{'ok': True, 'value': _clean(_json.loads(_json.dumps(result, default=_conv, allow_nan=True)))}}, allow_nan=False))
except BaseException as _e:
    import traceback as _tb
    _line = [f.lineno for f in _tb.extract_tb(_e.__traceback__) if f.filename == "<code>"]
    _msg = type(_e).__name__ + (": " + str(_e) if str(_e) else "") + (f" (line {{_line[-1]}})" if _line else "")
    if isinstance(_e, SystemExit): _msg = f"the code called exit({{_e.code}})"
    print({marker!r} + _json.dumps({{'ok': False, 'error': _msg}}))
"""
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


class TooLarge(Exception):
    pass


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
        if n > 60 * 1024 * 1024:
            self.close_connection = True
            raise TooLarge("request too large (60 MB max)")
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
                    return self.send(200, {"name": parts[2], "size": len(data)})
                if method == "DELETE":
                    if os.path.isfile(p): os.remove(p)
                    return self.send(200, {"deleted": parts[2]})
            return self.send(404, {"error": "not found"})
        except TooLarge as e:
            return self.send(413, {"error": str(e)})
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
    class Server(ThreadingHTTPServer):
        request_queue_size = 128   # bursts of runs wait instead of being reset
        daemon_threads = True
    Server(("0.0.0.0", PORT), H).serve_forever()
