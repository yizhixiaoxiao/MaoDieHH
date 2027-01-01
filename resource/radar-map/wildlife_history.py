"""Local wildlife observations. No game access: consume published map data only.
Pure-stdlib JSON storage (bundled runtime has no sqlite3).

只按星球所有者（后端匿名身份键）与到访记录统计，不保存账号/区服明文信息。
"""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import secrets
import time

import wildlife_species

ZONE = timezone(timedelta(hours=8))
CATEGORIES = ("building", "furniture", "flower", "tree", "bush")
VERSION = 4


def _digest(salt, *values):
    raw = json.dumps(values, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    return hashlib.sha256(salt + raw).hexdigest()[:32]


def _number(value):
    text = str(value)
    return text if text.isascii() and text.isdecimal() and 0 < len(text) <= 20 and int(text) > 0 else ""


def landmarks(salt, entities, bounds, height):
    """Prefer stationary, personalised fixtures. Don't key on minerals, terrain
    paint/overlays, account name or a process address. Keep only salted digests.
    A bottom-k sample bounds storage and tolerates small layout edits.
    """
    if not height or len(bounds) != 4 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in bounds):
        raise ValueError("missing terrain")
    groups = {kind: set() for kind in CATEGORIES}
    flowers = set()
    for item in entities:
        kind = item.get("category")
        if kind not in groups:
            continue
        guid, cfg = _number(item.get("guid")), _number(item.get("config_id"))
        pos = item.get("grid_xy") or ()
        if not guid or int(guid) >= 10**15 or not cfg or len(pos) < 2:
            continue
        x, y = pos[:2]
        if not (bounds[0] - 20 <= x <= bounds[2] + 20 and bounds[1] - 20 <= y <= bounds[3] + 20):
            continue
        if kind == "flower":
            flowers.add(_digest(salt, kind, guid, round(x*10), round(y*10))[:20])
        groups[kind].add(_digest(salt, kind, guid, cfg, round(x*10), round(y*10))[:20])
    return {
        "land": _digest(salt, bounds, height),
        "buildings": sorted(groups["building"])[:32],
        "placed": sorted(groups["furniture"])[:48],
        "layout": sorted(groups["furniture"] | flowers)[:80],
        "decor": sorted(groups["furniture"] | groups["flower"])[:80],
        "plants": sorted(groups["tree"] | groups["bush"])[:48],
    }


def _strong(sig):
    return (len(sig["buildings"]) >= 3 and len(sig["placed"]) >= 6 and len(sig["decor"]) >= 16
            and len(sig["plants"]) >= 8)


def _overlap(left, right, key):
    a, b = left[key], right[key]
    if not a and not b:
        return 1.0
    return len(set(a).intersection(b)) / max(len(a), len(b))


def _same_decor(left, right):
    if "layout" in left and "layout" in right:
        return _overlap(left, right, "layout") >= .90
    return (_overlap(left, right, "decor") >= .90 or
            (len(left["buildings"]) >= 8 and len(left["placed"]) >= 24
             and len(left["plants"]) >= 24
             and all(left[k] == right[k] for k in ("buildings", "placed", "plants"))))


def same_island(left, right):
    """Conservative across visits. Similar terrain alone is never proof."""
    return (_strong(left) and _strong(right) and left["land"] == right["land"]
            and _overlap(left, right, "buildings") >= .90
            and _overlap(left, right, "placed") >= .90
            and _same_decor(left, right)
            and _overlap(left, right, "plants") >= .85)


def _continuous(first, now):
    if _strong(first) or _strong(now):
        return same_island(first, now)
    return all(first[k] == now[k] for k in ("land", "buildings", "placed", "layout", "plants"))


class Conflict(Exception):
    """The selected island/visit no longer belongs to this view."""


def _read_table(path):
    try:
        obj = json.loads(path.read_text(encoding="utf-8-sig"))
        return obj if isinstance(obj, dict) else {}
    except (ValueError, OSError):
        return {}


