"""Read-only extra world state from a PSS snapshot.

Covers: world snapshot time, Luca / planet tree progress, shop (fresh each
capture, daily cache as fallback), NPC favour & interaction, LeMi achievements and basic
weather/season/environment hints. Everything here reads the frozen PSS
snapshot only; no process attach and no live sampling.
"""
import datetime
import gzip
import json
import os
import struct
import time

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "state")
EXTRAS_PATH = os.path.join(STATE, "extras.json")
SHOP_CACHE_PATH = os.path.join(STATE, "shop_daily.json")
TVSHOP_CACHE_PATH = os.path.join(STATE, "tvshop_daily.json")

# (key, schema full name) -- resolved once from schema-types.json.gz
TYPE_NAMES = [
    ("planet_tree", "Proto.EntityPlanetTreeInfo"),
    ("item", "Proto.Item"),
    ("item_manager", "Proto.ItemManager"),
    ("player_bag_info", "Proto.PlayerBagInfo"),
    ("packet_module", "miHoYo.HYG.PacketModule"),
    ("packet_data", "miHoYo.HYG.PacketData"),
    ("food_extension", "Proto.FoodExtension"),
    ("scene_base", "Proto.SceneBaseData"),
    ("world_owner", "Proto.WorldOwnerCompData"),
    ("weather_change", "miHoYo.HYG.SceneChange.WeatherChangeData"),
    ("world_weather", "Proto.WorldWeatherCompData"),
    ("weather_rsp", "Proto.WorldWeatherHourlyForecastRsp"),
    ("weather_detail", "Proto.WeatherDetailData"),
    ("weather_hour", "Proto.WeatherPerHourData"),
    ("shop_module", "miHoYo.HYG.ShopModule"),
    ("shop_data", "miHoYo.HYG.ShopData"),
    ("tv_all", "Proto.TVShopAllGoodsData"),
    ("tv_page", "Proto.TVShopPageGoodsData"),
    ("tv_goods", "Proto.TVShopGoodsData"),
    ("npc_shop", "Proto.NpcShopData"),
    ("shop_item", "Proto.ShopItem"),
    ("cook_recipe", "Proto.CookRecipe"),
    ("npc_module", "miHoYo.HYG.NpcGrowthModule"),
    ("favour_data", ".FavourData"),
    ("nick_name", ".NickName"),
    ("npc_talk", "Proto.NpcTalkRecord"),
    ("companion_star", "miHoYo.HYG.CompanionStarModule"),
    ("npc_memory", "Proto.NpcMemoryData"),
    ("npc_action", "Proto.NpcActionRecord"),
    ("diary_entry", ".DiaryEntry"),
    ("star_map", "Proto.NpcStarMapDataV2"),
    ("lemi", "miHoYo.HYG.LeMiAchievement"),
]

_TYPE_INDEX_CACHE = None
_FIELD_CACHE = {}
_STATIC_NAMES = None
_WEATHER_CAL_CACHE = None

# Small verified overrides for crop seeds / produce whose item configs are not
# present in terrain_names.json but whose asset stems are unambiguous.
_EXTRA_NAMES = {
    30216: "异形小麦", 30217: "巨型小麦",
    120083: "异形辣椒", 120084: "巨型辣椒",
    120209: "异形蓝莓", 120210: "巨型蓝莓",
    120206: "蓝莓种子", 120108: "草莓种子",
    120080: "辣椒种子", 30212: "小麦种子",
    30259: "百香果种子", 120006: "甜瓜种子",
    120136: "胡萝卜种子", 120150: "茄子种子", 120122: "黄瓜种子",
    # Gelian shop goods determinable from asset stems.
    2000050: "肉", 2000051: "蛋", 2000052: "牛奶",
    75000: "自然草坡", 87000: "家具染色剂",
    1515: "营养大圆桌", 1844: "丰收树果堆", 1590: "石灰方桌",
    1619: "斑斓萤火框柜", 1280: "暖樱藤编蒲团垫", 1803: "花叶拼布沙发椅",
    2362: "施工置物架", 2392: "文石工具桌", 2485: "绿茵球场替补席",
    1534: "柚木地板", 1999: "暖意地板", 1625: "斑斓萤石墙纸",
    1768: "咚咚木隔板", 1914: "田园浅木隔板", 1847: "灌木围栏",
    1958: "石垣矮栏杆", 1957: "石垣方门墙", 2480: "绿茵球场足球",
    61180: "中长伞裙·染色3", 60439: "黑丝菱格连裤袜",
    61056: "条纹短袜·染色1", 61171: "粗线针织帽·染色3",
    61090: "西装系扣上衣·染色4",
    # Map-visible crop / produce / furniture names from asset stems.
    120015: "一般甜瓜苗", 120016: "异形甜瓜苗", 120017: "巨型甜瓜苗",
    120089: "一般辣椒苗", 120090: "异形辣椒苗", 120091: "巨型辣椒苗",
    120117: "一般草莓苗", 120159: "一般茄子苗", 120160: "异形茄子苗",
    50322: "百香果苗",
    120040: "一般土豆", 120082: "一般辣椒", 120110: "一般草莓",
    30274: "雪人参", 30276: "雪人参",
    30031: "树胶", 30104: "碎木",
    1978: "云果农田", 1979: "云果稻草人", 1980: "云果种子箱",
    1829: "充电桩", 2188: "鱼菜共生种植架",
}


def _atomic_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


def _type_indices():
    global _TYPE_INDEX_CACHE
    if _TYPE_INDEX_CACHE is not None:
        return _TYPE_INDEX_CACHE
    out = {}
    try:
        with gzip.open(os.path.join(STATE, "schema-types.json.gz"), "rt", encoding="utf8") as f:
            rows = json.load(f)
        by_full = {}
        for row in rows:
            ns = row.get("namespace") or ""
            n = row.get("name") or ""
            by_full[(ns + "." + n) if ns else ("." + n)] = int(row["type_index"])
            by_full.setdefault(n, int(row["type_index"]))
        for key, full in TYPE_NAMES:
            idx = by_full.get(full)
            if idx is None:
                idx = by_full.get(full.lstrip("."))
            out[key] = idx
    except Exception as exc:
        print("extras_schema_failed", type(exc).__name__, exc, flush=True)
    _TYPE_INDEX_CACHE = out
    return out


def _names_maps():
    global _STATIC_NAMES
    if _STATIC_NAMES is not None:
        return _STATIC_NAMES
    names = {}
    official = {}
    try:
        tn = _load_json(os.path.join(STATE, "terrain_names.json"), {}) or {}
        names = tn.get("names_by_config") or {}
        official = tn.get("official_names_by_config") or {}
    except Exception:
        pass
    _STATIC_NAMES = (names, official)
    return _STATIC_NAMES


def _icon_map():
    man = _load_json(os.path.join(HERE, "icons", "manifest.json"), {}) or {}
    return man.get("by_config") or {}


def _icon_for(cfg, icons):
    v = icons.get(str(cfg))
    if isinstance(v, str):
        return v
    if isinstance(v, list) and v:
        return v[0]
    if isinstance(v, dict):
        files = v.get("files") or v.get("items")
        if isinstance(files, list) and files:
            return files[0]
    return ""


def _cfg_name(cfg, fallback_prefix="物品"):
    try:
        if int(cfg) in _EXTRA_NAMES:
            return _EXTRA_NAMES[int(cfg)]
    except Exception:
        pass
    names, official = _names_maps()
    key = str(cfg)
    v = official.get(key) or names.get(key)
    if v:
        return str(v)
    return f"{fallback_prefix} #{cfg}"


def _game_day_key(ts=None):
    """Game day resets at local 06:00 (06:00 .. next day 05:59:59)."""
    if ts is None:
        ts = time.time()
    try:
        dt = datetime.datetime.fromtimestamp(ts)
    except Exception:
        dt = datetime.datetime.now()
    if dt.hour < 6:
        dt = dt - datetime.timedelta(days=1)
    return dt.strftime("%Y-%m-%d")


def _game_day_bounds(ts=None):
    if ts is None:
        ts = time.time()
    dt = datetime.datetime.fromtimestamp(ts)
    start = datetime.datetime(dt.year, dt.month, dt.day, 6, 0, 0)
    if dt < start:
        start -= datetime.timedelta(days=1)
    return start.timestamp(), (start + datetime.timedelta(days=1)).timestamp()


def _cs_string(snap, p, limit=200):
    try:
        if not p:
            return ""
        n = snap.u32(p + 0x10)
        if n <= 0 or n > limit:
            return ""
        return snap.read(p + 0x14, n * 2).decode("utf-16le", "replace")
    except Exception:
        return ""


def _offset(fields, name, default=None):
    for f in fields:
        if f.get("is_static"):
            continue
        if f.get("name") == name:
            return int(f.get("offset") or 0)
    return default


def _fields(r, kp):
    key = int(kp)
    if key in _FIELD_CACHE:
        return _FIELD_CACHE[key]
    try:
        cl = r.cls(kp) or {}
        fs = [f for f in (cl.get("fields") or []) if not f.get("is_static") and f.get("name")]
    except Exception:
        fs = []
    _FIELD_CACHE[key] = fs
    return fs


def _foff(r, kp, name, default=None):
    return _offset(_fields(r, kp), name, default)


def _i32(snap, p, off, default=0):
    try:
        return struct.unpack("<i", snap.read(p + off, 4))[0]
    except Exception:
        return default


def _u32(snap, p, off, default=0):
    try:
        return snap.u32(p + off)
    except Exception:
        return default


def _u8(snap, p, off, default=0):
    try:
        return snap.read(p + off, 1)[0]
    except Exception:
        return default


def _array_info(snap, r, arr):
    if not arr:
        return 0, []
    try:
        arr_kp = snap.u64(arr)
        stride = struct.unpack("<H", snap.read(arr_kp + r.element_size_offset, 2))[0]
        return stride, arr_kp
    except Exception:
        return 0, 0


def _repeated_ptrs(snap, r, ptr, max_items=300):
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        cnt_off = _offset(fs, "count_")
        if cnt_off is None:
            cnt_off = _offset(fs, "count")
        arr_off = _offset(fs, "array_")
        if arr_off is None:
            arr_off = _offset(fs, "array")
        if arr_off is None:
            arr_off = _offset(fs, "values")
        if arr_off is None:
            arr_off = _offset(fs, "items")
        if cnt_off is None:
            cnt_off = 0x18
        if arr_off is None:
            arr_off = 0x10
        cnt = _u32(snap, ptr, cnt_off)
        arr = snap.u64(ptr + arr_off)
        if cnt <= 0 or not arr or cnt > max(5000, int(max_items)):
            return []
        stride, _ = _array_info(snap, r, arr)
        if stride != 8:
            return []
        return [snap.u64(arr + 0x20 + i * 8) for i in range(min(cnt, max_items))]
    except Exception:
        return []


def _dict_entries(snap, r, ptr, max_items=200):
    """Parse a standard IL2CPP Dictionary<int, V> / Dictionary<uint, V>."""
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        cnt_off = _offset(fs, "_count", 0x20)
        arr_off = _offset(fs, "_entries", 0x18)
        cnt = _i32(snap, ptr, cnt_off)
        arr = snap.u64(ptr + arr_off)
        if cnt <= 0 or cnt > max(5000, int(max_items)) or not arr:
            return []
        stride, _ = _array_info(snap, r, arr)
        if stride <= 0 or stride > 256:
            return []
        raw = snap.read(arr + 0x20, min(cnt, max_items) * stride)
        out = []
        for i in range(min(cnt, max_items)):
            ent = raw[i * stride:(i + 1) * stride]
            if len(ent) < 16:
                continue
            h = struct.unpack_from("<i", ent, 0)[0]
            if h < 0:
                continue
            key = struct.unpack_from("<I", ent, 8)[0]
            if stride >= 24:
                val = struct.unpack_from("<Q", ent, 16)[0]
            elif stride >= 16:
                val = struct.unpack_from("<I", ent, 12)[0]
            else:
                val = 0
            out.append((key, val))
        return out
    except Exception:
        return []


