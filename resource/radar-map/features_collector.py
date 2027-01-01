"""Additional read-only snapshot features (album / habitat / star express /
blueprints / museum), adapted from PTPLGuide's collector for Petit-map.

All reads go through the frozen PSS snapshot; optional captures never raise.
Side files written to state/:
  album.json             photo album index + local file availability
  habitat.json           player habitat progress + placed sites
  star_express.json      Star Express / 星订单 state and accepted orders
  blueprints.json        player NewBlueprintData (星蓝图 templates)
  museum.json            best-effort 万礼馆 / Gallery data
"""
from __future__ import annotations

import datetime
import gzip
import json
import os
import struct
import time

import pss_extras as pe

STATE = pe.STATE

FEATURE_FILES = {
    "album": "album.json",
    "habitat": "habitat.json",
    "star_express": "star_express.json",
    "blueprints": "blueprints.json",
    "museum": "museum.json",
}

_TYPE_MAP = None

# schema names scanned in one pass
_TARGET_TYPES = {
    "album_manager": "miHoYo.HYG.Album.AlbumManager",
    "album_photo": "miHoYo.HYG.Album.AlbumPhoto",
    "star_rsp": "Proto.StarExpressGetDataRsp",
    "star_notify": "Proto.StarExpressGetDataNotify",
    "star_pull_rsp": "Proto.StarExpressPullOrdersRsp",
    "star_pull_notify": "Proto.StarExpressPullOrdersNotify",
    "star_player_order": "Proto.PlayerExpressOrderInfo",
    "star_order": "Proto.ExpressOrderInfo",
    "star_history": "Proto.PlayerStarExpressHistoryInfo",
    "star_state": "Proto.StarExpressDeliveryState",
    "star_client": "miHoYo.HYG.StarExpressOrderClientData",
    "star_tracking": "miHoYo.HYG.StarExpressTrackingData",
    "star_npc_tracking": "miHoYo.HYG.StarExpressNpcTrackingNodeInfo",
    "hab_player_list": "Proto.PlayerHabitatAllDataNotify",
    "hab_player_info": "Proto.PlayerHabitatInfo",
    "hab_player": "Proto.PlayerHabitatData",
    "hab_architect": "Proto.PlayerHabitatArchitectData",
    "hab_scene_info": "Proto.SceneHabitatInfo",
    "hab_scene": "Proto.SceneHabitatData",
    "hab_site": "Proto.HabitatSiteData",
    "bp_data": "Proto.NewBlueprintData",
    # 万礼馆 / Gallery candidates
    "museum_data": "Proto.MuseumDataNotify",
    "museum_donate_notify": "Proto.MuseumDonateItemNotify",
    "museum_donate": "Proto.MuseumDonate",
    "museum_donated_item": "Proto.DonatedItem",
    "museum_sync": "Proto.SyncMuseumAchievementDataNotify",
    "museum_souvenir": "Proto.MuseumSouvenirDataNotify",
    "museum_souvenir_slot": "Proto.SouvenirShopSlotInfo",
    "museum_achievement": "Proto.MuseumAchievement",
    "gallery_module": "miHoYo.HYG.GalleryModule",
    "gallery_resident": "miHoYo.HYG.GalleryFishResidentSnapshot",
    "gallery_fish_tank": "miHoYo.HYG.GalleryFishTankMono",
    "gallery_insect_tank": "miHoYo.HYG.GalleryInsectTankMono",
    "gallery_fish_adapter": "miHoYo.HYG.GalleryFishTankV2Adapter",
    "gallery_creature_tank": "GalleryCreatureTank",
    "gallery_beach_tank": "GalleryBeachCreatureTankMono",
    "scene_creature_tank": "Proto.SceneCreatureTankCompData",
    "scene_creature_tank_inst": "Proto.SceneCreatureTankInstance",
    "creature_tank_info": "Proto.CreatureTankInfo",
    "creature_tank_creature": "Proto.CreatureTankCreatureData",
    "item_tank_ext": "Proto.ItemCreatureTankExtension",
}

_MUSEUM_KEYS = [k for k in _TARGET_TYPES if k.startswith(("museum_", "gallery_", "scene_creature", "creature_tank", "item_tank"))]


def _atomic_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def _now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def _load_type_map():
    global _TYPE_MAP
    if _TYPE_MAP is not None:
        return _TYPE_MAP
    out = {}
    try:
        with gzip.open(os.path.join(STATE, "schema-types.json.gz"), "rt", encoding="utf8") as f:
            rows = json.load(f)
        for row in rows:
            ns = row.get("namespace") or ""
            name = row.get("name") or ""
            full = (ns + "." + name) if ns else name
            out[full] = int(row["type_index"])
            if name:
                out.setdefault(name, int(row["type_index"]))
    except Exception as exc:
        print("features_schema_failed", type(exc).__name__, exc, flush=True)
    _TYPE_MAP = out
    return out


def prewarm_class_ptrs(reader):
    names = _load_type_map()
    out = []
    for full in _TARGET_TYPES.values():
        idx = names.get(full) or names.get(full.lstrip(".")) or names.get(full.split(".")[-1])
        kp = pe._class_ptr(reader, idx) if idx else 0
        if kp and kp not in out:
            out.append(kp)
    return out


def _iso_from_ts(ts):
    try:
        ts = float(ts)
        if ts > 1e11:  # milliseconds (some ids use epoch ms)
            ts /= 1000.0
        if ts <= 0:
            return ""
        return datetime.datetime.fromtimestamp(ts).isoformat(timespec="seconds")
    except Exception:
        return ""


def _repeated_any_kind(snap, r, ptr, max_items=600):
    """Read a Google.Protobuf RepeatedField<T>.

    Returns (stride, values): stride is 8 for pointer elements, 4 for uint32
    elements, or 0 when ptr is not a repeated field.
    """
    if not ptr:
        return 0, []
    try:
        kp = snap.u64(ptr)
        fs = pe._fields(r, kp)
        arr_off = cnt_off = None
        for f in fs:
            nm = str(f.get("name") or "")
            off = int(f.get("offset") or 0)
            if arr_off is None and nm in ("array", "_items", "items", "values", "_array", "_values"):
                arr_off = off
            if cnt_off is None and nm in ("count", "_count", "_size", "size"):
                cnt_off = off
        if arr_off is None or cnt_off is None:
            return 0, []
        cnt = pe._i32(snap, ptr, cnt_off, 0)
        arr = pe._u64(snap, ptr, arr_off)
        if cnt <= 0 or cnt > 20000 or not arr:
            return 0, []
        stride, _ = pe._array_info(snap, r, arr)
        n = min(cnt, max_items)
        if stride == 8:
            raw = snap.read(arr + 0x20, n * 8)
            return stride, list(struct.unpack("<" + "Q" * n, raw))
        if stride == 4:
            raw = snap.read(arr + 0x20, n * 4)
            return stride, list(struct.unpack("<" + "I" * n, raw))
    except Exception:
        pass
    return 0, []


def _repeated_any(snap, r, ptr, max_items=600):
    return _repeated_any_kind(snap, r, ptr, max_items)[1]


def _rep_count(snap, r, ptr):
    if not ptr:
        return 0
    try:
        kp = snap.u64(ptr)
        for f in pe._fields(r, kp):
            if str(f.get("name") or "") in ("count", "_count", "_size", "size"):
                c = pe._i32(snap, ptr, int(f.get("offset") or 0), 0)
                return max(0, c)
    except Exception:
        pass
    return 0


