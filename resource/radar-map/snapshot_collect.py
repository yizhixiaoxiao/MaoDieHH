"""One-shot external PSS snapshot capture for the map page.

No DLL injection and no bridge: PssCaptureSnapshot copies the game process,
then the existing IL2CPP reader parses the copy.
"""
import contextlib
import io
import hashlib
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import live_collector
import field_audit


class BridgeAdapter:
    """Minimal read-only bridge compatible with Collector's batch reads."""

    def __init__(self, snap):
        self.snap = snap

    def read(self, addr, size):
        return self.snap.read(addr, size)

    def close(self):
        return None

    def read_many(self, requests, timeout=3.0, strict=True):
        out = []
        for addr, size in requests:
            try:
                out.append(self.snap.read(addr, size))
            except Exception:
                if strict:
                    raise
                out.append(None)
        return out


def current_game_identity():
    """Full validated identity (pid + image path + creation time), not just PID."""
    from game_process import find_game_process
    return find_game_process()


def configured_uid():
    """不再读取已保存的账号 UID；仅在运行时允许显式环境变量。"""
    try:
        uid = int(os.environ.get("PP_PLAYER_UID") or 0)
        if uid > 0:
            return uid
    except ValueError:
        pass
    return 0


def _sanitize_live_state(st):
    """保留玩家信息（昵称/UID/坐标/体力/玩家目录），仅移除原始身份字段。"""
    if not isinstance(st, dict):
        return st
    p = st.get("player")
    if isinstance(p, dict):
        for k in ("uid_raw",):
            p.pop(k, None)
        st["player"] = p
    st.pop("pid", None)
    players = st.get("players")
    if isinstance(players, dict):
        cleaned = {}
        for gkey, info in players.items():
            if isinstance(info, dict):
                info = dict(info)
                for k in ("uid_raw",):
                    info.pop(k, None)
            cleaned[gkey] = info
        st["players"] = cleaned
    ents = st.get("entities")
    if isinstance(ents, list):
        for e in ents:
            if isinstance(e, dict):
                for k in ("uid", "player_uid", "uid_raw"):
                    e.pop(k, None)
        st["entities"] = ents
    fg = st.get("fish_groups")
    if isinstance(fg, list):
        for g in fg:
            if isinstance(g, dict):
                for k in ("uid", "player_uid", "uid_raw", "lcfish_addr"):
                    g.pop(k, None)
    # Empty auxiliary payloads are not used by the page; drop them so the
    # persisted snapshot stays small.
    for key in ("fish_aux", "bag_fish", "fish_entitydata"):
        val = st.get(key)
        if key == "fish_aux":
            if isinstance(val, dict) and not (val.get("logic") or val.get("moves")):
                st.pop(key, None)
        elif isinstance(val, dict) and not val.get("entries"):
            st.pop(key, None)
    return st


def _terrain_bounds():
    try:
        data = _read_json(os.path.join(HERE, "state", "terrain.json"))
        b = data.get("island_bounds")
        if isinstance(b, list) and len(b) == 4 and all(isinstance(v, (int, float)) for v in b):
            return b
    except Exception:
        pass
    return None


def _refresh_summary(st):
    ents = [e for e in (st.get("entities") or []) if isinstance(e, dict)]
    by_cat = {}
    for e in ents:
        cat = e.get("category") or "unknown"
        by_cat[cat] = by_cat.get(cat, 0) + 1
    summary = st.setdefault("summary", {})
    summary["active"] = len(ents)
    summary["with_transform"] = len(ents)
    summary["with_asset"] = sum(1 for e in ents if e.get("asset_path"))
    summary["with_proto_state"] = sum(1 for e in ents if "hp" in e)
    summary["categories"] = by_cat
    return st