def _list_ptrs(snap, r, ptr, max_items=100):
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        size = _i32(snap, ptr, _offset(fs, "_size", 0x18))
        arr = snap.u64(ptr + (_offset(fs, "_items") or 0x10))
        if size <= 0 or size > 2000 or not arr:
            return []
        stride, _ = _array_info(snap, r, arr)
        if stride != 8:
            return []
        return [snap.u64(arr + 0x20 + i * 8) for i in range(min(size, max_items))]
    except Exception:
        return []


def _u64(snap, p, off, default=0):
    try:
        return snap.u64(p + off)
    except Exception:
        return default


def _i64(snap, p, off, default=0):
    try:
        return struct.unpack("<q", snap.read(p + off, 8))[0]
    except Exception:
        return default


def _hashset_u32(snap, r, ptr, max_items=256):
    """Parse IL2CPP HashSet<uint32> (slots: hashCode, next, value)."""
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        cnt_off = _offset(fs, "_count", None)
        slots_off = _offset(fs, "_slots", None)
        if cnt_off is None or slots_off is None:
            return []
        cnt = _i32(snap, ptr, cnt_off)
        if cnt <= 0 or cnt > max_items:
            return []
        arr = snap.u64(ptr + slots_off)
        stride, _ = _array_info(snap, r, arr)
        if stride < 12 or stride > 64:
            return []
        raw = snap.read(arr + 0x20, cnt * stride)
        out = []
        for i in range(cnt):
            ent = raw[i * stride:(i + 1) * stride]
            if len(ent) < 12 or struct.unpack_from("<i", ent, 0)[0] < 0:
                continue
            out.append(struct.unpack_from("<I", ent, 8)[0])
        return out
    except Exception:
        return []


def _u32_list_any(snap, r, ptr, max_items=256):
    """解析标准 List<uint32> 或 HYGProtoTool.ProtoList<uint32>。"""
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        inner = ptr
        if any(f.get("name") == "_list" for f in fs):
            inner = snap.u64(ptr + _offset(fs, "_list", 24))
            if not inner:
                return []
            kp = snap.u64(inner)
            fs = _fields(r, kp)
        size = _i32(snap, inner, _offset(fs, "_size", 0x18))
        arr = snap.u64(inner + (_offset(fs, "_items") or 0x10))
        if size <= 0 or size > max_items or not arr:
            return []
        stride, _ = _array_info(snap, r, arr)
        if stride != 4:
            return []
        raw = snap.read(arr + 0x20, size * 4)
        return list(struct.unpack("<" + "I" * size, raw))
    except Exception:
        return []


def _u32_values_any(snap, r, ptr, max_items=256, depth=0):
    """兼容 HashSet<uint32>、List<uint32> 及常见 Proto 包装容器。"""
    if not ptr:
        return []
    vals = _hashset_u32(snap, r, ptr, max_items)
    if vals:
        return vals
    vals = _u32_list_any(snap, r, ptr, max_items)
    if vals:
        return vals
    if depth < 2:
        try:
            kp = snap.u64(ptr)
            for f in _fields(r, kp):
                nm = str(f.get("name") or "").lower()
                if nm in ("_set", "_hashset", "_list", "_value", "_collection", "_items") or "hashset" in nm:
                    inner = snap.u64(ptr + int(f.get("offset") or 0))
                    vals = _u32_values_any(snap, r, inner, max_items, depth + 1)
                    if vals:
                        return vals
        except Exception:
            pass
    return []


def _proto_dict_entries(snap, r, ptr, max_items=300):
    """Parse HYGProtoTool.ProtoDict (wraps a standard Dictionary)."""
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        fs = _fields(r, kp)
        has_dict = any(f.get("name") == "_dict" for f in fs)
        inner = snap.u64(ptr + _offset(fs, "_dict", 16)) if has_dict else ptr
        return _dict_entries(snap, r, inner, max_items)
    except Exception:
        return []


def _protoptr_list_ptrs(snap, r, ptr, max_items=200):
    """Parse ProtoList<T> (_list -> System.Collections.Generic.List<T>)."""
    if not ptr:
        return []
    try:
        kp = snap.u64(ptr)
        loff = _foff(r, kp, "_list", 24)
        if loff is None:
            return []
        return _list_ptrs(snap, r, snap.u64(ptr + loff), max_items)
    except Exception:
        return []


def _scrape_fields(snap, r, ptr):
    """Best-effort scalar/string read of an unknown protobuf class."""
    if not ptr:
        return {}
    try:
        kp = snap.u64(ptr)
        if not kp:
            return {}
        out = {}
        for f in _fields(r, kp):
            if f.get("is_static"):
                continue
            raw = f.get("name") or ""
            name = raw.strip("_<>")
            if not name or "k__BackingField" in raw:
                continue
            tn = f.get("type_name") or ""
            off = int(f.get("offset") or 0)
            try:
                if tn in ("string", "System.String"):
                    s = _cs_string(snap, snap.u64(ptr + off))
                    if s:
                        out[name] = s
                elif tn in ("bool", "System.Boolean"):
                    out[name] = bool(_u8(snap, ptr, off))
                elif tn in ("uint64", "System.UInt64"):
                    out[name] = _u64(snap, ptr, off)
                elif tn in ("int64", "System.Int64"):
                    out[name] = _i64(snap, ptr, off)
                elif tn in ("uint32", "uint16", "byte", "char",
                            "System.UInt32", "System.UInt16", "System.Byte"):
                    out[name] = _u32(snap, ptr, off)
                elif tn in ("int32", "int16", "sbyte",
                            "System.Int32", "System.Int16", "System.SByte"):
                    out[name] = _i32(snap, ptr, off)
            except Exception:
                pass
        return out
    except Exception:
        return {}


def _class_ptr(r, idx):
    try:
        return r.klass(idx) if idx else 0
    except Exception:
        return 0


def _is_class(snap, obj, kp):
    try:
        return bool(obj) and bool(kp) and snap.u64(obj) == kp
    except Exception:
        return False


def prewarm_class_ptrs(reader, uid=0):
    idx = _type_indices()
    keys = [k for k, _ in TYPE_NAMES]
    out = []
    for k in keys:
        kp = _class_ptr(reader, idx.get(k))
        if kp and kp not in out:
            out.append(kp)
    return out


def _scan_objs(snap, kp, keep=None):
    if not kp:
        return []
    try:
        hits = snap.find_heap_class(kp)
    except Exception:
        return []
    out = []
    for p in hits:
        try:
            if snap.u64(p) != kp:
                continue
            if keep is not None and not keep(p):
                continue
            out.append(p)
        except Exception:
            pass
    return out


# ---------- bags / luca ----------

def _bag_manager_items(snap, r, bag_info_kp, item_manager_kp):
    """Items owned by the player's main bag managers only."""
    if not bag_info_kp:
        return [], 0
    try:
        bag_type_off = _foff(r, bag_info_kp, "bagType_")
        if bag_type_off is None:
            bag_type_off = _foff(r, bag_info_kp, "bag_type_", 0x30)
        mgr_off = _foff(r, bag_info_kp, "itemManager_")
        if mgr_off is None:
            mgr_off = _foff(r, bag_info_kp, "item_manager_", 0x28)
    except Exception:
        return [], 0
    seen = set()
    out = []
    managers = 0
    try:
        infos = _scan_objs(snap, bag_info_kp)
    except Exception:
        infos = []
    for bi in infos:
        try:
            bag_type = _u32(snap, bi, bag_type_off)
            if 1 <= bag_type <= 15 and bag_type not in (1, 2, 3, 9, 10, 12, 13, 14, 15):
                continue
            mgr = snap.u64(bi + mgr_off)
            if not mgr:
                continue
            if item_manager_kp and not _is_class(snap, mgr, item_manager_kp):
                continue
            mgr_kp = item_manager_kp or snap.u64(mgr)
            list_off = _foff(r, mgr_kp, "itemList_")
            if list_off is None:
                list_off = _foff(r, mgr_kp, "item_list_", 0x20)
            list_ptr = snap.u64(mgr + list_off)
            managers += 1
            ptrs = _repeated_ptrs(snap, r, list_ptr, 20000)
            for ip in ptrs:
                if ip and ip not in seen:
                    seen.add(ip)
                    out.append(ip)
        except Exception:
            continue
    return out, managers


def _field_offset_contains(r, kp, needle, default=None):
    for f in _fields(r, kp):
        if f.get("is_static"):
            continue
        if needle in (f.get("name") or ""):
            return int(f.get("offset") or 0)
    return default


def _packet_data_items(snap, r, pd_ptr, item_kp=0):
    """Return (Proto.Item pointers, parsed_ok) from PacketData.AllPacketItems."""
    if not pd_ptr:
        return [], False
    try:
        pd_kp = snap.u64(pd_ptr)
        pd_fields = _fields(r, pd_kp)
        mt_off = _offset(pd_fields, "_managerType")
        if mt_off is not None and _u32(snap, pd_ptr, mt_off) not in (0, 1):
            return [], False
        normal_off = _offset(pd_fields, "_isNormalBag")
        if normal_off is not None and not _u8(snap, pd_ptr, normal_off):
            return [], False
        ap_off = _field_offset_contains(r, pd_kp, "AllPacketItems")
        if ap_off is None:
            return [], False
        proto_dict = snap.u64(pd_ptr + ap_off)
        if not proto_dict:
            return [], False
        pdict_kp = snap.u64(proto_dict)
        dict_off = _foff(r, pdict_kp, "_dict")
        if dict_off is None:
            return [], False
        dict_ptr = snap.u64(proto_dict + dict_off)
        if not dict_ptr:
            return [], False
        ptrs = []
        for _, val in _dict_entries(snap, r, dict_ptr, 20000):
            if not val:
                continue
            if item_kp and not _is_class(snap, val, item_kp):
                continue
            ptrs.append(val)
        return ptrs, True
    except Exception:
        return [], False


def _bag_packet_items(snap, r, packet_module_kp, packet_data_kp, item_kp):
    """Current normal bag items live in PacketModule._commonPacketData.

    The client converts server ItemManager payloads into PacketData caches;
    Proto.Item objects also linger for season bags, warehouse, orders and
    garbage-collected stacks, so heap scanning over-counts stars/items.
    """
    empty_result = None
    if packet_module_kp:
        for pm in _scan_objs(snap, packet_module_kp):
            try:
                pm_kp = snap.u64(pm)
                cp_off = _foff(r, pm_kp, "_commonPacketData")
                if cp_off is None:
                    continue
                pd_ptr = snap.u64(pm + cp_off)
                if not pd_ptr:
                    continue
                if packet_data_kp and not _is_class(snap, pd_ptr, packet_data_kp):
                    continue
                items, ok = _packet_data_items(snap, r, pd_ptr, item_kp)
                if ok:
                    if items:
                        return items, True
                    if empty_result is None:
                        empty_result = (items, True)
            except Exception:
                continue
    if packet_data_kp:
        for pd_ptr in _scan_objs(snap, packet_data_kp):
            try:
                items, ok = _packet_data_items(snap, r, pd_ptr, item_kp)
                if ok:
                    if items:
                        return items, True
                    if empty_result is None:
                        empty_result = (items, True)
            except Exception:
                continue
    return empty_result or ([], False)