def _get_objs(snap, hits, kp, valid=None):
    out = []
    for a in hits.get(kp, []) if isinstance(hits, dict) else (hits or []):
        try:
            if snap.u64(a) != kp:
                continue
            if valid is not None and not valid(a):
                continue
            out.append(a)
        except Exception:
            pass
    return out


# ------------------------------------------------------------------ album

def _collect_album(snap, r, kps, hits):
    t0 = time.perf_counter()
    mgr_kp = kps.get("album_manager")
    managers = _get_objs(snap, hits, mgr_kp) if mgr_kp else []
    dict_off = pe._foff(r, mgr_kp, "_photoDataDic", 0x50) if mgr_kp else 0x50
    best_dict = []
    best_mgr = None
    for m in managers:
        try:
            ptr = snap.u64(m + dict_off)
            ent = pe._dict_entries(snap, r, ptr, 2000) if ptr else []
            if len(ent) > len(best_dict):
                best_dict, best_mgr = ent, m
        except Exception:
            continue
    if not best_dict:
        photo_kp = kps.get("album_photo")
        photos_addr = _get_objs(snap, hits, photo_kp) if photo_kp else []
    else:
        photos_addr = [v for _, v in best_dict if v]

    photos = {}
    for addr in photos_addr:
        try:
            v = pe._scrape_fields(snap, r, addr)
            pid = int(v.get("photoId") or 0)
            path = str(v.get("photoPath") or "")
            if pid < 100000000000 or not path:
                continue
            low = path.replace("\\", "/").lower()
            if not low.endswith((".cache", ".jpg", ".jpeg", ".png", ".webp")):
                continue
            if "phdata" not in low:
                continue
            photos[pid] = (addr, v)
        except Exception:
            continue

    rows = []
    counts = {"local": 0, "shared": 0, "task": 0, "favorite": 0, "files_found": 0, "thumb_found": 0}
    for pid, (_, v) in photos.items():
        path = str(v.get("photoPath") or "").replace("\\", "/")
        thumb = str(v.get("photoThumbnailPath") or "").replace("\\", "/")
        local = bool(v.get("isLocalOrigin"))
        is_task = bool(v.get("taskId")) or bool(v.get("taskPhotoIndex"))
        kind = "task" if is_task else ("local" if local else "shared")
        counts[kind] += 1
        if v.get("isFavorite"):
            counts["favorite"] += 1
        exists = os.path.isfile(path)
        t_exists = bool(thumb) and os.path.isfile(thumb)
        up = os.path.splitext(path)[0] + ".up" if path.lower().endswith(".cache") else ""
        u_exists = bool(up) and os.path.isfile(up)
        size = os.path.getsize(path) if exists else 0
        t_size = os.path.getsize(thumb) if t_exists else 0
        u_size = os.path.getsize(up) if u_exists else 0
        if exists:
            counts["files_found"] += 1
        if t_exists:
            counts["thumb_found"] += 1
        rows.append({
            "photo_id": pid,
            "kind": kind,
            "is_local": local,
            "is_favorite": bool(v.get("isFavorite")),
            "owner_uid": int(v.get("ownerUid") or 0),
            "task_id": int(v.get("taskId") or 0),
            "task_photo_index": int(v.get("taskPhotoIndex") or 0),
            "comment": str(v.get("photoComment") or ""),
            "comment_npc_id": int(v.get("photoCommentNpcId") or 0),
            "created_at": _iso_from_ts(pid),
            "path": path,
            "thumb_path": thumb,
            "up_path": up,
            "exists": exists,
            "size": size,
            "thumb_exists": t_exists,
            "thumb_size": t_size,
            "up_exists": u_exists,
            "up_size": u_size,
        })
    rows.sort(key=lambda x: x["photo_id"], reverse=True)
    mgr_vals = pe._scrape_fields(snap, r, best_mgr) if best_mgr else {}
    out = {
        "captured_at": _now(),
        "available": bool(rows),
        "counts": {
            "total": len(rows),
            **counts,
            "manager": {
                "local": mgr_vals.get("localPhotoCount"),
                "shared": mgr_vals.get("sharedPhotoCount"),
                "task": mgr_vals.get("taskPhotoCount"),
                "cloud": mgr_vals.get("cloudPhotoCount"),
            } if mgr_vals else None,
        },
        "photos": rows,
        "seconds": round(time.perf_counter() - t0, 3),
    }
    if not rows:
        out["reason"] = "no_album_objects"
    return out


# ----------------------------------------------------------------- habitat

_HAB_MIN, _HAB_MAX = 1000, 9999


def _collect_habitat(snap, r, kps, hits):
    t0 = time.perf_counter()
    p_kp = kps.get("hab_player")
    by_cfg = {}
    for a in _get_objs(snap, hits, p_kp) if p_kp else []:
        try:
            v = pe._scrape_fields(snap, r, a)
            cid = int(v.get("configId") or 0)
            if not (_HAB_MIN <= cid <= _HAB_MAX) or "isRewardClaimed" not in v:
                continue
            row = {
                "config_id": cid,
                "creature_unlocked": bool(v.get("isCreatureUnlocked")),
                "reward_claimed": bool(v.get("isRewardClaimed")),
                "restore_ts": int(v.get("restoreTime") or 0),
            }
            old = by_cfg.get(cid)
            if old is None or (row["restore_ts"], row["reward_claimed"], row["creature_unlocked"]) > (
                    old["restore_ts"], old["reward_claimed"], old["creature_unlocked"]):
                by_cfg[cid] = row
        except Exception:
            continue

    s_kp = kps.get("hab_scene")
    site_off = pe._foff(r, s_kp, "siteData_", 0x30) if s_kp else 0x30
    item_off = pe._foff(r, s_kp, "itemsIndexList_", 0x20) if s_kp else 0x20
    cond_off = pe._foff(r, s_kp, "conditionsIndexList_", 0x28) if s_kp else 0x28
    placed = {}
    for a in _get_objs(snap, hits, s_kp) if s_kp else []:
        try:
            v = pe._scrape_fields(snap, r, a)
            cid = int(v.get("configId") or 0)
            if not (_HAB_MIN <= cid <= _HAB_MAX) or not ("isRestored" in v):
                continue
            site = {}
            sp = snap.u64(a + site_off) if site_off is not None else 0
            if sp:
                site = pe._scrape_fields(snap, r, sp)
                try:
                    site = {k: int(site[k]) for k in ("width", "height", "leftBottomX", "leftBottomZ", "dir") if k in site}
                except Exception:
                    pass
            items = _repeated_any(snap, r, snap.u64(a + item_off)) if item_off is not None else []
            conds = _repeated_any(snap, r, snap.u64(a + cond_off)) if cond_off is not None else []
            row = {
                "config_id": cid,
                "is_restored": bool(v.get("isRestored")),
                "site": site,
                "items": items[:80],
                "conditions": conds[:80],
            }
            old = placed.get(cid)
            if old is None or (row["is_restored"], len(row["items"]), len(row["conditions"])) > (
                    old["is_restored"], len(old["items"]), len(old["conditions"])):
                placed[cid] = row
        except Exception:
            continue

    arch_kp = kps.get("hab_architect")
    arch_best = {"total_stars": 0, "claimed_levels": []}
    cl_off = pe._foff(r, arch_kp, "claimedLevelList_", 0x20) if arch_kp else 0x20
    for a in _get_objs(snap, hits, arch_kp) if arch_kp else []:
        try:
            v = pe._scrape_fields(snap, r, a)
            lv = _repeated_any(snap, r, snap.u64(a + cl_off)) if cl_off is not None else []
            lv = sorted(int(x) for x in lv if isinstance(x, int))
            ts = int(v.get("totalStars") or 0)
            if (ts, len(lv)) > (arch_best["total_stars"], len(arch_best["claimed_levels"])):
                arch_best = {"total_stars": ts, "claimed_levels": lv}
        except Exception:
            continue

    rows = []
    all_ids = sorted(set(by_cfg) | set(placed))
    for cid in all_ids:
        p = by_cfg.get(cid)
        s = placed.get(cid)
        rows.append({
            "config_id": cid,
            "discovered": p is not None,
            "creature_unlocked": bool(p and p["creature_unlocked"]),
            "reward_claimed": bool(p and p["reward_claimed"]),
            "restore_ts": int(p["restore_ts"]) if p else 0,
            "restore_at": _iso_from_ts(p["restore_ts"]) if p and p["restore_ts"] else "",
            "placed": s is not None,
            "is_restored": bool(s and s["is_restored"]),
            "site": s["site"] if s else {},
            "item_count": len(s["items"]) if s else 0,
            "items": s["items"] if s else [],
            "conditions": s["conditions"] if s else [],
        })
    out = {
        "captured_at": _now(),
        "available": bool(rows),
        "counts": {
            "known": len(by_cfg),
            "placed": len(placed),
            "restored": sum(1 for x in placed.values() if x["is_restored"]),
            "creature_unlocked": sum(1 for x in by_cfg.values() if x["creature_unlocked"]),
            "reward_claimed": sum(1 for x in by_cfg.values() if x["reward_claimed"]),
        },
        "architect": arch_best,
        "habitats": rows,
        "seconds": round(time.perf_counter() - t0, 3),
    }
    if not rows:
        out["reason"] = "no_habitat_objects"
    return out


