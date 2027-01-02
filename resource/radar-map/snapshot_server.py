"""Local map UI with external PSS snapshot capture (no injection)."""
import json
import stat
import hashlib
import os
import ctypes
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import glob
import field_audit
import capture_diagnostics as diag

APP_VERSION = (os.environ.get("MAODIEHH_RADAR_VERSION") or "").strip() or diag.APP_VERSION

def _log(*args, **kwargs):
    """Never let a closed/blocked stdout pipe break capture or the HTTP API."""
    try:
        print(*args, flush=True, **kwargs)
    except (OSError, ValueError):
        pass


HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "state")
LIVE = os.path.join(STATE, "live-latest.json")
TERRAIN = os.path.join(STATE, "terrain.json")
TERRAIN_IDENTITY = os.path.join(STATE, "terrain_identity.json")
STARS = os.path.join(STATE, "star_map.json")
THEME = os.path.join(STATE, "theme.json")
QUALITY = os.path.join(STATE, "quality_by_name.json")
QUALITY_CONFIG = os.path.join(STATE, "quality_by_config.json")
WEB_DIR = os.environ.get("MAODIEHH_RADAR_WEB_DIR") or os.path.join(HERE, "web")
PAGE = os.path.join(WEB_DIR, "snapshot_view.html")

_busy = False
_stopping = False
_lock = threading.Lock()
_last_ok = 0.0
_last_error = ""
_last_error_kind = ""
_last_error_category = ""
_last_error_code = None
_last_error_at = 0.0
_codex_busy = False
_auto_lock = threading.Lock()
_auto_on = False
_auto_interval = 10.0
_auto_stop = None
_auto_thread = None
_auto_failures = 0
_capture_requests = 0
_capture_requests_by_trigger = {}
_auto_captures = 0
_capture_proc = None
_capture_proc_lock = threading.Lock()
# Startup speed: cache the merged terrain-names payload so repeated launches
# do not reread and rebuild a large JSON body on every request.
_TERRAIN_NAMES_CACHE = {"key": None, "body": None, "etag": None}
_TERRAIN_NAMES_LOCK = threading.Lock()

# 地图页面按启动时传入的版本号改写标题与内嵌版本，升级时无需改 HTML。
_PAGE_CACHE = {"key": None, "body": None}
_PAGE_CACHE_LOCK = threading.Lock()


def page_body():
    """Return snapshot_view.html with the running build's version stamped in."""
    key = (PAGE, APP_VERSION)
    with _PAGE_CACHE_LOCK:
        if _PAGE_CACHE["key"] == key and _PAGE_CACHE["body"] is not None:
            return _PAGE_CACHE["body"]
        with open(PAGE, "rb") as fh:
            text = fh.read().decode("utf-8", "replace")
        text = re.sub(r'const APP_VERSION="[^"]*";',
                      'const APP_VERSION="%s";' % APP_VERSION, text, count=1)
        text = re.sub(r"<title>[^<]*</title>",
                      "<title>星布谷地 · 资源地图 %s</title>" % APP_VERSION, text, count=1)
        body = text.encode("utf-8")
        _PAGE_CACHE["key"] = key
        _PAGE_CACHE["body"] = body
        return body
# 生物统计记录（只读快照派生，独立 SQLite，不影响抓取流程）
_history_lock = threading.Lock()
_history = None
# 相册原图/缩略图：游戏落盘文件按 4 字节循环密钥 XOR 混淆，这里按需解码。
_ALBUM_XOR = bytes((0x4B, 0x01, 0xF7, 0x05))
_ALBUM_INDEX = {"key": None, "rows": {}}
_ALBUM_IMG_CACHE = {}
_ALBUM_IMG_BYTES = 0
_ALBUM_IMG_MAX_BYTES = 64 * 1024 * 1024
_ALBUM_LOCK = threading.Lock()


def _album_rows():
    fp = os.path.join(STATE, "album.json")
    try:
        st = os.stat(fp)
        key = (st.st_mtime_ns, st.st_size)
        with _ALBUM_LOCK:
            if _ALBUM_INDEX["key"] == key:
                return _ALBUM_INDEX["rows"]
        with open(fp, encoding="utf8") as f:
            data = json.load(f)
        rows = {str(p.get("photo_id")): p for p in (data.get("photos") or [])}
        with _ALBUM_LOCK:
            _ALBUM_INDEX["key"] = key
            _ALBUM_INDEX["rows"] = rows
        return rows
    except (OSError, ValueError, TypeError):
        return {}


def _album_image(photo_id, size="full"):
    row = _album_rows().get(str(photo_id))
    if not row:
        raise FileNotFoundError("photo")
    fp = row.get("thumb_path") if size == "thumb" else row.get("path")
    if not fp or not os.path.isfile(fp):
        fp = row.get("path") if size == "thumb" else row.get("thumb_path")
    if not fp or not os.path.isfile(fp):
        raise FileNotFoundError("image")
    st = os.stat(fp)
    ckey = (fp, st.st_mtime_ns, st.st_size)
    with _ALBUM_LOCK:
        cached = _ALBUM_IMG_CACHE.get(ckey)
        if cached:
            # Refresh LRU position.
            _ALBUM_IMG_CACHE.pop(ckey, None)
            _ALBUM_IMG_CACHE[ckey] = cached
            return cached
    with open(fp, "rb") as f:
        raw = f.read()
    out = bytes(b ^ _ALBUM_XOR[i & 3] for i, b in enumerate(raw))
    if out.startswith(b"\x89PNG"):
        mime = "image/png"
    elif out.startswith(b"\xff\xd8"):
        mime = "image/jpeg"
    elif out.startswith(b"RIFF") and out[8:12] == b"WEBP":
        mime = "image/webp"
    else:
        mime = "application/octet-stream"
    global _ALBUM_IMG_BYTES
    with _ALBUM_LOCK:
        old = _ALBUM_IMG_CACHE.pop(ckey, None)
        if old:
            _ALBUM_IMG_BYTES -= len(old[0])
        while _ALBUM_IMG_CACHE and (len(_ALBUM_IMG_CACHE) >= 240 or _ALBUM_IMG_BYTES + len(out) > _ALBUM_IMG_MAX_BYTES):
            oldest = next(iter(_ALBUM_IMG_CACHE))
            evicted = _ALBUM_IMG_CACHE.pop(oldest)
            _ALBUM_IMG_BYTES -= len(evicted[0])
        _ALBUM_IMG_CACHE[ckey] = (out, mime)
        _ALBUM_IMG_BYTES += len(out)
    return out, mime