def _world_is_star_sea(world):
    if not isinstance(world, dict):
        return False
    if world.get("star_sea") is True:
        return True
    region = str(world.get("region") or world.get("region_name") or "")
    if "星屿" in region or "星海" in region:
        return True
    try:
        scene = int(world.get("scene_id") or 0)
    except Exception:
        scene = 0
    return bool(scene and scene != 2)


def _planet_label(world):
    if not isinstance(world, dict):
        return "", ""
    mainland = str(world.get("mainland_name") or "").strip()
    owner = str(world.get("owner_name") or "").strip()
    region = str(world.get("region") or world.get("region_name") or "").strip()
    if region == "未知地区":
        region = ""
    if _world_is_star_sea(world):
        who = owner or mainland or "玩家"
        return ("星海-%s" % who)[:64], region[:32]
    if mainland and owner:
        name = "%s-%s" % (mainland, owner)
    else:
        name = mainland or owner
    return name[:64], region[:32]


class History:
    """Called under the server's history lock. Nothing here starts a capture."""

    FILE = "wildlife_history.json"

    def __init__(self, folder):
        self.folder = Path(folder)
        self.path = self.folder / self.FILE
        self.names = None
        self.qualities = None
        self.quality_names = None
        self.pause("empty")

    def pause(self, reason):
        self.reason = reason
        self.sig = self.signature = None
        self.current = None
        self.revision = secrets.token_hex(16)

    # ---------- storage ----------
    def _empty(self):
        return {"version": VERSION, "salt": "", "islands": [], "visits": [], "seen": {},
                "settings": {}, "next_island": 1, "next_visit": 1}

    def _migrate(self, data):
        changed = False
        old_version = int(data.get("version") or 1)
        if old_version != VERSION:
            data["version"] = VERSION
            changed = True
        for isl in data.get("islands") or []:
            if "actor" in isl:
                isl.pop("actor", None)
                changed = True
            if "name" not in isl:
                isl["name"] = ""
                changed = True
            if "region" not in isl:
                isl["region"] = ""
                changed = True
            if "owner_key" not in isl:
                isl["owner_key"] = ""
                changed = True
            if "planet_key" not in isl:
                isl["planet_key"] = ""
                changed = True
        if old_version < 3:
            # 旧版按地形识别会把同一星球拆成多条；先合并同名的旧记录。
            by_name = {}
            for isl in list(data.get("islands") or []):
                nm = str(isl.get("name") or "").strip()
                if not nm or isl.get("owner_key"):
                    continue
                keep = by_name.get(nm)
                if keep is None:
                    by_name[nm] = isl
                    continue
                for v in data.get("visits") or []:
                    if v.get("island") == isl.get("id"):
                        v["island"] = keep.get("id")
                data["islands"] = [x for x in data["islands"] if x.get("id") != isl.get("id")]
                keep["strong"] = max(int(keep.get("strong") or 0), int(isl.get("strong") or 0))
                changed = True
        if old_version < 4:
            # 旧版把星海记录并入了本人星球；尽量将最近地区仍为星海的记录迁出。
            for isl in data.get("islands") or []:
                reg = str(isl.get("region") or "")
                nm = str(isl.get("name") or "")
                if not ("星屿" in reg or "星海" in reg or nm.startswith("星海-")):
                    continue
                owner_key = str(isl.get("owner_key") or "")
                planet_key = str(isl.get("planet_key") or "")
                if owner_key and not owner_key.startswith("sea:"):
                    isl["owner_key"] = "sea:" + owner_key
                    changed = True
                if planet_key and not planet_key.startswith("sea:"):
                    isl["planet_key"] = "sea:" + planet_key
                    changed = True
                if not nm.startswith("星海-"):
                    who = nm.split("-", 1)[-1].strip() if "-" in nm else nm.strip()
                    isl["name"] = ("星海-" + who) if who else "星海"
                    changed = True
        settings = data.setdefault("settings", {})
        if "last_actor" in settings:
            settings.pop("last_actor", None)
            changed = True
        if not settings.get("revision"):
            settings["revision"] = secrets.token_hex(16)
            changed = True
        return changed

    def _load(self):
        if not self.path.is_file():
            return None
        try:
            with open(self.path, encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                return None
            for k, v in self._empty().items():
                data.setdefault(k, v)
            if self._migrate(data):
                try:
                    self._save(data)
                except Exception:
                    pass
            return data
        except Exception:
            return None

    def _save(self, data):
        tmp = self.path.with_name(self.path.name + ".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, self.path)

    def _restore(self):
        # 服务重启后，在第一次新抓取之前也能读取上次活跃到访。
        if self.current is not None:
            return
        data = self._load()
        if not data or not data.get("salt"):
            return
        st = data.get("settings") or {}
        visit = st.get("last_visit")
        if not visit:
            return
        try:
            visit = int(visit)
        except (TypeError, ValueError):
            return
        v = next((x for x in data["visits"] if x["id"] == visit), None)
        if not v:
            return
        isl = next((x for x in data["islands"] if x["id"] == v["island"]), None)
        if not isl:
            return
        self.sig = bytes.fromhex(data["salt"])
        self.current = v["id"]
        self.signature = v.get("signature")
        self.reason = "ready"

    def _validate(self, data, check_signature=True):
        if self.current is None:
            return None
        if not data or not data.get("salt") or data["salt"] != self.sig.hex():
            raise Conflict()
        v = next((x for x in data["visits"] if x["id"] == self.current), None)
        if not v:
            raise Conflict()
        isl = next((x for x in data["islands"] if x["id"] == v["island"]), None)
        if not isl:
            raise Conflict()
        if check_signature and v.get("signature") != self.signature:
            raise Conflict()
        return isl

    def _catalog(self):
        if self.names is None:
            tables = _read_table(self.folder / "terrain_names.json")
            handbook = _read_table(Path(__file__).resolve().parent / "handbook_data.json")
            self.names = {**(handbook.get("item_names") or {}),
                          **tables.get("official_names_by_config", {}),
                          **tables.get("names_by_config", {})}
            self.qualities = _read_table(self.folder / "quality_by_config.json")
            self.quality_names = _read_table(self.folder / "quality_by_name.json")

    # ---------- islands / visits ----------
    @staticmethod
    def _new_island(data, sig, name="", region="", owner_key="", planet_key=""):
        iid = int(data.get("next_island") or 1)
        data["next_island"] = iid + 1
        data["islands"].append({"id": iid, "name": name or "", "region": region or "",
                                "owner_key": owner_key or "", "planet_key": planet_key or "",
                                "signature": sig, "strong": int(_strong(sig))})
        return iid

    def _start(self, data, sig, now, name="", region="", owner_key="", planet_key=""):
        matches = []
        if owner_key:
            for isl in data["islands"]:
                if isl.get("owner_key") == owner_key:
                    matches.append(isl)
                    break
            if not matches and name:
                # 兼容旧版尚未绑定身份键的记录：仅在名称一致时绑定并复用。
                for isl in data["islands"]:
                    if not isl.get("owner_key") and isl.get("name") == name:
                        isl["owner_key"] = owner_key
                        isl["planet_key"] = planet_key or isl.get("planet_key") or ""
                        matches.append(isl)
                        break
        elif name:
            # 极少数抓不到 owner id 的世界：只按当前显示的“星球-用户名”归并。
            for isl in data["islands"]:
                if not isl.get("owner_key") and isl.get("name") == name:
                    matches.append(isl)
                    break
        if len(matches) >= 1:
            island, source = matches[0]["id"], "match"
            matches[0]["signature"] = sig
            matches[0]["strong"] = int(_strong(sig))
            if planet_key:
                matches[0]["planet_key"] = planet_key
        else:
            island = self._new_island(data, sig, name, region, owner_key, planet_key)
            source = "new" if owner_key else ("new" if _strong(sig) else "separate")
        vid = int(data.get("next_visit") or 1)
        data["next_visit"] = vid + 1
        data["visits"].append({"id": vid, "island": island, "first_at": now, "last_at": now,
                               "samples": 0, "source": source, "signature": sig,
                               "visible": 0, "skipped": 0})
        return vid

    def record(self, state, candidate, terrain):
        if not (state.get("capture_analysis") or {}).get("schema_ok") is True:
            self.pause("uncertain")
            return
        if not candidate or not candidate.get("ready") or not candidate.get("hash"):
            self.pause("uncertain")
            return
        bounds = terrain.get("island_bounds") or []
        height = terrain.get("grid_heights_b64")
        if not height or len(bounds) != 4:
            self.pause("uncertain")
            return
        self._catalog()
        items, skipped = wildlife_species.observe(state, bounds, self.qualities,
                                                   self.names, self.quality_names)
        now = int(time.time())
        data = self._load()
        if data is None:
            if self.path.is_file():
                # 文件损坏时保留备份，避免直接覆盖。
                try:
                    self.path.replace(self.path.with_name(self.path.name + ".broken"))
                except Exception:
                    pass
            data = self._empty()
        if not data.get("salt"):
            data["salt"] = secrets.token_hex(16)
        salt = bytes.fromhex(data["salt"])
        if not self.sig:
            self.sig = salt
        sig = landmarks(salt, state["entities"], bounds, height)
        world = ((state.get("extras") or {}).get("world") or {})
        star_sea = _world_is_star_sea(world)
        planet_name, region = _planet_label(world)
        owner_key = str(world.get("owner_key") or "")
        planet_key = str(world.get("planet_key") or "")
        if star_sea:
            # 星海使用独立身份命名空间，避免与本人星球合并。
            owner_key = ("sea:" + owner_key) if owner_key else ""
            planet_key = ("sea:" + planet_key) if planet_key else ""
        valid_current = self.current is not None
        if valid_current:
            try:
                self._validate(data, check_signature=not bool(owner_key))
            except Conflict:
                valid_current = False
                self.current = None
        same_owner = False
        if valid_current and owner_key:
            cv = next((x for x in data["visits"] if x["id"] == self.current), None)
            ci = next((x for x in data["islands"] if cv and x["id"] == cv.get("island")), None)
            same_owner = bool(ci and ci.get("owner_key") == owner_key)
        if owner_key:
            # 同一所有者即视为同一星球，不再依赖地形/装修签名。
            new = not (valid_current and same_owner)
        else:
            new = (not valid_current or self.signature is None
                   or not _continuous(self.signature, sig))
        visit = self._start(data, sig, now, planet_name, region, owner_key, planet_key) if new else self.current
        isl = next(x for x in data["islands"] if x["id"] == next(v for v in data["visits"] if v["id"] == visit)["island"])
        if planet_name:
            isl["name"] = planet_name
        if region:
            isl["region"] = region
        if owner_key:
            isl["owner_key"] = owner_key
        if planet_key:
            isl["planet_key"] = planet_key
        v = next(x for x in data["visits"] if x["id"] == visit)
        v["last_at"] = now
        v["samples"] = int(v.get("samples") or 0) + 1
        v["visible"] = len(items)
        v["skipped"] = skipped
        if not new:
            v["signature"] = sig
        bucket = data["seen"].setdefault(str(visit), {})
        baseline = 1 if new else 0
        for it in items:
            token = _digest(salt, it["kind"], it["id"], it["config"])
            old = bucket.get(token)
            if old is None:
                bucket[token] = [it["kind"], it["config"], it["star"], it["quality"], now, baseline]
            else:
                if old[2] == "unknown" and it["star"] != "unknown":
                    old[2] = it["star"]
                if old[3] == "unknown" and it["quality"] != "unknown":
                    old[3] = it["quality"]
        settings = data.setdefault("settings", {})
        settings["last_visit"] = visit
        settings["revision"] = secrets.token_hex(16)
        self._save(data)
        self.sig = salt
        self.signature = sig
        self.current = visit
        self.revision = settings["revision"]
        self.reason = "ready"
        return visit

    # ---------- reporting ----------
    def report(self, island=0, visit=0, span="all", start=0, end=0, region=""):
        result = {"status": self.reason, "current": self.current, "revision": self.revision}
        data = self._load()
        if data is None:
            return result
        settings = data.get("settings") or {}
        result["revision"] = settings.get("revision") or self.revision or secrets.token_hex(16)
        if not data.get("islands"):
            result["status"] = "empty"
            return result
        if span not in ("all", "today", "week"):
            raise ValueError("span")
        if not self.current:
            self._restore()
            result["current"] = self.current
        current = self.current or 0
        active_island = 0
        if current:
            cv = next((x for x in data["visits"] if x["id"] == current), None)
            if cv:
                active_island = cv["island"]
        if not active_island:
            lv = settings.get("last_visit")
            try:
                lv = int(lv)
            except (TypeError, ValueError):
                lv = 0
            v = next((x for x in data["visits"] if x["id"] == lv), None)
            if v:
                active_island = v["island"]
        region = str(region or "").strip()
        islands = []
        for isl in data["islands"]:
            vs = [v for v in data["visits"] if v["island"] == isl["id"]]
            if not vs:
                continue
            islands.append({"id": isl["id"], "name": isl.get("name") or "",
                            "region": isl.get("region") or "",
                            "strong": isl.get("strong") or 0,
                            "last_at": max(v["last_at"] for v in vs), "visits": len(vs)})
        islands.sort(key=lambda x: (x["last_at"], x["id"]), reverse=True)
        unknown_region = region == "__unknown__"
        eligible = [x for x in islands if (not region or (not x["region"] if unknown_region else x["region"] == region))]
        chosen = int(island or 0)
        if chosen and not any(i["id"] == chosen for i in eligible):
            chosen = 0
        if not chosen:
            if region:
                chosen = active_island if (active_island and any(i["id"] == active_island for i in eligible)) else (eligible[0]["id"] if eligible else 0)
            elif active_island and any(i["id"] == active_island for i in eligible):
                chosen = active_island
            elif eligible:
                chosen = eligible[0]["id"]
            else:
                chosen = active_island or (islands[0]["id"] if islands else 0)
        if not chosen:
            result.update(island=0, visit=0, active_island=active_island,
                          islands=islands, visits=[], counts=[], span=span,
                          start=int(start or 0), end=int(end or 0), region=region)
            return result
        visits = [{"id": v["id"], "first_at": v["first_at"], "last_at": v["last_at"],
                   "samples": v.get("samples") or 0, "source": v.get("source") or "",
                   "visible": v.get("visible") or 0, "skipped": v.get("skipped") or 0}
                  for v in data["visits"] if v["island"] == chosen]
        visits.sort(key=lambda x: x["id"], reverse=True)
        if visit and not any(v["id"] == visit for v in visits):
            visit = 0
        now_z = datetime.now(ZONE)
        game_date = (now_z - timedelta(hours=6)).date()
        day_start = datetime(game_date.year, game_date.month, game_date.day, 6, 0, 0, tzinfo=ZONE)
        span_cut = {"all": 0, "today": int(day_start.timestamp()),
                    "week": int((day_start - timedelta(days=6)).timestamp())}[span]
        start = int(start or 0)
        end = int(end or 0)
        lower = max(span_cut, start) if start else span_cut
        target_visits = [v for v in visits if (not visit or v["id"] == visit)]
        first = {}
        star_visit = {}
        quality_visit = {}
        # Aggregate tokens from visits whose [first_at, last_at] interval
        # intersects the requested window. Filtering each token by its first
        # observation timestamp dropped species seen again in a later visit.
        for v in sorted(target_visits, key=lambda x: x["id"]):
            v_first = int(v.get("first_at") or 0)
            v_last = int(v.get("last_at") or 0)
            if v_last < lower:
                continue
            if end and v_first > end:
                continue
            vid = v["id"]
            for token, rec in (data["seen"].get(str(vid)) or {}).items():
                kind, config, star, quality, first_at, baseline = rec
                if token not in first:
                    first[token] = (vid, kind, config, star, quality, first_at, baseline)
                    if star != "unknown":
                        star_visit[token] = (vid, star)
                    if quality != "unknown":
                        quality_visit[token] = (vid, quality)
                else:
                    if token not in star_visit and star != "unknown":
                        star_visit[token] = (vid, star)
                    if token not in quality_visit and quality != "unknown":
                        quality_visit[token] = (vid, quality)
        groups = {}
        for token, (vid, kind, config, star, quality, first_at, baseline) in first.items():
            final_star = star_visit.get(token, (vid, star))[1] or "unknown"
            final_quality = quality_visit.get(token, (vid, quality))[1] or "unknown"
            key = (kind, config, final_star, final_quality, 1 - baseline)
            groups[key] = groups.get(key, 0) + 1
        counts = [{"kind": k[0], "config": k[1], "star": k[2], "quality": k[3],
                   "fresh": k[4], "n": n}
                  for k, n in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2], kv[0][3], kv[0][4]))]
        result.update(status="ready" if self.reason == "empty" else self.reason,
                      island=chosen, visit=visit, active_island=active_island,
                      islands=islands, visits=visits, counts=counts, span=span,
                      start=start, end=end, region=region)
        return result

    # ---------- manual edits ----------
    def edit(self, body):
        data = self._load()
        if data is None:
            raise Conflict()
        rev = (data.get("settings") or {}).get("revision")
        if not rev or body.get("revision") != rev:
            raise Conflict()
        item = body.get("island")
        if type(item) is not int or item <= 0:
            raise ValueError("bad island")
        def owned(key):
            return next((x for x in data["islands"] if x["id"] == key), None)
        if not owned(item):
            raise Conflict()
        action = body.get("action")
        if action == "delete":
            targets = {x["id"] for x in data["visits"] if x["island"] == item}
            data["islands"] = [x for x in data["islands"] if x["id"] != item]
            data["visits"] = [x for x in data["visits"] if x["island"] != item]
            for vid in targets:
                data["seen"].pop(str(vid), None)
            st = data.setdefault("settings", {})
            if st.get("last_visit") in targets:
                st["last_visit"] = 0
            if self.current in targets:
                self.current = None
                self.signature = None
            st["revision"] = secrets.token_hex(16)
            self._save(data)
            self.revision = st["revision"]
            return {"island": 0, "deleted": item}
        if action == "rename":
            name = body.get("name")
            if not (isinstance(name, str) and 1 <= len(name.strip()) <= 64 and name.isprintable()):
                raise ValueError("name")
            owned(item)["name"] = name.strip()
            target = item
        elif action == "move":
            visit, target = body.get("visit"), body.get("target")
            if type(visit) is not int or type(target) is not int or target < 0 or target == item:
                raise ValueError("bad visit")
            v = next((x for x in data["visits"] if x["id"] == visit and x["island"] == item), None)
            if not v or (target and not owned(target)):
                raise Conflict()
            if not target:
                target = self._new_island(data, v.get("signature") or {},
                                          (owned(item) or {}).get("name") or "",
                                          (owned(item) or {}).get("region") or "")
            v["island"] = target
            v["source"] = "manual"
            remaining = [x for x in data["visits"] if x["island"] == item]
            if not remaining:
                data["islands"] = [x for x in data["islands"] if x["id"] != item]
            else:
                cur = owned(item)
                if cur is not None and not any(x.get("signature") == cur.get("signature") for x in remaining):
                    remaining.sort(key=lambda x: x["id"])
                    ref = remaining[-1].get("signature") or {}
                    cur["signature"] = ref
                    cur["strong"] = int(_strong(ref))
        else:
            raise ValueError("unknown action")
        st = data.setdefault("settings", {})
        st["revision"] = secrets.token_hex(16)
        self._save(data)
        self.revision = st["revision"]
        return {"island": target}