# --------------------------------------------------------------- star express

def _star_order(snap, r, addr):
    try:
        v = pe._scrape_fields(snap, r, addr)
        kp = snap.u64(addr)
        off = pe._foff(r, kp, "order_", 0x20)
        if off is not None:
            sub = snap.u64(addr + off)
            if sub:
                ov = pe._scrape_fields(snap, r, sub)
                if ov:
                    v["order"] = ov
        return v
    except Exception:
        return {}


def _star_payload(snap, r, kps, addr, is_notify=False):
    kp = snap.u64(addr)
    v = pe._scrape_fields(snap, r, addr)
    out = {
        "retcode": v.get("retcode", 0),
        "daily_accept_count": int(v.get("dailyAcceptCount") or 0),
        "rider_level": int(v.get("riderLevel") or 0),
        "next_refresh_raw": int(v.get("nextRefreshTimeSeconds") or 0),
        "accepted": [],
        "claimed_levels": [],
        "cancel_cooldown": [],
        "history": {},
        "state": {},
    }
    for key, fld, default in (
        ("accepted", "acceptedOrderList_", 0x28 if is_notify else 0x30),
        ("claimed_levels", "claimedRiderRewardLevelList_", 0x20),
        ("cancel_cooldown", "cancelOrderCooldownEndTimeList_", 0x38),
    ):
        off = pe._foff(r, kp, fld, default)
        lst = _repeated_any(snap, r, snap.u64(addr + off)) if off is not None else []
        if key == "accepted":
            out[key] = [_star_order(snap, r, p) for p in lst if isinstance(p, int) and p]
        else:
            out[key] = sorted(int(x) for x in lst if isinstance(x, int))
    for key, fld, default in (("history", "history_", 0x28), ("state", "state_", 0x48)):
        off = pe._foff(r, kp, fld, default)
        sub = snap.u64(addr + off) if off is not None else 0
        if sub:
            out[key] = pe._scrape_fields(snap, r, sub)
    return out


def _star_score(p):
    return (len(p.get("accepted") or []) * 100 + int(p.get("rider_level") or 0) * 10 +
            int(p.get("daily_accept_count") or 0) * 10 + len(p.get("claimed_levels") or []) * 10 +
            len(p.get("cancel_cooldown") or []) + (5 if p.get("history") else 0) +
            (5 if p.get("state") else 0) + (5 if p.get("next_refresh_raw") else 0))


def _enum_i32(snap, r, addr, kp, name):
    try:
        off = pe._foff(r, kp, name)
        if off is None:
            return 0
        return int.from_bytes(snap.read(addr + off, 4), "little", signed=True)
    except Exception:
        return 0


def _star_client_row(snap, r, addr, kp=None):
    try:
        v = pe._scrape_fields(snap, r, addr)
        oid = int(v.get("OrderId") or 0)
        if oid <= 0:
            return None
        if not kp:
            kp = snap.u64(addr)
        start = int(v.get("StartTime") or 0)
        dur = int(v.get("Duration") or 0)
        return {
            "order_id": oid,
            "order_id_str": str(oid),
            "planet_name": str(v.get("PlanetName") or ""),
            "start_time": start,
            "start_at": _iso_from_ts(start) if start else "",
            "extra_fee": int(v.get("ExtraFee") or 0),
            "order_level": int(v.get("OrderLevel") or 0),
            "target_config_id": int(v.get("TargetConfigId") or 0),
            "reward": int(v.get("Reward") or 0),
            "owner_uid": int(v.get("OwnerUid") or 0),
            "complete_time": int(v.get("CompleteTime") or 0),
            "complete_at": _iso_from_ts(int(v.get("CompleteTime") or 0)) if int(v.get("CompleteTime") or 0) else "",
            "npc_id": int(v.get("NpcId") or 0),
            "status_raw": _enum_i32(snap, r, addr, kp, "Status"),
            "is_submitting": bool(v.get("IsSubmitting")),
            "rule_id": int(v.get("RuleId") or 0),
            "duration": dur,
            "type_raw": _enum_i32(snap, r, addr, kp, "Type"),
            "expire_ts": start + dur * 60 if start and dur else 0,
        }
    except Exception:
        return None


def _collect_star_client_orders(snap, r, kps, hits):
    """Read live StarExpressOrderClientData objects (available/accepted orders)."""
    kp = kps.get("star_client")
    rows = []
    for addr in _get_objs(snap, hits, kp) if kp else []:
        row = _star_client_row(snap, r, addr, kp)
        if row:
            rows.append(row)
    return rows


def _collect_star_tracking_ids(snap, r, kps, hits):
    ids = set()
    for key, field in (("star_tracking", "OrderId"), ("star_npc_tracking", "StarExpressOrderId")):
        kp = kps.get(key)
        for addr in _get_objs(snap, hits, kp) if kp else []:
            try:
                v = pe._scrape_fields(snap, r, addr)
                oid = int(v.get(field) or v.get("orderId") or 0)
                if oid > 0:
                    ids.add(oid)
            except Exception:
                continue
    return ids


_STAR_PROFILE_SYMBOL = 0xb49edac426af2930
_STAR_LEVEL_THRESHOLDS = (0, 4, 10, 16, 25, 34, 46, 58)


def _find_star_profile_class(snap, r):
    for kp in getattr(r, "classes", ()):
        try:
            if kp and snap.u64(kp + 0xd0) == _STAR_PROFILE_SYMBOL:
                return kp
        except Exception:
            continue
    for kp in getattr(r, "classes", ()):
        try:
            if not kp:
                continue
            fs = pe._fields(r, kp)
            n = sum(1 for f in fs if "Dictionary`2<uint64,miHoYo.HYG.StarExpressOrderClientData>" in str(f.get("type_name") or ""))
            if n >= 3 and any(f.get("type_name") == "int32" for f in fs) and any(f.get("type_name") == "uint32" for f in fs):
                return kp
        except Exception:
            continue
    return 0


