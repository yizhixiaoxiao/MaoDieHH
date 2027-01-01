"""Read the player's full Codex (万象收藏) progress from a PSS snapshot.

Every tracked entry is a Proto.CodexData object on the managed heap:

  +0x20 detail_ pointer (oneof), +0x34 detailCase_, +0x40 addTotalScore_,
  +0x44 totalObtainedCount_, +0x48 id_, +0x50 unlockTime_

Unlock rule (verified against the live game): an entry is owned when
totalObtainedCount_ > 0 OR unlockTime_ > 0, and for creatures additionally
maxStars_ > 0. isInfoUnlocked_ is always 0 and detail_ exists for every entry,
so neither of them means "unlocked"; addTotalScore_ is non-zero even for
entries the player does not own.

Creature detail (Proto.CodexCreatureData) layout:
  +0x50 isColorVariantObtained_, +0x51 isMaxSizeScale_, +0x54 maxStars_ (0..3)

Outputs (state/):
  codex_progress.json  full progress snapshot for every category
  star_map.json        creature config id -> best stars (history merged)
  codex_variants.json  rainbow / max-size creature ids (history merged)
  codex_objects.json   cached object addresses for the current game process
"""
import datetime
import errno
import json
import os
import struct
import time

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "state")
STAR_PATH = os.path.join(STATE, "star_map.json")
VARIANT_PATH = os.path.join(STATE, "codex_variants.json")
CACHE_PATH = os.path.join(STATE, "codex_objects.json")
PROGRESS_PATH = os.path.join(STATE, "codex_progress.json")
CODEX_CLASS = 38755
CODEX_CREATURE_CLASS = 36663  # Proto.CodexCreatureData
CACHE_VERSION = 4
MAX_STARS = 3

# Proto.CodexData fields
OFF_DETAIL = 0x20
OFF_CASE = 0x34
OFF_SCORE = 0x40
OFF_OBTAINED = 0x44
OFF_ID = 0x48
OFF_UNLOCK_TIME = 0x50
# Proto.CodexCreatureData fields
OFF_COLOR_VARIANT = 0x50
OFF_MAX_SIZE_SCALE = 0x51
OFF_MAX_STARS = 0x54

# detailCase_ -> category key used by the static collection pack
CASE_CATEGORY = {
    1000: "creature",
    1001: "furniture",
    1002: "suite",
    1003: "appearance",
    1004: "cooking",
    1005: "crop",
    1006: "flower",
    1007: "tree",
    1008: "gatherable",
    1009: "material",
}


def _atomic_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def _now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def read_star_map(path):
    """Load persisted progress without silently dropping corrupt entries."""
    with open(path, encoding="utf-8-sig") as f:
        entries = json.load(f)
    if not isinstance(entries, dict):
        raise ValueError("Invalid Codex history")
    for key, value in entries.items():
        if isinstance(value, str) and len(value) == 1 and value in "0123456789":
            value = int(value)  # Older releases wrote string values.
        if type(value) is not int or not 0 <= value <= MAX_STARS:
            raise ValueError("Invalid Codex star count")
        entries[key] = value
    return entries


def _save_progress(out):
    """Merge creature stars into the single history file. Never overwrite unreadable history."""
    try:
        existing = read_star_map(STAR_PATH)
    except FileNotFoundError:
        existing = {}
    except ValueError as exc:
        raise OSError(errno.EIO, "Invalid Codex history", STAR_PATH) from exc
    for key, stars in existing.items():
        out[key] = max(stars, out.get(key, 0))
    _atomic_json(STAR_PATH, out)


def _save_variants(rainbow, max_size):
    """Persist rainbow/max-size unlocks, merging old flags."""
    old_r, old_m = set(), set()
    if os.path.exists(VARIANT_PATH):
        try:
            with open(VARIANT_PATH, encoding="utf-8-sig") as f:
                old = json.load(f)
            old_r = set(str(x) for x in (old.get("rainbow") or []))
            old_m = set(str(x) for x in (old.get("max_size") or []))
        except Exception:
            pass
    data = {
        "rainbow": sorted(old_r | set(rainbow), key=lambda x: int(x) if str(x).isdigit() else 0),
        "max_size": sorted(old_m | set(max_size), key=lambda x: int(x) if str(x).isdigit() else 0),
    }
    _atomic_json(VARIANT_PATH, data)