def _filter_entities(st, bounds=None):
    """Drop placeholder/tool/out-of-bounds entities before publishing."""
    ents = st.get("entities") or []
    player = st.get("player") or {}
    self_guid = str(player.get("guid") or "")
    out = []
    for e in ents:
        if not isinstance(e, dict):
            continue
        cat = e.get("category")
        asset = str(e.get("asset_path") or "")
        if cat in ("other", "unknown", "mesh", "scene", "seaplant", "tool"):
            continue
        if "/98_Tools/" in asset or "_P_tools_" in asset:
            continue
        if not asset and not e.get("config_id"):
            continue
        if cat == "otherplayer" and self_guid and str(e.get("guid")) == self_guid:
            continue
        w = e.get("world_xyz")
        if isinstance(w, (list, tuple)) and len(w) == 3:
            try:
                # Fish may legitimately sit at a travel-map origin.
                if "/Creature/3_Fish/" not in asset and all(abs(float(v)) < 3 for v in w):
                    if int(e.get("guid") or 0) >= 10 ** 15:
                        continue
            except Exception:
                pass
        if bounds:
            xy = e.get("grid_xy")
            if isinstance(xy, (list, tuple)) and len(xy) >= 2:
                try:
                    x, y = float(xy[0]), float(xy[1])
                    if (x < bounds[0] - 80 or x > bounds[2] + 80
                            or y < bounds[1] - 80 or y > bounds[3] + 80):
                        continue
                except Exception:
                    pass
        out.append(e)
    st["entities"] = out
    return _refresh_summary(st)


def _terrain_identity(col):
    """Cheap world identity: EntityManagerCore/PlayerSyncData change when the
    player enters a different map instance. No terrain arrays are read."""
    if col is None:
        return {}
    # `sync` is deliberately not part of the terrain identity: discovery can
    # select a different PlayerSyncData candidate while the same world is
    # active, which used to trigger a full terrain rebuild on every capture.
    return {
        "core": hex(int(getattr(col, "core", 0) or 0)),
        "player_guid": str(getattr(col, "player_guid", "") or ""),
    }


def _read_json(path):
    try:
        with open(path, encoding="utf8") as f:
            return json.load(f)
    except Exception:
        return {}