def _read_bag(snap, r, item_kp, food_ext_kp=0, bag_info_kp=0, item_manager_kp=0,
              packet_module_kp=0, packet_data_kp=0):
    """Deduplicated bag item stacks: list of config/count/star/guid.

    Cooked dishes keep their quality star in FoodExtension.cookProficiencyLevel_
    (1..4, where 4 is MAX quality) rather than Item.starLevel_; creature items
    with a non-zero colorVariantId_ count towards the bag MAX (rainbow) total.
    """
    out = {}
    try:
        cfg_off = _foff(r, item_kp, "conFigID_", 0xe0)
        cnt_off = _foff(r, item_kp, "count_", 0x12c)
        star_off = _foff(r, item_kp, "starLevel_", 0x138)
        guid_off = _foff(r, item_kp, "gUID_", 0x148)
        ext_off = _foff(r, item_kp, "extension_", 56)
        var_off = _foff(r, item_kp, "colorVariantId_", 216)
        fpro_off = _foff(r, food_ext_kp, "cookProficiencyLevel_", 76) if food_ext_kp else None
    except Exception:
        return {}
    item_ptrs, packet_found = _bag_packet_items(snap, r, packet_module_kp, packet_data_kp, item_kp)
    if not packet_found:
        item_ptrs, managers = _bag_manager_items(snap, r, bag_info_kp, item_manager_kp)
        if not managers:
            print("extras_bag_fallback_scan", flush=True)
            item_ptrs = _scan_objs(snap, item_kp)
    for p in item_ptrs:
        try:
            cfg = _u32(snap, p, cfg_off)
            cnt = _u32(snap, p, cnt_off)
            star = _u32(snap, p, star_off)
            guid = snap.u64(p + guid_off)
            if not guid or not (1 <= cfg < 20000000) or not (1 <= cnt <= 1000000) or star > 10:
                continue
            variant = _u32(snap, p, var_off) if var_off is not None else 0
            if food_ext_kp and fpro_off is not None:
                ext = snap.u64(p + ext_off)
                if ext and _is_class(snap, ext, food_ext_kp):
                    fs = _u32(snap, ext, fpro_off)
                    if 1 <= fs <= 4:
                        star = fs  # 4 = MAX quality
            rec = {"config": cfg, "count": cnt, "star": star, "variant": bool(variant), "guid": str(guid)}
            if guid in out:
                if cnt > out[guid]["count"]:
                    out[guid] = rec
            else:
                out[guid] = rec
        except Exception:
            pass
    return out

def _extract_id_count(snap, r, pair):
    """Read IdCountPair / RewardItemData-like object for (item_id, count)."""
    if not pair:
        return None, 0
    try:
        kp = snap.u64(pair)
        fs = _fields(r, kp)
    except Exception:
        return None, 0
    id_val = None
    cnt_val = None
    # Prefer exact field names; fall back to substring matching.
    for wanted in ("id_", "itemConfigId_", "configId_", "itemID_", "itemId_", "id"):
        for f in fs:
            if f.get("name") == wanted:
                try:
                    id_val = _u32(snap, pair, int(f.get("offset") or 0))
                except Exception:
                    pass
                if id_val:
                    break
        if id_val:
            break
    if not id_val:
        for f in fs:
            n = (f.get("name") or "").lower()
            if "id" in n or "config" in n:
                v = _u32(snap, pair, int(f.get("offset") or 0))
                if v:
                    id_val = v
                    break
    for wanted in ("count_", "num_", "num", "count", "amount_"):
        for f in fs:
            if f.get("name") == wanted:
                try:
                    cnt_val = _u32(snap, pair, int(f.get("offset") or 0))
                except Exception:
                    pass
                if cnt_val:
                    break
        if cnt_val:
            break
    if not cnt_val:
        for f in fs:
            n = (f.get("name") or "").lower()
            if "count" in n or "num" in n or "amount" in n:
                v = _u32(snap, pair, int(f.get("offset") or 0))
                if v:
                    cnt_val = v
                    break
    return id_val, cnt_val or 0


def _read_luca(snap, r, idx, bag):
    kp = _class_ptr(r, idx.get("planet_tree"))
    if not kp:
        return {"available": False}
    best = None
    for p in _scan_objs(snap, kp):
        try:
            lvl = _u32(snap, p, _foff(r, kp, "levelId_", 0))
            up_off = _foff(r, kp, "upgradeCostItems_", 0)
            up_ptr = snap.u64(p + up_off) if up_off else 0
            if not (1 <= lvl <= 1000):
                continue
            if best is None or lvl > best[0]:
                best = (lvl, p, up_ptr)
        except Exception:
            pass
    if not best:
        return {"available": False}
    lvl, p, up_ptr = best
    pairs = _repeated_ptrs(snap, r, up_ptr, 20)
    costs = []
    for pair in pairs:
        iid, cnt = _extract_id_count(snap, r, pair)
        if iid and cnt:
            costs.append({"item_id": int(iid), "required": int(cnt)})
    item_cost = None
    for c in costs:
        if c["item_id"] == 20072:
            item_cost = c
            break
    if item_cost is None and costs:
        item_cost = costs[0]
    if not item_cost:
        return {"available": True, "level": int(lvl), "target_level": int(lvl),
                "current_level": int(lvl), "status": "max", "text": "已满级",
                "costs": costs}
    owned = sum(v["count"] for v in bag.values() if v["config"] == item_cost["item_id"])
    req = int(item_cost["required"])
    can = owned >= req
    return {
        "available": True,
        "level": lvl,
        "target_level": int(lvl),
        "current_level": max(1, int(lvl) - 1),
        "item_id": item_cost["item_id"],
        "owned": int(owned),
        "required": req,
        "can_upgrade": bool(can),
        "status": "can_upgrade" if can else "progress",
        "text": "可升级" if can else f"{owned}/{req}",
        "costs": costs,
    }


# ---------- shop ----------

def _read_shop(snap, r, idx):
    shop_kp = _class_ptr(r, idx.get("npc_shop"))
    item_kp = _class_ptr(r, idx.get("shop_item"))
    if not shop_kp or not item_kp:
        return None
    best = None
    for p in _scan_objs(snap, shop_kp):
        try:
            sid = _u32(snap, p, _foff(r, shop_kp, "storeId_", 0))
            npc = _u32(snap, p, _foff(r, shop_kp, "npcID_", 0))
            lst = snap.u64(p + _foff(r, shop_kp, "itemList_", 0))
            ptrs = _repeated_ptrs(snap, r, lst, 200)
            if sid <= 0 or npc <= 0 or len(ptrs) < 2:
                continue
            if best is None or len(ptrs) > len(best[3]):
                best = (sid, npc, p, ptrs)
        except Exception:
            pass
    if not best:
        return None
    sid, npc, p, ptrs = best
    icons = _icon_map()
    fields = {
        "itemID_": _foff(r, item_kp, "itemID_", 64),
        "price_": _foff(r, item_kp, "price_", 48),
        "cAmount_": _foff(r, item_kp, "cAmount_", 104),
        "itemCount_": _foff(r, item_kp, "itemCount_", 56),
        "discount_": _foff(r, item_kp, "discount_", 60),
        "cItemtype_": _foff(r, item_kp, "cItemtype_", 68),
        "cTypepage_": _foff(r, item_kp, "cTypepage_", 92),
        "confIndex_": _foff(r, item_kp, "confIndex_", 108),
        "gUID_": _foff(r, item_kp, "gUID_", 120),
    }
    items = []
    seen = set()
    for ip in ptrs:
        try:
            if not _is_class(snap, ip, item_kp):
                continue
            iid = _u32(snap, ip, fields["itemID_"])
            if not (1 <= iid < 100000000):
                continue
            guid = snap.u64(ip + fields["gUID_"]) if fields.get("gUID_") is not None else 0
            key = (iid, guid) if guid else (iid, len(items))
            if key in seen:
                continue
            seen.add(key)
            price = _i32(snap, ip, fields["price_"])
            amount = _i32(snap, ip, fields["cAmount_"], 1)
            stock = _i32(snap, ip, fields["itemCount_"])
            disc = _i32(snap, ip, fields["discount_"])
            itype = _i32(snap, ip, fields["cItemtype_"])
            page = _i32(snap, ip, fields["cTypepage_"])
            amt = max(1, amount) if amount != 0 else 1
            items.append({
                "id": iid,
                "name": _cfg_name(iid, "商品"),
                "icon": _icon_for(iid, icons),
                "price": max(0, price),
                "amount": amt,
                "stock": stock,
                "discount": disc,
                "type": itype,
                "page": page,
                # 格连商店中该组商品为“备忘所需”列表（页1、限购/每次 10 的家具组）
                # Use the limited-stock range rather than exact stock == 10 so a
                # sold-out memo item (stock 0) stays in the same group.
                "memo": bool(page == 1 and amt == 10 and 0 <= stock <= 10),
                # 页1 限购/每次 20 的为种子类，归入“缤纷园艺”
                "seed": bool(page == 1 and amt == 20 and 0 <= stock <= 20),
            })
        except Exception:
            pass
    if not items:
        return None
    return {
        "store_id": sid,
        "npc_id": npc,
        "day_key": _game_day_key(),
        "captured_at": datetime.datetime.now().isoformat(timespec="seconds"),
        "items": items,
    }


def _collect_shop(snap, r, idx, uid):
    # Always read the current shop state from this capture so stock/price
    # changes after purchases or a game-day rollover are visible immediately.
    # The per-day cache is only a fallback when the shop objects are absent.
    fresh = None
    try:
        fresh = _read_shop(snap, r, idx)
    except Exception as exc:
        print("extras_shop_failed", type(exc).__name__, exc, flush=True)
    if fresh:
        fresh["from_cache"] = False
        try:
            _atomic_json(SHOP_CACHE_PATH, dict(fresh, from_cache=False))
        except Exception as exc:
            print("extras_shop_cache_failed", type(exc).__name__, exc, flush=True)
        return fresh
    day_key = _game_day_key()
    cache = _load_json(SHOP_CACHE_PATH)
    if (isinstance(cache, dict) and cache.get("items")
            and cache.get("day_key") == day_key):
        out = dict(cache)
        out["from_cache"] = True
        return out
    return {"day_key": day_key, "items": [], "from_cache": False}


# ---------- npc ----------

_NPC_NAME_HINTS = {
    1010: "云果", 1017: "哈佩诺", 1013: "萨飞里", 1018: "缇卡",
    12: "绵朵莉", 1008: "热贝尔", 1019: "鹤玉", 11: "蛮蛮",
    1009: "伊佐奇", 1011: "多杰朗",
    1005: "幻雪", 1015: "纳蕾娜", 1007: "莫白",
    3: "格连", 5: "艾莎莎尼", 7: "墨尔斯", 14: "娜洛", 16: "鹊可",
    501: "咕咕", 505: "爪爪",
}
# 不展示的好感 NPC（用户指定移除）
_NPC_SKIP_IDS = {1005, 1015}


def _favour_lv_favour(snap, r, fav_kp, ptr):
    if not ptr or not _is_class(snap, ptr, fav_kp):
        return None
    try:
        return (_i32(snap, ptr, _foff(r, fav_kp, "lv", 84)),
                _i32(snap, ptr, _foff(r, fav_kp, "favour", 88)))
    except Exception:
        return None


def _read_increase_favours(snap, r, module, mod_kp):
    """npcId -> {favorIncreaseId: todayTriggerCount} from NpcGrowthModule."""
    out = {}
    off = _foff(r, mod_kp, "_npcIncreaseFavorData", 32)
    if off is None:
        return out
    try:
        top = snap.u64(module + off)
        for nid, inner_ptr in _dict_entries(snap, r, top, 100):
            if not inner_ptr or inner_ptr < 0x10000:
                continue
            inner = {}
            for fid, cnt in _dict_entries(snap, r, inner_ptr, 30):
                try:
                    if int(cnt) > 0:
                        inner[int(fid)] = int(cnt)
                except Exception:
                    pass
            if inner:
                out[int(nid)] = inner
    except Exception:
        pass
    return out