def _slow_scan(snap, klass):
    """Legacy fallback heap scan for snapshots without find_heap_class."""
    needle = struct.pack("<Q", klass)
    out = []
    for m in snap.regions():
        if not (0x70000000000 <= m["base"] < 0x80000000000):
            continue
        if m["state"] != 0x1000 or (m["protect"] & 0x100):
            continue
        if (m["protect"] & 0xFF) not in (2, 4, 8):
            continue
        for off in range(0, m["size"], 4 * 1024 * 1024):
            base = m["base"] + off
            size = min(4 * 1024 * 1024, m["size"] - off)
            try:
                data = snap.read(base, size)
            except Exception:
                continue
            pos = 0
            while True:
                i = data.find(needle, pos)
                if i < 0:
                    break
                pos = i + 8
                p = base + i
                if p % 8:
                    continue
                try:
                    if snap.u64(p) == klass:
                        out.append(p)
                except Exception:
                    pass
    return out


def _scan_objects(snap, klass):
    """Find every heap object whose first word is the CodexData class pointer."""
    if hasattr(snap, "find_heap_class"):
        return snap.find_heap_class(klass)
    return _slow_scan(snap, klass)


class _Reader:
    """Parse CodexData objects, caching detail-class names by class pointer."""

    def __init__(self, snap, reader, klass):
        self.snap = snap
        self.reader = reader
        self.klass = klass
        self.detail_names = {}

    def entry(self, addr):
        b = self.snap.read(addr, 0x58)
        if struct.unpack_from("<Q", b, 0)[0] != self.klass:
            raise ValueError("stale CodexData object")
        cid = struct.unpack_from("<I", b, OFF_ID)[0]
        if not cid:
            return None
        case = struct.unpack_from("<I", b, OFF_CASE)[0]
        cat = CASE_CATEGORY.get(case, "other")
        detail = struct.unpack_from("<Q", b, OFF_DETAIL)[0]
        stars = 0
        flags = 0
        if detail and cat == "creature":
            try:
                cdp = self.snap.u64(detail)
                dname = self.detail_names.get(cdp)
                if dname is None:
                    dc = self.reader.cls(cdp, False) or {}
                    dname = dc.get("name") or ""
                    self.detail_names[cdp] = dname
                if dname == "CodexCreatureData":
                    db = self.snap.read(detail, 0x58)
                    stars = struct.unpack_from("<I", db, OFF_MAX_STARS)[0]
                    if stars > MAX_STARS:
                        stars = 0
                    if db[OFF_COLOR_VARIANT]:
                        flags |= 1
                    if db[OFF_MAX_SIZE_SCALE]:
                        flags |= 2
            except Exception:
                stars = 0
                flags = 0
        return {
            "id": cid,
            "cat": cat,
            "score": struct.unpack_from("<I", b, OFF_SCORE)[0],
            "obt": struct.unpack_from("<I", b, OFF_OBTAINED)[0],
            "ut": struct.unpack_from("<q", b, OFF_UNLOCK_TIME)[0],
            "stars": stars,
            "flags": flags,
        }


def _is_owned(e):
    return e["obt"] > 0 or e["ut"] > 0 or e["stars"] > 0


def _merge_entry(old, new):
    if old is None:
        return new
    return {
        "id": old["id"],
        "cat": old["cat"] if old["cat"] != "other" else new["cat"],
        "score": max(old["score"], new["score"]),
        "obt": max(old["obt"], new["obt"]),
        "ut": max(old["ut"], new["ut"]),
        "stars": max(old["stars"], new["stars"]),
        "flags": old["flags"] | new["flags"],
    }


def _read_all(snap, reader, klass, addresses):
    r = _Reader(snap, reader, klass)
    entries = {}
    bad = 0
    duplicates = 0
    for addr in addresses:
        try:
            e = r.entry(addr)
        except Exception:
            bad += 1
            continue
        if e is None:
            continue
        key = e["id"]
        if key in entries:
            duplicates += 1
            entries[key] = _merge_entry(entries[key], e)
        else:
            entries[key] = e
    return entries, bad, duplicates