def _write_json_atomic(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def _terrain_file_valid(path):
    """A full terrain cache needs the grid and digest; a names-only stub is not
    reusable. This also repairs installs whose terrain.json was overwritten by
    an older package while terrain_hash.json still matched the previous map."""
    data = _read_json(path)
    return bool(data.get("terrain_id") and data.get("grid_region")
                and data.get("grid_types_b64") and data.get("grid_heights_b64")
                and data.get("grid_material_b64")
                and data.get("grid_overlay_b64"))


def _static_cache_path():
    return os.path.join(HERE, "state", "static_entities.json")


def _merge_static_entities(st, loaded, same_map, map_key):
    """Keep only dynamic mineral state + replay fixed reef positions.

    The map page still receives every reef and mineral, but a same-map
    recapture no longer needs their transform data. Mineral positions are
    reused; live hp/count and presence still come from the fresh snapshot.
    If the map instance changed, the cache is discarded.
    """
    entities = [e for e in (st.get("entities") or []) if isinstance(e, dict)]
    old_minerals = loaded.get("minerals") if isinstance(loaded.get("minerals"), dict) else {}
    old_reefs = loaded.get("reefs") if isinstance(loaded.get("reefs"), dict) else {}
    merged = []
    for e in entities:
        cat = e.get("category")
        if cat == "reef":
            if same_map:
                continue
            merged.append(e)
            continue
        if cat == "mineral" and same_map:
            old = old_minerals.get(str(e.get("guid")))
            if isinstance(old, dict):
                for key in ("world_xyz", "grid_xy", "rotation_xyzw"):
                    if old.get(key) is not None:
                        e[key] = old[key]
        merged.append(e)
    if same_map:
        merged.extend(v for v in old_reefs.values() if isinstance(v, dict))
    st["entities"] = merged
    _refresh_summary(st)
    cache = {
        "map_key": map_key,
        "saved_at": st.get("captured_at"),
        "minerals": {str(e.get("guid")): e for e in merged if e.get("category") == "mineral"},
        "reefs": {str(e.get("guid")): e for e in merged if e.get("category") == "reef"},
    }
    try:
        path = _static_cache_path()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf8") as f:
            json.dump(cache, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)
    except Exception as exc:
        print("static_cache_write_failed", type(exc).__name__, exc, flush=True)
    return st


def _terrain_hash():
    """Hash the raw terrain arrays that build_terrain_height consumes.

    Terrain can be edited in-place while the same world/core stays alive, so
    addresses alone are not a valid "terrain unchanged" test. This smaller
    hash lets us rebuild only for genuine content changes.
    """
    h = hashlib.sha256()
    base = os.path.join(HERE, "state", "terrain-live")
    # A surface or its variant can change without touching height, tiles
    # or overlay. Include layer availability as well: a failed read may
    # leave an old file in the scratch directory. Never hash time or pointers.
    probe = _read_json(os.path.join(base, "probe.json"))
    saved = probe.get("saved") or {}
    shape = []
    for key in ("tile", "material", "overlay"):
        desc = saved.get(key) or {}
        shape.append([desc.get(k) for k in ("width", "height", "stride")])
    h.update(json.dumps([probe.get("origin_grid"), shape]).encode("ascii"))
    for name in ("tile-array.bin", "heightmap-levels.bin", "overlay-array.bin",
                 "material-array.bin"):
        path = os.path.join(base, name)
        if os.path.exists(path):
            h.update(name.encode("ascii"))
            with open(path, "rb") as f:
                while True:
                    chunk = f.read(1024 * 1024)
                    if not chunk:
                        break
                    h.update(chunk)
    return h.hexdigest()


def _cleanup_terrain_live():
    try:
        import shutil
        shutil.rmtree(os.path.join(HERE, "state", "terrain-live"), ignore_errors=True)
    except Exception:
        pass


@contextlib.contextmanager
def _open_snapshot_reader(pid, identity, reader=None):
    """Open a PSS snapshot, or the live reader when commit headroom is low.

    If PssCaptureSnapshot itself still fails with a commit/resource error
    (1450/1455) after the headroom check, retry once with the live reader so a
    long game session does not lose the radar map capture entirely."""
    from snapshot import Snapshot as _PssSnapshot, DirectSnapshot, choose_snapshot_class
    cls = choose_snapshot_class(pid=pid, reader=reader)
    cm = cls(pid=pid, manual_once=True, identity=identity)
    try:
        snap = cm.__enter__()
    except OSError as exc:
        if cls is _PssSnapshot and getattr(exc, "winerror", None) in (1450, 1455):
            print("[pss] PSS snapshot refused (%s); using live reader" % exc, flush=True)
            cm = DirectSnapshot(pid=pid, manual_once=True, identity=identity)
            snap = cm.__enter__()
        else:
            raise
    try:
        yield snap
    except BaseException:
        cm.__exit__(*sys.exc_info())
        raise
    else:
        cm.__exit__(None, None, None)


def capture(pid=None, refresh_terrain=False, reader=None):
    # Validate the metadata/schema before opening the game process or writing
    # any side files. A schema mismatch must leave the previous snapshot intact.
    field_audit.preflight()
    from game_process import find_game_process, process_identity
    if pid is None:
        game_identity = find_game_process()
        pid = game_identity["pid"]
    else:
        game_identity = process_identity(pid)
        if not game_identity:
            raise RuntimeError("PetitPlanet.exe is not running")
    try:
        print("game_process ready", flush=True)
    except Exception:
        pass
    with _open_snapshot_reader(pid, game_identity, reader) as snap:
        snap.bridge = BridgeAdapter(snap)
        snap.close = lambda: None  # Collector.run closes its source; context frees PSS
        old_connect = live_collector.connect
        loaded_static = {}
        try:
            live_collector.connect = lambda: snap
            terrain_path = os.path.join(HERE, "state", "terrain.json")
            terrain_identity_path = os.path.join(HERE, "state", "terrain_identity.json")
            terrain_hash_path = os.path.join(HERE, "state", "terrain_hash.json")
            old_identity = _read_json(terrain_identity_path)
            try:
                old_hash = str((_read_json(terrain_hash_path) or {}).get("hash", ""))
            except Exception:
                old_hash = ""
            # Read the terrain arrays every capture and hash their content.
            # A map can be edited in place while core/player GUID stay the
            # same, so a pointer identity alone must never suppress a valid
            # terrain rebuild. The expensive image rebuild is still skipped
            # when the content hash is unchanged.
            terrain_ok = False
            terrain_hash = ""
            _probe = None
            try:
                import world_ops
                import codex_collector
                from runtime_reader import Reader as _ProbeReader
                _probe = _ProbeReader(snap)
                # Reuse one heap scan for the classes needed by terrain, world
                # discovery, codex and the collector. The snapshot is frozen,
                # so cached hits are valid for this whole capture.
                if hasattr(snap, "scan_heap_classes"):
                    prewarm_indices = (
                        world_ops.TGRID_CLASS_INDEX,
                        world_ops.TYPE_INDEX["core"],
                        world_ops.TYPE_INDEX["sync"],
                        world_ops.TYPE_INDEX["entity"],
                        world_ops.TYPE_INDEX["camera"],
                        22648,
                        1466,
                        codex_collector.CODEX_CLASS,
                    )
                    prewarm_ptrs = [p for p in (_probe.klass(i) for i in prewarm_indices) if p]
                    try:
                        import pss_extras
                        prewarm_ptrs.extend(pss_extras.prewarm_class_ptrs(_probe, configured_uid() or 0))
                    except Exception as xe:
                        print("extras_prewarm_failed", type(xe).__name__, xe, flush=True)
                    try:
                        import features_collector
                        prewarm_ptrs.extend(features_collector.prewarm_class_ptrs(_probe))
                    except Exception as fe:
                        print("features_prewarm_failed", type(fe).__name__, fe, flush=True)
                    try:
                        snap.scan_heap_classes(sorted(set(prewarm_ptrs)))
                    except Exception as pe:
                        print("heap_prewarm_failed", type(pe).__name__, pe, flush=True)
                terrain_ok = bool(world_ops.extract_terrain(snap, _probe))
                if terrain_ok:
                    terrain_hash = _terrain_hash()
            except Exception as te:
                print("terrain_probe_failed", type(te).__name__, te, flush=True)
                terrain_ok = False
            # Collector prints per-frame movement/state lines in live mode.
            # A snapshot capture only needs the summaries written by this
            # module; keep the launcher log concise.
            fish_groups = []
            _quiet = io.StringIO()
            with contextlib.redirect_stdout(_quiet):
                col = live_collector.Collector(
                    rate=20.0, write_hz=1000.0, duration=0.35,
                    uid=configured_uid() or None, skip_aux=True, reader=_probe,
                    write_latest=False)
                # Same-map static data: reefs are replayed and mineral
                # coordinates reused; only mineral hp/count/presence is live.
                # Force/missing terrain, a map change, or a genuine terrain
                # content change must do a full read instead of reusing it.
                loaded_static = _read_json(_static_cache_path())
                terrain_ident = _terrain_identity(col)
                map_changed = bool(terrain_ident) and terrain_ident != old_identity
                content_changed = bool(terrain_ok and terrain_hash and terrain_hash != old_hash)
                force_terrain = bool(
                    refresh_terrain or os.environ.get("PP_REFRESH_TERRAIN") == "1")
                missing_terrain = not _terrain_file_valid(terrain_path)
                allow_static = (
                    not force_terrain
                    and not missing_terrain
                    and terrain_ok
                    and not content_changed
                    and not map_changed
                )
                if allow_static and loaded_static and loaded_static.get("map_key") == terrain_ident:
                    col.static_cache = loaded_static
                # Discovery/camera/fishing scans happen inside __init__ and can
                # take longer than the capture loop duration; restart the clock now.
                col.start = time.perf_counter()
                col.run()
                try:
                    import fish_shadow_info
                    _fst = getattr(col, "latest_state", None) or {}
                    fish_groups = fish_shadow_info.collect(
                        snap, col.r, _fst.get("entities") or [],
                        fast=getattr(col, "fast", None) or {},
                        meta=getattr(col, "meta", None) or {})
                except Exception as _fe:
                    fish_groups = []
                    print("fish_groups_failed", type(_fe).__name__, _fe, flush=True)
            # A world change with a failed terrain probe would publish new
            # entities against the old map. Keep the previous snapshot instead.
            if old_identity and map_changed and not terrain_ok:
                raise RuntimeError("terrain probe failed after world change; keeping previous snapshot")
            # The just-captured player is the authoritative account. The
            # discovery file can be reused across a same-process account
            # switch, so col.player_uid alone may still name the old one.
            current_uid = 0
            try:
                latest = getattr(col, "latest_state", None) or {}
                pnow = latest.get("player") or {}
                current_uid = int(pnow.get("uid") or pnow.get("player_uid")
                                  or getattr(col, "player_uid", 0) or 0)
            except Exception:
                current_uid = 0
            if not current_uid:
                try:
                    current_uid = int(configured_uid() or 0)
                except Exception:
                    current_uid = 0
            # Extra read-only state (world/shop/NPC/achievements) from the
            # same frozen PSS snapshot. Shop is read fresh each capture and
            # falls back to its daily cache only when unavailable.
            extras = {}
            try:
                import pss_extras
                extras = pss_extras.collect(snap, col, _probe, uid=current_uid)
            except Exception as xe:
                print("extras_failed", type(xe).__name__, xe, flush=True)
            world_info = extras.get("world") or {}
            foreign_world = bool(world_info.get("foreign_world") or world_info.get("owned") is False)
            # Refresh the player's Codex unlock state only in the own world;
            # visiting another world must not overwrite personal progress.
            if not foreign_world:
                try:
                    import codex_collector
                    codex_collector.collect(snap, pid=pid, identity=game_identity, scan=True,
                                            uid=current_uid, reader=_probe)
                except Exception as ce:
                    print("codex_refresh_failed", type(ce).__name__, ce, flush=True)
            else:
                print("codex_keep_own_world", flush=True)
            # Feature side files (album / habitat / star express / blueprints /
            # museum) share the same frozen snapshot.
            try:
                import features_collector
                game_time = int((world_info.get("game_time")) or 0)
                features_collector.collect(snap, _probe, uid=current_uid, game_time=game_time,
                                           foreign_world=foreign_world)
            except Exception as fe:
                print("features_capture_failed", type(fe).__name__, fe, flush=True)
            # 所有需要读取游戏内存的步骤都已完成，立即释放 PSS VA clone；
            # 后面的哈希、状态整理、JSON 写入和地形重建只需要磁盘/内存数据。
            try:
                snap.__exit__(None, None, None)
            except Exception:
                pass
            # Rebuild only for a real terrain content change, a map change, a
            # missing terrain file, or an explicit refresh request.
            build_terrain = bool(
                force_terrain or missing_terrain or content_changed or map_changed
                or (not terrain_ok and not old_hash)
            )
            if terrain_ok and build_terrain:
                try:
                    import build_terrain_height
                    build_terrain_height.main()
                except Exception as te:
                    print("terrain_refresh_failed", type(te).__name__, te, flush=True)
                    terrain_ok = False
                if terrain_ok:
                    _write_json_atomic(terrain_identity_path, terrain_ident)
                    _write_json_atomic(terrain_hash_path, {"hash": terrain_hash})
                    _cleanup_terrain_live()
                    reason = ("content_changed" if content_changed else
                              "map_changed" if map_changed else "forced")
                    print("terrain_refreshed", reason, terrain_ident.get("core", ""),
                          flush=True)
            elif terrain_ok:
                # No image rebuild: still persist the current map identity
                # and content hash, and discard the scratch arrays.
                _write_json_atomic(terrain_identity_path, terrain_ident)
                _write_json_atomic(terrain_hash_path, {"hash": terrain_hash})
                _cleanup_terrain_live()
                print("terrain_unchanged", terrain_ident.get("core", ""), flush=True)
            else:
                _cleanup_terrain_live()
            st = col.latest_state
            if not st:
                raise RuntimeError("snapshot produced no state")
            st["fish_groups"] = fish_groups
            if extras:
                st["extras"] = extras
            # Drop placeholder/tool/out-of-bounds entities before publishing;
            # this also removes the origin ghost cluster and self from otherplayer.
            _filter_entities(st, _terrain_bounds())
            # Sanitize non-finite floats and drop malformed entities before
            # writing. One NaN in JSON makes browser JSON.parse fail and the
            # whole map becomes blank.
            st, _early_audit = field_audit.clean_state(st)
            same_static = bool(
                loaded_static and loaded_static.get("map_key") == terrain_ident
                and terrain_ok and not map_changed and not content_changed
                and not refresh_terrain
                and os.environ.get("PP_REFRESH_TERRAIN") != "1"
            )
            st = _merge_static_entities(st, loaded_static, same_static, terrain_ident)
            _refresh_summary(st)
            st = _sanitize_live_state(st)
            # The run loop may exit on duration before its write tick; persist
            # the captured state explicitly so the page can load it. Write to
            # a sibling temp file first so an interrupted worker cannot leave
            # a half-written JSON that makes the page blank on the next load.
            live_path = os.path.join(HERE, "state", "live-latest.json")
            live_tmp = live_path + ".tmp"
            disk_st = st
            ex_disk = st.get("extras")
            if isinstance(ex_disk, dict) and isinstance(ex_disk.get("world"), dict):
                w_disk = dict(ex_disk["world"])
                for k in ("owner_key", "planet_key", "owner_name"):
                    w_disk.pop(k, None)
                ex_copy = dict(ex_disk)
                ex_copy["world"] = w_disk
                disk_st = dict(st)
                disk_st["extras"] = ex_copy
            with open(live_tmp, "w", encoding="utf8") as f:
                json.dump(disk_st, f, ensure_ascii=False, separators=(",", ":"),
                          allow_nan=False)
            os.replace(live_tmp, live_path)
            # Rotate the live sampling history: it is diagnostic only, but
            # grows without bound (tens of MB) and makes each capture/file
            # scan heavier. Keep about the latest 1MB / 2000 lines.
            try:
                hist = os.path.join(HERE, "state", "live-timeline.jsonl")
                if os.path.exists(hist) and os.path.getsize(hist) > 2_500_000:
                    with open(hist, "rb") as f:
                        f.seek(-1_000_000, os.SEEK_END)
                        tail = f.read()
                    cut = tail.find(b"\n")
                    if cut >= 0:
                        tail = tail[cut + 1:]
                    tmp = hist + ".trim"
                    with open(tmp, "wb") as f:
                        f.write(tail)
                    os.replace(tmp, hist)
            except Exception as he:
                print("history_trim_failed", type(he).__name__, he, flush=True)
            return st
        finally:
            live_collector.connect = old_connect


def capture_codex(pid=None, reader=None):
    """PSS snapshot that only refreshes the player's Codex state.

    This deliberately skips world discovery, entity extraction, terrain and
    the map state file. It is used by the Codex window's own single-capture
    control and is independent of the map's manual/auto captures.
    """
    field_audit.preflight()
    from game_process import find_game_process, process_identity
    if pid is None:
        game_identity = find_game_process()
        pid = game_identity["pid"]
    else:
        game_identity = process_identity(pid)
        if not game_identity:
            raise RuntimeError("PetitPlanet.exe is not running")
    print("codex_capture ready", flush=True)
    with _open_snapshot_reader(pid, game_identity, reader) as snap:
        import codex_collector
        # Find the account that is actually loaded now. A configured UID can
        # be stale after switching accounts; discovery falls back to the
        # camera-closest PlayerSyncData. If discovery fails, use a fresh map
        # rather than merging a possibly different account's history.
        uid = configured_uid() or 0
        try:
            import world_ops
            from runtime_reader import Reader as _ProbeReader
            report = world_ops.discover_world(snap, _ProbeReader(snap), uid=uid or None)
            detected = int(report.get("player_uid") or 0)
            if detected > 0:
                uid = detected
        except Exception as ue:
            print("codex_uid_detect_failed", type(ue).__name__, ue, flush=True)
            uid = 0
        stars = codex_collector.collect(snap, pid=pid, identity=game_identity, scan=True,
                                        uid=uid)
    return stars



if __name__ == "__main__":
    t0 = time.time()
    try:
        st = capture(pid=int(sys.argv[1]) if len(sys.argv) > 1 else None)
        print("captured", st.get("captured_at"), "entities", len(st.get("entities", [])),
              "player", (st.get("player") or {}).get("grid_xy"),
              "seconds", round(time.time() - t0, 2), flush=True)
    except Exception as e:
        print("capture_failed", type(e).__name__, e, flush=True)
        raise