class _JobBasicLimitInfo(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _JobIoCounters(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JobExtendedLimitInfo(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JobBasicLimitInfo),
        ("IoInfo", _JobIoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


def _create_capture_job():
    """Kill-on-job-close job for one-shot capture workers.

    This is the final safety net for a hard-killed server: when its job handle
    closes, Windows terminates any capture worker still alive in the job.
    """
    if os.name != "nt":
        return None, None
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateJobObjectW.restype = ctypes.c_void_p
        k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        k32.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int,
                                                ctypes.c_void_p, ctypes.c_uint32]
        k32.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        job = k32.CreateJobObjectW(None, None)
        if not job:
            return None, None
        info = _JobExtendedLimitInfo()
        info.BasicLimitInformation.LimitFlags = 0x00002000  # KILL_ON_JOB_CLOSE
        if not k32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
            return None, None
        return job, k32
    except Exception:
        return None, None


_CAPTURE_JOB, _CAPTURE_JOB_K32 = _create_capture_job()


def _assign_capture_job(proc):
    if proc is None or not _CAPTURE_JOB or _CAPTURE_JOB_K32 is None:
        return False
    try:
        return bool(_CAPTURE_JOB_K32.AssignProcessToJobObject(
            ctypes.c_void_p(_CAPTURE_JOB), ctypes.c_void_p(int(proc._handle))))
    except Exception:
        return False


def clear_all_caches():
    """Called on every Stop Service. Keep the last displayed session data
    (live-latest.json, terrain cache, extras, Codex progress) so the next
    launch can restore the previous map and panels; only remove transient
    scan/pointer caches."""
    global _last_ok, _last_error, _last_error_kind, _last_error_category, _last_error_code, _last_error_at

    for name in ("live-timeline.jsonl",
                 "discovery.json", "pointers.json", "entity-pointers.json",
                 "codex_objects.json", "static_entities.json",
                 "config.json"):
        try:
            os.remove(os.path.join(STATE, name))
        except OSError:
            pass
    for name in ("terrain-live", "terrain_live"):
        try:
            shutil.rmtree(os.path.join(STATE, name))
        except OSError:
            pass

    try:
        os.makedirs(STATE, exist_ok=True)
        # Long-term Codex progress and the last shown snapshot are intentionally
        # preserved across Stop Service and app exit. Use the explicit Codex
        # cache-clear action to remove star_map.json.
        if not os.path.exists(STARS):
            with open(STARS, "w", encoding="utf8") as f:
                json.dump({}, f)
    except Exception:
        pass
    _last_ok = 0.0
    _last_error = ""
    _last_error_kind = ""
    _last_error_category = ""
    _last_error_code = None
    _last_error_at = 0.0


def read_theme():
    try:
        with open(THEME, encoding="utf-8-sig") as f:
            theme = str(json.load(f).get("theme") or "")
        return theme if theme in ("light", "dark") else None
    except Exception:
        return None


def write_theme(theme):
    theme = "dark" if theme == "dark" else "light" if theme == "light" else None
    if theme is None:
        return False
    tmp = THEME + ".tmp"
    with open(tmp, "w", encoding="utf8") as f:
        json.dump({"theme": theme}, f, separators=(",", ":"))
    os.replace(tmp, THEME)
    return True


class WorkerCaptureError(RuntimeError):
    """Structured failure from one short-lived capture worker."""

    def __init__(self, message, *, mode, code=None, category="other", legacy_kind="other",
                 phase=None, worker_traceback="", stdout="", stderr="", returncode=None,
                 timeout=False, worker_resources=None):
        super().__init__(message)
        self.mode = mode
        self.code = code
        self.category = category
        self.legacy_kind = legacy_kind
        self.phase = phase
        self.worker_traceback = worker_traceback
        self.stdout = stdout
        self.stderr = stderr
        self.returncode = returncode
        self.timeout = timeout
        self.worker_resources = worker_resources or {}

    def worker_info(self):
        return {
            "mode": self.mode,
            "code": self.code,
            "category": self.category,
            "phase": self.phase,
            "traceback": _sanitize_worker_text(self.worker_traceback),
            "stdout": _sanitize_worker_text(self.stdout),
            "stderr": _sanitize_worker_text(self.stderr),
            "returncode": self.returncode,
            "timeout": self.timeout,
            "resources": self.worker_resources,
        }


def _tail_text(value, limit=8192):
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    text = str(value or "")
    return text[-limit:] if len(text) > limit else text


def _sanitize_worker_text(value, limit=4096):
    """Keep worker diagnostics without install paths, PIDs or drive listings."""
    import re
    text = _tail_text(value, limit * 2)
    lines = []
    for line in text.splitlines():
        if line.startswith("game_process ") or line.startswith("codex_capture "):
            continue
        line = re.sub(r"[A-Za-z]:[\\/][^\s\"'<>]+", "<path>", line)
        line = re.sub(r"\bpid=\d+", "pid=<pid>", line)
        line = re.sub(r"\b(?:created|image)=[^\s]+", lambda m: m.group(0).split("=")[0] + "=<redacted>", line)
        lines.append(line)
    out = "\n".join(lines)
    return out[-limit:] if len(out) > limit else out


def _memory_context(include_processes=False):
    try:
        return diag.memory_snapshot(include_game=True, include_processes=include_processes)
    except Exception as exc:
        return {"error": f"{type(exc).__name__}: {exc}"}


def _compact_memory_context(ctx):
    """Keep numeric memory counters for logs; drop paths, PIDs and platform."""
    if not isinstance(ctx, dict):
        return ctx
    out = {}
    system = ctx.get("system") or {}
    for key in ("physical_total", "physical_avail", "commit_limit", "commit_avail",
                "memory_load_percent", "virtual_total", "virtual_avail"):
        if key in system:
            out[key] = system[key]
    perf = system.get("performance") or {}
    for key in ("commit_total", "commit_limit", "commit_avail", "commit_peak",
                "physical_total", "physical_avail"):
        if key in perf and key not in out:
            out[key] = perf[key]
    proc = ctx.get("process")
    if isinstance(proc, dict):
        out["process"] = {k: proc.get(k) for k in ("private_bytes", "working_set_bytes", "pagefile_bytes") if k in proc}
    game = ctx.get("game")
    if isinstance(game, dict):
        mem = game.get("memory") if isinstance(game.get("memory"), dict) else game
        out["game"] = {k: mem.get(k) for k in ("private_bytes", "working_set_bytes", "pagefile_bytes") if k in mem}
    return out


def _error_info(exc):
    if isinstance(exc, WorkerCaptureError):
        return {"code": exc.code, "category": exc.category or "other",
                "legacy_kind": exc.legacy_kind or "other"}
    return diag.classify_error(exc, fallback_code=getattr(exc, "code", None))


def _pss_memory_gate(max_wait=12.0, poll=0.75):
    """Wait briefly until commit headroom can hold a PSS VA clone.

    PssCaptureSnapshot clones the game's committed private pages, so it needs
    roughly the game's private commit plus some headroom. When the system is
    temporarily tight, ask Windows to release caches/standby pages once (the
    same selections as Mem Reduct's default cleanup), then wait a few seconds
    for transient pressure to clear before skipping the PSS call.
    """
    deadline = time.monotonic() + max(0.0, float(max_wait))
    last_detail = {}
    relief_attempted = False
    relief_info = None
    while True:
        detail = {}
        try:
            info = diag.memory_snapshot(include_game=True)
            system = info.get("system") or {}
            game = ((info.get("game") or {}).get("memory") or {})
            avail = int(system.get("commit_avail") or 0)
            private = int(game.get("private_bytes") or 0)
            if not avail or not private:
                return True, "", {"commit_avail": avail, "game_private": private}
            need = private + int(1.5 * 1024 ** 3)
            detail = {"commit_avail": avail, "game_private": private, "need": need}
            if relief_info:
                detail["relief"] = relief_info
            last_detail = detail
            if avail >= need:
                return True, "", detail
            if not relief_attempted:
                relief_attempted = True
                try:
                    import memory_relief
                    res = memory_relief.maybe_cleanup(
                        reason="pss_memory_gate", min_interval=45.0, logger=_log)
                    if res and res.get("ran"):
                        relief_info = {
                            "ok": bool(res.get("ok")),
                            "freed_commit": int(res.get("freed_commit") or 0),
                            "freed_physical": int(res.get("freed_physical") or 0),
                            "steps": [s.get("name") for s in res.get("steps", []) if s.get("ok")],
                            "error": res.get("error", ""),
                        }
                        detail["relief"] = relief_info
                        last_detail = detail
                        _log("[capture] memory relief before PSS: freed commit %.2f GB, phys %.2f GB, ok=%s" % (
                            relief_info["freed_commit"] / (1024 ** 3),
                            relief_info["freed_physical"] / (1024 ** 3),
                            relief_info["ok"]))
                        if res.get("ok"):
                            # Re-check immediately without burning the wait loop.
                            continue
                except Exception as exc:
                    _log("[capture] memory relief failed:", type(exc).__name__, exc)
        except Exception:
            return True, "", last_detail
        remain = deadline - time.monotonic()
        if remain <= 0:
            avail = last_detail.get("commit_avail", 0)
            need = last_detail.get("need", 0)
            msg = "可用提交内存 %.1f GB，创建快照至少需要约 %.1f GB" % (
                avail / (1024 ** 3), need / (1024 ** 3))
            if relief_info and relief_info.get("ok"):
                msg += "；已自动释放内存（提交 +%.1f GB，物理 +%.1f GB）" % (
                    relief_info.get("freed_commit", 0) / (1024 ** 3),
                    relief_info.get("freed_physical", 0) / (1024 ** 3))
            elif relief_info:
                msg += "；自动释放内存未成功" + ("（%s）" % relief_info.get("error") if relief_info.get("error") else "")
            return False, msg, last_detail
        time.sleep(min(poll, max(0.1, remain)))


def _cleanup_stale_state_files():
    """Remove temp/partial files left by an interrupted capture or service."""
    try:
        for pattern in (".capture-*", "*.tmp", "*.trim"):
            for path in glob.glob(os.path.join(STATE, pattern)):
                try:
                    if os.path.isfile(path):
                        os.remove(path)
                except OSError:
                    pass
    except Exception:
        pass


def _kill_active_capture_worker():
    with _capture_proc_lock:
        proc = _capture_proc
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.kill()
    except Exception:
        pass


def _worker_environment():
    # NumPy can start a BLAS thread pool at import, even for integer scans.
    # Limit it before each one-shot worker starts, without changing the server.
    env = os.environ.copy()
    for key in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
        env[key] = "1"
    return env


def _run_capture_worker(mode, refresh_terrain=False, timeout=900, trigger="manual", reader=None):
    """Run one PSS capture in a short-lived child process.

    PSS VA-clone snapshots consume commit equal to the cloned target. Windows
    and some PSS builds have been observed to retain that commit after
    PssFreeSnapshot; a long-running server then reaches 1450/1455 after a
    handful of captures. Exiting the child is the only cleanup the OS
    guarantees, so the HTTP server deliberately owns no VA-clone snapshot.
    """
    global _capture_proc
    # A stop/restart can clear STATE while a previous capture is unwinding;
    # recreate it so this worker's temp file has a home.
    try:
        os.makedirs(STATE, exist_ok=True)
    except OSError:
        pass
    fd, output = tempfile.mkstemp(prefix=f".capture-{mode}-", suffix=".json", dir=STATE)
    os.close(fd)
    args = [sys.executable, "-X", "utf8", os.path.join(HERE, "capture_worker.py"),
            mode, "--output", output]
    if refresh_terrain:
        args.append("--refresh-terrain")
    if reader:
        args.extend(["--reader", str(reader)])
    started = time.monotonic()
    started_iso = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    before = _compact_memory_context(_memory_context())
    event = {
        "event": "capture_worker", "mode": mode, "trigger": trigger,
        "refresh_terrain": bool(refresh_terrain), "started": started_iso,
        "before": before,
    }
    failure = None
    data = None
    stdout = stderr = ""
    proc = None
    try:
        try:
            proc = subprocess.Popen(
                args, cwd=HERE, env=_worker_environment(),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", errors="replace",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            event["job_assigned"] = _assign_capture_job(proc)
            with _capture_proc_lock:
                _capture_proc = proc
            try:
                out, errout = proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired as exc:
                try:
                    proc.kill()
                except Exception:
                    pass
                try:
                    out, errout = proc.communicate(timeout=10)
                except Exception:
                    out, errout = "", ""
                stdout = _sanitize_worker_text(out or "")
                stderr = _sanitize_worker_text(errout or "")
                info = diag.classify_error(exc)
                failure = WorkerCaptureError(
                    f"capture worker timed out after {timeout}s", mode=mode,
                    code=info.get("code"), category="timeout", legacy_kind="other",
                    stdout=stdout, stderr=stderr, timeout=True)
                raise failure
            stdout = _sanitize_worker_text(out or "")
            stderr = _sanitize_worker_text(errout or "")
            returncode = proc.returncode
            try:
                with open(output, encoding="utf8") as f:
                    data = json.load(f)
            except Exception:
                pass
            if isinstance(data, dict) and data.get("__worker_error__"):
                info = diag.classify_error(
                    RuntimeError(str(data.get("__worker_error__"))),
                    fallback_code=data.get("__worker_code__"))
                # The worker still had the original exception (including
                # winerror/errno and filename). Do not overrule it with text.
                category = data.get("__worker_category__") or info["category"]
                failure = WorkerCaptureError(
                    f"{data.get('__worker_error__')}", mode=mode,
                    code=info["code"], category=category,
                    legacy_kind=diag.legacy_kind(category),
                    phase=data.get("__worker_phase__"),
                    worker_traceback=str(data.get("__worker_traceback__") or ""),
                    stdout=stdout, stderr=stderr, returncode=returncode,
                    worker_resources=data.get("__worker_resources__") or {})
                raise failure
            if returncode != 0 or data is None:
                tail = (stderr + "\n" + stdout).strip()
                # A full disk can prevent even the worker error JSON from
                # being written. Classify only the final exception line.
                info = diag.classify_error(RuntimeError(tail.splitlines()[-1] if tail else ""))
                failure = WorkerCaptureError(
                    "capture worker failed: " + (tail[-2000:] or f"exit {returncode}"),
                    mode=mode, code=info["code"], category=info["category"],
                    legacy_kind=info["legacy_kind"], stdout=stdout, stderr=stderr, returncode=returncode)
                raise failure
            event["ok"] = True
            # Surface the PSS clone reaper line in launcher.log as well as the
            # detailed capture-resources.jsonl event (success stdout is normally
            # not echoed to the long-running server).
            for line in stdout.splitlines():
                if line.startswith("[pss]"):
                    _log(line)
            return data
        except Exception as exc:
            if failure is None:
                if isinstance(exc, WorkerCaptureError):
                    failure = exc
                else:
                    info = diag.classify_error(exc)
                    failure = WorkerCaptureError(
                        f"{type(exc).__name__}: {exc}", mode=mode,
                        code=info.get("code"), category=info.get("category", "other"),
                        legacy_kind=info.get("legacy_kind", "other"),
                        stdout=stdout, stderr=stderr)
            raise failure
    finally:
        with _capture_proc_lock:
            if _capture_proc is proc:
                _capture_proc = None
        if proc is not None:
            try:
                if proc.poll() is None:
                    proc.kill()
            except Exception:
                pass
            try:
                proc.stdout.close()
                proc.stderr.close()
            except Exception:
                pass
        event["duration_ms"] = int((time.monotonic() - started) * 1000)
        event["after"] = _compact_memory_context(_memory_context())
        if failure is None:
            event.update(ok=bool(event.get("ok")), stdout=stdout, stderr=stderr)
        else:
            event.update(
                ok=False, code=failure.code, category=failure.category,
                error_kind=failure.legacy_kind, error=str(failure),
                worker=failure.worker_info(), stdout=stdout, stderr=stderr)
            _record_capture_failure(
                "worker:" + mode, str(failure), failure.legacy_kind,
                code=failure.code, category=failure.category,
                extra={"mode": mode, "trigger": trigger, "worker": failure.worker_info(),
                       "before": before, "after": event.get("after")})
        diag.append_jsonl(os.path.join(STATE, "capture-resources.jsonl"), event)
        try:
            os.remove(output)
        except OSError:
            pass


def codex_capture_now():
    """Refresh only the player's Codex data from a PSS snapshot.

    The map, entities, terrain, auto-capture timer and live-latest state are
    intentionally untouched.
    """
    global _codex_busy
    with _lock:
        if _stopping:
            return {"ok": False, "error": "service_stopping"}
        if _busy or _codex_busy:
            return {"ok": False, "error": "capture_in_progress"}
        _codex_busy = True
    try:
        _log("[codex] begin")
        stars = _run_capture_worker("codex", trigger="manual")
        _log(f"[codex] ok configs={len(stars)}")
        return {"ok": True, "configs": len(stars), "unlocked": sum(1 for v in stars.values() if v > 0)}
    except Exception as exc:
        info = _error_info(exc)
        if not isinstance(exc, WorkerCaptureError):
            _record_capture_failure("codex", f"{type(exc).__name__}: {exc}",
                                    info.get("legacy_kind", "other"), info.get("code"),
                                    info.get("category"))
        _log(f"[codex] failed error={type(exc).__name__}: {exc}")
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}",
                "error_kind": info.get("legacy_kind", "other"),
                "error_code": info.get("code"), "error_category": info.get("category")}
    finally:
        _codex_busy = False


def _codex_view_version(owner=None):
    """Match the exact view bytes shown by the launcher."""
    with open(STARS, "rb") as f:
        version = hashlib.sha256(f.read())
    return version.hexdigest()


def _codex_cache_paths(owner=None):
    return [
        os.path.join(STATE, "codex_objects.json"),
        os.path.join(STATE, "codex_progress.json"),
        os.path.join(STATE, "codex_variants.json"),
    ]


def _clear_codex_files(paths):
    # Windows can rename read-only files but refuses to delete them. Reject
    # the whole request before moving even one file in that case.
    existing = []
    for path in [*paths, STARS]:
        try:
            metadata = os.lstat(path)
        except FileNotFoundError:
            continue
        if (not stat.S_ISREG(metadata.st_mode) or not os.access(path, os.W_OK) or
                (os.name == "nt" and metadata.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)):
            raise OSError("invalid or read-only cache file")
        if path != STARS:
            existing.append(path)
    # Check write access before touching existing data. Keep originals on
    # the same volume until publication succeeds, and never delete a backup
    # that failed to move back.
    staging = tempfile.mkdtemp(prefix=".codex-clear-", dir=STATE)
    fresh = os.path.join(staging, "empty.json")
    parked = []
    cleanup_pending = False
    try:
        with open(fresh, "x", encoding="utf8") as f:
            f.write("{}")
        for original in existing:
            backup = os.path.join(staging, os.path.basename(original))
            os.rename(original, backup)
            parked.append((original, backup))
        os.replace(fresh, STARS)
    except OSError:
        for original, backup in reversed(parked):
            try:
                if not os.path.lexists(original):
                    os.rename(backup, original)
            except OSError:
                pass
        raise
    else:
        # The empty view is committed. A locked backup must not signal a
        # failed clear or prevent removal of the other staged files.
        for _, backup in parked:
            try:
                os.remove(backup)
            except FileNotFoundError:
                pass
            except OSError:
                cleanup_pending = True
    finally:
        try:
            os.remove(fresh)
        except OSError:
            pass
        try:
            os.rmdir(staging)  # only if empty
        except OSError:
            pass
    return cleanup_pending


def clear_codex_cache(expected_version=None):
    """Clear only the displayed account, after verifying its ownership."""
    with _lock:
        if _stopping:
            return {"ok": False, "error": "service_stopping"}
        if _busy or _codex_busy:
            return {"ok": False, "error": "capture_in_progress"}
        try:
            if expected_version is not None and expected_version != _codex_view_version():
                return {"ok": False, "error": "codex_view_changed"}
            paths = _codex_cache_paths()
            cleanup_pending = _clear_codex_files(paths)
        except OSError:
            return {"ok": False, "error": "cache_clear_failed"}
    return {"ok": True, "cleared": True, "kind": "codex", "cleanup_pending": cleanup_pending}


def status():
    return {"ok": True, "monitoring": os.path.exists(LIVE),
            "capturing": _busy, "last_capture": _last_ok or None,
            "last_error": _last_error or None,
            "last_error_kind": _last_error_kind or None,
            "last_error_category": _last_error_category or None,
            "last_error_code": _last_error_code,
            "last_error_at": _last_error_at,
            "auto_on": bool(_auto_on), "auto_interval": float(_auto_interval),
            "capture_requests": int(_capture_requests),
            "capture_requests_by_trigger": dict(_capture_requests_by_trigger),
            "auto_captures": int(_auto_captures)}


def auto_status():
    return {"ok": True, "on": bool(_auto_on), "interval": float(_auto_interval),
            "capturing": bool(_busy), "last_capture": _last_ok or None,
            "last_error": _last_error or None,
            "last_error_kind": _last_error_kind or None,
            "last_error_category": _last_error_category or None,
            "last_error_code": _last_error_code,
            "last_error_at": _last_error_at}


def _game_started_recently(seconds=30.0):
    """True while a freshly started game is still loading.

    If the launcher was started before the game, the auto loop can see the
    game process before its world/network is ready. Taking a PSS snapshot in
    that window can coincide with the client's initial state sync. Wait for a
    short grace period after the process creation time; when the game was
    already running before the service started this is false immediately.
    """
    try:
        from game_process import find_game_process
        ident = find_game_process()
        created = int(ident.get("create_time") or 0)
        if not created:
            return False
        now = int(time.time() * 10_000_000) + 11644473600 * 10_000_000
        return (now - created) < seconds * 10_000_000
    except Exception:
        return False


_auto_grace_logged_pid = None


def _auto_loop(stop):
    global _auto_failures, _auto_captures
    while not stop.is_set() and _auto_on:
        if _stopping:
            break
        delay = max(1.0, float(_auto_interval or 10.0))
        try:
            # Do not snapshot a game that is still loading right after launch.
            if _game_started_recently(30.0):
                global _auto_grace_logged_pid
                try:
                    from game_process import find_game_process
                    _gpid = find_game_process().get("pid")
                except Exception:
                    _gpid = None
                if _gpid != _auto_grace_logged_pid:
                    _auto_grace_logged_pid = _gpid
                    _log("[auto] game startup grace; waiting before first capture")
                if stop.wait(1.0):
                    break
                continue
            result = capture_now(refresh_terrain=False, trigger="auto")
            if result.get("ok"):
                _auto_captures += 1
                _auto_failures = 0
            elif result.get("error") == "capture_in_progress":
                if stop.wait(min(delay, 2.0)):
                    break
                continue
            else:
                _auto_failures = min(4, _auto_failures + 1)
                # Repeated PSS failures (especially 1450/1455) must back off
                # instead of creating a new snapshot every interval and
                # worsening memory pressure.
                delay = min(300.0, delay * (2 ** _auto_failures))
                _log(f"[auto] backoff failures={_auto_failures} delay={delay:g}s")
                # Keep pausing on 1450/1455 and failed PSS creation, even
                # when the specific diagnosis is not a commit limit.
                if (result.get("error_kind") == "commit_limit" or
                        result.get("error_category") == "system_resources" or
                        "PssCaptureSnapshot" in result.get("error", "")):
                    _log("[auto] snapshot or resource failure; pausing auto capture")
                    set_auto(False)
                    break
        except Exception as exc:
            _auto_failures = min(4, _auto_failures + 1)
            delay = min(300.0, delay * (2 ** _auto_failures))
            _log("[auto] capture error", type(exc).__name__, exc)
        if stop.wait(delay):
            break


def set_auto(on, interval=None, immediate=True):
    """Toggle server-owned intermittent PSS capture.

    The browser and the launcher hotkey are both clients of this state, so the
    hotkey still works when the map page is not open and the page can reflect a
    hotkey toggle via polling.
    """
    global _auto_on, _auto_interval, _auto_stop, _auto_thread, _auto_failures
    old_thread = None
    with _auto_lock:
        if interval is not None:
            try:
                _auto_interval = max(5.0, min(60.0, float(interval)))
            except Exception:
                pass
        if _auto_stop is not None:
            _auto_stop.set()
        old_thread = _auto_thread
        _auto_stop = None
        _auto_thread = None
        _auto_on = bool(on)
        _auto_failures = 0
        if _auto_on:
            stop = threading.Event()
            _auto_stop = stop
            t = threading.Thread(target=_auto_loop, args=(stop,), daemon=True)
            _auto_thread = t
            t.start()
    if old_thread is not None and old_thread is not threading.current_thread():
        try:
            old_thread.join(timeout=1.0)
        except Exception:
            pass
    return auto_status()


def _capture_failure_context():
    """Best-effort system/process counters for 1450/1455 diagnosis."""
    return _compact_memory_context(_memory_context(include_processes=True))


def _record_capture_failure(stage, error, kind, code=None, category=None, extra=None):
    try:
        rec = {
            "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "stage": stage,
            "error_kind": kind,
            "error_category": category,
            "error_code": code,
            "error": error,
        }
        rec.update(_capture_failure_context())
        if extra:
            rec.update(extra)
        diag.append_jsonl(os.path.join(STATE, "capture-failures.jsonl"), rec)
    except Exception:
        pass


def _diary():
    global _history
    if _history is None or str(_history.folder) != STATE:
        from wildlife_history import History
        _history = History(STATE)
    return _history


def _wildlife_inputs():
    """Build the wildlife record inputs from the published terrain files."""
    try:
        with open(TERRAIN, encoding="utf-8-sig") as f:
            terrain = json.load(f)
        bounds = terrain.get("island_bounds") or []
        height = terrain.get("grid_heights_b64")
        if not height or len(bounds) != 4:
            return None, None
        with open(os.path.join(STATE, "terrain_hash.json"), encoding="utf-8-sig") as f:
            h = (json.load(f) or {}).get("hash") or ""
        return {"hash": h, "ready": True}, {"island_bounds": bounds, "grid_heights_b64": height}
    except Exception:
        return None, None


def _record_wildlife(st):
    # 可选统计失败绝不影响地图发布或持续抓取。
    try:
        # 非本人世界也记录生物统计；星球标签自动使用当前世界“星球名-主人名”。
        candidate, terrain = _wildlife_inputs()
        if not candidate or not terrain:
            return
        with _history_lock:
            _diary().record(st, candidate, terrain)
    except Exception as exc:
        try:
            if _history is not None:
                _history.pause("unavailable")
        except Exception:
            pass
        _log("[wildlife] skip", type(exc).__name__, exc)


def capture_now(refresh_terrain=False, trigger="manual", keep_payload=False):
    global _busy, _last_ok, _last_error, _last_error_kind
    global _last_error_category, _last_error_code, _last_error_at
    with _lock:
        if _stopping:
            return {"ok": False, "error": "service_stopping"}
        if _busy or _codex_busy:
            return {"ok": False, "error": "capture_in_progress"}
        _busy = True
    started = time.monotonic()
    try:
        stage = 'capture'
        _log(f"[capture] begin refresh_terrain={bool(refresh_terrain)}")
        # PSS VA-clone needs roughly the game private commit again. Wait briefly
        # for transient pressure to clear before creating the clone.
        gate_ok, gate_msg, gate_detail = _pss_memory_gate(12.0, 0.75)
        reader = None
        if not gate_ok:
            # Long play sessions can leave less free commit than a PSS VA clone
            # needs (typically 8 GB vs a 7.7 GB game). Do not skip the capture:
            # use the non-suspending live reader instead of failing with 1450.
            _log(f"[capture] PSS headroom gate not met ({gate_msg}); using live reader")
            reader = "direct"
        # Each PSS snapshot lives in a one-shot capture_worker.py child.
        # If the clone still hits 1450/1455, wait for commit headroom and retry
        # once; if headroom stays short, fall back to the live reader.
        st = None
        for attempt in range(3):
            try:
                st = _run_capture_worker("map", refresh_terrain=refresh_terrain,
                                         trigger=trigger, reader=reader)
                break
            except WorkerCaptureError as we:
                resource_hit = (getattr(we, "code", None) in (1450, 1455) or
                                getattr(we, "category", None) in ("commit_limit", "system_resources"))
                if resource_hit and reader is None and attempt == 0:
                    retry_ok, retry_msg, _retry_detail = _pss_memory_gate(8.0, 0.75)
                    if retry_ok:
                        _log("[capture] PSS resource failure; commit recovered, retrying once")
                        continue
                    _log(f"[capture] PSS still short of commit ({retry_msg}); retrying with live reader")
                    reader = "direct"
                    continue
                if resource_hit and reader != "direct":
                    _log(f"[capture] PSS resource failure ({we}); retrying with live reader")
                    reader = "direct"
                    continue
                raise
        if st is None:
            raise RuntimeError("capture retries exhausted")
        # Runs after the PSS snapshot is released. Each capture validates every
        # entity; the first capture (or a changed global-metadata.dat) also
        # performs a full metadata/type audit and writes state/schema-audit.json.
        stage = 'audit'
        st, _analysis = field_audit.audit_capture(st)
        _log(f"[capture] ok entities={(st.get('capture_analysis') or {}).get('entity_count')} "
             f"dropped={(st.get('capture_analysis') or {}).get('dropped')} "
             f"schema_ok={(st.get('capture_analysis') or {}).get('schema_ok')}")
        _last_ok = time.time()
        _last_error = ""
        _last_error_kind = ""
        _last_error_category = ""
        _last_error_code = None
        _last_error_at = 0.0
        _record_wildlife(st)
        # Wildlife history already consumed the salted identity keys; do not
        # publish them back through live-latest.json / /api/live.
        ex = st.get("extras")
        if isinstance(ex, dict):
            w = ex.get("world")
            if isinstance(w, dict):
                w.pop("owner_key", None)
                w.pop("planet_key", None)
                w.pop("owner_name", None)
        live_bytes = None
        try:
            live_bytes = json.dumps(st, ensure_ascii=False, separators=(",", ":"),
                                    allow_nan=False).encode("utf8")
            live_tmp = LIVE + ".tmp"
            with open(live_tmp, "wb") as f:
                f.write(live_bytes)
            os.replace(live_tmp, LIVE)
        except Exception:
            live_bytes = None
        diag.append_jsonl(os.path.join(STATE, "capture-resources.jsonl"), {
            "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "event": "capture_success", "mode": "map", "trigger": trigger,
            "duration_ms": int((time.monotonic() - started) * 1000),
            "ok": True,
            "entity_count": (st.get("capture_analysis") or {}).get("entity_count"),
            "schema_ok": (st.get("capture_analysis") or {}).get("schema_ok"),
            "after": _compact_memory_context(_memory_context()),
        })
        # The handler streams {"ok":true,"state":<live_bytes>} without
        # re-serializing the state. Fall back to the dict only if the compact
        # serialization failed unexpectedly.
        if live_bytes is None:
            return {"ok": True, "state": st}
        if keep_payload:
            return {"ok": True, "_payload": live_bytes}
        return {"ok": True}
    except Exception as e:
        info = _error_info(e)
        _last_error = f"{type(e).__name__}: {e}"
        _last_error_kind = info.get("legacy_kind", "other")
        _last_error_category = info.get("category", "other")
        _last_error_code = info.get("code")
        _last_error_at = time.time()
        if _last_error_category == "commit_limit":
            _last_error += "（系统提交额度不足；请检查任务管理器的已提交 X/Y、页面文件和磁盘空间。）"
        elif _last_error_category == "system_resources":
            _last_error += "（Windows 系统资源不足，可能涉及提交内存或内核资源；不能仅凭 1450 判为页面文件不足。）"
        elif _last_error_category == "permission":
            _last_error += "（若游戏以管理员身份运行，请同样以管理员身份启动本软件）"
        elif _last_error_category == "process_memory":
            _last_error += "（抓取进程内存分配失败；本次结果未替换上次成功数据。）"
        elif _last_error_category == "disk":
            _last_error += "（磁盘空间不足，请检查程序目录和临时目录所在磁盘的剩余空间。）"
        elif _last_error_category == "files":
            _last_error += "（文件读写失败，请检查目录权限、文件占用及磁盘状态。）"
        elif _last_error_category == "not_ready":
            _last_error = "暂未取得角色数据，请等待场景加载完成后重试。"
        elif _last_error_category == "snapshot":
            _last_error += "（创建快照失败，请核对系统错误码和诊断日志。）"
        if not isinstance(e, WorkerCaptureError):
            _record_capture_failure(stage, _last_error, _last_error_kind,
                                    code=_last_error_code, category=_last_error_category,
                                    extra={"mode": "map", "trigger": trigger})
        _log(f"[capture] failed stage={stage} code={_last_error_code} "
             f"category={_last_error_category} error={_last_error}")
        return {"ok": False, "error": _last_error, "error_kind": _last_error_kind,
                "error_code": _last_error_code, "error_category": _last_error_category,
                "last_error_at": _last_error_at}
    finally:
        _busy = False


class QuietHTTPServer(ThreadingHTTPServer):
    # On Windows SO_REUSEADDR lets a second process bind the same port and
    # steal requests from an orphaned service. Require exclusive ownership.
    allow_reuse_address = False
    allow_reuse_port = False
    # The page requests hundreds of icons/hitmasks in parallel at startup;
    # the stdlib default backlog of 5 can refuse connections on Windows.
    request_queue_size = 128

    def server_bind(self):
        if os.name == "nt":
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except (AttributeError, OSError):
                pass
        super().server_bind()

    def handle_error(self, request, client_address):
        # Browsers routinely close/refresh a tab while images/JSON are still
        # loading. That is a normal ConnectionResetError, not an app fault.
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    # Reuse connections for the burst of startup assets instead of paying a
    # fresh TCP connection and thread per icon. Every response sets an explicit
    # Content-Length (or is a bodyless 304), so keep-alive is safe here.
    protocol_version = "HTTP/1.1"
    timeout = 60

    def _begin(self, code, mime, length, cache_control="no-store", extra_headers=None):
        self.send_response(code)
        if mime:
            self.send_header("Content-Type", mime)
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        # MaoDieHH fork: the map UI is embedded in an <iframe> by both the Tauri
        # desktop client (tauri.localhost) and the loopback web control panel,
        # whose port changes at runtime, so anchoring is limited to the app's
        # own origins plus loopback on any port.
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Content-Security-Policy",
                         "frame-ancestors 'self' http://tauri.localhost https://tauri.localhost tauri://localhost "
                         "http://localhost:* https://localhost:* http://127.0.0.1:* https://127.0.0.1:* "
                         "http://[::1]:* https://[::1]:*")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()

    @staticmethod
    def _is_text_mime(mime):
        if not mime:
            return False
        return (mime.startswith("text/") or mime.startswith("application/json")
                or "javascript" in mime)

    def _send(self, code, body, mime, cache_control="no-store", extra_headers=None):
        extra = dict(extra_headers or {})
        try:
            self._begin(code, mime, len(body), cache_control, extra)
            self.wfile.write(body)
        except (ConnectionError, BrokenPipeError):
            self.close_connection = True
            raise

    def _send_parts(self, code, parts, mime):
        total = sum(len(p) for p in parts)
        try:
            self._begin(code, mime, total)
            for part in parts:
                self.wfile.write(part)
        except (ConnectionError, BrokenPipeError):
            self.close_connection = True
            raise

    def _json(self, code, obj):
        self._send(code, field_audit.dumps_json(obj).encode("utf8"),
                  "application/json; charset=utf-8")

    def _send_conditional(self, body, etag, cache_control="no-cache"):
        extra = {"ETag": etag}
        inm = (self.headers.get("If-None-Match") or "").strip()
        if inm == etag:
            try:
                self._begin(304, None, None, cache_control, extra)
            except (ConnectionError, BrokenPipeError):
                self.close_connection = True
            return
        try:
            self._send(200, body, "application/json; charset=utf-8", cache_control, extra)
        except (ConnectionError, BrokenPipeError):
            return

    def _file(self, fp, mime, cache=False):
        try:
            st = os.stat(fp)
        except OSError:
            self._json(404, {"ok": False, "error": "not_found"})
            return
        etag = None
        cache_control = "no-store"
        extra = None
        if cache:
            # Revalidate text/JSON with ETag so edits are visible immediately
            # without re-sending unchanged local files; images/fonts can be
            # reused for a day.
            etag = '"%x-%x"' % (st.st_mtime_ns, st.st_size)
            cache_control = "no-cache" if self._is_text_mime(mime) else "public, max-age=86400"
            extra = {"ETag": etag}
            inm = (self.headers.get("If-None-Match") or "").strip()
            if inm == etag:
                try:
                    self._begin(304, None, None, cache_control, extra)
                except (ConnectionError, BrokenPipeError):
                    self.close_connection = True
                return
        try:
            with open(fp, "rb") as f:
                body = f.read()
        except OSError:
            self._json(404, {"ok": False, "error": "not_found"})
            return
        try:
            self._send(200, body, mime, cache_control, extra)
        except (ConnectionError, BrokenPipeError):
            return

    def _terrain(self):
        """Serve terrain metadata with a stable world identity.

        terrain_id changes whenever the terrain content changes; the page must
        not refit the camera for those edits. Only a real map/world switch may
        reset the camera, so expose terrain_identity (core + player GUID).
        """
        try:
            st = os.stat(TERRAIN)
            try:
                ist = os.stat(TERRAIN_IDENTITY)
                ik = (ist.st_mtime_ns, ist.st_size)
            except OSError:
                ik = (0, 0)
            etag = '"ter-%x-%x-%x-%x"' % (st.st_mtime_ns, st.st_size, ik[0], ik[1])
            if (self.headers.get("If-None-Match") or "").strip() == etag:
                try:
                    self._begin(304, None, None, "no-cache", {"ETag": etag})
                except (ConnectionError, BrokenPipeError):
                    self.close_connection = True
                return
            with open(TERRAIN, encoding="utf8") as f:
                data = json.load(f)
            try:
                with open(TERRAIN_IDENTITY, encoding="utf8") as f:
                    ident = json.load(f)
                data["map_id"] = "%s|%s" % (ident.get("core", ""), ident.get("player_guid", ""))
            except (OSError, ValueError, TypeError):
                pass
            body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf8")
            self._send(200, body, "application/json; charset=utf-8", "no-cache", {"ETag": etag})
        except (OSError, ValueError, TypeError):
            self._file(TERRAIN, "application/json; charset=utf-8")

    def _allowed_hosts(self):
        port = int(self.server.server_address[1])
        return {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost"}

    def _host_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        return host in self._allowed_hosts()

    def _origin_ok(self):
        origin = (self.headers.get("Origin") or "").strip().lower()
        if not origin:
            return True
        port = int(self.server.server_address[1])
        return origin in {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}

    def _local_write_ok(self):
        # A custom header forces a CORS preflight for cross-origin browser JS;
        # this server never answers preflight, so a random website cannot POST
        # a capture / shutdown / config change to the localhost service. Host
        # and Origin checks also stop DNS-rebinding reads.
        return (self._host_ok() and self._origin_ok() and
                self.headers.get("X-MaoDieHH-Action") == "1")

    def _read_post_body(self, limit):
        """Consume the request body so HTTP/1.1 keep-alive stays synchronized."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            self.close_connection = True
            return None
        if n <= 0:
            return b""
        if n > limit:
            remaining = n
            while remaining > 0:
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
            return None
        data = self.rfile.read(n)
        if len(data) != n:
            self.close_connection = True
            return None
        return data

    def _wildlife(self, payload=None):
        from urllib.parse import parse_qs, urlsplit
        write = payload is not None
        try:
            if write:
                if not 0 < len(payload) < 2048:
                    raise ValueError()
                body = json.loads(payload)
                if not isinstance(body, dict):
                    raise ValueError()
            else:
                params = parse_qs(urlsplit(self.path).query, max_num_fields=10)
                island = int(params.get("island", ["0"])[0])
                visit = int(params.get("visit", ["0"])[0])
                span = params.get("span", ["all"])[0]
                region = params.get("region", [""])[0]
                start = int(params.get("start", ["0"])[0] or 0)
                end = int(params.get("end", ["0"])[0] or 0)
            import wildlife_history
            try:
                with _history_lock:
                    if _stopping:
                        raise wildlife_history.Conflict()
                    if write:
                        data = _diary().edit(body)
                    else:
                        data = _diary().report(island, visit, span, start=start, end=end, region=region)
            except wildlife_history.Conflict:
                data = None
            if data is None:
                self._json(409, {"ok": False, "error": "history_changed"})
            else:
                self._json(200, {"ok": True, **data})
        except (ValueError, OverflowError):
            self._json(400, {"ok": False, "error": "invalid_history_request"})
        except Exception as exc:
            _log("[wildlife] api error", type(exc).__name__, exc)
            self._json(503, {"ok": False, "error": "history_unavailable"})

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        try:
            if not self._host_ok():
                self._json(403, {"ok": False, "error": "forbidden_host"})
                return
            if path in ("/", "/index.html", "/snapshot_view.html"):
                self._send(200, page_body(), "text/html; charset=utf-8")
                return
            if path == "/api/auto/status":
                self._json(200, auto_status())
                return
            if path == "/api/live":
                self._file(LIVE, "application/json; charset=utf-8")
                return
            if path == "/api/wildlife":
                self._wildlife()
                return
            if path == "/api/terrain":
                self._terrain()
                return
            if path == "/api/stars":
                self._file(STARS, "application/json; charset=utf-8")
                return
            if path == "/api/codex-variants":
                vp = os.path.join(STATE, "codex_variants.json")
                if os.path.isfile(vp):
                    self._file(vp, "application/json; charset=utf-8")
                else:
                    self._json(200, {"rainbow": [], "max_size": []})
                return
            if path == "/api/extras":
                ep = os.path.join(STATE, "extras.json")
                if os.path.isfile(ep):
                    self._file(ep, "application/json; charset=utf-8")
                else:
                    self._json(200, {})
                return
            if path == "/api/handbook":
                hp = os.path.join(HERE, "handbook_data.json")
                if os.path.isfile(hp):
                    self._file(hp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {})
                return
            if path == "/api/codex-catalog":
                self._file(os.path.join(STATE, "codex_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/recipe-catalog":
                self._file(os.path.join(STATE, "recipe_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/collection-catalog":
                self._file(os.path.join(STATE, "collection_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/design-cards":
                self._file(os.path.join(STATE, "design_cards.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/museum-catalog":
                self._file(os.path.join(STATE, "museum_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/gelian-prices":
                self._file(os.path.join(STATE, "gelian_prices.json"), "application/json; charset=utf-8", cache=True)
                return
            if path.startswith("/api/album/image/"):
                try:
                    from urllib.parse import parse_qs, urlsplit
                    pid = path.rsplit("/", 1)[-1]
                    qs = parse_qs(urlsplit(self.path).query)
                    size = "thumb" if (qs.get("size") or ["full"])[0] == "thumb" else "full"
                    body, mime = _album_image(pid, size)
                    self._send(200, body, mime, "public, max-age=3600")
                except (OSError, ValueError):
                    self._json(404, {"ok": False, "error": "album_image_not_found"})
                return
            if path == "/api/habitat-catalog":
                self._file(os.path.join(STATE, "habitat_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/blueprint-catalog":
                self._file(os.path.join(STATE, "blueprint_catalog.json"), "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/codex-progress":
                pp = os.path.join(STATE, "codex_progress.json")
                if os.path.isfile(pp):
                    self._file(pp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"version": 1, "owned": {}, "seen": []})
                return
            if path == "/api/features/album":
                fp = os.path.join(STATE, "album.json")
                if os.path.isfile(fp):
                    self._file(fp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"available": False, "photos": [], "counts": {}})
                return
            if path == "/api/features/habitat":
                fp = os.path.join(STATE, "habitat.json")
                if os.path.isfile(fp):
                    self._file(fp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"available": False, "habitats": [], "counts": {}})
                return
            if path == "/api/features/star-express":
                fp = os.path.join(STATE, "star_express.json")
                if os.path.isfile(fp):
                    self._file(fp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"available": False, "has_data": False, "accepted_orders": [], "available_orders": []})
                return
            if path == "/api/features/blueprints":
                fp = os.path.join(STATE, "blueprints.json")
                if os.path.isfile(fp):
                    self._file(fp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"available": False, "blueprints": [], "counts": {}})
                return
            if path == "/api/features/museum":
                fp = os.path.join(STATE, "museum.json")
                if os.path.isfile(fp):
                    self._file(fp, "application/json; charset=utf-8", cache=True)
                else:
                    self._json(200, {"available": False, "donated_items": [], "counts": {}})
                return
            if path == "/api/terrain-names":
                try:
                    tn_path = os.path.join(STATE, "terrain_names.json")
                    hp_path = os.path.join(HERE, "handbook_data.json")
                    st1 = os.stat(tn_path)
                    try:
                        st2 = os.stat(hp_path)
                        hkey = (st2.st_mtime_ns, st2.st_size)
                    except OSError:
                        hkey = (0, 0)
                    key = (st1.st_mtime_ns, st1.st_size, hkey[0], hkey[1])
                    with _TERRAIN_NAMES_LOCK:
                        if _TERRAIN_NAMES_CACHE["key"] != key:
                            with open(tn_path, encoding="utf-8-sig") as f:
                                tn = json.load(f)
                            try:
                                import pss_extras
                                official = tn.setdefault("official_names_by_config", {})
                                names = tn.setdefault("names_by_config", {})
                                for k, v in pss_extras._EXTRA_NAMES.items():
                                    official.setdefault(str(k), v)
                                    names.setdefault(str(k), v)
                                if os.path.isfile(hp_path):
                                    with open(hp_path, encoding="utf-8-sig") as f:
                                        hb = json.load(f)
                                    for k, v in (hb.get("item_names") or {}).items():
                                        if v:
                                            official.setdefault(str(k), v)
                                            names.setdefault(str(k), v)
                            except Exception:
                                pass
                            body = field_audit.dumps_json(tn).encode("utf8")
                            _TERRAIN_NAMES_CACHE["key"] = key
                            _TERRAIN_NAMES_CACHE["body"] = body
                            _TERRAIN_NAMES_CACHE["etag"] = '"tn%x-%x-%x-%x"' % key  # 4-tuple key
                        body = _TERRAIN_NAMES_CACHE["body"]
                        etag = _TERRAIN_NAMES_CACHE["etag"]
                    self._send_conditional(body, etag, "no-cache")
                except OSError:
                    self._json(404, {"ok": False, "error": "not_found"})
                except ValueError:
                    self._json(404, {"ok": False, "error": "not_found"})
                return
            if path == "/snapshot_extras.js":
                self._file(os.path.join(WEB_DIR, "snapshot_extras.js"), "text/javascript; charset=utf-8", cache=True)
                return
            if path == "/snapshot_extras.css":
                self._file(os.path.join(WEB_DIR, "snapshot_extras.css"), "text/css; charset=utf-8", cache=True)
                return
            if path == "/api/log":
                lp = os.path.join(STATE, "launcher.log")
                exists = os.path.isfile(lp)
                text = ""
                if exists:
                    try:
                        size = os.path.getsize(lp)
                        with open(lp, "rb") as f:
                            if size > 262144:
                                f.seek(-262144, os.SEEK_END)
                            text = f.read().decode("utf-8", "replace")
                    except Exception:
                        text = ""
                self._json(200, {"ok": True, "exists": exists, "text": text, "path": "state/launcher.log"})
                return
            if path == "/api/theme":
                self._json(200, {"theme": read_theme()})
                return
            if path == "/api/update/check":
                # MaoDieHH fork: updates are distributed through GitHub Releases
                # of the fork, never by replacing files inside the app folder.
                self._json(200, {
                    "ok": True,
                    "has_update": False,
                    "can_install": False,
                    "current_version": APP_VERSION,
                    "latest_version": APP_VERSION,
                    "source": "maodiehh",
                })
                return
            if path == "/api/quality":
                self._file(QUALITY, "application/json; charset=utf-8", cache=True)
                return
            if path == "/api/quality-config":
                self._file(QUALITY_CONFIG, "application/json; charset=utf-8", cache=True)
                return
            if path in ("/api/health", "/api/monitor/status", "/api/snapshot/status"):
                self._json(200, status())
                return
            if path == "/api/app-info":
                self._json(200, {"ok": True, "app": "maodiehh-radar-map",
                                 "version": APP_VERSION, "pid": os.getpid()})
                return
            if path.startswith("/map-assets/"):
                rel = path[len("/map-assets/"):]
                root = os.path.join(HERE, "map-assets")
                fp = os.path.normpath(os.path.join(root, rel))
                ext = os.path.splitext(fp)[1].lower()
                allowed = {".png", ".webp", ".jpg", ".jpeg", ".json", ".js",
                           ".html", ".css", ".woff2", ".ttf", ".otf"}
                if (ext not in allowed or not fp.startswith(root + os.sep)
                        or ".." in rel.split("/") or not os.path.isfile(fp)):
                    self._json(404, {"ok": False, "error": "not_found"})
                    return
                mime = {".png": "image/png", ".webp": "image/webp",
                        ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                        ".json": "application/json; charset=utf-8",
                        ".js": "text/javascript; charset=utf-8",
                        ".html": "text/html; charset=utf-8",
                        ".css": "text/css; charset=utf-8",
                        ".woff2": "font/woff2", ".ttf": "font/ttf",
                        ".otf": "font/otf"}[ext]
                self._file(fp, mime, cache=True)
                return
            if path.startswith("/icons/"):
                rel = path[len("/icons/"):]
                if rel.startswith("design-cards/"):
                    name = os.path.basename(rel[len("design-cards/"):])
                    fp = os.path.join(HERE, "icons", "design-cards", name)
                else:
                    name = os.path.basename(rel)
                    fp = os.path.join(HERE, "icons", name)
                ext = os.path.splitext(name)[1].lower()
                if ext not in (".png", ".webp", ".jpg", ".jpeg", ".json"):
                    self._json(404, {"ok": False, "error": "not_found"})
                    return
                mime = {".png": "image/png", ".webp": "image/webp",
                        ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                        ".json": "application/json; charset=utf-8"}[ext]
                self._file(fp, mime, cache=True)
                return
            self._json(404, {"ok": False, "error": "not_found"})
        except (ConnectionError, BrokenPipeError):
            self.close_connection = True
        except Exception as exc:
            try:
                self._json(500, {"ok": False, "error": str(exc)})
            except (ConnectionError, BrokenPipeError):
                self.close_connection = True

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        try:
            raw = self._read_post_body(8192)
            if raw is None:
                self._json(413, {"ok": False, "error": "payload_too_large"})
                return
            if not self._local_write_ok():
                self._json(403, {"ok": False, "error": "forbidden"})
                return
            if path == "/api/snapshot/capture":
                from urllib.parse import urlparse, parse_qs
                global _capture_requests
                qs = parse_qs(urlparse(self.path).query)
                refresh = qs.get("terrain", ["0"])[0] == "1"
                trigger = (self.headers.get("X-MaoDieHH-Trigger") or "manual").strip().lower()
                if trigger not in ("manual", "hotkey", "auto"):
                    trigger = "manual"
                with _lock:
                    _capture_requests += 1
                    _capture_requests_by_trigger[trigger] = _capture_requests_by_trigger.get(trigger, 0) + 1
                r = capture_now(refresh_terrain=refresh, trigger=trigger, keep_payload=True)
                if r.get("ok"):
                    payload = r.pop("_payload", None)
                    if payload is not None:
                        # Stream the exact bytes already written to live-latest.json.
                        self._send_parts(200, [b'{"ok":true,"state":', payload, b'}'],
                                         "application/json; charset=utf-8")
                        return
                    self._json(200, r)
                    return
                self._json(500, r)
                return
            if path == "/api/memory/cleanup":
                try:
                    import memory_relief
                    res = memory_relief.run_cleanup(
                        reason="manual", logger=_log, force=True)
                    self._json(200, {"ok": bool(res.get("ok")), "relief": res})
                except Exception as exc:
                    self._json(500, {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)})
                return
            if path == "/api/theme":
                try:
                    body = json.loads(raw.decode("utf8") or "{}")
                    if not isinstance(body, dict):
                        raise ValueError("not_object")
                except Exception:
                    self._json(400, {"ok": False, "error": "bad_json"})
                    return
                if not write_theme(body.get("theme")):
                    self._json(400, {"ok": False, "error": "invalid_theme"})
                    return
                self._json(200, {"ok": True, "theme": body.get("theme")})
                return
            if path == "/api/update/prepare":
                self._json(400, {"ok": False, "error": "MaoDieHH 不提供在线更新，请前往 GitHub Releases 下载新版本"})
                return
            if path == "/api/wildlife":
                self._wildlife(raw.decode("utf8", "replace"))
                return
            if path == "/api/codex/capture":
                self._json(200, codex_capture_now())
                return
            if path == "/api/codex/cache/clear":
                version = self.headers.get("X-MaoDieHH-Codex-Version")
                self._json(200, clear_codex_cache(version))
                return
            if path == "/api/auto":
                try:
                    body = json.loads(raw.decode("utf8") or "{}")
                    if not isinstance(body, dict):
                        raise ValueError("not_object")
                except Exception:
                    self._json(400, {"ok": False, "error": "bad_json"})
                    return
                interval = body.get("interval")
                on = body.get("on")
                if isinstance(on, str):
                    on = on.strip().lower() in ("1", "true", "yes", "on")
                elif not isinstance(on, bool):
                    on = bool(on) if isinstance(on, (int, float)) else False
                result = set_auto(on, interval=interval)
                self._json(200, result)
                return
            if path == "/api/shutdown":
                # Local-only stop control. The custom header prevents a random
                # cross-origin page from stopping the local server via a
                # simple no-preflight POST. Keep the last displayed snapshot
                # and terrain cache so the next launch restores the screen;
                # only transient scan caches are cleared before exit.
                if self.headers.get("X-MaoDieHH-Stop") != "1":
                    self._json(403, {"ok": False, "error": "forbidden"})
                    return
                global _stopping
                _stopping = True
                set_auto(False)
                deadline = time.time() + 12
                while _busy and time.time() < deadline:
                    time.sleep(0.1)
                if _busy:
                    _kill_active_capture_worker()
                    for _ in range(20):
                        if not _busy:
                            break
                        time.sleep(0.1)
                clear_all_caches()
                self._json(200, {"ok": True, "stopping": True, "cache_cleared": True})
                threading.Timer(0.35, lambda: os._exit(0)).start()
                return
            self._json(404, {"ok": False, "error": "not_found"})
        except (ConnectionError, BrokenPipeError):
            self.close_connection = True
        except Exception as exc:
            try:
                self._json(500, {"ok": False, "error": str(exc)})
            except (ConnectionError, BrokenPipeError):
                self.close_connection = True

    def log_message(self, fmt, *args):
        pass


def _port_in_use(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.25)
    try:
        return s.connect_ex(("127.0.0.1", port)) == 0
    finally:
        s.close()


def _replace_existing_server(port):
    """Ask a leftover MaoDieHH resource-map service on our port to shut down cleanly."""
    started = time.time()
    try:
        import urllib.request
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/shutdown", data=b"", method="POST",
            headers={"X-MaoDieHH-Action": "1", "X-MaoDieHH-Stop": "1"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            resp.read()
    except Exception:
        return False
    deadline = started + 8
    while time.time() < deadline:
        if not _port_in_use(port):
            return True
        time.sleep(0.2)
    return False


def _create_server(port):
    try:
        return QuietHTTPServer(("127.0.0.1", port), Handler)
    except OSError:
        if not _replace_existing_server(port):
            raise
        deadline = time.time() + 8
        while True:
            try:
                return QuietHTTPServer(("127.0.0.1", port), Handler)
            except OSError:
                if time.time() >= deadline:
                    raise
                time.sleep(0.25)


def _watch_parent_process():
    """Exit if the launcher that spawned us is gone, so no orphan keeps the port."""
    if os.name != "nt":
        return
    try:
        ppid = os.getppid()
        if ppid <= 0:
            return
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.OpenProcess.restype = ctypes.c_void_p
        k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        k32.WaitForSingleObject.restype = ctypes.c_uint32
        handle = k32.OpenProcess(0x00100000, False, ppid)  # SYNCHRONIZE
        if not handle:
            return
        def _wait():
            try:
                k32.WaitForSingleObject(ctypes.c_void_p(handle), 0xFFFFFFFF)
                os._exit(0)
            except Exception:
                pass
        threading.Thread(target=_wait, daemon=True).start()
    except Exception:
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    server = _create_server(port)
    _cleanup_stale_state_files()
    _watch_parent_process()
    _log(f"MaoDieHH resource map: http://127.0.0.1:{port}/")
    server.serve_forever()