def _star_dict_pairs(snap, r, ptr):
    out = []
    if not ptr:
        return out
    try:
        kp = snap.u64(ptr)
        fs = pe._fields(r, kp)
        fo = {str(f.get("name") or ""): int(f.get("offset") or 0) for f in fs if not f.get("is_static")}
        arr = snap.u64(ptr + fo.get("_entries", 24))
        cnt = pe._i32(snap, ptr, fo.get("_count", 32))
        if cnt <= 0 or cnt > 5000 or not arr:
            return out
        stride, _ = pe._array_info(snap, r, arr)
        if stride < 24 or stride > 128:
            return out
        raw = snap.read(arr + 0x20, min(cnt, 200) * stride)
        for i in range(min(cnt, 200)):
            ent = raw[i * stride:(i + 1) * stride]
            if len(ent) < stride or struct.unpack_from("<i", ent, 0)[0] < 0:
                continue
            key = struct.unpack_from("<Q", ent, 8)[0]
            val = struct.unpack_from("<Q", ent, 16)[0] if stride >= 24 else 0
            if key > 0:
                out.append((int(key), int(val)))
    except Exception:
        pass
    return out


def _star_dict_order_ids(snap, r, ptr):
    return [k for k, _v in _star_dict_pairs(snap, r, ptr)]


def _collect_star_profile(snap, r):
    try:
        kp = _find_star_profile_class(snap, r)
        if not kp:
            return None
        hits = snap.scan_heap_classes([kp]).get(kp) or []
        best = None
        for a in hits[:8]:
            try:
                if snap.u64(a) != kp:
                    continue
                def i32(off):
                    return struct.unpack("<i", snap.read(a + off, 4))[0]
                def u32(off):
                    return struct.unpack("<I", snap.read(a + off, 4))[0]
                total_count = i32(100)
                if not total_count:
                    total_count = u32(108)
                claimed = []
                try:
                    claimed = sorted(int(x) for x in pe._hashset_u32(snap, r, snap.u64(a + 40), 100))
                except Exception:
                    claimed = []
                avail_ids = set()
                avail_rows = []
                for off in (32, 48):
                    try:
                        pairs = _star_dict_pairs(snap, r, snap.u64(a + off))
                        for k, v in pairs:
                            avail_ids.add(k)
                            if v:
                                row = _star_client_row(snap, r, v)
                                if row:
                                    avail_rows.append(row)
                    except Exception:
                        pass
                prof = {
                    "available_client_rows": avail_rows,
                    "rider_level": u32(92),
                    "total_finish_count": int(total_count),
                    "total_money": i32(116),
                    "daily_accept_count": u32(120),
                    "universe_count": i32(88),
                    "next_refresh_ts": u32(112),
                    "claimed_levels": claimed,
                    "available_order_ids": sorted(avail_ids),
                }
                score = (prof["rider_level"] * 10000 + prof["total_finish_count"] * 100 +
                         min(prof["total_money"], 999999) + len(avail_ids) * 1000)
                if best is None or score > best[0]:
                    best = (score, prof)
            except Exception:
                continue
        return best[1] if best else None
    except Exception:
        return None


def _star_order_earn_money(o):
    reward = int(o.get("reward") or 0)
    fee = int(o.get("extra_fee") or 0)
    start = int(o.get("start_time") or 0)
    dur = int(o.get("duration") or 0)
    comp = int(o.get("complete_time") or 0)
    if comp and start and dur and comp > start + dur * 60:
        fee //= 2
    return reward + fee


def _star_daily_max(level):
    return 2 if int(level or 0) == 1 else 3


def _star_next_level_remaining(level, total_count):
    lv = int(level or 0)
    total = int(total_count or 0)
    if lv >= 8 or lv <= 0:
        return 0
    nxt = _STAR_LEVEL_THRESHOLDS[lv] if lv < len(_STAR_LEVEL_THRESHOLDS) else 0
    return max(0, int(nxt) - total)