def _read_companion_star(snap, r, idx, now_ts=None):
    """Read CompanionStarModule: settlement, memories, StarBay diaries/starmap/labels/records."""
    out = {"available": False, "settled_ids": [], "npc": {}}
    kp = _class_ptr(r, idx.get("companion_star"))
    if not kp:
        return out
    comp_objs = _scan_objs(snap, kp)
    if not comp_objs:
        try:
            snap._heap_scan_cache.pop(int(kp), None)
        except Exception:
            pass
        comp_objs = _scan_objs(snap, kp)
    if not comp_objs:
        print("extras_companion_unavailable no_module", flush=True)
        return out
    # 星湾数据存在服务器镜像 _npc* 与本地缓存 _selfNpc* 两套字段；
    # 当前版本真实数据在 _npc*，_selfNpc* 常为空，读取时优先 _npc* 并兼容旧字段。
    ROLE_FIELDS = {
        "memory": ("_npcMemoryDatas", "_selfNpcMemoryDatas"),
        "diary": ("_npcDiaryDatas", "_selfNpcDiaryDatas"),
        "labels": ("_npcLabelDatas", "_selfNpcLabelDatas"),
        "starmap": ("_npcStarMapDatas", "_selfNpcStarMapDatas"),
        "action": ("_npcActionRecords",),
        "ids": ("_selfNpcIds", "_selfCompanionStarNpcIds"),
    }

    def _role_offsets(p):
        res = {}
        for role, names in ROLE_FIELDS.items():
            off = None
            for fn in names:
                o = _foff(r, kp, fn)
                if o is not None:
                    off = int(o)
                    break
            res[role] = off
        return res

    def _valid_dict(ptr, max_items=200):
        if not ptr:
            return []
        try:
            rows = _proto_dict_entries(snap, r, ptr, max_items)
        except Exception:
            return []
        out = []
        for k, v in rows:
            try:
                ki = int(k)
            except Exception:
                continue
            if 1 <= ki <= 3000 and v:
                out.append((ki, v))
        return out

    module, best = None, 0
    for p in comp_objs:
        try:
            offs = _role_offsets(p)
            counts = {}
            for role in ("memory", "diary", "labels", "starmap", "action"):
                o = offs.get(role)
                counts[role] = len(_valid_dict(_u64(snap, p, o), 60)) if o is not None else 0
            ids = []
            if offs.get("ids") is not None:
                ids = [int(x) for x in _u32_values_any(snap, r, _u64(snap, p, offs["ids"]), 64)
                       if 1 <= int(x) <= 3000]
            score = (counts.get("memory", 0) * 8 + counts.get("action", 0) * 5
                     + counts.get("diary", 0) * 3 + counts.get("labels", 0) * 3
                     + counts.get("starmap", 0) * 3 + len(ids) * 4)
            if module is None or score > best:
                module, best = p, score
        except Exception:
            pass
    if not module or best <= 0:
        print("extras_companion_unavailable empty_module objs=%d" % len(comp_objs), flush=True)
        return out

    def role_dict(role, max_items=200):
        for fn in ROLE_FIELDS.get(role, ()):
            o = _foff(r, kp, fn)
            if o is None:
                continue
            rows = _valid_dict(_u64(snap, module, int(o)), max_items)
            if rows:
                return rows
        return []

    settled = set()
    for fn in ("_selfNpcIds", "_selfCompanionStarNpcIds"):
        o = _foff(r, kp, fn)
        if o is None:
            continue
        try:
            for x in _u32_values_any(snap, r, _u64(snap, module, int(o)), 64):
                xi = int(x)
                if 1 <= xi <= 3000:
                    settled.add(xi)
        except Exception:
            pass
    out["available"] = True
    out["settled_ids"] = sorted(int(x) for x in settled)
    npc = {}
    def row(nid):
        nid = int(nid)
        rec = npc.get(nid)
        if rec is None:
            rec = {"settled": nid in settled, "first_land_time": 0, "settled_days": None,
                   "first_meet_time": 0, "first_meet_star_id": 0, "top_travel_partner_count": 0,
                   "invitation_count": 0, "star_express_finish_count": 0, "top_travel_partner_id": 0,
                   "favor_level_reach": [], "gift_emotion_memory": [],
                   "diaries": [], "labels": [], "star_map": [], "story_finished": [],
                   "action_records": []}
            npc[nid] = rec
        return rec
    now_ts = int(now_ts or time.time())
    # NpcMemoryData: first land / meet / partner / memories
    try:
        for nid, ptr in role_dict("memory", 200):
            if not ptr:
                continue
            mkp = snap.u64(ptr)
            if not mkp:
                continue
            r0 = row(nid)
            r0["first_meet_star_id"] = _u32(snap, ptr, _foff(r, mkp, "firstMeetStarId_", 48))
            r0["top_travel_partner_count"] = _u32(snap, ptr, _foff(r, mkp, "topTravelPartnerCount_", 52))
            r0["invitation_count"] = _u32(snap, ptr, _foff(r, mkp, "invitationCount_", 56))
            r0["star_express_finish_count"] = _u32(snap, ptr, _foff(r, mkp, "starExpressFinishCount_", 72))
            r0["top_travel_partner_id"] = _u32(snap, ptr, _foff(r, mkp, "topTravelPartnerNpcId_", 76))
            r0["first_meet_time"] = _u64(snap, ptr, _foff(r, mkp, "firstMeetTime_", 64))
            land = _u64(snap, ptr, _foff(r, mkp, "firstLandTime_", 80))
            if land > 10 ** 12:
                land //= 1000
            r0["first_land_time"] = land
            if land:
                r0["settled_days"] = max(0, int((now_ts - int(land)) // 86400))
            fl = _foff(r, mkp, "favorLevelReachList_", 32)
            if fl is not None:
                for sp in _repeated_ptrs(snap, r, snap.u64(ptr + fl), 64):
                    sc = _scrape_fields(snap, r, sp)
                    if sc:
                        r0["favor_level_reach"].append(sc)
            gm = _foff(r, mkp, "giftEmotionMemoryList_", 40)
            if gm is not None:
                for sp in _repeated_ptrs(snap, r, snap.u64(ptr + gm), 64):
                    sc = _scrape_fields(snap, r, sp)
                    if sc:
                        r0["gift_emotion_memory"].append(sc)
    except Exception as exc:
        print("extras_companion_memory_failed", type(exc).__name__, exc, flush=True)
    # StarBay diaries: Dict<npc, ProtoDict<index, DiaryEntry>>
    try:
        for nid, pd in role_dict("diary", 200):
            if not pd:
                continue
            r0 = row(nid)
            for ix, ep in _proto_dict_entries(snap, r, pd, 200):
                if not ep:
                    continue
                ekp = snap.u64(ep)
                if not ekp:
                    continue
                idx_v = _u32(snap, ep, _foff(r, ekp, "index_", 56)) or int(ix)
                ts = _i64(snap, ep, _foff(r, ekp, "unlockTimestamp_", 48))
                fk_off = _foff(r, ekp, "fileKey_", 40)
                fk = _cs_string(snap, snap.u64(ep + fk_off)) if fk_off is not None else ""
                snips = []
                sn_off = _foff(r, ekp, "memorySnippetList_", 32)
                if sn_off is not None:
                    for sp in _repeated_ptrs(snap, r, snap.u64(ep + sn_off), 8):
                        sc = _scrape_fields(snap, r, sp)
                        try:
                            skp = snap.u64(sp)
                            po = _foff(r, skp, "paramList_", 32)
                            if po is not None and skp:
                                params = []
                                for pp in _repeated_ptrs(snap, r, snap.u64(sp + po), 16):
                                    psc = _scrape_fields(snap, r, pp)
                                    if psc:
                                        params.append(psc)
                                if params:
                                    sc["params"] = params
                        except Exception:
                            pass
                        if sc:
                            snips.append(sc)
                status = _u32(snap, ep, _foff(r, ekp, "photoReviewStatus_", 60))
                r0["diaries"].append({"index": int(idx_v), "unlock_at": int(ts),
                                      "file_key": fk, "status": int(status), "snippets": snips})
            r0["diaries"].sort(key=lambda x: x["index"])
    except Exception as exc:
        print("extras_companion_diary_failed", type(exc).__name__, exc, flush=True)
    # Unlocked profile labels: Dict<npc, HashSet<uint32>>
    try:
        for nid, hp in role_dict("labels", 200):
            vals = sorted(int(x) for x in _u32_values_any(snap, r, hp, 200))
            if vals:
                row(nid)["labels"] = vals
    except Exception as exc:
        print("extras_companion_labels_failed", type(exc).__name__, exc, flush=True)
    # Star map completion: Dict<npc, ProtoDict<starMapId, NpcStarMapDataV2>>
    try:
        for nid, pd in role_dict("starmap", 200):
            if not pd:
                continue
            r0 = row(nid)
            for k, sp in _proto_dict_entries(snap, r, pd, 120):
                if not sp:
                    continue
                skp = snap.u64(sp)
                if not skp:
                    continue
                sid = _u32(snap, sp, _foff(r, skp, "starMapId_", 44)) or int(k)
                r0["star_map"].append({
                    "id": int(sid),
                    "finish_at": int(_i64(snap, sp, _foff(r, skp, "finishTime_", 32))),
                    "reward_taken": bool(_u8(snap, sp, _foff(r, skp, "isTakeReward_", 40))),
                })
            r0["star_map"].sort(key=lambda x: x["id"])
    except Exception as exc:
        print("extras_companion_starmap_failed", type(exc).__name__, exc, flush=True)
    # StarBay detailed action records: Dict<npc, ProtoList<NpcActionRecord>>
    try:
        for nid, pl in role_dict("action", 200):
            if not pl:
                continue
            recs = []
            for rp in _protoptr_list_ptrs(snap, r, pl, 200):
                if not rp:
                    continue
                rkp = snap.u64(rp)
                if not rkp:
                    continue
                co = _foff(r, rkp, "conditionIdList_", 32)
                eo = _foff(r, rkp, "effectIdList_", 40)
                to = _foff(r, rkp, "textGroupList_", 48)
                rec = {
                    "system_id": _u32(snap, rp, _foff(r, rkp, "systemId_", 56)),
                    "order_id": _u32(snap, rp, _foff(r, rkp, "systemOrderId_", 60)),
                    "npc_id": _u32(snap, rp, _foff(r, rkp, "npcCfgId_", 64)),
                    "time": int(_i64(snap, rp, _foff(r, rkp, "actionTime_", 72))),
                    "conditions": _repeated_u32(snap, r, snap.u64(rp + co), 20) if co is not None else [],
                    "effects": _repeated_u32(snap, r, snap.u64(rp + eo), 20) if eo is not None else [],
                    "text_groups": [],
                }
                if to is not None:
                    for tp in _repeated_ptrs(snap, r, snap.u64(rp + to), 8):
                        sc = _scrape_fields(snap, r, tp)
                        if sc:
                            rec["text_groups"].append(sc)
                recs.append(rec)
            recs.sort(key=lambda x: x["time"], reverse=True)
            row(nid)["action_records"] = recs[:50]
    except Exception as exc:
        print("extras_companion_actions_failed", type(exc).__name__, exc, flush=True)
    # 目前版本 _selfNpcIds 为空，但首次定居时间(firstLandTime_) 对已定居友邻有值，
    # 用它补全定居集合，避免全部显示未定居。
    for nid, rec in npc.items():
        if rec.get("first_land_time"):
            rec["settled"] = True
            settled.add(int(nid))
        elif int(nid) in settled:
            rec["settled"] = True
    out["settled_ids"] = sorted(int(x) for x in settled)
    out["npc"] = npc
    return out


def _read_npcs(snap, r, idx, uid=0, now_ts=None):
    mod_kp = _class_ptr(r, idx.get("npc_module"))
    talk_kp = _class_ptr(r, idx.get("npc_talk"))
    if not mod_kp:
        print("extras_npc_unavailable no_class", idx.get("npc_module"), flush=True)
        return {"available": False, "npcs": [], "foreign_world": False, "reason": "no_class"}
    mod_objs = _scan_objs(snap, mod_kp)
    if not mod_objs:
        # PSS 偶发读取失败可能让堆扫描缓存了空结果，清掉后重试一次。
        try:
            snap._heap_scan_cache.pop(int(mod_kp), None)
        except Exception:
            pass
        mod_objs = _scan_objs(snap, mod_kp)
    if not mod_objs:
        print("extras_npc_unavailable no_module", hex(mod_kp), flush=True)
        return {"available": False, "npcs": [], "foreign_world": False, "reason": "no_module"}
    # 选择好感字典条目最多的模块实例（游戏内可能存在多个实例或尚未初始化的副本）。
    module = None
    entries = []
    fav_field = "_selfNpcFavours"
    for p in mod_objs:
        try:
            off = _foff(r, mod_kp, "_selfNpcFavours")
            if off is None:
                continue
            q = snap.u64(p + off)
            cur = _dict_entries(snap, r, q, 100) if q else []
            if len(cur) > len(entries):
                module = p
                entries = cur
                fav_field = "_selfNpcFavours"
        except Exception:
            pass
    if not entries:
        # 兜底：个别时刻客户端只同步了服务器好感字典 _npcFavours。
        for p in mod_objs:
            try:
                off = _foff(r, mod_kp, "_npcFavours", 168)
                if off is None:
                    continue
                q = snap.u64(p + off)
                cur = _dict_entries(snap, r, q, 100) if q else []
                if len(cur) > len(entries):
                    module = p
                    entries = cur
                    fav_field = "_npcFavours"
            except Exception:
                pass
    if not module or not entries:
        print("extras_npc_unavailable no_entries modules=%d" % len(mod_objs), flush=True)
        return {"available": False, "npcs": [], "foreign_world": False, "reason": "no_entries"}
    if fav_field != "_selfNpcFavours":
        print("extras_npc_fallback field=%s entries=%d" % (fav_field, len(entries)), flush=True)
    server_favours = {}
    srv_off = _foff(r, mod_kp, "_npcFavours", 168)
    if srv_off is not None:
        try:
            for k, v in _dict_entries(snap, r, snap.u64(module + srv_off), 100):
                server_favours[int(k)] = v
        except Exception:
            pass
    increase = _read_increase_favours(snap, r, module, mod_kp)
    comp = _read_companion_star(snap, r, idx, now_ts)
    comp_npcs = comp.get("npc") or {}
    comp_ok = bool(comp.get("available"))
    settled_ids = set(comp.get("settled_ids") or [])
    # 星湾剧情完成列表（NpcGrowthModule._npcStoryRewardData）
    story = {}
    try:
        story_off = _foff(r, mod_kp, "_npcStoryRewardData", 160)
        if story_off is not None:
            for nid, sp in _proto_dict_entries(snap, r, snap.u64(module + story_off), 100):
                if not sp:
                    continue
                skp = snap.u64(sp)
                if not skp:
                    continue
                fo = _foff(r, skp, "finishStoryOrderList_", None)
                vals = _repeated_u32(snap, r, snap.u64(sp + fo), 200) if fo is not None else []
                if vals:
                    story[int(nid)] = [int(x) for x in vals]
    except Exception:
        pass
    for nid, vals in story.items():
        c = comp_npcs.setdefault(int(nid), {})
        c["story_finished"] = vals
    # active talk records, latest per npcCfgId
    talks = {}
    if talk_kp:
        for p in _scan_objs(snap, talk_kp):
            try:
                nid = _u32(snap, p, _foff(r, talk_kp, "npcCfgId_", 0))
                if not nid:
                    continue
                rec = {
                    "total": _u32(snap, p, _foff(r, talk_kp, "totalTalkCount_", 0)),
                    "today": _u32(snap, p, _foff(r, talk_kp, "todayTalkCount_", 0)),
                    "last": _i32(snap, p, _foff(r, talk_kp, "lastTalkTimestamp_", 0)),
                }
                old = talks.get(nid)
                if old is None or (rec["last"], rec["today"], rec["total"]) > (old["last"], old["today"], old["total"]):
                    talks[nid] = rec
            except Exception:
                pass
    fav_kp = _class_ptr(r, idx.get("favour_data"))
    # 统一按游戏日（06:00 至次日 06:00）判断“今日”；优先使用快照世界时间。
    start, end = _game_day_bounds(int(now_ts or time.time()))
    settle_count = _u32(snap, module, _foff(r, mod_kp, "NpcCurrentSettleDownNum", 208))
    settle_cap = _u32(snap, module, _foff(r, mod_kp, "NpcCanSettleDownNum", 212))
    npcs = []
    for key, ptr in entries:
        nid = int(key)
        if nid in _NPC_SKIP_IDS:
            continue
        if not _is_class(snap, ptr, fav_kp):
            continue
        try:
            lv = _i32(snap, ptr, _foff(r, fav_kp, "lv", 84))
            favour = _i32(snap, ptr, _foff(r, fav_kp, "favour", 88))
            self_favour = int(favour)
            srv = _favour_lv_favour(snap, r, fav_kp, server_favours.get(nid))
            if srv is not None:
                lv = max(lv, int(srv[0]))
                favour = max(favour, int(srv[1]))
            triggers = increase.get(nid) or {}
            gifts_ptr = snap.u64(ptr + _foff(r, fav_kp, "gifts", 16))
            gift_raw = []
            for gp in _list_ptrs(snap, r, gifts_ptr, 20):
                if gp and _is_class(snap, gp, _class_ptr(r, idx.get("nick_name"))):
                    continue
                gift_raw.append(hex(gp))
            custom = ""
            try:
                nick_kp = _class_ptr(r, idx.get("nick_name"))
                nnd_ptr = snap.u64(ptr + _foff(r, fav_kp, "_nickNameData", 32))
                if nnd_ptr:
                    nnd_kp = snap.u64(nnd_ptr)
                    nn_off = _foff(r, nnd_kp, "_npcNickName")
                    if nn_off is not None:
                        nn = snap.u64(nnd_ptr + nn_off)
                        if nn and nick_kp and _is_class(snap, nn, nick_kp):
                            c_off = _foff(r, nick_kp, "_customNickName")
                            if c_off is not None:
                                custom = _cs_string(snap, snap.u64(nn + c_off))
            except Exception:
                pass
            t = talks.get(nid)
            chat_trig = int(triggers.get(2, 0) or 0)
            raw_last_ts = int((t or {}).get("last", 0) or 0)
            last_ts = raw_last_ts // 1000 if raw_last_ts > 10 ** 12 else raw_last_ts
            talk_today_record = int((t or {}).get("today", 0) or 0)
            # 游戏跨 06:00 未重启时，客户端缓存的 todayTalkCount_ / 今日触发计数
            # 可能仍是前一天的旧值；只要存在最后闲聊时间，就以该时间是否落在
            # 当前游戏日内为准，不再用旧计数兜底。
            if last_ts > 0:
                chat_today = start <= last_ts < end
                if not chat_today and (talk_today_record > 0 or chat_trig > 0):
                    print("extras_npc_stale_talk", nid, last_ts, talk_today_record, chat_trig, flush=True)
            else:
                chat_today = bool(chat_trig > 0 or talk_today_record > 0)
            # 赠礼触发：BFavorIncreaseValueCfg 中目前确认的 id=1；
            # 不把尚未确认的 3/4 以及服务器好感差额当作送礼。
            gift_trig = int(triggers.get(1, 0) or 0) > 0
            c = comp_npcs.get(nid) or {}
            gm = c.get("gift_emotion_memory") or []
            today_gm = 0
            gm_has_time = False
            for g in gm:
                for k, v in g.items():
                    kl = k.lower()
                    if ("time" in kl or "date" in kl) and isinstance(v, int):
                        gm_has_time = True
                        ts = v // 1000 if v > 10 ** 12 else v
                        if start <= ts < end:
                            today_gm += 1
                            break
            # 星湾行动记录中 system_id=2 / order_id=0 为赠礼行为（效果值含礼物配置），
            # 可提供历史赠礼记录与今日赠礼判定。
            acts = c.get("action_records") or []
            gift_acts = [r for r in acts if int(r.get("system_id") or 0) == 2]
            today_gift_acts = 0
            for r in gift_acts:
                ts = int(r.get("time") or 0)
                ts = ts // 1000 if ts > 10 ** 12 else ts
                if start <= ts < end:
                    today_gift_acts += 1
            gift_records = len(gift_acts) or max(len(gm), len(gift_raw))
            chatted_today = bool(chat_today)
            gift_acts_have_time = any(int(r.get("time") or 0) > 0 for r in gift_acts)
            has_gift_time_data = bool(gift_acts_have_time or gm_has_time)
            if has_gift_time_data:
                gifted_today = bool(today_gm > 0 or today_gift_acts > 0)
            else:
                # 无时间戳可校验时才回退到客户端触发计数。
                gifted_today = bool(gift_trig)
            if last_ts > 0:
                today_talk_count = max(talk_today_record, 1) if chat_today else 0
            else:
                today_talk_count = max(talk_today_record, chat_trig)
            name = custom or _NPC_NAME_HINTS.get(nid) or _cfg_name(nid, "NPC")

            def iso(ts):
                if not ts:
                    return ""
                try:
                    return datetime.datetime.fromtimestamp(int(ts)).isoformat(timespec="seconds")
                except Exception:
                    return ""
            settled = bool(nid in settled_ids or c.get("settled") or c.get("first_land_time")) if comp_ok else None
            # 未解锁友邻在 _npcFavours 中也会以 Lv.1/好感 0 的占位数据出现，
            # 不能直接当成已遇见；以好感、等级、星湾剧情/行动记录综合判定。
            unlocked = bool(favour > 0 or lv > 1 or c.get("story_finished") or c.get("action_records"))
            npcs.append({
                "id": nid,
                "name": name,
                "unlocked": unlocked,
                "level": lv,
                "favour": favour,
                "self_favour": self_favour,
                "chatted_today": chatted_today,
                "gifted_today": gifted_today,
                "today_talk_count": today_talk_count,
                "gift_records": gift_records,
                "settled": settled,
                "settled_days": c.get("settled_days"),
                "first_land_at": iso(c.get("first_land_time")),
                "first_land_time": int(c.get("first_land_time") or 0),
                "first_meet_at": iso(c.get("first_meet_time")),
                "invitation_count": int(c.get("invitation_count") or 0),
                "top_travel_partner_count": int(c.get("top_travel_partner_count") or 0),
                "top_travel_partner_id": int(c.get("top_travel_partner_id") or 0),
                "star_express_finish_count": int(c.get("star_express_finish_count") or 0),
                "favor_level_reach": c.get("favor_level_reach") or [],
                "labels": c.get("labels") or [],
                "story_finished": c.get("story_finished") or [],
            })
        except Exception:
            pass
    if not npcs and fav_field != "_selfNpcFavours":
        print("extras_npc_unavailable filtered_empty entries=%d" % len(entries), flush=True)
        return {"available": False, "npcs": [], "foreign_world": False, "reason": "filtered_empty"}
    npcs.sort(key=lambda x: (-x["level"], x["id"]))
    return {"available": True, "npcs": npcs,
            "settled_ids": sorted(int(x) for x in settled_ids),
            "settled_count": int(settle_count or len(settled_ids)),
            "settle_cap": int(settle_cap),
            "companion_available": comp_ok,
            "foreign_world": False,
            "stale": False,
            "gift_note": "今日按游戏日 06:00 至次日 06:00 统计：闲聊优先依据记录的最后闲聊时间，送礼优先依据带时间戳的星湾赠礼行动/记忆；仅在缺少时间戳时回退到今日触发计数。礼物记录来自星湾赠礼行动。"}


# ---------- achievements ----------

def _read_recipes(snap, r, idx):
    kp = _class_ptr(r, idx.get("cook_recipe"))
    if not kp:
        return {}
    out = {}
    try:
        off_id = _foff(r, kp, "id_", 104)
        off_prof = _foff(r, kp, "proficiency_", 88)
        off_full = _foff(r, kp, "isFullyProficient_", 102)
        off_learn = _foff(r, kp, "isLearned_", 100)
        off_count = _foff(r, kp, "cookCount_", 108)
    except Exception:
        return {}
    for p in _scan_objs(snap, kp):
        try:
            rid = _u32(snap, p, off_id)
            if not (2000000 <= rid <= 3000000):
                continue
            prof = _u32(snap, p, off_prof)
            if prof > 1000:
                continue
            rec = {
                "learned": bool(_u8(snap, p, off_learn)),
                "proficiency": int(prof),
                "full": bool(_u8(snap, p, off_full)),
                "cook_count": _u32(snap, p, off_count),
            }
            old = out.get(str(rid))
            if old is None or (rec["learned"], rec["proficiency"]) > (old["learned"], old["proficiency"]):
                out[str(rid)] = rec
        except Exception:
            pass
    return out


_ACHIEVEMENT_META = None


def _achievement_meta():
    global _ACHIEVEMENT_META
    if _ACHIEVEMENT_META is not None:
        return _ACHIEVEMENT_META
    out = {}
    try:
        with open(os.path.join(HERE, "handbook_data.json"), encoding="utf-8-sig") as f:
            hb = json.load(f)
        groups = ((hb.get("achievements") or {}).get("groups") or {})
        for gid, g in groups.items():
            if isinstance(g, dict):
                out[str(gid)] = {"name": g.get("name") or "", "category": g.get("category") or ""}
    except Exception:
        out = {}
    _ACHIEVEMENT_META = out
    return out


def _read_achievements(snap, r, idx):
    kp = _class_ptr(r, idx.get("lemi"))
    if not kp:
        return {"available": False, "items": []}
    meta = _achievement_meta()
    seen = {}
    for p in _scan_objs(snap, kp):
        try:
            group = _u32(snap, p, _foff(r, kp, "AchieveGroupId", 0))
            step = _u32(snap, p, _foff(r, kp, "GroupStepId", 0))
            if not group:
                continue
            cur = _u32(snap, p, _foff(r, kp, "CurrentProgress", 0))
            target = _u32(snap, p, _foff(r, kp, "TargetProgress", 0))
            done = bool(_u8(snap, p, _foff(r, kp, "IsGroupDone", 0)))
            display = bool(_u8(snap, p, _foff(r, kp, "IsDisplay", 0)))
            finish = _u32(snap, p, _foff(r, kp, "FinishTimestamp", 0))
            item = {
                "group": int(group),
                "step": int(step),
                "current": int(cur),
                "target": int(target),
                "done": bool(done or finish > 0),
                "hidden": not display,
                "finish_at": int(finish),
                "reward_taken": bool(_u8(snap, p, _foff(r, kp, "IsRewardTaken", 0))),
                "all_reward_taken": bool(_u8(snap, p, _foff(r, kp, "IsAllRewardTaken", 0))),
                "category": (meta.get(str(int(group))) or {}).get("category") or f"成就组 {group}",
                "name": (meta.get(str(int(group))) or {}).get("name") or f"成就 {group}-{step}",
            }
            key = (int(group), int(step))
            old = seen.get(key)
            if old is None or (item["current"], item["done"]) > (old["current"], old["done"]):
                seen[key] = item
        except Exception:
            pass
    items = sorted(seen.values(), key=lambda x: (x["group"], x["step"]))
    return {"available": True, "items": items}


# ---------- world / weather ----------

# ---------- TV shop & weather forecast ----------

def _repeated_u32(snap, r, ptr, limit=64):
    out = []
    if not ptr:
        return out
    try:
        cnt = _u32(snap, ptr, 0x18, 0)
        arr = snap.u64(ptr + 0x10)
        if not arr or cnt <= 0 or cnt > limit:
            return out
        arr_kp = snap.u64(arr)
        stride = struct.unpack("<H", snap.read(arr_kp + r.element_size_offset, 2))[0]
        if stride not in (1, 2, 4, 8):
            stride = 4
        for i in range(min(cnt, limit)):
            raw = snap.read(arr + 0x20 + i * stride, stride)
            out.append(int.from_bytes(raw[:min(4, stride)], "little"))
    except Exception:
        pass
    return out


def _read_tv_shop(snap, r, idx):
    mod_kp = _class_ptr(r, idx.get("shop_module"))
    page_kp = _class_ptr(r, idx.get("tv_page"))
    goods_kp = _class_ptr(r, idx.get("tv_goods"))
    if not mod_kp:
        return None
    for p in _scan_objs(snap, mod_kp):
        try:
            sd_off = _foff(r, mod_kp, "<shopData>k__BackingField", 24)
            sd = snap.u64(p + sd_off) if sd_off is not None else 0
            if not sd:
                continue
            if not mod_kp or not sd:
                continue
            all_off = _foff(r, snap.u64(sd), "_tvShopAllData", 64)
            allp = snap.u64(sd + all_off) if all_off is not None else 0
            if not allp:
                continue
            pl_off = _foff(r, snap.u64(allp), "pageList_", 40)
            pl = snap.u64(allp + pl_off) if pl_off is not None else 0
            page_ptrs = _repeated_ptrs(snap, r, pl, 30)
            if not page_ptrs:
                continue
            pages = []
            all_items = []
            g_offs = {
                "goods_id": _foff(r, goods_kp, "goodsId_", 44) if goods_kp else 44,
                "item_config_id": _foff(r, goods_kp, "itemConfigId_", 64) if goods_kp else 64,
                "price": _foff(r, goods_kp, "price_", 48) if goods_kp else 48,
                "original_price": _foff(r, goods_kp, "originalPrice_", 40) if goods_kp else 40,
                "cost_token_id": _foff(r, goods_kp, "costTokenId_", 36) if goods_kp else 36,
                "limit": _foff(r, goods_kp, "limitNum_", 56) if goods_kp else 56,
                "bag_limit": _foff(r, goods_kp, "itemBagLimit_", 60) if goods_kp else 60,
                "sold": _foff(r, goods_kp, "soldNum_", 32) if goods_kp else 32,
                "is_new": _foff(r, goods_kp, "isNew_", 53) if goods_kp else 53,
                "is_favorite": _foff(r, goods_kp, "isFavorite_", 52) if goods_kp else 52,
            }
            for pg in page_ptrs:
                try:
                    if page_kp and not _is_class(snap, pg, page_kp):
                        continue
                    pid = _u32(snap, pg, _foff(r, page_kp, "pageId_", 40) if page_kp else 40, 0)
                    gl_off = _foff(r, page_kp, "goodList_", 32) if page_kp else 32
                    gl = snap.u64(pg + gl_off) if gl_off is not None else 0
                    goods = []
                    for gp in _repeated_ptrs(snap, r, gl, 300):
                        try:
                            if goods_kp and not _is_class(snap, gp, goods_kp):
                                continue
                            cfg = _u32(snap, gp, g_offs["item_config_id"], 0)
                            if not (1 <= cfg < 20000000):
                                continue
                            rec = {
                                "config_id": int(cfg),
                                "goods_id": _u32(snap, gp, g_offs["goods_id"], 0),
                                "price": max(0, _i32(snap, gp, g_offs["price"], 0)),
                                "original_price": max(0, _i32(snap, gp, g_offs["original_price"], 0)),
                                "token_id": _u32(snap, gp, g_offs["cost_token_id"], 0),
                                "limit": _u32(snap, gp, g_offs["limit"], 0),
                                "bag_limit": _u32(snap, gp, g_offs["bag_limit"], 0),
                                "sold": _u32(snap, gp, g_offs["sold"], 0),
                                "is_new": bool(_u8(snap, gp, g_offs["is_new"])),
                                "is_favorite": bool(_u8(snap, gp, g_offs["is_favorite"])),
                                "page_id": int(pid),
                            }
                            goods.append(rec)
                            all_items.append(rec)
                        except Exception:
                            pass
                    if goods:
                        pages.append({"page_id": int(pid), "goods": goods})
                except Exception:
                    pass
            if not all_items:
                continue
            pages.sort(key=lambda x: x["page_id"])
            return {
                "available": True,
                "day_key": _game_day_key(),
                "captured_at": datetime.datetime.now().isoformat(timespec="seconds"),
                "total": len(all_items),
                "pages": pages,
                "items": all_items,
            }
        except Exception:
            pass
    return None


def _collect_tv_shop(snap, r, idx, uid):
    # Same as the Gelian shop: read fresh every capture (sold counts/limit
    # change after buying), fall back to the cached snapshot if unavailable.
    fresh = None
    try:
        fresh = _read_tv_shop(snap, r, idx)
    except Exception as exc:
        print("extras_tvshop_failed", type(exc).__name__, exc, flush=True)
    if fresh:
        fresh["from_cache"] = False
        try:
            _atomic_json(TVSHOP_CACHE_PATH, dict(fresh, from_cache=False))
        except Exception as exc:
            print("extras_tvshop_cache_failed", type(exc).__name__, exc, flush=True)
        return fresh
    day_key = _game_day_key()
    cache = _load_json(TVSHOP_CACHE_PATH)
    if (isinstance(cache, dict) and cache.get("items")
            and cache.get("day_key") == day_key):
        out = dict(cache)
        out["from_cache"] = True
        return out
    return {"available": False, "day_key": day_key, "items": [], "pages": []}


def _weather_calendar_cfg():
    global _WEATHER_CAL_CACHE
    if _WEATHER_CAL_CACHE is not None:
        return _WEATHER_CAL_CACHE
    cfg = {}
    try:
        hb = _load_json(os.path.join(HERE, "handbook_data.json"), {}) or {}
        w = hb.get("weather") or {}
        if isinstance(w.get("modes"), dict) and isinstance(w.get("arrays"), dict):
            cfg = w
    except Exception:
        cfg = {}
    _WEATHER_CAL_CACHE = cfg
    return cfg


def _md_in_range(month, day, sm, sd, em, ed):
    x = int(month) * 100 + int(day)
    s = int(sm) * 100 + int(sd)
    e = int(em) * 100 + int(ed)
    if s <= e:
        return s <= x <= e
    return x >= s or x <= e


def _season_weather_day(cfg, d):
    """返回 (季节内第几天(从1开始), 季节配置)；按游戏 06:00 换日。"""
    seasons = cfg.get("seasons") or []
    if not seasons:
        return None, None
    try:
        gd = datetime.datetime(int(d.year), int(d.month), int(d.day), 6, 0, 0)
        for s in seasons:
            try:
                st = datetime.datetime.strptime(str(s.get("start_time") or ""), "%Y-%m-%d %H:%M:%S")
                en = datetime.datetime.strptime(str(s.get("end_time") or ""), "%Y-%m-%d %H:%M:%S")
            except Exception:
                continue
            if st <= gd <= en:
                day_num = (gd - st).days + 1
                if day_num > 0:
                    return day_num, s
    except Exception:
        pass
    return None, None


def _calendar_day(cfg, d):
    """按游戏配置推算某个游戏日（06:00 起）的天气模式与逐时状态。

    配置算法：游戏日日期落入 BWeatherProbIndexCfg 区间 -> probindex；
    取 BWeatherModeIndexCfg(galaxy1) 中该 probindex 的 100 项模式表，
    按当前季节内第几天（从 1 开始，06:00 换日）选择当天模式；
    BWeatherModeCfg.weatherperhour[slot] 的 slot=0 对应 06:00，依次到次日 05:00。
    """
    states = (cfg.get("state_names") or {})
    modes = cfg.get("modes") or {}
    rows = [x for x in (cfg.get("prob_rows") or []) if int(x.get("galaxyid") or 0) == 1] or (cfg.get("prob_rows") or [])
    arrays = cfg.get("arrays") or {}
    if not modes or not rows or not arrays:
        return None
    row = None
    for x in rows:
        try:
            if _md_in_range(d.month, d.day, x.get("startmonth") or 1, x.get("startday") or 1,
                            x.get("endmonth") or 12, x.get("endday") or 31):
                row = x
                break
        except Exception:
            pass
    if not row:
        row = rows[0]
    try:
        pidx = int(row.get("probindex") or 0)
        arr = arrays.get("1:%d" % pidx) or arrays.get("2:%d" % pidx)
        if not arr:
            for k, v in arrays.items():
                if str(k).endswith(":%d" % pidx) and v:
                    arr = v
                    break
    except Exception:
        arr = None
    if not arr:
        return None
    day_num, _season = _season_weather_day(cfg, d)
    if day_num is not None:
        mode_id = int(arr[(day_num - 1) % len(arr)])
    else:
        doy = d.timetuple().tm_yday
        mode_id = int(arr[(doy - 1) % len(arr)])
    md = modes.get(str(mode_id)) or {}
    per = list(md.get("perhour") or [])
    if not per:
        return None
    while len(per) < 24:
        per.append(per[-1])
    per = per[:24]
    wdir = int(row.get("basewinddir") or 0)
    wforce = int(row.get("basewindforce") or 0)
    hours = []
    for slot in range(24):
        sid = int(per[slot])
        nm = states.get(str(sid), "")
        hours.append({"basic_type": sid, "wind_speed": wforce, "wind_dir": wdir,
                      "extend_types": [], "name": nm})
    return {
        "id": mode_id,
        "mode": md.get("mode") or "",
        "date": d.strftime("%Y-%m-%d"),
        "hours": hours,
        "wind_speed": wforce,
        "wind_dir": wdir,
        "probindex": pidx,
    }


def _calendar_forecast(ts, days=7):
    cfg = _weather_calendar_cfg()
    if not cfg:
        return None
    states = cfg.get("state_names") or {}
    try:
        base_dt = datetime.datetime.fromtimestamp(int(ts))
    except Exception:
        base_dt = datetime.datetime.now()
    # 游戏每日 06:00 刷新：03:00 仍属于前一游戏日（如 12-27 03:00 -> 12-26 游戏日）。
    game_day0 = (base_dt - datetime.timedelta(hours=6)).date()
    cache = {}

    def _day_row(d):
        if d not in cache:
            cache[d] = _calendar_day(cfg, d)
        return cache[d]

    out_days = []
    current = None
    now_s = int(ts)
    for off in range(max(1, int(days))):
        gd = game_day0 + datetime.timedelta(days=off)
        row = _day_row(gd)
        if not row:
            continue
        slots = []
        for idx in range(24):
            clock_total = 6 + idx  # 06:00..23:00 -> 次日 00:00..05:00
            cal_h = clock_total % 24
            cal_date = gd + datetime.timedelta(days=clock_total // 24)
            hr = row["hours"][idx]  # weatherperhour[0] 对应 06:00
            slot_dt = datetime.datetime(cal_date.year, cal_date.month, cal_date.day, cal_h, 0, 0)
            slot_ts = int(slot_dt.timestamp())
            slots.append({
                "slot": idx,
                "clock_hour": cal_h,
                "hour": cal_h,
                "date": cal_date.strftime("%Y-%m-%d"),
                "ts": slot_ts,
                "end_ts": slot_ts + 3600,
                "basic_type": int(hr.get("basic_type") or 0),
                "name": hr.get("name") or states.get(str(hr.get("basic_type") or 0), ""),
                "wind_speed": int(hr.get("wind_speed") or 0),
                "wind_dir": int(hr.get("wind_dir") or 0),
            })
        if not slots:
            continue
        r0 = row
        rep_sid = int(slots[6]["basic_type"] if len(slots) > 6 else slots[0]["basic_type"])
        day_name = states.get(str(rep_sid), "") or slots[0]["name"] or ("天气 #%d" % rep_sid)
        dayrec = {
            "id": int(r0.get("id") or 0),
            "mode": r0.get("mode") or "",
            "date": gd.strftime("%Y-%m-%d"),
            "hours": slots,
            "basic_type": rep_sid,
            "name": day_name,
            "wind_speed": int(r0.get("wind_speed") or 0),
            "wind_dir": int(r0.get("wind_dir") or 0),
        }
        out_days.append(dayrec)
        if off == 0:
            cur_slot = next((s for s in slots if s["ts"] <= now_s < s["end_ts"]), slots[0])
            current = {
                "id": dayrec["id"],
                "mode": dayrec.get("mode"),
                "state_id": cur_slot["basic_type"],
                "name": cur_slot["name"],
                "hour": cur_slot["clock_hour"],
                "slot_index": cur_slot["slot"],
                "ts": cur_slot["ts"],
            }
    if not out_days:
        return None
    return {
        "available": True,
        "source": "config_calendar",
        "now_ts": now_s,
        "day_start_hour": 6,
        "forecast_ids": [int(x["id"]) for x in out_days],
        "today": out_days[0],
        "days": out_days,
        "current": current or {
            "id": out_days[0]["id"],
            "mode": out_days[0].get("mode"),
            "state_id": out_days[0]["basic_type"],
            "name": out_days[0]["name"],
            "hour": base_dt.hour,
        },
    }


def _parse_weather_detail(snap, r, ptr):
    if not ptr:
        return None
    try:
        kp = snap.u64(ptr)
        if not kp:
            return None
        ph_off = _foff(r, kp, "perHour_", 32)
        ph = snap.u64(ptr + ph_off) if ph_off is not None else 0
        hours = []
        states = (_weather_calendar_cfg().get("state_names") or {})
        for hp in _repeated_ptrs(snap, r, ph, 48):
            try:
                hkp = snap.u64(hp)
                ext_off = _foff(r, hkp, "extendTypeList_", 32)
                ext_ptr = snap.u64(hp + ext_off) if ext_off is not None else 0
                h = {
                    "basic_type": _u32(snap, hp, _foff(r, hkp, "basicType_", 48), 0),
                    "wind_speed": _i32(snap, hp, _foff(r, hkp, "windSpeedLevel_", 40), 0),
                    "wind_dir": _i32(snap, hp, _foff(r, hkp, "windDirection_", 44), 0),
                    "extend_types": _repeated_u32(snap, r, ext_ptr, 16),
                }
                sid = h["basic_type"]
                if isinstance(sid, int) and str(sid) in states:
                    h["name"] = states.get(str(sid), "")
                    hours.append(h)
            except Exception:
                pass
        if not hours or len(hours) > 48:
            return None
        did = _u32(snap, ptr, _foff(r, kp, "id_", 40), 0)
        mode = _u32(snap, ptr, _foff(r, kp, "mode_", 44), 0)
        if not (0 < did <= 1000000):
            return None
        return {"id": int(did), "mode": int(mode), "hours": hours}
    except Exception:
        return None


def _read_forecast(snap, r, idx, now_ts=None):
    ts = int(now_ts or time.time())
    out = {"available": False, "forecast_ids": [], "today": None, "days": [], "source": "none", "now_ts": ts}
    kp = _class_ptr(r, idx.get("world_weather"))
    if kp:
        for p in _scan_objs(snap, kp):
            try:
                fptr = snap.u64(p + _foff(r, kp, "forecastWeatherIdList_", 32))
                fids = _repeated_u32(snap, r, fptr, 32)
                today_ptr = snap.u64(p + _foff(r, kp, "todayWeatherDetail_", 40))
                curr = _u32(snap, p, _foff(r, kp, "currWeatherId_", 48), 0)
                prev = _u32(snap, p, _foff(r, kp, "prevWeatherId_", 56), 0)
                today = _parse_weather_detail(snap, r, today_ptr) if today_ptr else None
                if fids or today or curr or prev:
                    out.update({"forecast_ids": [int(x) for x in fids if 0 < x < 1000000],
                                "curr_weather_id": int(curr), "prev_weather_id": int(prev),
                                "today": today, "source": "world_weather"})
                    if fids or today:
                        out["available"] = True
                    break
            except Exception:
                pass
    rsp_kp = _class_ptr(r, idx.get("weather_rsp"))
    if rsp_kp:
        for p in _scan_objs(snap, rsp_kp):
            try:
                dptr = snap.u64(p + _foff(r, rsp_kp, "dayDetailList_", 32))
                days = []
                for dp in _repeated_ptrs(snap, r, dptr, 14):
                    det = _parse_weather_detail(snap, r, dp)
                    if det:
                        days.append(det)
                if days:
                    out["days"] = days[:14]
                    out["available"] = True
                    if out.get("source") in (None, "none"):
                        out["source"] = "hourly_rsp"
                    break
            except Exception:
                pass
    if not out.get("available") or (not out.get("days") and not out.get("today")):
        cal = _calendar_forecast(ts, days=7)
        if cal:
            # 协议对象未加载时，以游戏日历天气配置推算；保留已有协议字段优先。
            out["available"] = True
            out["source"] = "config_calendar" if not out.get("today") else out.get("source")
            out["forecast_ids"] = cal["forecast_ids"]
            out["today"] = out.get("today") or cal["today"]
            out["days"] = cal["days"]
            out["current"] = cal["current"]
    if not out.get("available"):
        out["reason"] = "not_in_snapshot"
    return out


def _detect_region(rep, col):
    w = rep.get("world") or {}
    explicit = w.get("region_name") or w.get("region") or ""
    if explicit in ("塔法", "禾夏", "星屿", "塔法星屿", "禾夏星屿", "沐雪季星屿", "未知地区"):
        return explicit
    latest = getattr(col, "latest_state", None) or {}
    ents = latest.get("entities") or []
    has_tafa = has_hexia = has_snow = False
    for e in ents:
        if not isinstance(e, dict):
            continue
        a = str(e.get("asset_path") or "").lower()
        if not a:
            continue
        camp = any(x in a for x in ("yingdi", "areabldg", "maincamp", "youlinzhongxin")) or e.get("category") == "building"
        if not camp:
            continue
        if "muxue" in a or "h84" in a:
            has_snow = True
        if "tafayingdi" in a or "_tafa_" in a or "/tafa/" in a or "tafa_" in a:
            has_tafa = True
        if "hexia" in a or "hexiayingdi" in a or "_hexia_" in a:
            has_hexia = True
        if "80051" in a:
            has_tafa = True
    star = w.get("scene_id") is not None and int(w.get("scene_id") or 0) != 2
    val = "未知地区"
    if has_snow:
        val = "沐雪季星屿"
    elif has_tafa:
        val = "塔法星屿" if star else "塔法"
    elif has_hexia:
        val = "禾夏星屿" if star else "禾夏"
    elif star:
        gal = str(w.get("galaxy") or w.get("mainland_name") or w.get("planet") or "")
        import re as _re
        if _re.search(r"塔法|tafa|taffeh", gal, _re.I):
            val = "塔法星屿"
        elif _re.search(r"禾夏|hexia", gal, _re.I):
            val = "禾夏星屿"
    return val


_WORLD_ID_SALT = None


def _world_identity_key(kind, *values):
    """用本机盐值把星球/用户 ID 转成稳定匿名键，后端用于归并、前端不暴露原始 ID。"""
    global _WORLD_ID_SALT
    if not values or not any(values):
        return ""
    if _WORLD_ID_SALT is None:
        key_path = os.path.join(STATE, "world_identity.key")
        salt = ""
        try:
            with open(key_path, encoding="utf-8") as f:
                salt = f.read().strip()
        except Exception:
            salt = ""
        if not salt:
            import secrets as _secrets
            salt = _secrets.token_hex(16)
            try:
                os.makedirs(STATE, exist_ok=True)
                with open(key_path, "w", encoding="utf-8") as f:
                    f.write(salt)
            except Exception:
                pass
        _WORLD_ID_SALT = salt
    import hashlib as _hashlib
    import hmac as _hmac
    msg = "|".join([str(kind)] + [str(v) for v in values]).encode("utf-8")
    return _hmac.new(_WORLD_ID_SALT.encode("utf-8"), msg, _hashlib.sha256).hexdigest()[:32]


def _read_world(snap, r, idx, uid=0, now_ts=None):
    sb_kp = _class_ptr(r, idx.get("scene_base"))
    base = {}
    for p in _scan_objs(snap, sb_kp):
        try:
            t = _i32(snap, p, _foff(r, sb_kp, "curTime_", 0))
            if t and 1000000000 < t < 2500000000:
                base = {
                    "game_time": int(t),
                    "scene_id": _u32(snap, p, _foff(r, sb_kp, "sceneId_", 0)),
                    "resource_id": _u32(snap, p, _foff(r, sb_kp, "resourceId_", 0)),
                }
                break
        except Exception:
            pass
    owner_kp = _class_ptr(r, idx.get("world_owner"))
    owner_name = ""
    mainland = ""
    owner_uid = 0
    planet_id = 0
    best_owner = None
    try:
        owner_fields = [f for f in _fields(r, owner_kp) if not f.get("is_static")]
    except Exception:
        owner_fields = []

    def _owner_field_value(p, f):
        off = f.get("offset")
        if off is None:
            return 0
        try:
            tn = str(f.get("type_name") or "").lower()
            v = _u64(snap, p, int(off)) if "64" in tn else _u32(snap, p, int(off))
            return int(v or 0)
        except Exception:
            return 0

    def _extract_planet_id(p):
        """读取星球/主大陆 ID 字段；兼容不同版本字段名。"""
        best_pri, best_val = 0, 0
        for f in owner_fields:
            ln = str(f.get("name") or "").lower()
            if not ln or "id" not in ln or "name" in ln:
                continue
            if any(x in ln for x in ("owner", "avatar", "birthday", "connect")):
                continue
            pri = 0
            if any(x in ln for x in ("mainland", "planet")):
                pri = 3
            elif any(x in ln for x in ("world", "home", "island")):
                pri = 2
            if pri <= best_pri:
                continue
            val = _owner_field_value(p, f)
            if val > 0:
                best_pri, best_val = pri, val
        return best_val

    for p in _scan_objs(snap, owner_kp):
        try:
            on = _cs_string(snap, snap.u64(p + _foff(r, owner_kp, "ownerName_", 32)))
            mn = _cs_string(snap, snap.u64(p + _foff(r, owner_kp, "mainlandName_", 40)))
            ou = _u64(snap, p, _foff(r, owner_kp, "ownerUid_", 16))
            if not ou:
                for f in owner_fields:
                    ln = str(f.get("name") or "").lower()
                    if "owner" in ln and ("uid" in ln or ln.endswith("id_")):
                        val = _owner_field_value(p, f)
                        if val > 0:
                            ou = val
                            break
            pl = _extract_planet_id(p)
            av = _u32(snap, p, _foff(r, owner_kp, "curAvatarId_", 48))
            bd = _u32(snap, p, _foff(r, owner_kp, "birthday_", 56))
            cs = _u32(snap, p, _foff(r, owner_kp, "connectStatus_", 60))
            if not (ou or on or mn):
                continue
            # 优先选择字段填充最完整（当前激活）的实例，其次才是本人 uid 命中；
            # 避免把堆中残留的旧世界归属数据误判为当前世界。
            score = ((2 if ou else 0) + (3 if on else 0) + (2 if mn else 0) +
                     (2 if pl else 0) + (1 if av else 0) + (1 if bd else 0) +
                     (1 if cs else 0) +
                     (2 if (ou and uid and int(ou) == int(uid)) else 0))
            if best_owner is None or score > best_owner[0]:
                best_owner = (score, on, mn, ou, pl)
        except Exception:
            pass
    if best_owner:
        _, owner_name, mainland, owner_uid, planet_id = best_owner
    now = datetime.datetime.now()
    raw_game_time = base.get("game_time") or 0
    # 天气/时段以实际抓取时间为准；场景 curTime_ 在部分场景会停在旧值（如 06:06）。
    gt = int(time.time())
    month = now.month
    if month in (3, 4, 5):
        season, season_label = "春", "春季"
    elif month in (6, 7, 8):
        season, season_label = "夏", "夏季"
    elif month in (9, 10, 11):
        season, season_label = "秋", "秋季"
    else:
        season, season_label = "冬", "冬季"
    hour = now.hour
    if gt:
        try:
            hour = datetime.datetime.fromtimestamp(gt).hour
        except Exception:
            pass
    daypart = "白天" if 6 <= hour < 18 else "夜晚"
    cal = _calendar_forecast(gt, days=1)
    weather_id = 0
    weather_label = ""
    if cal and cal.get("current"):
        weather_id = int(cal["current"].get("id") or 0)
        weather_label = cal["current"].get("name") or ""
    weather_known = bool(weather_label)
    if not weather_label:
        weather_label = "未知"
    environment = f"{season_label} · {weather_label} · {daypart}"
    foreign = bool(owner_uid and uid and int(owner_uid) != int(uid))
    owner_key = _world_identity_key("owner", owner_uid) if owner_uid else ""
    planet_key = _world_identity_key("planet", planet_id, owner_uid) if planet_id else ""
    scene_id = int(base.get("scene_id") or 0)
    return {
        "game_time": gt,
        "game_time_raw": raw_game_time,
        "scene_id": scene_id,
        "resource_id": base.get("resource_id") or 0,
        "owned": not foreign,
        "foreign_world": foreign,
        "star_sea": bool(scene_id and scene_id != 2),
        "owner_name": owner_name,
        "mainland_name": mainland,
        "weather_id": weather_id,
        "owner_key": owner_key,
        "planet_key": planet_key,
        "weather": weather_label,
        "weather_known": weather_known,
        "season": season,
        "season_label": season_label,
        "daypart": daypart,
        "environment": environment,
    }


def _is_star_sea_world(world):
    """星海地区：包含星屿/星海区域，或非主星场景（scene_id != 2）。"""
    if not isinstance(world, dict):
        return False
    if world.get("star_sea") is True:
        return True
    region = str(world.get("region") or "")
    if "星屿" in region or "星海" in region:
        return True
    try:
        scene = int(world.get("scene_id") or 0)
    except Exception:
        scene = 0
    return bool(scene and scene != 2)


def collect(snap, col, reader, uid=0):
    """Collect extras from a frozen PSS snapshot; never raises to the caller."""
    t0 = time.perf_counter()
    rep = {"captured_at": datetime.datetime.now().isoformat(timespec="seconds"),
           "day_key": _game_day_key()}
    try:
        r = reader
        idx = _type_indices()
        rep["world"] = _read_world(snap, r, idx, uid=uid)
        rep["world"]["region"] = _detect_region(rep, col)
        rep["world"]["star_sea"] = _is_star_sea_world(rep["world"])
        owned_world = rep["world"].get("owned", True)
        if not owned_world:
            # 快照世界并非当前操作账号的世界：不更新友邻/商店/成就等世界内数据，
            # 保留上一份本人世界数据并标记 stale，避免串用他人世界信息。
            prev = _load_json(EXTRAS_PATH, {}) or {}
            for key in ("luca", "shop", "tv_shop", "npc", "achievements", "recipes",
                        "bag_stars", "bag_max_variants", "bag_inventory", "bag_item_count"):
                if key in prev:
                    try:
                        rep[key] = json.loads(json.dumps(prev[key], ensure_ascii=False))
                    except Exception:
                        rep[key] = prev[key]
            npc_prev = rep.get("npc")
            if not isinstance(npc_prev, dict):
                npc_prev = {"available": False, "npcs": []}
            npc_prev["stale"] = True
            npc_prev["foreign_world"] = True
            npc_prev["stale_captured_at"] = prev.get("captured_at") or ""
            rep["npc"] = npc_prev
            rep["foreign_world"] = True
            try:
                rep["forecast"] = _read_forecast(snap, r, idx, now_ts=rep["world"].get("game_time") or int(time.time()))
            except Exception:
                pass
            print("extras_foreign_world", flush=True)
        else:
            rep["forecast"] = _read_forecast(snap, r, idx, now_ts=rep["world"].get("game_time") or int(time.time()))
            item_kp = _class_ptr(r, idx.get("item"))
            item_manager_kp = _class_ptr(r, idx.get("item_manager"))
            bag_info_kp = _class_ptr(r, idx.get("player_bag_info"))
            packet_module_kp = _class_ptr(r, idx.get("packet_module"))
            packet_data_kp = _class_ptr(r, idx.get("packet_data"))
            food_ext_kp = _class_ptr(r, idx.get("food_extension"))
            bag = _read_bag(snap, r, item_kp, food_ext_kp, bag_info_kp, item_manager_kp,
                            packet_module_kp, packet_data_kp) if item_kp else {}
            rep["luca"] = _read_luca(snap, r, idx, bag)
            rep["shop"] = _collect_shop(snap, r, idx, uid)
            rep["tv_shop"] = _collect_tv_shop(snap, r, idx, uid)
            rep["npc"] = _read_npcs(snap, r, idx, uid=uid,
                                    now_ts=rep["world"].get("game_time") or int(time.time()))
            rep["achievements"] = _read_achievements(snap, r, idx)
            rep["recipes"] = _read_recipes(snap, r, idx)
            bag_stars = {}
            bag_max_variants = {}
            bag_inventory = {}
            for v in bag.values():
                k = str(v["config"])
                cnt = int(v["count"])
                row = bag_stars.setdefault(k, {})
                s = str(min(4, max(0, int(v["star"]))))
                row[s] = row.get(s, 0) + cnt
                bag_inventory[k] = bag_inventory.get(k, 0) + cnt
                if v.get("variant"):
                    bag_max_variants[k] = bag_max_variants.get(k, 0) + cnt
            rep["bag_stars"] = bag_stars
            rep["bag_max_variants"] = bag_max_variants
            rep["bag_inventory"] = bag_inventory
            rep["bag_item_count"] = len(bag)
    except Exception as exc:
        rep["error"] = f"{type(exc).__name__}: {exc}"
        print("extras_failed", type(exc).__name__, exc, flush=True)
    rep["seconds"] = round(time.perf_counter() - t0, 2)
    try:
        # Keep the salted world identity keys in the in-memory result for
        # wildlife history, but do not persist them into extras.json.
        disk_rep = dict(rep)
        w = disk_rep.get("world")
        if isinstance(w, dict):
            w = dict(w)
            w.pop("owner_key", None)
            w.pop("planet_key", None)
            w.pop("owner_name", None)
            disk_rep["world"] = w
        _atomic_json(EXTRAS_PATH, disk_rep)
    except Exception as exc:
        print("extras_write_failed", type(exc).__name__, exc, flush=True)
    return rep