def _summarize(entries):
    """Build the compact progress payload written to codex_progress.json."""
    seen = sorted(entries)
    owned = {}
    counts = {}
    stars = {}
    rainbow = []
    max_size = []
    for cid in seen:
        e = entries[cid]
        c = counts.setdefault(e["cat"], {"seen": 0, "owned": 0})
        c["seen"] += 1
        if _is_owned(e):
            c["owned"] += 1
            if e["flags"]:
                owned[str(cid)] = [e["stars"], e["obt"], e["ut"], e["score"], e["flags"]]
            else:
                owned[str(cid)] = [e["stars"], e["obt"], e["ut"], e["score"]]
        if e["cat"] == "creature":
            stars[str(cid)] = e["stars"]
            if e["flags"] & 1:
                rainbow.append(str(cid))
            if e["flags"] & 2:
                max_size.append(str(cid))
    progress = {
        "version": 1,
        "captured_at": _now(),
        "tracked": len(seen),
        "owned_count": len(owned),
        "counts": counts,
        "seen": seen,
        "owned": owned,
    }
    return progress, stars, rainbow, max_size


def collect(snap, pid=None, scan=False, identity=None, uid=0, reader=None):
    """Read all CodexData objects from a PSS snapshot.

    Returns the fresh {config_id: maxStars} map for compatibility with older
    callers; full progress is persisted to codex_progress.json as well.
    """
    del uid  # single local save: history files are merged by config id only
    if reader is None:
        from runtime_reader import Reader
        reader = Reader(snap)
    klass = reader.klass(CODEX_CLASS)
    if not klass:
        raise RuntimeError("CodexData class not found")

    cache = {}
    if not scan and os.path.exists(CACHE_PATH):
        try:
            with open(CACHE_PATH, encoding="utf8") as f:
                cache = json.load(f)
        except Exception:
            cache = {}

    ident = identity or getattr(snap, "identity", None) or {}
    ident_ok = (cache.get("pid") == pid and
                cache.get("image_path") == ident.get("image_path") and
                cache.get("create_time") == ident.get("create_time"))
    addresses = None
    if (not scan and cache.get("version") == CACHE_VERSION and ident_ok and
            cache.get("class") == CODEX_CLASS and cache.get("objects")):
        addresses = [int(a, 16) for a in cache["objects"]]

    from_cache = addresses is not None
    t0 = time.time()
    if from_cache:
        entries, bad, duplicates = _read_all(snap, reader, klass, addresses)
        # A moved/garbage-collected object invalidates the cached list.
        if bad and bad > max(2, len(addresses) // 50):
            addresses = None
            from_cache = False
    if not from_cache:
        t0 = time.time()
        addresses = _scan_objects(snap, klass)
        entries, bad, duplicates = _read_all(snap, reader, klass, addresses)
        _atomic_json(CACHE_PATH, {
            "version": CACHE_VERSION,
            "pid": pid,
            "image_path": ident.get("image_path"),
            "create_time": ident.get("create_time"),
            "class": CODEX_CLASS,
            "objects": [hex(a) for a in addresses],
        })

    elapsed = round(time.time() - t0, 2)
    progress, stars, rainbow, max_size = _summarize(entries)
    progress.update({
        "objects": len(addresses),
        "cache": from_cache,
        "bad": bad,
        "duplicates": duplicates,
        "seconds": elapsed,
    })
    _atomic_json(PROGRESS_PATH, progress)
    _save_progress(stars)
    try:
        _save_variants(rainbow, max_size)
    except Exception as exc:  # variant history is optional
        print("codex_variant_save_failed", type(exc).__name__, exc, flush=True)

    print("codex_" + ("cache" if from_cache else "scan"),
          "objects", len(addresses), "tracked", progress["tracked"],
          "owned", progress["owned_count"], "bad", bad,
          "duplicates", duplicates, "seconds", elapsed, flush=True)
    # Return only creature star map; keep previous semantics for callers.
    return stars