def _collect_star_express(snap, r, kps, hits, game_time=0, now_ts=None):
    t0 = time.perf_counter()
    cands = []
    for tkey, notify in (("star_rsp", False), ("star_notify", True)):
        kp = kps.get(tkey)
        for a in _get_objs(snap, hits, kp) if kp else []:
            try:
                cands.append(_star_payload(snap, r, kps, a, is_notify=notify))
            except Exception:
                continue
    avail = []
    for tkey in ("star_pull_rsp", "star_pull_notify"):
        kp = kps.get(tkey)
        for a in _get_objs(snap, hits, kp) if kp else []:
            try:
                v = pe._scrape_fields(snap, r, a)
                kp_a = snap.u64(a)
                ords = []
                for fld in ("orderList_", "orders_", "acceptedOrderList_"):
                    off = pe._foff(r, kp_a, fld)
                    if off is None:
                        continue
                    lst = _repeated_any(snap, r, snap.u64(a + off))
                    if lst:
                        ords = [_star_order(snap, r, p) for p in lst if isinstance(p, int) and p]
                        break
                avail.append({"scalars": v, "orders": ords})
            except Exception:
                continue
    best = max(cands, key=_star_score) if cands else None
    if best is None:
        best = {"retcode": 0, "daily_accept_count": 0, "rider_level": 0, "next_refresh_raw": 0,
                "accepted": [], "claimed_levels": [], "cancel_cooldown": [], "history": {}, "state": {}}
    profile = _collect_star_profile(snap, r)
    raw_client = _collect_star_client_orders(snap, r, kps, hits)
    profile_rows = (profile or {}).get("available_client_rows") or []
    if profile_rows:
        # 档案字典直接持有当前可接订单对象；即使界面未打开导致独立对象未被堆扫描命中，也能恢复订单。
        seen_rows = {(int(x["order_id"]), int(x.get("complete_time") or 0), int(x.get("start_time") or 0)) for x in raw_client}
        for row in profile_rows:
            sig = (int(row["order_id"]), int(row.get("complete_time") or 0), int(row.get("start_time") or 0))
            if sig not in seen_rows:
                raw_client.append(row)
                seen_rows.add(sig)
    tracking_ids = _collect_star_tracking_ids(snap, r, kps, hits)
    # ClientData 在堆上会残留旧副本：按 OrderId 合并，只要存在已完成副本就视为已完成订单。
    grouped = {}
    for row in raw_client:
        grouped.setdefault(row["order_id"], []).append(row)
    client_orders = []
    completed_ids = set()
    for oid, rows in grouped.items():
        completed_rows = [r for r in rows if r["complete_time"]]
        if completed_rows:
            completed_ids.add(oid)
            # Keep a completed copy even if an older/incomplete duplicate has a
            # later StartTime; daily stats and reward totals depend on it.
            client_orders.append(max(completed_rows, key=lambda r: (r["start_time"], r["complete_time"])))
        else:
            client_orders.append(max(rows, key=lambda r: (r["start_time"], r["complete_time"])))
    client_orders = sorted(client_orders, key=lambda x: (x["start_time"], x["order_id"]), reverse=True)
    now = int(now_ts if now_ts is not None else time.time())
    ref_now = int(game_time) if game_time else now
    def _not_expired(o):
        try:
            exp = int(o.get("expire_ts") or 0)
        except Exception:
            exp = 0
        return not (exp > 0 and ref_now > 0 and exp <= ref_now)
    profile_ids = set(int(x) for x in ((profile or {}).get("available_order_ids") or []))
    profile_valid = bool(profile and (
        int(profile.get("rider_level") or 0) > 0
        or int(profile.get("total_finish_count") or 0) > 0
        or int(profile.get("total_money") or 0) > 0
        or int(profile.get("next_refresh_ts") or 0) > 0
        or profile_ids
    ))
    has_data = bool(profile_valid or _star_score(best) > 0
                    or any(int(x.get("daily_accept_count") or 0) or int(x.get("rider_level") or 0) for x in cands))

    def _open_order(o):
        return (
            not o.get("complete_time") and not o.get("is_submitting")
            and int(o.get("status_raw") or 0) == 0
            and int(o["order_id"]) not in completed_ids
            and int(o["order_id"]) not in tracking_ids
            and _not_expired(o)
        )
    if profile_valid:
        # The profile dictionaries are authoritative for the current order list;
        # an empty list must not resurrect stale heap orders from a past refresh.
        available_orders = [o for o in client_orders if int(o["order_id"]) in profile_ids and _open_order(o)]
    else:
        # 仅保留“能接到的订单”：无完成记录、未提交、未过期，也不在已接配送追踪中的订单。
        available_orders = [o for o in client_orders if _open_order(o)]
    raw_next = int(best.get("next_refresh_raw") or 0)
    prof_next = int((profile or {}).get("next_refresh_ts") or 0)
    if prof_next > 1000000000:
        next_ts = prof_next
    elif raw_next > 1000000000:
        next_ts = raw_next
    elif raw_next > 0:
        next_ts = (int(game_time) if game_time else now) + raw_next
    else:
        next_ts = 0
    if profile_valid:
        level = int(profile.get("rider_level") or 0)
        total_finish = int(profile.get("total_finish_count") or 0)
        total_money = int(profile.get("total_money") or 0)
        daily_accept = int(profile.get("daily_accept_count") or 0)
        universe_count = int(profile.get("universe_count") or 0)
        claimed_levels = profile.get("claimed_levels") or []
        history = {"universeCount": universe_count, "totalMoney": total_money, "totalCount": total_finish}
    else:
        hist0 = best.get("history") or {}
        level = int(best.get("rider_level") or 0)
        total_finish = int(hist0.get("totalCount") or hist0.get("total_count") or 0)
        total_money = int(hist0.get("totalMoney") or hist0.get("total_money") or 0)
        daily_accept = int(best.get("daily_accept_count") or 0)
        universe_count = 0
        claimed_levels = best.get("claimed_levels") or []
        history = hist0
    if not client_orders and profile:
        prev = None
        try:
            with open(os.path.join(STATE, FEATURE_FILES["star_express"]), encoding="utf8") as f:
                prev = json.load(f)
        except Exception:
            prev = None
        if isinstance(prev, dict):
            prev_next = int(prev.get("next_refresh_ts") or 0)
            same_cycle = bool(next_ts and prev_next == next_ts and now < next_ts)
            same_progress = (
                int(prev.get("rider_level") or 0) == level
                and int(prev.get("total_finish_count") or 0) == total_finish
                and int(prev.get("total_money") or 0) == total_money
            )
            if same_cycle and same_progress:
                prev_client = [o for o in (prev.get("client_orders") or [])
                               if isinstance(o, dict) and int(o.get("order_id") or 0) > 0]
                prev_avail = [o for o in (prev.get("available_client_orders") or [])
                              if isinstance(o, dict) and int(o.get("order_id") or 0) > 0]
                if prev_client or prev_avail:
                    client_orders = sorted(prev_client, key=lambda x: (int(x.get("start_time") or 0), int(x.get("order_id") or 0)), reverse=True)
                    if not client_orders:
                        client_orders = sorted(prev_avail, key=lambda x: (int(x.get("start_time") or 0), int(x.get("order_id") or 0)), reverse=True)
                    for x in (prev.get("completed_order_ids") or []):
                        try:
                            completed_ids.add(int(x))
                        except Exception:
                            pass
                    if profile_valid:
                        available_orders = [o for o in client_orders if int(o["order_id"]) in profile_ids and _open_order(o)]
                        if not available_orders:
                            available_orders = [o for o in prev_avail if int(o["order_id"]) in profile_ids and _open_order(o)]
                    else:
                        available_orders = [o for o in (prev_avail or client_orders) if _open_order(o)]
    day_start, day_end = pe._game_day_bounds(ref_now)
    completed_today = [
        o for o in client_orders
        if int(o.get("complete_time") or 0) > 0
        and day_start <= int(o.get("complete_time") or 0) < day_end
    ]
    daily_finish = len(completed_today)
    today_money = sum(_star_order_earn_money(o) for o in completed_today)
    daily_accept = max(daily_accept, daily_finish)
    daily_max = _star_daily_max(level)
    available_orders.sort(key=lambda o: (
        -(int(o.get("reward") or 0) + int(o.get("extra_fee") or 0)),
        -int(o.get("start_time") or 0), int(o.get("order_id") or 0)))
    out = {
        "captured_at": _now(),
        "available": bool(profile_valid or cands or client_orders),
        "has_data": bool(has_data),
        "rider_level": level,
        "rider_max_level": 8,
        "next_level_remaining": _star_next_level_remaining(level, total_finish),
        "daily_finish_count": daily_finish,
        "daily_max_count": daily_max,
        "daily_accept_count": daily_accept,
        "total_finish_count": total_finish,
        "today_money": today_money,
        "total_money": total_money,
        "universe_count": universe_count,
        "next_refresh_ts": next_ts,
        "next_refresh_at": _iso_from_ts(next_ts) if next_ts else "",
        "next_refresh_in": max(0, next_ts - now) if next_ts else 0,
        "accepted_orders": best.get("accepted") or [],
        "available_orders": avail,
        "client_orders": client_orders,
        "available_client_orders": available_orders,
        "completed_order_ids": sorted(completed_ids),
        "tracked_order_ids": sorted(tracking_ids),
        "claimed_levels": claimed_levels,
        "cancel_cooldown": best.get("cancel_cooldown") or [],
        "history": history,
        "state": best.get("state") or {},
        "seconds": round(time.perf_counter() - t0, 3),
    }
    if not has_data:
        out["reason"] = "star_express_state_empty"
    return out


# --------------------------------------------------------------- blueprints

def _bp_entity_info(snap, r, addr):
    try:
        v = pe._scrape_fields(snap, r, addr)
        cfg = int(v.get("configId") or 0)
        if cfg <= 0:
            return None
        cnt = int(v.get("count") or 0)
        x = z = None
        dr = 0
        kp = snap.u64(addr)
        loc_off = _foff_any(r, kp, ("location",), None)
        if loc_off is not None:
            lp = snap.u64(addr + loc_off)
            if lp:
                lkp = snap.u64(lp)
                det_off = _foff_any(r, lkp, ("detail",), None)
                if det_off is not None:
                    dp = snap.u64(lp + det_off)
                    if dp:
                        dv = pe._scrape_fields(snap, r, dp)
                        if "x" in dv or "z" in dv:
                            x = int(dv.get("x") or 0)
                            z = int(dv.get("z") or 0)
                            dr = int(dv.get("dir") or 0)
        return {
            "config_id": cfg,
            "count": cnt if cnt > 1 else 1,
            "scene_type": int(v.get("sceneType") or 0),
            "color_id": int(v.get("colorId") or 0),
            "x": x, "z": z, "dir": dr,
        }
    except Exception:
        return None


def _collect_blueprints(snap, r, kps, hits, uid=0):
    t0 = time.perf_counter()
    kp = kps.get("bp_data")
    by_guid = {}
    ent_off = pe._foff(r, kp, "entityList_", 0x40) if kp else 0x40
    for a in _get_objs(snap, hits, kp) if kp else []:
        try:
            v = pe._scrape_fields(snap, r, a)
            guid = int(v.get("bpGuid") or 0)
            name = str(v.get("name") or "").strip()
            creator_uid = int(v.get("creatorUid") or 0)
            if guid <= 0 or not name or creator_uid <= 0:
                continue
            el = snap.u64(a + ent_off) if ent_off is not None else 0
            ent_ptrs = _repeated_any(snap, r, el, 240) if el else []
            item_counts = {}
            xs, zs = [], []
            for p in ent_ptrs:
                if not isinstance(p, int) or not p:
                    continue
                info = _bp_entity_info(snap, r, p)
                if not info:
                    continue
                cid = info["config_id"]
                item_counts[cid] = item_counts.get(cid, 0) + info["count"]
                if info["x"] is not None and info["z"] is not None:
                    xs.append(info["x"])
                    zs.append(info["z"])
            items = [{"config_id": cid, "count": cnt}
                     for cid, cnt in sorted(item_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
            w = int(v.get("width") or 0)
            h = int(v.get("height") or 0)
            if not (w > 0 and h > 0) and xs and zs:
                w = max(xs) - min(xs) + 1
                h = max(zs) - min(zs) + 1
            creator_name = ""
            for key in ("creatorName", "authorName", "creatorNickname", "nickname"):
                if v.get(key):
                    creator_name = str(v.get(key)).strip()
                    break
            if not creator_name:
                ri_off = _foff_any(r, kp, ("reviewInfo",), None)
                if ri_off is not None:
                    rp = snap.u64(a + ri_off)
                    if rp:
                        try:
                            rv = pe._scrape_fields(snap, r, rp)
                            for key in ("creatorName", "authorName", "creatorNickname", "nickname"):
                                if rv.get(key):
                                    creator_name = str(rv.get(key)).strip()
                                    break
                        except Exception:
                            pass
            ts = int(v.get("createTimestamp") or 0)
            row = {
                "bp_guid": guid,
                "name": name,
                "share_code": str(v.get("bpShareCode") or ""),
                "image_key": str(v.get("imageKey") or ""),
                "creator_uid": creator_uid,
                "creator_name": creator_name,
                "is_own": bool(uid and int(creator_uid) == int(uid)),
                "entity_count": len(ent_ptrs),
                "items": items,
                "width": w,
                "height": h,
                "footprint": {"width": w, "height": h, "cells": (w * h) if (w > 0 and h > 0) else 0},
                "copy_count": int(v.get("copyCount") or 0),
                "like_count": int(v.get("likeCount") or 0),
                "is_copied": bool(v.get("isCopied")),
                "is_origin_deleted": bool(v.get("isOriginDeleted")),
                "create_ts": ts,
                "created_at": _iso_from_ts(ts),
                "author_bp_guid": int(v.get("authorBpGuid") or 0),
            }
            old = by_guid.get(guid)
            if old is None or (row["entity_count"], row["create_ts"]) > (old["entity_count"], old["create_ts"]):
                by_guid[guid] = row
        except Exception:
            continue
    rows = sorted(by_guid.values(), key=lambda x: (x["create_ts"], x["bp_guid"]), reverse=True)
    out = {
        "captured_at": _now(),
        "available": bool(rows),
        "counts": {
            "total": len(rows),
            "entities": sum(x["entity_count"] for x in rows),
            "copied": sum(1 for x in rows if x["is_copied"]),
            "own": sum(1 for x in rows if x.get("is_own")),
            "collected": sum(1 for x in rows if not x.get("is_own")),
        },
        "blueprints": rows,
        "seconds": round(time.perf_counter() - t0, 3),
    }
    if not rows:
        out["reason"] = "no_blueprint_objects"
    return out


# ------------------------------------------------------------------- museum

_SCALAR_TYPES = {
    "string", "System.String", "bool", "System.Boolean",
    "uint64", "System.UInt64", "int64", "System.Int64",
    "uint32", "uint16", "byte", "char", "System.UInt32", "System.UInt16", "System.Byte",
    "int32", "int16", "sbyte", "System.Int32", "System.Int16", "System.SByte",
    "single", "double", "System.Single", "System.Double",
}


def _safe_scalars(snap, r, addr):
    out = {}
    try:
        raw = pe._scrape_fields(snap, r, addr)
        for k, v in raw.items():
            if isinstance(v, str):
                out[k] = v[:200]
            else:
                out[k] = v
    except Exception:
        pass
    return out


def _dump_obj(snap, r, addr, depth=0, max_depth=2, max_items=30):
    """Best-effort recursive field dump of an unknown Proto/class object."""
    try:
        kp = snap.u64(addr)
        cls = r.cls(kp, False) or {}
        out = {"class": cls.get("name") or "", "fields": _safe_scalars(snap, r, addr)}
    except Exception:
        return None
    if depth >= max_depth:
        return out
    nested = {}
    try:
        fields = pe._fields(r, kp)
    except Exception:
        fields = []
    for f in fields:
        if f.get("is_static"):
            continue
        name = str(f.get("name") or "").strip("_<>")
        if not name or "k__BackingField" in str(f.get("name") or ""):
            continue
        tn = str(f.get("type_name") or "")
        if tn in _SCALAR_TYPES:
            continue
        off = int(f.get("offset") or 0)
        if not off:
            continue
        try:
            val = snap.u64(addr + off)
        except Exception:
            continue
        if not val:
            continue
        try:
            # RepeatedField / List container
            stride, vals = _repeated_any_kind(snap, r, val, max_items=max_items)
            if stride == 8:
                items = []
                for p in vals[:max_items]:
                    if not p:
                        continue
                    items.append(_dump_obj(snap, r, p, depth + 1, max_depth, max_items))
                nested[name] = items
                continue
            if stride == 4:
                nested[name] = vals[:max_items]
                continue
            # Dictionary-like container
            try:
                dval_kp = snap.u64(val)
                dcls = r.cls(dval_kp, False) or {}
                dname = dcls.get("name") or ""
                if "Dictionary" in dname:
                    ent = pe._dict_entries(snap, r, val, max_items=max_items)
                    items = []
                    for k, v in ent:
                        if v and (v > 0x10000):
                            try:
                                sub = _dump_obj(snap, r, v, depth + 1, max_depth, max_items)
                                if sub:
                                    items.append({"key": k, "value": sub})
                                    continue
                            except Exception:
                                pass
                        items.append({"key": k, "value": v})
                    if items:
                        nested[name] = items
                    continue
            except Exception:
                pass
            # Single nested message pointer
            try:
                ckp = snap.u64(val)
                ccls = r.cls(ckp, False) or {}
                cname = ccls.get("name") or ""
                cns = ccls.get("namespace") or ""
                if cname and (cns.startswith("Proto") or cns.startswith("miHoYo") or cns.startswith("GameModules") or
                              cname.startswith(("Museum", "Gallery", "Donate", "Exhibit", "CreatureTank", "Fish"))):
                    sub = _dump_obj(snap, r, val, depth + 1, max_depth, max_items)
                    if sub:
                        nested[name] = sub
            except Exception:
                pass
        except Exception:
            continue
    if nested:
        out["nested"] = nested
    return out


def _proto_list_ptrs(snap, r, ptr, max_items=200):
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        for f in pe._fields(r, kp):
            nm = str(f.get("name") or "").strip("_").lower()
            if nm not in ("list", "items", "values", "array", "data"):
                continue
            fv = snap.u64(ptr + int(f.get("offset") or 0))
            if not fv:
                continue
            stride, vals = _repeated_any_kind(snap, r, fv, max_items)
            if stride == 8 and vals:
                return vals
            vals = pe._list_ptrs(snap, r, fv, max_items)
            if vals:
                return vals
    except Exception:
        pass
    try:
        return _repeated_any(snap, r, ptr, max_items)
    except Exception:
        return []


def _foff_any(r, kp, names, default=None):
    try:
        for f in pe._fields(r, kp):
            if f.get("is_static"):
                continue
            nm = str(f.get("name") or "").strip("_<>")
            if nm in names:
                return int(f.get("offset") or 0)
    except Exception:
        pass
    return default


def _read_size_scale(snap, r, addr, off_cache):
    try:
        kp = snap.u64(addr)
        if kp not in off_cache:
            off_cache[kp] = _foff_any(r, kp, ("sizeScale",), None)
        off = off_cache[kp]
        if off is None:
            return 0.0
        val = struct.unpack("<d", snap.read(addr + off, 8))[0]
        return round(val, 4) if val == val and abs(val) != float("inf") else 0.0
    except Exception:
        return 0.0


def _donated_star(scale):
    try:
        v = float(scale or 0)
    except (TypeError, ValueError):
        return 0
    if not (v > 0) or v == float("inf"):
        return 0
    if v >= 90:
        return 3
    if v >= 30:
        return 2
    return 1


def _collect_museum(snap, r, kps, hits):
    """Read 万礼馆 / Gallery donated creature data from GalleryModule/Museum objects."""
    t0 = time.perf_counter()
    donated = {}
    size_offsets = {}
    display_cubes = []
    exhibits = []
    gallery_scalars = {}
    achievement_rows = []
    raw_counts = {}

    # 1) GalleryModule.donatedItems dictionary (authoritative, includes item config id,
    #    color variant and donation timestamp for every donated creature).
    gkp = kps.get("gallery_module")
    galleries = _get_objs(snap, hits, gkp) if gkp else []
    best = None
    for a in galleries:
        try:
            ptr = snap.u64(a + (_foff_any(r, gkp, ("donatedItems", "donatedItemDic", "donateItems"), 0) or 0))
            ent = pe._dict_entries(snap, r, ptr, 1000) if ptr else []
            if not ent and ptr:
                ent = pe._proto_dict_entries(snap, r, ptr, 1000)
            if best is None or len(ent) > len(best[1]):
                best = (a, ent)
        except Exception:
            continue
    if best:
        a, ent = best
        gallery_scalars = _safe_scalars(snap, r, a)
        raw_counts["gallery_donated_entries"] = len(ent)
        for key, val in ent:
            try:
                if not val:
                    continue
                f = _safe_scalars(snap, r, val)
                cfg = int(f.get("itemCfgId") or f.get("itemId") or f.get("configId") or key or 0)
                if cfg <= 0:
                    continue
                ts = int(f.get("timestamp") or 0)
                scale = _read_size_scale(snap, r, val, size_offsets)
                old = donated.get(cfg)
                if old is None or ts >= old.get("timestamp", 0):
                    donated[cfg] = {
                        "config_id": cfg,
                        "color_variant": int(f.get("colorVariantId") or 0),
                        "size_scale": scale,
                        "star": _donated_star(scale),
                        "timestamp": ts,
                        "donated_at": _iso_from_ts(ts / 1000.0 if ts > 1e11 else ts) if ts else "",
                    }
            except Exception:
                continue
        # GalleryDisplayCube dictionary: only special display cubes (8 entries), not real cabinets.
        try:
            dptr = snap.u64(a + (_foff_any(r, gkp, ("GalleryDisplayCube", "galleryDisplayCube"), 0) or 0))
            for key, val in (pe._dict_entries(snap, r, dptr, 64) if dptr else []):
                if val:
                    display_cubes.append({"slot": int(key), "config_id": int(val)})
        except Exception:
            pass
        # _cachedExhibitLookUpDic: real cabinet layout
        #   interactId -> area -> slot -> ExhibitInfo{itemCfgId, displayGuidList}
        try:
            eptr = snap.u64(a + (_foff_any(r, gkp, ("_cachedExhibitLookUpDic", "cachedExhibitLookUpDic"), 0) or 0))
            for gid, d1 in pe._dict_entries(snap, r, eptr, 200) if eptr else []:
                if not d1:
                    continue
                for area, d2 in pe._dict_entries(snap, r, d1, 100):
                    if not d2:
                        continue
                    for slot, obj in pe._dict_entries(snap, r, d2, 100):
                        if not obj:
                            continue
                        try:
                            info = _safe_scalars(snap, r, obj)
                            cfg = int(info.get("itemCfgId") or 0)
                            if cfg <= 0:
                                continue
                            guid_ptr = snap.u64(obj + (_foff_any(r, snap.u64(obj), ("displayGuidList",), 16) or 16))
                            guids = _repeated_any(snap, r, guid_ptr, 8) if guid_ptr else []
                            exhibits.append({
                                "gallery_id": int(gid),
                                "area": int(area),
                                "slot": int(slot),
                                "config_id": cfg,
                                "guid_count": len(guids),
                            })
                        except Exception:
                            continue
        except Exception as exc:
            raw_counts["exhibits_error"] = repr(exc)

    # 2) Fallback: DonatedItem objects directly.
    if not donated:
        dkp = kps.get("museum_donated_item")
        for a in _get_objs(snap, hits, dkp) if dkp else []:
            try:
                f = _safe_scalars(snap, r, a)
                cfg = int(f.get("itemCfgId") or f.get("itemId") or 0)
                if cfg <= 0:
                    continue
                ts = int(f.get("timestamp") or 0)
                scale = _read_size_scale(snap, r, a, size_offsets)
                old = donated.get(cfg)
                if old is None or ts >= old.get("timestamp", 0):
                    donated[cfg] = {
                        "config_id": cfg,
                        "color_variant": int(f.get("colorVariantId") or 0),
                        "size_scale": scale,
                        "star": _donated_star(scale),
                        "timestamp": ts,
                        "donated_at": _iso_from_ts(ts / 1000.0 if ts > 1e11 else ts) if ts else "",
                    }
            except Exception:
                continue

    # 2.5) 万礼馆纪念品兑换（万象礼券）列表
    exchange_slots = {}
    exchange_token_id = 0
    if best:
        a_g, _ent_g = best
        try:
            sp_off = _foff_any(r, gkp, ("_allSouvenirItemInfos", "allSouvenirItemInfos"), 304)
            sp = snap.u64(a_g + sp_off) if sp_off is not None else 0
            for _gid, lp in (pe._dict_entries(snap, r, sp, 64) if sp else []):
                if not lp:
                    continue
                for p in _proto_list_ptrs(snap, r, lp, 200):
                    if not isinstance(p, int) or not p:
                        continue
                    try:
                        f = _safe_scalars(snap, r, p)
                        sid = int(f.get("sellingItemId") or f.get("sellingItemID") or 0)
                        price = int(f.get("price") or 0)
                        if sid <= 0 or price <= 0:
                            continue
                        slot_id = int(f.get("slotId") or 0)
                        token_id = int(f.get("tokenId") or 0)
                        if token_id > 0:
                            exchange_token_id = token_id
                        key = (slot_id, sid)
                        if key in exchange_slots:
                            continue
                        exchange_slots[key] = {
                            "slot_id": slot_id,
                            "group_id": int(f.get("groupId") or 0),
                            "price": price,
                            "token_id": token_id,
                            "item_count": max(1, int(f.get("itemCount") or 1)),
                            "is_purchased": bool(f.get("isPurchased")),
                            "selling_item_id": sid,
                        }
                    except Exception:
                        continue
        except Exception:
            pass
    if not exchange_slots:
        skp = kps.get("museum_souvenir_slot")
        for p in _get_objs(snap, hits, skp) if skp else []:
            try:
                f = _safe_scalars(snap, r, p)
                sid = int(f.get("sellingItemId") or 0)
                price = int(f.get("price") or 0)
                if sid <= 0 or price <= 0:
                    continue
                slot_id = int(f.get("slotId") or 0)
                token_id = int(f.get("tokenId") or 0)
                if token_id > 0:
                    exchange_token_id = token_id
                exchange_slots[(slot_id, sid)] = {
                    "slot_id": slot_id,
                    "group_id": int(f.get("groupId") or 0),
                    "price": price,
                    "token_id": token_id,
                    "item_count": max(1, int(f.get("itemCount") or 1)),
                    "is_purchased": bool(f.get("isPurchased")),
                    "selling_item_id": sid,
                }
            except Exception:
                continue
    exchange_slots = sorted(exchange_slots.values(), key=lambda x: (x["slot_id"], x["selling_item_id"]))
    if not exchange_token_id:
        for x in exchange_slots:
            if x.get("token_id"):
                exchange_token_id = x["token_id"]
                break
    if not exchange_token_id:
        exchange_token_id = 200005

    # 3) Museum achievements
    akp = kps.get("museum_achievement")
    by_ach = {}
    for a in _get_objs(snap, hits, akp) if akp else []:
        try:
            f = _safe_scalars(snap, r, a)
            aid = int(f.get("achievementId") or 0)
            if not aid:
                continue
            row = {
                "achievement_id": aid,
                "is_finish": bool(f.get("isFinish")),
                "is_unlock": bool(f.get("isUnlock")),
                "timestamp": int(f.get("timestamp") or 0),
            }
            old = by_ach.get(aid)
            if old is None or (row["is_finish"], row["is_unlock"], row["timestamp"]) > (
                    old["is_finish"], old["is_unlock"], old["timestamp"]):
                by_ach[aid] = row
        except Exception:
            continue
    achievement_rows = sorted(by_ach.values(), key=lambda x: x["achievement_id"])

    if isinstance(gallery_scalars, dict):
        gallery_scalars.pop("museumOwnerId", None)
    items = sorted(donated.values(), key=lambda x: x["config_id"])
    exhibits.sort(key=lambda x: (x["gallery_id"], x["area"], x["slot"]))
    placed_cfgs = sorted({x["config_id"] for x in exhibits})
    exhibits_by_cfg = {str(cfg): [] for cfg in placed_cfgs}
    for ex in exhibits:
        exhibits_by_cfg[str(ex["config_id"])].append({
            "gallery_id": ex["gallery_id"], "area": ex["area"], "slot": ex["slot"],
        })
    out = {
        "captured_at": _now(),
        "available": bool(items or gallery_scalars or achievement_rows),
        "counts": {
            "total": len(items),
            "color_variant": sum(1 for x in items if x.get("color_variant")),
            "display_cubes": len(display_cubes),
            "exhibit_slots": len(exhibits),
            "exhibited_species": len(placed_cfgs),
            "achievements": sum(1 for x in achievement_rows if x["is_finish"]),
            **raw_counts,
        },
        "museum": gallery_scalars,
        "exchange_slots": exchange_slots,
        "exchange_token_id": exchange_token_id,
        "donated_items": items,
        "exhibits": exhibits,
        "exhibits_by_cfg": exhibits_by_cfg,
        "display_cubes": sorted(display_cubes, key=lambda x: x["slot"]),
        "achievements": achievement_rows,
        "seconds": round(time.perf_counter() - t0, 3),
    }
    if not items:
        out["reason"] = "no_museum_donated_items"
    return out


# ------------------------------------------------------------------ collect

def collect(snap, reader, uid=0, game_time=0, write=True, foreign_world=False):
    """Collect all feature files; never raises. Returns the dict of results.

    In a foreign world only map-related data is updated by the caller; every
    personal feature file keeps its last own-world contents.
    """
    t0 = time.perf_counter()
    results = {}
    if foreign_world:
        for key in ("album", "habitat", "star_express", "blueprints", "museum"):
            prev = None
            try:
                with open(os.path.join(STATE, FEATURE_FILES[key]), encoding="utf8") as f:
                    prev = json.load(f)
            except Exception:
                prev = None
            results[key] = prev if isinstance(prev, dict) and prev else {"available": False, "reason": "foreign_world"}
            print("features_keep_own_world", key, flush=True)
        results["seconds"] = round(time.perf_counter() - t0, 2)
        return results
    scan_failed = False
    try:
        names = _load_type_map()
        kps = {}
        for key, full in _TARGET_TYPES.items():
            idx = names.get(full) or names.get(full.lstrip(".")) or names.get(full.split(".")[-1])
            kp = pe._class_ptr(reader, idx) if idx else 0
            if kp:
                kps[key] = kp
        hits = snap.scan_heap_classes(list(kps.values()), return_stats=True)
        if isinstance(hits, tuple):
            hits, stats = hits
            print("features_scan", len(kps), "classes", stats, flush=True)
    except Exception as exc:
        print("features_scan_failed", type(exc).__name__, exc, flush=True)
        kps, hits = {}, {}
        scan_failed = True
    if scan_failed:
        # A failed heap scan must not overwrite previously captured feature files.
        for key in ("album", "habitat", "star_express", "blueprints", "museum"):
            prev = None
            try:
                with open(os.path.join(STATE, FEATURE_FILES[key]), encoding="utf8") as f:
                    prev = json.load(f)
            except Exception:
                prev = None
            results[key] = prev if isinstance(prev, dict) and prev else {"available": False, "reason": "features_scan_failed"}
        results["seconds"] = round(time.perf_counter() - t0, 2)
        return results

    for key, fn in (
        ("album", lambda: _collect_album(snap, reader, kps, hits)),
        ("habitat", lambda: _collect_habitat(snap, reader, kps, hits)),
        ("star_express", lambda: _collect_star_express(snap, reader, kps, hits, game_time=game_time)),
        ("blueprints", lambda: _collect_blueprints(snap, reader, kps, hits, uid=uid)),
        ("museum", lambda: _collect_museum(snap, reader, kps, hits)),
    ):
        failed = False
        try:
            res = fn()
        except Exception as exc:
            print("features_" + key + "_failed", type(exc).__name__, exc, flush=True)
            failed = True
            prev = None
            try:
                with open(os.path.join(STATE, FEATURE_FILES[key]), encoding="utf8") as f:
                    prev = json.load(f)
            except Exception:
                prev = None
            res = prev if isinstance(prev, dict) and prev else {
                "captured_at": _now(), "available": False, "error": f"{type(exc).__name__}: {exc}"}
        results[key] = res
        if write and not failed:
            try:
                _atomic_json(os.path.join(STATE, FEATURE_FILES[key]), res)
            except Exception as exc:
                print("features_write_failed", key, type(exc).__name__, exc, flush=True)
        try:
            c = res.get("counts") or {}
            print("features", key, "available", res.get("available"), "counts",
                  c.get("total", c.get("known", c.get("objects", ""))), "reason", res.get("reason", ""), flush=True)
        except Exception:
            pass
    results["seconds"] = round(time.perf_counter() - t0, 2)
    return results
