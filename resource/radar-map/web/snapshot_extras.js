/* Read-only snapshot extras UI: controls, world status, unified codex/recipe,
   dual shop, NPC grid, achievement grid, inline settings and weather forecast. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad2 = (n) => String(n).padStart(2, "0");
  const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 5.9 6.5.9-4.7 4.6 1.1 6.6L12 17.4l-5.8 3.1 1.1-6.6L2.6 9.3l6.5-.9z"/></svg>';
  function fmtTime(v) {
    if (!v) return "—";
    const d = v instanceof Date ? v : new Date(v);
    if (isNaN(d.getTime())) return String(v);
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function rawTime(v) {
    if (typeof v === "string") {
      const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
      if (m) return `${m[1]}/${m[2]}/${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
    }
    return fmtTime(v);
  }
  function ppConfirm(opts) {
    const o = opts || {};
    return new Promise((resolve) => {
      const mask = document.createElement("div");
      mask.className = "pp-confirm-mask";
      mask.innerHTML = `<div class="pp-confirm" role="alertdialog" aria-modal="true">
        <div class="pp-confirm-title">${esc(o.title || "请确认")}</div>
        <div class="pp-confirm-msg">${esc(o.message || "")}</div>
        <div class="pp-confirm-actions">
          <button type="button" class="pp-btn ghost" data-pp-confirm="cancel">${esc(o.cancelText || "取消")}</button>
          <button type="button" class="pp-btn${o.danger ? " danger" : ""}" data-pp-confirm="ok">${esc(o.okText || "确定")}</button>
        </div>
      </div>`;
      const done = (v) => {
        document.removeEventListener("keydown", onKey, true);
        mask.remove();
        resolve(v);
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); done(false); }
        else if (ev.key === "Enter") { ev.preventDefault(); ev.stopImmediatePropagation(); done(true); }
      };
      mask.addEventListener("click", (ev) => {
        if (ev.target === mask) { done(false); return; }
        const btn = ev.target.closest ? ev.target.closest("[data-pp-confirm]") : null;
        if (!btn) return;
        done(btn.getAttribute("data-pp-confirm") === "ok");
      });
      document.addEventListener("keydown", onKey, true);
      document.body.appendChild(mask);
      const okBtn = mask.querySelector('[data-pp-confirm="ok"]');
      if (okBtn) okBtn.focus();
    });
  }
  function toast(msg) {
    let el = document.getElementById("ppToast");
    if (!el) { el = document.createElement("div"); el.id = "ppToast"; el.className = "pp-toast"; document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el.__t);
    el.__t = setTimeout(() => el.classList.remove("show"), 2400);
  }
  // MaoDieHH fork: when the page is embedded in the Tauri client's <iframe>,
  // the messages that used to go to the WebView2 host are relayed through
  // window.postMessage to the parent document instead.
  function hasParentHost() {
    try { return !!(window.parent && window.parent !== window); } catch (_) { return false; }
  }
  function postHost(msg) {
    try {
      if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage(msg); return; }
      if (hasParentHost()) window.parent.postMessage({ __maodiehh: "radar-map", direction: "to-host", message: msg }, "*");
    } catch (_) { }
  }
  function hasHost() { return !!(window.chrome && window.chrome.webview) || hasParentHost(); }
  // 图标目录批量转成 WebP 后，旧目录/快照数据中的 .png 名称需自动映射到 .webp。
  const LEGACY_PNG_ICONS = new Set(["Ground_140028.png"]);
  function iconUrl(file) {
    if (!file) return "";
    let fn = String(file);
    // 创想卡图标保存在 icons/design-cards/ 下，为原始 PNG，不做 WebP 映射。
    if (/^design-cards\//.test(fn)) return "/icons/design-cards/" + encodeURIComponent(fn.slice("design-cards/".length));
    if (/\.png$/i.test(fn) && !LEGACY_PNG_ICONS.has(fn)) fn = fn.replace(/\.png$/i, ".webp");
    return "/icons/" + encodeURIComponent(fn);
  }
  function iconForCfg(cfg, fallback) {
    const man = DATA.icons && DATA.icons.by_config;
    if (man) {
      const v = man[String(cfg)];
      if (typeof v === "string") return v;
      if (Array.isArray(v) && v.length) return v[0];
      if (v && typeof v === "object") {
        const arr = v.files || v.items;
        if (Array.isArray(arr) && arr.length) return arr[0];
      }
    }
    const custom = DATA.icons && DATA.icons.custom;
    if (custom) {
      const c = custom[String(cfg)];
      if (c && typeof c === "object" && c.file) return c.file;
      if (typeof c === "string") return c;
    }
    return fallback || "";
  }
  // 图标文件缺失时隐藏破图，并在父容器显示首字占位（图鉴/菜谱/商店/背包通用）。
  document.addEventListener("click", () => {
    document.querySelectorAll(".pp-cr-picker.open").forEach((x) => {
      x.classList.remove("open");
      const b = x.querySelector("[data-picker-toggle]");
      if (b) b.setAttribute("aria-expanded", "false");
    });
  });
  function installImageFallback() {
    document.addEventListener("error", (ev) => {
      const img = ev.target;
      if (!img || img.tagName !== "IMG" || img.dataset.fbDone) return;
      if (!img.closest || !img.closest(".pp-modal")) return;
      img.dataset.fbDone = "1";
      const box = img.parentElement;
      if (!box) return;
      img.style.display = "none";
      box.classList.add("pp-img-missing");
      const tip = img.closest("[data-name]");
      const fb = (tip && tip.getAttribute("data-name")) || img.getAttribute("alt") || "";
      box.setAttribute("data-fb", fb ? Array.from(fb.trim())[0] : "?");
    }, true);
  }

  const QUALITY_CODEX = { gold: "金色", purple: "紫色", white: "白色" };
  const QUALITY_RECIPE = { gold: "传说", purple: "稀有", green: "优良" };
  const CAT_LABEL = { fish: "水生生物", insect: "陆地生物", coast: "海岸生物" };
  const CAT_ORDER = ["fish", "insect", "coast"];
  const CODEX_QUALITY_ORDER = ["gold", "purple", "white"];
  const RECIPE_QUALITY_ORDER = ["gold", "purple", "green"];
  const DIFFICULTY_ORDER = ["简单", "招牌", "宴客", "秘制"];
  const RECIPE_DISH_CATEGORIES = ["炒菜", "炖菜", "烧烤", "汤羹", "甜点", "饮品", "炸物", "主食", "奇迹盛宴", "暖冬沐雪"];
  // 季节筛选：全年与四季相互独立，四季统一带“季”字。
  const SEASONS = ["全年", "春季", "夏季", "秋季", "冬季"];
  const SEASON_CHAR_TO_LABEL = { 春: "春季", 夏: "夏季", 秋: "秋季", 冬: "冬季" };
  const REGIONS = ["塔法", "禾夏", "星屿", "塔法星屿", "禾夏星屿", "沐雪季星屿"];
  // 图鉴地区筛选使用明确的分区值：星屿拆成三个星屿分项，并单独提供“全地区”。
  const CODEX_REGION_VALUES = ["全地区", "塔法", "禾夏", "塔法星屿", "禾夏星屿", "沐雪季星屿"];
  const CRAFT_LABEL = { yes: "可制作", no: "材料不足", unknown: "无法判定" };
  const UNLOCK_LABEL = { unlocked: "已解锁", locked: "未解锁", absent: "当前存档未生成" };
  const GRADE_ORDER = ["1", "2", "3", "max"];
  const GRADE_LABEL = { "1": "一星", "2": "二星", "3": "三星", "max": "MAX" };
  const COLLECTION_SECTIONS = [
    { key: "creature", name: "生物", hint: "水生 / 陆地 / 海岸生物" },
    { key: "plant", name: "植物", hint: "作物 / 花卉 / 环境植物 / 采摘材料" },
    { key: "cooking", name: "菜肴", hint: "原菜谱" },
    { key: "furniture", name: "家具", hint: "家具与装饰" },
    { key: "appearance", name: "服饰", hint: "服装与外观" },
    { key: "misc", name: "杂物", hint: "材料与杂物" },
  ];
  const CR_LEAF_TABS = ["creature", "crop", "flower", "envplant", "gather", "cooking", "furniture", "appearance", "misc"];
  const CR_PLANT_TABS = ["crop", "flower", "envplant", "gather"];
  const CR_LEAF_LABEL = {
    creature: "生物", crop: "作物", flower: "花卉", envplant: "环境植物", gather: "采摘材料",
    cooking: "菜肴", furniture: "家具", appearance: "服饰", misc: "杂物",
  };
  const CR_LEAF_SECTION = {
    creature: "creature", crop: "plant", flower: "plant", envplant: "plant", gather: "plant",
    cooking: "cooking", furniture: "furniture", appearance: "appearance", misc: "misc",
  };
  // 与游戏品质索引一致：0 白 / 1 蓝 / 2 紫 / 3 金 / 4 幻彩。
  const COLLECTION_QUALITY_LABEL = ["白色", "蓝色", "紫色", "金色", "幻彩"];
  // 兼容旧 localStorage 中的 tab 名称。
  function normalizeCrTab(t) {
    if (t === "codex") return "creature";
    if (t === "recipe") return "cooking";
    if (t === "plant") return cr.plantLeaf || "crop";
    return CR_LEAF_TABS.includes(t) ? t : "creature";
  }
  // 时间/天气选项各自独立精确匹配：全天与任意天气不再自动并入白天/夜晚或雨天/雪天。
  const CR_TIME_KEYS = ["白天", "夜晚", "全天"];
  const CR_WEATHER_KEYS = ["雨天", "雪天", "任意天气"];

  const DATA = {
    codex: null,
    recipes: null,
    collection: null,
    collectionSections: [],
    progress: null,
    progressOwnedSet: new Set(),
    progressSeenSet: new Set(),
    handbook: { item_names: {}, creature_regions: {}, achievements: { categories: {}, journeys: {}, groups: {} }, luca: { levels: [] }, recipes: {}, npc_names: {}, npc_profiles: {}, npc_gift_tags: {}, weather: {} },
    terrainNames: null,
    icons: null,
    extras: null,
    stars: {},
    designCards: null,
    designCardByFurniture: {},
    museumCat: null,
    _crIndex: null,
    _crByKind: null,
    variants: { rainbow: new Set(), max_size: new Set() },
    variantsLoaded: false,
    _collectionPromise: null,
    _terrainNamesPromise: null,
    _variantsPromise: null,
    bagNameCounts: {},
    craftCache: new Map(),
    craftMaxCache: new Map(),
    mapStats: null,
    ui: { showCraftableMark: true },
    host: { running: false, capturing: false, busy: false, autoOn: false, mode: "single", extent: "main", status: "" },
    appSettings: null,
    updateState: null,
    updateUi: { checking: false, preparing: false, applying: false, message: "", error: "" },
    lucaExpanded: false,
    loaded: false,
  };
  let lastExtrasRef = null;
  let lastCapturedAt = "";
  try { DATA.lucaExpanded = localStorage.getItem("pp-luca-open") === "1"; } catch (_) { }

  // ---------------- theme accent color ----------------
  const ACCENT_PRESETS = [
    { id: "green", label: "森林绿", light: "#3D7F5F", dark: "#4F9A78" },
    { id: "blue", label: "湖水蓝", light: "#2F7EA6", dark: "#58A6CC" },
    { id: "purple", label: "靛青紫", light: "#6B5BB5", dark: "#9283D9" },
    { id: "orange", label: "暖阳橙", light: "#B86A24", dark: "#DE9448" },
    { id: "rose", label: "玫瑰红", light: "#B4465B", dark: "#DB6B80" },
  ];
  const ACCENT_CUSTOM_FALLBACK = "#7B5EA7";
  let accentState = { preset: "green", custom: ACCENT_CUSTOM_FALLBACK };
  function normalizeAccentHex(v) {
    const s = String(v == null ? "" : v).trim();
    const m = s.match(/^#?([0-9a-fA-F]{6})$/);
    return m ? ("#" + m[1].toUpperCase()) : "";
  }
  function hexToRgb(hex) {
    const h = normalizeAccentHex(hex);
    if (!h) return null;
    return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
  }
  function rgbToHex(r, g, b) {
    const c = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))).toString(16).padStart(2, "0").toUpperCase();
    return "#" + c(r) + c(g) + c(b);
  }
  function accentInkFor(hex) {
    const c = hexToRgb(hex);
    if (!c) return "#FFFFFF";
    return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) > 160 ? "#1B2026" : "#FFFFFF";
  }
  function accentPresetById(id) {
    return ACCENT_PRESETS.find((p) => p.id === id) || ACCENT_PRESETS[0];
  }
  function accentPresetHex(p) {
    const dark = document.documentElement.dataset.theme === "dark";
    return dark ? p.dark : p.light;
  }
  function resolvedAccentHex(st) {
    const s = st || accentState;
    if (s.preset === "custom") return normalizeAccentHex(s.custom) || ACCENT_CUSTOM_FALLBACK;
    return accentPresetHex(accentPresetById(s.preset));
  }
  function loadAccentState() {
    const out = { preset: "green", custom: ACCENT_CUSTOM_FALLBACK };
    try {
      const raw = JSON.parse(localStorage.getItem("pp-accent") || "null");
      if (raw && typeof raw === "object") {
        if (raw.preset === "custom" || ACCENT_PRESETS.some((p) => p.id === raw.preset)) out.preset = raw.preset;
        const c = normalizeAccentHex(raw.custom);
        if (c) out.custom = c;
      }
    } catch (_) { }
    return out;
  }
  function saveAccentState() {
    try { localStorage.setItem("pp-accent", JSON.stringify(accentState)); } catch (_) { }
  }
  function applyAccentColor() {
    const root = document.documentElement;
    const hex = resolvedAccentHex();
    root.style.setProperty("--accent", hex);
    root.style.setProperty("--accent-ink", accentInkFor(hex));
    document.querySelectorAll("[data-accent-preset]").forEach((btn) => {
      const id = btn.getAttribute("data-accent-preset");
      const sel = id === accentState.preset;
      btn.classList.toggle("sel", sel);
      btn.setAttribute("aria-pressed", sel ? "true" : "false");
      const dot = btn.querySelector("[data-accent-dot]");
      if (dot) {
        const color = id === "custom" ? (normalizeAccentHex(accentState.custom) || ACCENT_CUSTOM_FALLBACK) : accentPresetHex(accentPresetById(id));
        dot.style.background = color;
      }
    });
    const cur = $("ppAccentCurrent");
    if (cur) {
      const p = accentPresetById(accentState.preset);
      const label = accentState.preset === "custom" ? `自定义 ${hex}` : `${p.label} ${hex}`;
      const em = cur.querySelector("em");
      if (em) em.textContent = label;
      const dot = cur.querySelector("i");
      if (dot) dot.style.background = hex;
    }
  }
  function setAccentState(preset, custom) {
    const nextPreset = (preset === "custom" || ACCENT_PRESETS.some((p) => p.id === preset)) ? preset : "green";
    const nextCustom = normalizeAccentHex(custom) || accentState.custom || ACCENT_CUSTOM_FALLBACK;
    accentState = { preset: nextPreset, custom: nextCustom };
    saveAccentState();
    applyAccentColor();
  }
  function syncAccentFromAppSettings(s) {
    if (!s || typeof s !== "object") return;
    let changed = false;
    if (typeof s.accentPreset === "string") {
      const p = s.accentPreset;
      if ((p === "custom" || ACCENT_PRESETS.some((x) => x.id === p)) && accentState.preset !== p) {
        accentState.preset = p;
        changed = true;
      }
    }
    if (typeof s.accentCustom === "string") {
      const c = normalizeAccentHex(s.accentCustom);
      if (c && accentState.custom !== c) { accentState.custom = c; changed = true; }
    }
    if (changed) {
      saveAccentState();
      applyAccentColor();
    }
  }
  function closeAccentRgbPicker() {
    document.querySelectorAll(".pp-rgb-mask").forEach((el) => {
      if (typeof el.__ppCleanup === "function") el.__ppCleanup();
      else el.remove();
    });
  }
  function openAccentRgbPicker(initialHex, onApply) {
    closeAccentRgbPicker();
    const start = hexToRgb(initialHex) || hexToRgb(resolvedAccentHex()) || { r: 61, g: 127, b: 95 };
    let rgb = { r: start.r, g: start.g, b: start.b };
    const mask = document.createElement("div");
    mask.className = "pp-rgb-mask";
    mask.innerHTML = `<div class="pp-rgb-pop" role="dialog" aria-modal="true" aria-labelledby="ppRgbTitle">
      <div class="pp-rgb-head"><b id="ppRgbTitle">自定义主题色</b><button type="button" class="pp-filter-close" data-rgb-cancel aria-label="关闭">×</button></div>
      <div class="pp-rgb-body">
        <div class="pp-rgb-preview">
          <span class="pp-rgb-swatch" id="ppRgbSwatch"></span>
          <div class="pp-rgb-meta"><b id="ppRgbHex"></b><small id="ppRgbRgb"></small></div>
          <span class="pp-rgb-sample" id="ppRgbSample">Aa 文字</span>
        </div>
        <label class="pp-rgb-row"><span>R</span><input type="range" class="pp-rgb-slider" id="ppRgbR" min="0" max="255" step="1"><input type="number" class="pp-rgb-num" id="ppRgbRN" min="0" max="255" step="1" aria-label="红色"></label>
        <label class="pp-rgb-row"><span>G</span><input type="range" class="pp-rgb-slider" id="ppRgbG" min="0" max="255" step="1"><input type="number" class="pp-rgb-num" id="ppRgbGN" min="0" max="255" step="1" aria-label="绿色"></label>
        <label class="pp-rgb-row"><span>B</span><input type="range" class="pp-rgb-slider" id="ppRgbB" min="0" max="255" step="1"><input type="number" class="pp-rgb-num" id="ppRgbBN" min="0" max="255" step="1" aria-label="蓝色"></label>
      </div>
      <div class="pp-rgb-foot"><button type="button" class="pp-btn ghost" data-rgb-cancel>取消</button><button type="button" class="pp-btn primary" data-rgb-ok>确定</button></div>
    </div>`;
    document.body.appendChild(mask);
    const q = (sel) => mask.querySelector(sel);
    const sR = q("#ppRgbR"), sG = q("#ppRgbG"), sB = q("#ppRgbB");
    const nR = q("#ppRgbRN"), nG = q("#ppRgbGN"), nB = q("#ppRgbBN");
    const sync = (skip) => {
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      q("#ppRgbSwatch").style.background = hex;
      q("#ppRgbHex").textContent = hex;
      q("#ppRgbRgb").textContent = `RGB(${rgb.r}, ${rgb.g}, ${rgb.b})`;
      const sample = q("#ppRgbSample");
      sample.style.background = hex;
      sample.style.color = accentInkFor(hex);
      sR.value = rgb.r; sG.value = rgb.g; sB.value = rgb.b;
      if (skip !== "rNum") nR.value = rgb.r;
      if (skip !== "gNum") nG.value = rgb.g;
      if (skip !== "bNum") nB.value = rgb.b;
      sR.style.setProperty("--rgb-track", `linear-gradient(90deg, rgb(0,${rgb.g},${rgb.b}), rgb(255,${rgb.g},${rgb.b}))`);
      sG.style.setProperty("--rgb-track", `linear-gradient(90deg, rgb(${rgb.r},0,${rgb.b}), rgb(${rgb.r},255,${rgb.b}))`);
      sB.style.setProperty("--rgb-track", `linear-gradient(90deg, rgb(${rgb.r},${rgb.g},0), rgb(${rgb.r},${rgb.g},255))`);
    };
    const setChannel = (ch, v, numId) => {
      const n = Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
      rgb[ch] = n;
      sync(numId ? ch + "Num" : "");
    };
    sR.addEventListener("input", () => setChannel("r", sR.value));
    sG.addEventListener("input", () => setChannel("g", sG.value));
    sB.addEventListener("input", () => setChannel("b", sB.value));
    const bindNum = (inp, ch) => {
      inp.addEventListener("input", () => {
        if (inp.value === "" || !Number.isFinite(Number(inp.value))) return;
        const n = Math.max(0, Math.min(255, Math.round(Number(inp.value))));
        rgb[ch] = n;
        sync(ch + "Num");
      });
      inp.addEventListener("blur", () => {
        const n = Math.max(0, Math.min(255, Math.round(Number(inp.value) || 0)));
        rgb[ch] = n;
        sync("");
      });
    };
    bindNum(nR, "r"); bindNum(nG, "g"); bindNum(nB, "b");
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); close(); }
      else if (ev.key === "Enter") { ev.preventDefault(); ev.stopImmediatePropagation(); confirm(); }
    };
    const close = () => {
      document.removeEventListener("keydown", onKey, true);
      mask.__ppCleanup = null;
      mask.remove();
    };
    mask.__ppCleanup = close;
    const confirm = () => {
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      close();
      if (typeof onApply === "function") onApply(hex);
    };
    mask.addEventListener("mousedown", (ev) => { if (ev.target === mask) close(); });
    mask.querySelectorAll("[data-rgb-cancel]").forEach((b) => b.addEventListener("click", close));
    mask.querySelector("[data-rgb-ok]").addEventListener("click", confirm);
    document.addEventListener("keydown", onKey, true);
    sync("");
    const first = q("#ppRgbR"); if (first) first.focus();
  }
  window.ppApplyAccentColor = applyAccentColor;
  accentState = loadAccentState();
  applyAccentColor();

  // ---------------- data loading ----------------
  async function jget(url, opts) {
    try {
      const r = await fetch(url, opts || { cache: "no-store" });
      if (!r.ok) return null;
      return await r.json();
    } catch (_) { return null; }
  }
  function jgetCached(url) { return jget(url, { cache: "no-cache" }); }
  function mergeHandbook(hb) {
    if (!hb || typeof hb !== "object") return;
    const cur = DATA.handbook;
    for (const k of Object.keys(cur)) {
      if (hb[k] == null) continue;
      if (Array.isArray(hb[k])) cur[k] = hb[k];
      else if (typeof hb[k] === "object") cur[k] = Object.assign({}, cur[k] || {}, hb[k]);
      else cur[k] = hb[k];
    }
  }
  // 首屏关键数据：仅手册（露卡/天气等世界状态所需）与图标清单。
  async function loadStatic() {
    const iconsPromise = window.__ppIconManifestPromise
      ? Promise.resolve(window.__ppIconManifestPromise).catch(() => null)
      : fetch("/icons/manifest.json", { cache: "no-cache" }).then((r) => r.ok ? r.json() : null).catch(() => null);
    const [icons, hb] = await Promise.all([iconsPromise, jgetCached("/api/handbook")]);
    if (icons) DATA.icons = icons;
    if (hb) mergeHandbook(hb);
    rebuildBagIndex();
  }
  // 非首屏数据：延迟到首屏显示之后再加载，避免拖慢进入速度。
  function loadTerrainNames() {
    if (DATA.terrainNames) return Promise.resolve(DATA.terrainNames);
    if (DATA._terrainNamesPromise) return DATA._terrainNamesPromise;
    DATA._terrainNamesPromise = jgetCached("/api/terrain-names").then((tn) => {
      if (tn) DATA.terrainNames = tn;
      DATA._terrainNamesPromise = null;
      return tn;
    }).catch(() => { DATA._terrainNamesPromise = null; return null; });
    return DATA._terrainNamesPromise;
  }
  function loadVariants(force) {
    if (DATA.variantsLoaded && !force) return Promise.resolve(DATA.variants);
    if (DATA._variantsPromise) return DATA._variantsPromise;
    DATA._variantsPromise = jget("/api/codex-variants?ts=" + Date.now()).then((variants) => {
      if (variants) {
        DATA.variants.rainbow = new Set((variants.rainbow || []).map(String));
        DATA.variants.max_size = new Set((variants.max_size || []).map(String));
        DATA.variantsLoaded = true;
      }
      DATA._variantsPromise = null;
      return DATA.variants;
    }).catch(() => { DATA._variantsPromise = null; return DATA.variants; });
    return DATA._variantsPromise;
  }
  function applyProgress(prog) {
    if (!prog || typeof prog !== "object") return;
    DATA.progress = prog;
    DATA.progressOwnedSet = new Set(Object.keys(prog.owned || {}).map(String));
    DATA.progressSeenSet = new Set((prog.seen || []).map(String));
  }
  function loadProgress() {
    return jgetCached("/api/codex-progress").then((p) => { applyProgress(p); return p; });
  }
  function setDesignCards(doc) {
    const cards = Array.isArray(doc) ? doc : ((doc && Array.isArray(doc.cards)) ? doc.cards : []);
    DATA.designCards = doc;
    const map = {};
    for (const c of cards) {
      const fid = c.furniture_catalog_id != null ? c.furniture_catalog_id : c.furniture_id;
      if (fid != null && map[String(fid)] == null) map[String(fid)] = c;
      if (c.furniture_id != null && map[String(c.furniture_id)] == null) map[String(c.furniture_id)] = c;
    }
    DATA.designCardByFurniture = map;
  }
  function designCardForFurniture(e) {
    if (!e || !DATA.designCardByFurniture) return null;
    return DATA.designCardByFurniture[String(e.cxid != null ? e.cxid : e.id)] || DATA.designCardByFurniture[String(e.id)] || null;
  }
  function ensureCollectionLoaded() {
    if (DATA.loaded) return Promise.resolve(true);
    if (DATA._collectionPromise) return DATA._collectionPromise;
    DATA._collectionPromise = Promise.all([
      jgetCached("/api/collection-catalog"), loadProgress(), jgetCached("/api/design-cards"),
      jgetCached("/api/recipe-catalog"), jgetCached("/api/museum-catalog"),
    ]).then(([cat, prog, cardsDoc, recipeCat, museumCat]) => {
      if (cat) {
        let items = Array.isArray(cat) ? cat : (cat.items || []);
        // 菜谱目录补齐：collection 缺失的正式菜肴（跳过测试用“过期食物”），
        // 与万象收藏合并后保持同一数据源。
        const rcEntries = (recipeCat && Array.isArray(recipeCat.entries)) ? recipeCat.entries : [];
        if (rcEntries.length) {
          const haveIds = new Set(items.map((x) => String(x.id)));
          const haveNames = new Set(items.map((x) => String(x.name || "").trim()).filter(Boolean));
          const extra = [];
          for (const r of rcEntries) {
            const id = String(r.id || "");
            const nm = String(r.name || "").trim();
            if (!id || id === "2040002" || haveIds.has(id) || (nm && haveNames.has(nm))) continue;
            extra.push(Object.assign({}, r, {
              leaf: "cooking", kind: "cooking", section: "cooking",
              cxid: Number(id) - 100000, config_id: null,
              sources: Array.isArray(r.sources) && r.sources.length ? r.sources : ["烹饪"],
              description: r.description || "", set: "",
              tags: r.dish_category ? [r.dish_category] : [],
            }));
          }
          if (extra.length) items = items.concat(extra);
        }
        DATA.collection = items;
        DATA.collectionSections = (!Array.isArray(cat) && Array.isArray(cat.sections)) ? cat.sections : COLLECTION_SECTIONS;
        DATA.codex = items.filter((x) => x.leaf === "creature");
        DATA.recipes = items.filter((x) => x.leaf === "cooking");
        buildCrIndex();
        _refIndex = null;
        wlView._idx = null;
        if (!DATA.terrainNames) loadTerrainNames();
        if (!DATA.variantsLoaded) loadVariants();
      }
      if (cardsDoc) setDesignCards(cardsDoc);
      if (museumCat) {
        DATA.museumCat = museumCat;
        if (!otherState.data.museumCat) otherState.data.museumCat = museumCat;
      }
      DATA.loaded = !!(DATA.collection && DATA.collection.length);
      _habCatCache = new Map();
      rebuildBagIndex();
      DATA._collectionPromise = null;
      if (DATA.loaded) { try { window.dispatchEvent(new Event("pp-collection-ready")); } catch (_) { } }
      return DATA.loaded;
    }).catch(() => { DATA._collectionPromise = null; return false; });
    return DATA._collectionPromise;
  }
  async function loadStarsAndVariants() {
    let starsPromise;
    if (typeof window !== "undefined" && window.__ppStarsPromise) {
      starsPromise = Promise.resolve(window.__ppStarsPromise).then(() => (typeof state !== "undefined" && state.starMap) || null);
    } else {
      starsPromise = jget("/api/stars?ts=" + Date.now());
    }
    const [stars] = await Promise.all([starsPromise, loadVariants()]);
    if (stars) DATA.stars = Object.assign({}, stars);
  }
  async function refreshLiveCodexData() {
    await Promise.all([loadProgress(), loadVariants(true)]);
    if (typeof state !== "undefined" && state.starMap) DATA.stars = Object.assign({}, state.starMap);
    if (modalKey === "cr") refreshCRData();
    else if (modalKey === "other") refreshOther();
  }
  function extrasStamp(ex) {
    const t = Date.parse((ex && ex.captured_at) || "");
    return Number.isFinite(t) ? t : 0;
  }
  // Ignore an older extras response if a newer capture already arrived while
  // the request was in flight (e.g. /api/extras racing with /api/live).
  function adoptExtras(ex) {
    if (!ex || ex.error || ex === lastExtrasRef) return false;
    const cur = DATA.extras;
    const tNew = extrasStamp(ex), tCur = extrasStamp(cur);
    if (cur && tNew && tCur && tNew < tCur) return false;
    DATA.extras = ex;
    lastExtrasRef = ex;
    rebuildBagIndex();
    return true;
  }
  function refreshBagPopovers() {
    refreshRecipeMaterialPop();
    refreshNpcGiftPop();
  }
  async function loadExtras() {
    const ex = await jget("/api/extras?ts=" + Date.now());
    if (adoptExtras(ex)) {
      renderWorldPane();
      if (["shop", "npc", "ach", "forecast", "cr", "other"].includes(modalKey)) renderActiveWindow();
      refreshBagPopovers();
    }
  }
  function rebuildBagIndex() {
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    const names = (DATA.handbook && DATA.handbook.item_names) || {};
    const counts = {};
    for (const cfg of Object.keys(inv)) {
      const nm = names[cfg];
      const c = Number(inv[cfg] || 0);
      if (nm && c > 0) counts[nm] = (counts[nm] || 0) + c;
    }
    DATA.bagNameCounts = counts;
    DATA.craftCache = new Map();
    DATA.craftMaxCache = new Map();
  }
  function itemName(cfg) {
    const k = String(cfg);
    return (DATA.handbook.item_names && DATA.handbook.item_names[k]) ||
      (DATA.terrainNames && DATA.terrainNames.names_by_config && DATA.terrainNames.names_by_config[k]) || null;
  }
  window.ppItemName = itemName;
  function npcName(id, fallback) {
    return (DATA.handbook.npc_names && DATA.handbook.npc_names[String(id)]) || fallback || ("NPC #" + id);
  }

  async function init() {
    window.addEventListener("resize", () => { if (modalKey === "wildlife") updateWlGridCols(); });
    for (const evt of ["mousedown", "mouseup", "auxclick"]) {
      document.addEventListener(evt, handleMouseNav, true);
    }
    window.ppHandleMouseNav = function (dir) {
      if (Number(dir) < 0) return navGo(-1);
      return navGo(1);
    };
    try { DATA.ui.showCraftableMark = localStorage.getItem("pp-show-craftable") !== "0"; } catch (_) { }
    try { DATA.host.mode = localStorage.getItem("pp-capture-mode") === "auto" ? "auto" : "single"; } catch (_) { }
    try { const ext = localStorage.getItem("pp-extent"); if (ext === "plan" || ext === "main") DATA.host.extent = ext; } catch (_) { }
    try {
      const saved = JSON.parse(localStorage.getItem("pp-cr-state") || "null");
      if (saved && typeof saved === "object") {
        const tabNames = CR_LEAF_TABS;
        const legacyTab = (k) => (k === "codex" ? "creature" : (k === "recipe" ? "cooking" : k));
        const cleanFilters = (src) => {
          const out = {};
          if (!src || typeof src !== "object") return out;
          for (const k of Object.keys(src)) {
            if (Array.isArray(src[k])) out[k] = src[k].map(String);
          }
          return out;
        };
        if (typeof saved.tab === "string") {
          const nt = legacyTab(saved.tab);
          if (CR_LEAF_TABS.includes(nt)) cr.tab = nt;
          if (CR_PLANT_TABS.includes(nt)) cr.plantLeaf = nt;
        }
        if (typeof saved.plantLeaf === "string" && CR_PLANT_TABS.includes(saved.plantLeaf)) cr.plantLeaf = saved.plantLeaf;
        if (typeof saved.query === "string") cr.query[cr.tab] = saved.query;
        else if (saved.query && typeof saved.query === "object") {
          for (const k of Object.keys(saved.query)) {
            const nk = legacyTab(k);
            if (tabNames.includes(nk) && typeof saved.query[k] === "string") cr.query[nk] = saved.query[k];
          }
        }
        if (saved.filters && typeof saved.filters === "object") {
          const isPerTab = Object.keys(saved.filters).some((k) => tabNames.includes(legacyTab(k)) && saved.filters[k] && typeof saved.filters[k] === "object" && !Array.isArray(saved.filters[k]));
          if (isPerTab) {
            for (const k of Object.keys(saved.filters)) {
              const nk = legacyTab(k);
              if (tabNames.includes(nk)) cr.filters[nk] = cleanFilters(saved.filters[k]);
            }
          } else {
            cr.filters[cr.tab] = cleanFilters(saved.filters);
          }
          if (cr.filters.cooking && Array.isArray(cr.filters.cooking.quality)) {
            const kept = cr.filters.cooking.quality.filter((v) => RECIPE_QUALITY_ORDER.includes(v));
            if (kept.length) cr.filters.cooking.quality = kept;
            else delete cr.filters.cooking.quality;
          }
        }
        if (saved.sel && typeof saved.sel === "object" && !Array.isArray(saved.sel)) {
          for (const k of Object.keys(saved.sel)) {
            const nk = legacyTab(k);
            if (tabNames.includes(nk) && saved.sel[k] != null) cr.sel[nk] = String(saved.sel[k]);
          }
        } else if (saved.sel != null) {
          const sk = typeof saved.selKind === "string" ? legacyTab(saved.selKind) : cr.tab;
          if (CR_LEAF_TABS.includes(sk)) cr.sel[sk] = String(saved.sel);
        }
        if (saved.sort && typeof saved.sort === "object") {
          for (const k of Object.keys(saved.sort)) {
            const nk = legacyTab(k);
            const s = saved.sort[k];
            if (tabNames.includes(nk) && s && (s.dir === 1 || s.dir === -1) && ["name", "stars", "proficiency", "quality", "state"].includes(s.key)) {
              cr.sort[nk] = { key: s.key, dir: s.dir };
            }
          }
        }
        if (saved.groupTab && typeof saved.groupTab === "object") {
          for (const k of ["furniture", "appearance"]) {
            if (typeof saved.groupTab[k] === "string") cr.groupTab[k] = saved.groupTab[k];
          }
        }
        if (saved.pick && typeof saved.pick === "object") {
          for (const k of ["furniture", "appearance"]) {
            const p = saved.pick[k];
            if (p && typeof p === "object") cr.pick[k] = { sub: String(p.sub || ""), source: String(p.source || "") };
          }
        }
      }
      const as = JSON.parse(localStorage.getItem("pp-ach-state") || "null");
      if (as && typeof as === "object") {
        if (typeof as.category === "string") achState.category = as.category;
        if (typeof as.onlyUnfinished === "boolean") achState.onlyUnfinished = as.onlyUnfinished;
        if (typeof as.showHidden === "boolean") achState.showHidden = as.showHidden;
        if (typeof as.search === "string") achState.search = as.search;
      }
      const ns = localStorage.getItem("pp-npc-search");
      if (typeof ns === "string") npcSearch = ns;
    } catch (_) { }
    installSidebarPanes();
    installImageFallback();
    installUiSettingsHook();
    installHostBridge();
    window.ppExtrasOnMapStats = onMapStats;
    window.ppExtrasOnStars = function (m) {
      DATA.stars = Object.assign({}, m || {});
      if (modalKey === "cr") refreshCRData();
      else if (modalKey === "other") refreshOther();
    };
    // 首屏只等待世界状态与手册；万象收藏/其他查询所需的大数据在就绪后后台加载。
    await Promise.all([loadStatic(), loadExtras()]);
    if (typeof state !== "undefined" && state.starMap) DATA.stars = Object.assign({}, state.starMap);
    renderWorldPane();
    postHost({ type: "requestHostState" });
    if (typeof state !== "undefined" && state.data) onState(state.data);
    // 首屏显示后再预取万象收藏目录与变种数据，避免与关键请求争抢。
    const warm = () => { ensureCollectionLoaded(); loadTerrainNames(); };
    const startWarm = () => setTimeout(warm, 50);
    if (window.__ppAppReady) startWarm();
    else window.addEventListener("pp-app-ready", startWarm, { once: true });
  }
  function onMapStats(stats) {
    if (!stats) return;
    DATA.mapStats = stats;
    renderWorldPane();
  }
  function onState(d) {
    if (!d) return;
    const extrasChanged = adoptExtras(d.extras);
    renderWorldPane();
    const at = d.captured_at || "";
    const captureChanged = !!(at && at !== lastCapturedAt);
    if (captureChanged) {
      lastCapturedAt = at;
      if (DATA.loaded) refreshLiveCodexData();
    }
    // 只有新快照或随快照到达的扩展数据变化时才重建当前窗口，避免无谓刷新。
    if (!extrasChanged && !captureChanged) return;
    if (modalKey === "shop" || modalKey === "npc" || modalKey === "ach" || modalKey === "forecast") renderActiveWindow();
    else if (modalKey === "cr") refreshCRData();
    else if (modalKey === "other") refreshOther();
    else if (modalKey === "wildlife" && !wlView.loading) loadWildlife();
    // 保持已打开的背包数量浮层与最新背包数据同步。
    if (extrasChanged) refreshBagPopovers();
  }

  // ---------------- host bridge ----------------
  function installHostBridge() {
    if (window.chrome && window.chrome.webview && window.chrome.webview.addEventListener) {
      window.chrome.webview.addEventListener("message", (ev) => {
        const m = ev && ev.data;
        if (!m || typeof m !== "object") return;
        if (m.type === "hostState" && m.state) window.ppSetHostState(m.state);
        else if (m.type === "appSettings") window.ppReceiveAppSettings(m.settings || m);
      });
    }
    window.addEventListener("message", (ev) => {
      if (!ev || ev.source !== window.parent) return;
      const m = ev.data;
      if (!m || typeof m !== "object" || m.__maodiehh !== "radar-map" || m.direction !== "to-page") return;
      const msg = m.message || {};
      if (msg.type === "hostState" && msg.state) window.ppSetHostState(msg.state);
      else if (msg.type === "appSettings") window.ppReceiveAppSettings(msg.settings || {});
      else if (msg.type === "exportResult" && typeof window.ppExportResult === "function") window.ppExportResult(msg.result || {});
    });
  }
  function applyHostState(s) {
    if (!s || typeof s !== "object") return;
    s = Object.assign({}, s);
    try { const ext = localStorage.getItem("pp-extent"); if (ext === "plan" || ext === "main") s.extent = ext; } catch (_) { }
    Object.assign(DATA.host, s);
    if (DATA.host.mode !== "auto") DATA.host.mode = "single";
    if (DATA.host.extent !== "plan") DATA.host.extent = "main";
    window.__captureBusy = !!(DATA.host.busy || DATA.host.starting || DATA.host.capturing || DATA.host.manualBusy);
    renderControlBar();
  }
  window.ppSetHostState = function (s) { applyHostState(s); };
  window.ppReceiveAppSettings = function (s) {
    DATA.appSettings = s && typeof s === "object" ? s : {};
    syncAccentFromAppSettings(DATA.appSettings);
    if (DATA.appSettings.theme && document.documentElement.dataset.theme !== DATA.appSettings.theme && typeof applyTheme === "function") {
      try { applyTheme(DATA.appSettings.theme, true, false); } catch (_) { }
    }
    applyAccentColor();
    if (modalKey === "settings") renderSettings();
    maybeAutoCheckUpdate();
  };
  window.ppGetShowCraftableMark = function () { return !!DATA.ui.showCraftableMark; };

  // ---------------- right sidebar ----------------
  function installSidebarPanes() {
    const scroll = $("sideScroll");
    const sideBar = $("sideBar");
    if (!scroll || !sideBar || $("ppPaneWorld")) return;
    const controls = document.createElement("div");
    controls.id = "ppSideControls";
    controls.className = "pp-side-controls";
    controls.innerHTML = `
      <div class="pp-ctl-row">
        <button type="button" class="pp-capture-btn" id="ppCaptureBtn"><span class="pp-capture-ic">▶</span><span id="ppCaptureTxt">开始抓取</span></button>
        <button type="button" class="pp-gear-btn" id="ppGearBtn" title="设置" aria-label="设置"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.3 9c.18.62.75 1.03 1.4 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z"/></svg></button>
      </div>
      <div class="pp-ctl-row pp-ctl-toggles">
        <div class="pp-mini-seg" id="ppModeSeg" role="group" aria-label="抓取模式"><button type="button" data-mode="single">单次</button><button type="button" data-mode="auto">持续</button></div>
        <div class="pp-mini-seg" id="ppExtentSeg" role="group" aria-label="地图视图"><button type="button" data-extent="main">3D</button><button type="button" data-extent="plan">2D</button></div>
      </div>`;
    const world = document.createElement("section");
    let worldOpen = true, toolsOpen = true;
    try { worldOpen = localStorage.getItem("pp-pane-world") !== "0"; toolsOpen = localStorage.getItem("pp-pane-tools") !== "0"; } catch (_) { }
    world.className = "pane pp-pane" + (worldOpen ? " pp-open" : "");
    world.id = "ppPaneWorld";
    world.innerHTML = `
      <button type="button" class="pane-head" aria-expanded="${worldOpen ? "true" : "false"}"><span class="pane-title">世界状态</span><span class="pane-chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></span></button>
      <div class="pp-body"><div id="ppWorldBody" class="pp-world-list"><div class="empty">等待数据…</div></div>
        <div class="pp-world-quick" aria-label="环境与天气">
          <button type="button" class="pp-tool-btn" data-pp-world-tool="env">环境生物</button>
          <button type="button" class="pp-tool-btn" data-pp-world-tool="forecast">天气预报</button>
        </div>
      </div>`;
    const tools = document.createElement("section");
    tools.className = "pane pp-pane" + (toolsOpen ? " pp-open" : "");
    tools.id = "ppPaneTools";
    tools.innerHTML = `
      <button type="button" class="pane-head" aria-expanded="${toolsOpen ? "true" : "false"}"><span class="pane-title">便捷查询</span><span class="pane-chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></span></button>
      <div class="pp-body"><div class="pp-tools-grid">
        <button type="button" class="pp-tool-btn" data-pp-tool="collection">万象收藏</button>
        <button type="button" class="pp-tool-btn" data-pp-tool="npc">友邻状态</button>
        <button type="button" class="pp-tool-btn" data-pp-tool="wildlife">生物统计</button>
        <button type="button" class="pp-tool-btn" data-pp-tool="ach">足迹成就</button>
        <button type="button" class="pp-tool-btn" data-pp-tool="shop">商店一览</button>
        <button type="button" class="pp-tool-btn" data-pp-tool="other">其他查询</button>
      </div></div>`;
    scroll.insertBefore(tools, scroll.firstChild);
    scroll.insertBefore(world, tools);
    // 抓取/设置/模式切换固定在玩家信息下方，不随上方内容滚动
    sideBar.appendChild(controls);
    for (const pane of [world, tools]) {
      const head = pane.querySelector(".pane-head");
      head.addEventListener("click", () => {
        const open = pane.classList.toggle("pp-open");
        head.setAttribute("aria-expanded", open ? "true" : "false");
        try { localStorage.setItem(pane === world ? "pp-pane-world" : "pp-pane-tools", open ? "1" : "0"); } catch (_) { }
      });
    }
    world.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-pp-world-tool]");
      if (!btn) return;
      const k = btn.getAttribute("data-pp-world-tool");
      if (k === "env") openCodexRecipe({ tab: "creature", env: true });
      else if (k === "forecast") openForecast();
    });
    tools.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-pp-tool]");
      if (!btn) return;
      const k = btn.getAttribute("data-pp-tool");
      if (k === "collection" || k === "codex" || k === "recipe" || k === "env") openCodexRecipe(k === "collection" ? {} : { tab: k === "env" ? "creature" : k, env: k === "env" });
      else if (k === "shop") openShop();
      else if (k === "npc") openNpc();
      else if (k === "forecast") openForecast();
      else if (k === "ach") openAch();
      else if (k === "wildlife") openWildlife();
      else if (k === "other") openOther();
    });
    $("ppCaptureBtn").addEventListener("click", () => {
      if (!hasHost()) { toast("抓取需要在桌面客户端中使用"); return; }
      postHost({ type: "captureAction" });
    });
    $("ppGearBtn").addEventListener("click", openSettings);
    $("ppModeSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-mode]");
      if (!b) return;
      const mode = b.getAttribute("data-mode") === "auto" ? "auto" : "single";
      DATA.host.mode = mode;
      try { localStorage.setItem("pp-capture-mode", mode); } catch (_) { }
      renderControlBar();
      postHost({ type: "setCaptureMode", value: mode });
    });
    $("ppExtentSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-extent]");
      if (!b) return;
      const mode = b.getAttribute("data-extent") === "plan" ? "plan" : "main";
      DATA.host.extent = mode;
      try { localStorage.setItem("pp-extent", mode); } catch (_) { }
      try { if (typeof window.setExtentMode === "function") window.setExtentMode(mode); } catch (_) { }
      renderControlBar();
    });
    renderControlBar();
    renderWorldPane();
  }
  function renderControlBar() {
    const cap = $("ppCaptureBtn"), txt = $("ppCaptureTxt");
    if (!cap || !txt) return;
    const h = DATA.host || {};
    const autoRunning = !!h.autoOn && h.mode === "auto";
    const busy = !!h.busy || !!h.starting;
    const capturing = !!h.capturing || !!h.manualBusy;
    let label = "开始抓取", icon = "▶";
    if (busy) { label = h.starting ? "启动中…" : "处理中…"; icon = "⏳"; cap.disabled = true; }
    else if (autoRunning) { label = "停止抓取"; icon = "■"; cap.disabled = false; }
    else if (capturing) { label = "抓取中…"; icon = "⏳"; cap.disabled = true; }
    else { cap.disabled = false; }
    cap.classList.toggle("running", autoRunning);
    const ic = cap.querySelector(".pp-capture-ic");
    if (ic) ic.textContent = icon;
    txt.textContent = label;
    $("ppModeSeg").querySelectorAll("button[data-mode]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-mode") === (h.mode === "auto" ? "auto" : "single")));
    const ext = h.extent === "plan" ? "plan" : "main";
    $("ppExtentSeg").querySelectorAll("button[data-extent]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-extent") === ext));
  }

  function worldData() { return (DATA.extras && DATA.extras.world) || {}; }
  let _regionKeys = "";
  function detectRegion() {
    const w = worldData();
    const d = (typeof state !== "undefined" && state.data) || {};
    const key = [w.scene_id, w.resource_id, w.region || "", d.captured_at || "", (d.entities || []).length, DATA.extras && DATA.extras.captured_at || ""].join("|");
    if (key === _regionKeys && DATA._regionValue) return DATA._regionValue;
    let explicit = w.region_name || w.region || "";
    if (REGIONS.includes(explicit)) { _regionKeys = key; DATA._regionValue = explicit; return explicit; }
    const ents = d.entities || [];
    let hasTafa = false, hasHexia = false, hasSnow = false;
    for (const e of ents) {
      const a = String(e.asset_path || "").toLowerCase();
      if (!a) continue;
      const camp = /yingdi|areabldg|maincamp|youlinzhongxin/.test(a) || e.category === "building";
      if (!camp) continue;
      if (/muxue|h84/.test(a)) hasSnow = true;
      if (/tafayingdi|_tafa_|\/tafa\/|tafa_/.test(a)) hasTafa = true;
      if (/hexia|hexiayingdi|_hexia_/.test(a)) hasHexia = true;
      if (/80051/.test(a)) hasTafa = true;
    }
    const star = w.scene_id != null && Number(w.scene_id) !== 2;
    let val = "星屿";
    if (hasSnow) val = "沐雪季星屿";
    else if (hasTafa) val = star ? "塔法星屿" : "塔法";
    else if (hasHexia) val = star ? "禾夏星屿" : "禾夏";
    else if (star) {
      const gal = String(w.galaxy || w.mainland_name || w.planet || "");
      if (/塔法|tafa|taffeh/i.test(gal)) val = "塔法星屿";
      else if (/禾夏|hexia/i.test(gal)) val = "禾夏星屿";
    }
    _regionKeys = key; DATA._regionValue = val;
    return val;
  }
  function isStarSea(w) {
    if (!w) return false;
    if (w.star_sea === true) return true;
    const region = String(w.region || w.region_name || "");
    if (/星屿|星海/.test(region)) return true;
    const scene = Number(w.scene_id || 0);
    return !!(scene && scene !== 2);
  }
  function envText() {
    const w = worldData();
    const season = w.season_label || (w.season ? w.season + "季" : "—");
    const weather = w.weather_known === false || !w.weather ? "天气未知" : normWeatherName(w.weather);
    const daypart = w.daypart || "—";
    return `${season} · ${weather} · ${daypart}`;
  }
  function lucaModel() {
    const l = (DATA.extras && DATA.extras.luca) || {};
    if (!l.available) return null;
    const levels = (DATA.handbook.luca && DATA.handbook.luca.levels) || [];
    const maxLevel = Number((DATA.handbook.luca && DATA.handbook.luca.max_level) || 40);
    // 快照 level 为玩家当前露卡等级（例如 39），下一档为 40；升级消耗取目标等级配置。
    const cur = Number(l.level != null ? l.level : (l.current_level != null ? Number(l.current_level) + 1 : 1));
    const isMax = l.status === "max" || cur >= maxLevel;
    const target = isMax ? cur : cur + 1;
    const hbRow = levels.find((x) => Number(x.level) === target);
    const cost = (l.costs && l.costs[0]) || {};
    const req = hbRow ? Number(hbRow.cost || 0) : Number(l.required != null ? l.required : (cost.required || 0));
    const owned = Number(l.owned || 0);
    const itemId = l.item_id != null ? l.item_id : cost.item_id;
    const item = itemId != null ? (itemName(itemId) || ("物品 #" + itemId)) : "升级材料";
    return { raw: l, levels, maxLevel, target, isMax, cur, req, owned, item, canUpgrade: owned >= req && !isMax, total: Number((DATA.handbook.luca && DATA.handbook.luca.total) || 0) };
  }
  function lucaSummaryHtml(m) {
    if (!m) return `<span class="pp-world-v">等待数据…</span>`;
    if (m.isMax) return `<span class="pp-world-v gold">Lv.${m.maxLevel} · 已满级</span>`;
    return `<span class="pp-world-v ${m.canUpgrade ? "ok" : ""}" title="升级到 Lv.${m.target} 需要：${esc(m.item)}">Lv.${m.cur} · ${m.owned}/${m.req}</span>`;
  }
  function renderWorldPane() {
    const el = $("ppWorldBody");
    if (!el) return;
    const d = (typeof state !== "undefined" && state.data) || {};
    const ex = DATA.extras || d.extras || {};
    const w = ex.world || {};
    const mapStats = DATA.mapStats || (typeof window.ppGetMapStats === "function" ? window.ppGetMapStats() : null);
    const snapTime = (mapStats && mapStats.timeText) || rawTime(d.captured_at || ex.captured_at);
    const entNum = mapStats && mapStats.entities != null ? mapStats.entities : null;
    const bioNum = mapStats && mapStats.bio != null ? mapStats.bio : null;
    const region = detectRegion();
    const l = lucaModel();
    const env = envText();
    const lucaLine = lucaSummaryHtml(l);
    const foreign = w.owned === false || w.foreign_world;
    const starSea = isStarSea(w);
    const ownerTxt = (w.owned === true || w.owned === false) ? (foreign ? "非本人世界" : "本人世界") : "—";
    el.innerHTML = `
      <div class="pp-world-row"><span class="pp-world-k">时间</span><span class="pp-world-v">${esc(snapTime)}</span></div>
      <div class="pp-world-row"><span class="pp-world-k">数量</span><span class="pp-world-v"><b>${entNum == null ? "—" : esc(entNum)}</b> 实体 · <b>${bioNum == null ? "—" : esc(bioNum)}</b> 生物</span></div>
      <div class="pp-world-row"><span class="pp-world-k">地区</span><span class="pp-world-v" title="根据当前岛屿营地建筑与场景识别">${esc(region)}</span></div>
      <div class="pp-world-row"><span class="pp-world-k">归属</span><span class="pp-world-v ${foreign ? "warn" : ""}" title="是否为本人世界">${esc(ownerTxt)}</span></div>
      <div class="pp-world-row"><span class="pp-world-k">环境</span><span class="pp-world-v" title="季节 · 天气 · 时段">${esc(env)}</span></div>
      <div class="pp-world-row"><span class="pp-world-k">露卡</span>${lucaLine}</div>`;
  }

  // ---------------- modal shell ----------------
  let modalEl = null, modalWinEl = null, modalKey = "", modalTitleEl = null, modalSubEl = null, modalBodyEl = null;
  const modalStack = [];
  // 界面导航历史：侧键返回/快进在“地图 ↔ 已打开窗口”之间按浏览器历史方式前进后退。
  const navHistory = [{ type: "map" }];
  let navIndex = 0;
  let navRestoring = false;
  function navPushModal(key) {
    if (navRestoring) return;
    navHistory.splice(navIndex + 1);
    navHistory.push({ type: "modal", key });
    if (navHistory.length > 100) navHistory.shift();
    navIndex = navHistory.length - 1;
  }
  function navReturnToModal(key) {
    if (navRestoring) return;
    for (let i = navIndex - 1; i >= 0; i--) {
      if (navHistory[i].type === "modal" && navHistory[i].key === key) { navIndex = i; return; }
    }
    for (let i = navIndex; i >= 0; i--) {
      if (navHistory[i].type === "modal" && navHistory[i].key === key) return;
    }
  }
  function navRecordClosed() {
    if (navRestoring) return;
    for (let i = navIndex - 1; i >= 0; i--) {
      if (navHistory[i].type === "map") { navIndex = i; return; }
    }
    navIndex = 0;
  }
  function handleMouseNav(ev) {
    if (!ev || (ev.button !== 3 && ev.button !== 4)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.type !== "mouseup") return;
    if (ev.button === 3) navGo(-1);
    else navGo(1);
  }
  function consumePendingGiftReturn() {
    if (!pendingGiftReturn || modalKey !== "npc") return;
    const p = pendingGiftReturn;
    pendingGiftReturn = null;
    setTimeout(() => { if (modalKey === "npc") showNpcGiftPop(p.g, p.npcLabel, { scrollTop: p.scrollTop }); }, 0);
  }
  function reopenModalByKey(key) {
    if (key === "shop") openShop();
    else if (key === "npc") openNpc();
    else if (key === "wildlife") openWildlife();
    else if (key === "ach") openAch();
    else if (key === "forecast") openForecast();
    else if (key === "settings") openSettings();
    else if (key === "about") openAbout();
    else if (key === "logs") openLogs();
    else if (key === "cr") openCodexRecipe({});
    else if (key === "other") openOther({});
  }
  function restoreNavState(state) {
    if (!state) return;
    navRestoring = true;
    try {
      if (state.type === "map") {
        closeModal(true);
      } else if (state.type === "modal" && state.key) {
        if (modalKey === state.key) {
          if (state.key === "cr") renderCRView();
        } else {
          reopenModalByKey(state.key);
        }
        consumePendingGiftReturn();
      }
    } finally {
      navRestoring = false;
    }
  }
  function navGo(delta) {
    const next = navIndex + delta;
    if (next < 0 || next >= navHistory.length) return false;
    navIndex = next;
    restoreNavState(navHistory[next]);
    return true;
  }
  function captureModalForStack() {
    if (!modalBodyEl) return null;
    const scrolls = [];
    const add = (el) => { if (el && (el.scrollTop || el.scrollLeft)) scrolls.push({ el, top: el.scrollTop, left: el.scrollLeft }); };
    add(modalBodyEl);
    modalBodyEl.querySelectorAll("*").forEach(add);
    return {
      key: modalKey,
      dataKey: modalWinEl ? modalWinEl.dataset.key : modalKey,
      title: modalTitleEl ? modalTitleEl.textContent : "",
      titleAttr: modalTitleEl ? modalTitleEl.title : "",
      nodes: Array.from(modalBodyEl.childNodes),
      scrolls,
      capturedAt: lastCapturedAt,
      extrasAt: extrasStamp(DATA.extras),
    };
  }
  function restoreModalFromStack(prev) {
    if (!prev) { closeModal(); return; }
    modalKey = prev.key;
    if (modalWinEl) modalWinEl.dataset.key = prev.dataKey || prev.key;
    if (modalTitleEl) { modalTitleEl.textContent = prev.title || ""; modalTitleEl.title = prev.titleAttr || ""; }
    if (modalSubEl) { modalSubEl.textContent = ""; modalSubEl.hidden = true; modalSubEl.style.display = "none"; }
    if (modalEl) modalEl.classList.remove("hidden");
    if (modalBodyEl) {
      modalBodyEl.replaceChildren(...prev.nodes);
      const apply = () => { for (const s of prev.scrolls) { try { s.el.scrollTop = s.top; s.el.scrollLeft = s.left; } catch (_) { } } };
      apply();
      requestAnimationFrame(apply);
    }
    // A capture may have completed while a child window was open; refresh the
    // restored data-driven panel instead of leaving its captured DOM stale.
    const changedWhileAway =
      (!!lastCapturedAt && !!prev.capturedAt && lastCapturedAt !== prev.capturedAt) ||
      (extrasStamp(DATA.extras) !== prev.extrasAt);
    if (changedWhileAway) {
      if (prev.key === "other") refreshOther();
      else if (prev.key === "shop" || prev.key === "npc" || prev.key === "ach" || prev.key === "forecast") renderActiveWindow();
    }
    if (prev.key === "npc" && pendingGiftReturn) {
      const p = pendingGiftReturn;
      pendingGiftReturn = null;
      setTimeout(() => { if (modalKey === "npc") showNpcGiftPop(p.g, p.npcLabel, { scrollTop: p.scrollTop }); }, 0);
    }
  }
  function ensureModal() {
    if (modalEl) return;
    modalEl = document.createElement("div");
    modalEl.className = "pp-modal hidden";
    modalEl.innerHTML = `
      <div class="pp-window" role="dialog" aria-modal="true">
        <div class="pp-head"><h2 id="ppModalTitle">—</h2><div class="pp-sub" id="ppModalSub"></div><button type="button" class="pp-close" id="ppModalClose" aria-label="关闭">×</button></div>
        <div class="pp-body-wrap" id="ppModalBody"></div>
      </div>`;
    document.body.appendChild(modalEl);
    modalWinEl = modalEl.querySelector(".pp-window");
    modalTitleEl = modalEl.querySelector("#ppModalTitle");
    modalSubEl = modalEl.querySelector("#ppModalSub");
    modalBodyEl = modalEl.querySelector("#ppModalBody");
    modalEl.querySelector("#ppModalClose").addEventListener("click", () => closeModal(false));
    modalEl.addEventListener("mousedown", (ev) => { if (ev.target === modalEl) closeModal(); });
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && modalKey) closeModal(); });
    modalBodyEl.addEventListener("click", (ev) => {
      const j = ev.target && ev.target.closest ? ev.target.closest("[data-jump-kind]") : null;
      if (!j) return;
      ev.preventDefault();
      ev.stopPropagation();
      jumpToCodex(j.getAttribute("data-jump-kind"), j.getAttribute("data-jump-id"));
    });
  }
  function openModal(key, title, sub) {
    ensureModal();
    closeNpcGiftPop();
    if (key !== "cr" && key !== "other") modalStack.length = 0;
    modalKey = key;
    modalWinEl.dataset.key = key;
    modalTitleEl.textContent = title || "";
    modalTitleEl.title = sub || "";
    modalSubEl.textContent = "";
    modalSubEl.hidden = true;
    modalSubEl.style.display = "none";
    modalBodyEl.innerHTML = "";
    modalEl.classList.remove("hidden");
    if (!navRestoring) navPushModal(key);
  }
  function closeModal(all = false) {
    if (!modalEl) return;
    closeAccentRgbPicker();
    closeRecipeMaterialPop();
    closeNpcGiftPop();
    // 从其他窗口跳转进入图鉴/其他查询时，关闭后应回到原窗口与原滚动位置。
    if (all !== true && (modalKey === "cr" || modalKey === "other") && modalStack.length) {
      const prev = modalStack.pop();
      restoreModalFromStack(prev);
      if (prev && prev.key) navReturnToModal(prev.key);
      return;
    }
    modalStack.length = 0;
    modalEl.classList.add("hidden");
    modalKey = "";
    modalBodyEl.innerHTML = "";
    navRecordClosed();
  }
  function renderActiveWindow() {
    if (modalKey === "shop") renderShop();
    else if (modalKey === "npc") renderNpc();
    else if (modalKey === "ach") renderAch();
    else if (modalKey === "forecast") renderForecast();
    else if (modalKey === "settings") renderSettings();
    else if (modalKey === "cr") renderCRView();
    else if (modalKey === "other") renderOther();
  }

  // ---------------- 万象收藏（原图鉴 / 菜谱合并） ----------------
  const cr = {
    tab: "creature",
    plantLeaf: "crop",
    // 每个叶子分类（生物/作物/花卉/环境植物/采摘材料/菜肴/家具/服饰/杂物）独立保存搜索、筛选与选中项。
    query: {},
    filters: {},
    sel: {},
    envOnly: false, envLabel: "", envRegion: "",
    sort: {},
    // 家具/服饰的品类行选择与两个单选筛选按钮。
    groupTab: {},
    pick: {},
  };
  const crSplit = { ratio: 0.34, detailCollapsed: false };
  try {
    const sp = JSON.parse(localStorage.getItem("pp-cr-split") || "null");
    if (sp && typeof sp === "object") {
      const r = Number(sp.ratio);
      if (Number.isFinite(r)) crSplit.ratio = Math.max(0.08, Math.min(0.8, r));
      crSplit.detailCollapsed = !!sp.detailCollapsed;
    }
  } catch (_) { }
  const CR_SORT_DEFS = {
    creature: [{ key: "name", label: "名称" }, { key: "stars", label: "星级" }, { key: "quality", label: "品质" }],
    cooking: [{ key: "name", label: "名称" }, { key: "proficiency", label: "熟练度" }, { key: "quality", label: "品质" }],
  };
  const CR_GENERIC_SORT_DEFS = [{ key: "name", label: "名称" }, { key: "state", label: "解锁" }, { key: "quality", label: "品质" }];
  function crSortDefsFor(kind) {
    if (kind === "creature") return CR_SORT_DEFS.creature;
    if (kind === "cooking") return CR_SORT_DEFS.cooking;
    return CR_GENERIC_SORT_DEFS;
  }
  const CR_FURN_GROUPS = ["起居", "功能家具", "硬装", "装饰物", "绿植", "户外布设", "其他"];
  const CR_APPEAR_GROUPS = ["连体装", "上装", "下装", "袜子", "鞋子", "饰品", "头发", "眉毛", "眼睛", "工具"];
  const CR_STATE_FILTER_DEF = { key: "state", label: "解锁状态", values: () => ["unlocked", "locked", "absent"], labelFn: (v) => UNLOCK_LABEL[v] || v };
  const CR_STATE_FILTER_NO_ABSENT = { key: "state", label: "解锁状态", values: () => ["unlocked", "locked"], labelFn: (v) => UNLOCK_LABEL[v] || v };
  const CR_QUALITY_FILTER_DEF = { key: "quality", label: "品质", dynamic: true, labelFn: (v) => COLLECTION_QUALITY_LABEL[Number(v)] || ("品质 " + v) };
  function crFilterDefsFor(kind) {
    if (kind === "creature") return crFilterDefs.codex;
    if (kind === "cooking") return crFilterDefs.recipe;
    if (kind === "furniture") return [CR_STATE_FILTER_NO_ABSENT, CR_QUALITY_FILTER_DEF];
    if (kind === "appearance") return [CR_STATE_FILTER_DEF, CR_QUALITY_FILTER_DEF];
    if (kind === "flower") {
      return [
        { key: "sub", label: "形态 / 子类", dynamic: true },
        CR_QUALITY_FILTER_DEF,
        CR_STATE_FILTER_NO_ABSENT,
      ];
    }
    // 作物 / 环境植物 / 采摘材料 / 杂物：不提供右侧筛选区域。
    return [];
  }
  const crFilterDefs = {
    codex: [
      { key: "region", label: "地区", values: () => CODEX_REGION_VALUES.slice() },
      { key: "category", label: "种类", values: () => CAT_ORDER.slice(), labelFn: (v) => CAT_LABEL[v] || v },
      { key: "stars", label: "星级", values: () => GRADE_ORDER.slice(), labelFn: (v) => GRADE_LABEL[v] || v },
      { key: "quality", label: "品质", values: () => CODEX_QUALITY_ORDER.slice(), labelFn: (v) => QUALITY_CODEX[v] || v },
      { key: "state", label: "解锁状态", values: () => ["unlocked", "locked"], labelFn: (v) => UNLOCK_LABEL[v] || v },
      { key: "spawn_season", label: "季节", values: () => SEASONS.slice() },
      { key: "spawn_area", label: "出没地", dynamic: true },
      { key: "spawn_time", label: "时间", values: () => CR_TIME_KEYS.slice() },
      { key: "spawn_weather", label: "天气", values: () => CR_WEATHER_KEYS.slice() },
    ],
    recipe: [
      { key: "dish_category", label: "种类", values: () => RECIPE_DISH_CATEGORIES.slice() },
      { key: "proficiency", label: "熟练度", values: () => GRADE_ORDER.slice(), labelFn: (v) => GRADE_LABEL[v] || v },
      { key: "unlock", label: "解锁状态", values: () => ["unlocked", "locked"], labelFn: (v) => UNLOCK_LABEL[v] || v },
      { key: "craftable", label: "是否可制作", values: () => ["yes", "no", "unknown"], labelFn: (v) => CRAFT_LABEL[v] || v },
      { key: "quality", label: "品质", values: () => RECIPE_QUALITY_ORDER.slice(), labelFn: (v) => QUALITY_RECIPE[v] || v },
      { key: "difficulty", label: "难度", values: () => DIFFICULTY_ORDER.slice() },
      { key: "method", label: "做法", dynamic: true },
    ],
  };
  function saveCrState() {
    try {
      // 环境生物筛选为临时视图，不持久化；正常筛选与搜索按叶子分类分别保存。
      const filters = {}, sel = {};
      for (const k of CR_LEAF_TABS) {
        filters[k] = Object.assign({}, cr.filters[k] || {});
        if (cr.sel[k] != null) sel[k] = cr.sel[k];
      }
      localStorage.setItem("pp-cr-state", JSON.stringify({
        tab: cr.tab,
        plantLeaf: cr.plantLeaf,
        query: Object.assign({}, cr.query),
        filters,
        sel,
        sort: cr.sort,
        groupTab: Object.assign({}, cr.groupTab),
        pick: Object.assign({}, cr.pick),
      }));
    } catch (_) { }
  }
  function saveCrSplit() {
    try { localStorage.setItem("pp-cr-split", JSON.stringify(crSplit)); } catch (_) { }
  }
  function updateCrSplitUI() {
    const side = document.querySelector(".pp-cr-side");
    if (side) {
      side.classList.toggle("detail-collapsed", crSplit.detailCollapsed);
      side.style.setProperty("--pp-cr-top", `${(crSplit.ratio * 100).toFixed(2)}%`);
    }
    const bar = $("ppCrSplitBar");
    if (bar) bar.setAttribute("aria-expanded", String(!crSplit.detailCollapsed));
    const chev = $("ppCrSplitChev");
    if (chev) chev.textContent = crSplit.detailCollapsed ? "▴" : "▾";
    renderCRCompact();
  }
  function toggleCrSplit(force) {
    crSplit.detailCollapsed = typeof force === "boolean" ? force : !crSplit.detailCollapsed;
    updateCrSplitUI();
    saveCrSplit();
  }
  function bindCrSplitter() {
    const bar = $("ppCrSplitBar");
    if (!bar) return;
    const side = bar.closest(".pp-cr-side");
    updateCrSplitUI();
    let drag = null;
    bar.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      drag = { id: ev.pointerId, y: ev.clientY, ratio: crSplit.ratio, moved: false, collapsed: crSplit.detailCollapsed };
      bar.classList.add("dragging");
      try { bar.setPointerCapture(ev.pointerId); } catch (_) { }
    });
    bar.addEventListener("pointermove", (ev) => {
      if (!drag || ev.pointerId !== drag.id || drag.collapsed || !side) return;
      const dy = ev.clientY - drag.y;
      if (Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      const rect = side.getBoundingClientRect();
      const r = (ev.clientY - rect.top) / Math.max(1, rect.height);
      crSplit.ratio = Math.max(0.08, Math.min(0.8, r));
      crSplit.detailCollapsed = false;
      updateCrSplitUI();
    });
    const endDrag = (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      bar.classList.remove("dragging");
      try { bar.releasePointerCapture(ev.pointerId); } catch (_) { }
      if (d.moved) saveCrSplit();
      else toggleCrSplit();
    };
    bar.addEventListener("pointerup", endDrag);
    bar.addEventListener("pointercancel", () => { drag = null; bar.classList.remove("dragging"); });
    bar.addEventListener("dblclick", () => { crSplit.ratio = 0.34; crSplit.detailCollapsed = false; updateCrSplitUI(); saveCrSplit(); });
    bar.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggleCrSplit();
      }
    });
  }
  function codexEntries() {
    if (Array.isArray(DATA.codex)) return DATA.codex;
    return (DATA.codex && Array.isArray(DATA.codex.entries)) ? DATA.codex.entries : [];
  }
  function recipeEntries() {
    if (Array.isArray(DATA.recipes)) return DATA.recipes;
    return (DATA.recipes && Array.isArray(DATA.recipes.entries)) ? DATA.recipes.entries : [];
  }
  function recipeState(id) {
    const r = (DATA.extras && DATA.extras.recipes) || {};
    return r[String(id)] || {};
  }
  function codexStars(id) { return Number(DATA.stars[String(id)] || 0); }
  function codexUnlocked(id) { return codexStars(id) > 0; }
  function codexRainbow(id) { return DATA.variants.rainbow.has(String(id)); }
  function isCrCreature(kind) { return kind === "creature"; }
  function isCrCooking(kind) { return kind === "cooking"; }
  function collectionEntries(kind) {
    if (kind === "creature") return codexEntries();
    if (kind === "cooking") return recipeEntries();
    if (DATA._crByKind && DATA._crByKind[kind]) return DATA._crByKind[kind];
    if (!Array.isArray(DATA.collection)) return [];
    return DATA.collection.filter((e) => e.leaf === kind);
  }
  function buildCrIndex() {
    const byKind = {};
    const index = new Map();
    const add = (kind, e) => {
      if (!e) return;
      const k = String(kind || e.leaf || "");
      if (!k) return;
      (byKind[k] || (byKind[k] = [])).push(e);
      const id = crEntryId(k, e);
      if (id && id !== "undefined") {
        const key = k + ":" + id;
        if (!index.has(key)) index.set(key, e);
      }
    };
    if (Array.isArray(DATA.collection)) for (const e of DATA.collection) add(e.leaf || e.kind, e);
    for (const e of codexEntries()) add("creature", e);
    for (const e of recipeEntries()) add("cooking", e);
    DATA._crByKind = byKind;
    DATA._crIndex = index;
  }
  function entryCxId(e) {
    if (!e) return "";
    if (e.cxid != null && e.cxid !== "") return String(e.cxid);
    if (e.leaf === "cooking") return String(Number(e.id) - 100000);
    if (e.config_id != null) return String(e.config_id);
    return String(e.id != null ? e.id : "");
  }
  function entryOwned(e) {
    const key = entryCxId(e);
    if (DATA.progress && DATA.progressOwnedSet.size) return DATA.progressOwnedSet.has(key);
    if (e.leaf === "creature") return codexUnlocked(e.config_id);
    if (e.leaf === "cooking") return recipeUnlocked(e.id);
    return false;
  }
  function entryAbsent(e) {
    if (!DATA.progress || !DATA.progressSeenSet.size) return false;
    const key = entryCxId(e);
    return !DATA.progressOwnedSet.has(key) && !DATA.progressSeenSet.has(key);
  }
  function entryOwnedState(e) {
    if (entryOwned(e)) return "unlocked";
    if (entryAbsent(e)) return "absent";
    return "locked";
  }
  function crEntryId(kind, e) {
    if (kind === "creature") return String(e.config_id);
    if (kind === "cooking") return String(e.id);
    return String(e.cxid != null ? e.cxid : e.id);
  }
  function crEntryNum(kind, e) {
    const n = Number(crEntryId(kind, e));
    return Number.isFinite(n) ? n : 0;
  }
  function findCrEntry(kind, id) {
    const s = String(id);
    if (DATA._crIndex) {
      const hit = DATA._crIndex.get(kind + ":" + s);
      if (hit) return hit;
    }
    return collectionEntries(kind).find((e) => crEntryId(kind, e) === s) || null;
  }
  function qualityIndexLabel(e) {
    const q = e && e.quality_index;
    if (q == null || q === "") return "";
    return COLLECTION_QUALITY_LABEL[Number(q)] || ("品质 " + q);
  }
  function crEntryIcon(kind, e) {
    const id = kind === "creature" ? String(e.config_id) : (kind === "cooking" ? String(e.id) : String(e.cxid != null ? e.cxid : e.id));
    return iconUrl(e.icon || iconForCfg(e.cxid != null ? e.cxid : id));
  }
  function recipeUnlocked(id) {
    const s = recipeState(id);
    return !!(s.learned || Number(s.proficiency || 0) > 0 || s.full);
  }
  function recipeDishCategory(e) {
    if (!e) return "";
    if (e.dish_category) return String(e.dish_category);
    const tags = Array.isArray(e.dish_tags) ? e.dish_tags : [];
    if (tags.length) return String(tags[0]);
    if (/^奇迹盛宴/.test(String(e.name || ""))) return "奇迹盛宴";
    if (e.group) return String(e.group);
    return "";
  }
  function recipeProficiency(id) {
    const s = recipeState(id);
    const prof = Math.max(0, Math.min(1000, Number(s.proficiency || 0)));
    const full = !!(s.full || prof >= 1000);
    let tier = 0;
    if (prof >= 500) tier = 3;
    else if (prof >= 100) tier = 2;
    else if (prof > 0) tier = 1;
    return { prof, full, tier };
  }
  function bagStarsForCfg(cfg) {
    const b = ((DATA.extras && DATA.extras.bag_stars) || {})[String(cfg)] || {};
    return {
      1: Number(b["1"] || 0), 2: Number(b["2"] || 0), 3: Number(b["3"] || 0),
      4: Number(b["4"] || 0), 0: Number(b["0"] || 0),
    };
  }
  function bagCountsForCodex(id) {
    const b = bagStarsForCfg(id);
    const max = Number(((DATA.extras && DATA.extras.bag_max_variants) || {})[String(id)] || 0);
    return { 1: b[1], 2: b[2], 3: b[3], max };
  }
  function bagCountsForRecipe(id) {
    const cfg = Number(id) - 100000;
    const b = bagStarsForCfg(cfg);
    return { 1: b[1], 2: b[2], 3: b[3], max: b[4] };
  }
  function bagPills(kind, id) {
    const c = kind === "codex" ? bagCountsForCodex(id) : bagCountsForRecipe(id);
    const total = Number(c[1] || 0) + Number(c[2] || 0) + Number(c[3] || 0) + Number(c.max || 0);
    return `<div class="pp-bagrow">
      <div class="pp-baghead"><span class="pp-bagtitle">背包拥有</span><span class="pp-bagtotal">共 ${total} 件</span></div>
      <div class="pp-bagpills">
        <span class="pp-bagpill">1★ <b>${c[1]}</b></span>
        <span class="pp-bagpill">2★ <b>${c[2]}</b></span>
        <span class="pp-bagpill">3★ <b>${c[3]}</b></span>
        <span class="pp-bagpill max">MAX <b>${c.max}</b></span>
      </div>
    </div>`;
  }

  // 特产：排除“全地区”，只匹配当前所在地区（禾夏/塔法或具体星屿）的专属地区生物。
  window.ppBioSpecialtyMatch = function(cfg) {
    const rec = DATA.handbook.creature_regions && DATA.handbook.creature_regions[String(cfg)];
    if (!rec) return false;
    const region = String(rec.region || "");
    if (!region || region === "全地区" || region === "未分类" || region === "星屿特产") return false;
    const cur = detectRegion();
    if (!cur || cur === "未知地区") return false;
    if (cur === "星屿") return region.endsWith("星屿");
    return region === cur;
  };
  window.ppBioSpecialtyHint = function() {
    const cur = detectRegion();
    if (cur === "星屿") return "星海特产";
    return cur && cur !== "未知地区" ? `${cur}特产` : "当前地区特产";
  };
  function codexRegion(e) {
    const id = String(e.config_id);
    const rec = DATA.handbook.creature_regions && DATA.handbook.creature_regions[id];
    const recRegion = rec && rec.region;
    if (CODEX_REGION_VALUES.includes(recRegion)) return recRegion;
    const raw = String((rec && rec.raw) || e.region || "");
    if (/全地区|全星海|全区域/.test(raw)) return "全地区";
    if (/沐雪|H84/i.test(raw)) return "沐雪季星屿";
    if (/禾夏.*星屿|星屿.*禾夏|H83/i.test(raw)) return "禾夏星屿";
    if (/塔法.*星屿|星屿.*塔法|T31/i.test(raw)) return "塔法星屿";
    if (/塔法/.test(raw)) return "塔法";
    if (/禾夏/.test(raw)) return "禾夏";
    return "未分类";
  }
  function seasonMatches(text, season) {
    const s = String(text || "");
    if (!s) return true;
    if (/全年|四季|任意/.test(s)) return true;
    return s.includes(season);
  }
  function recipeSlotInfo(e) {
    const hb = DATA.handbook.recipes && DATA.handbook.recipes[e.name];
    if (hb && Array.isArray(hb.slotItems) && hb.slotItems.length) return hb.slotItems;
    return null;
  }
  function canAssignSlots(slots, bag) {
    if (!slots.length) return false;
    const opts = slots.map((slot) => {
      const seen = new Set(); const arr = [];
      for (const nm of slot || []) {
        if (!seen.has(nm) && (bag[nm] || 0) > 0) { seen.add(nm); arr.push(nm); }
      }
      return arr;
    });
    if (opts.some((a) => !a.length)) return false;
    opts.sort((a, b) => a.length - b.length);
    const used = Object.create(null);
    function dfs(i) {
      if (i === opts.length) return true;
      for (const nm of opts[i]) {
        const have = bag[nm] || 0;
        const u = used[nm] || 0;
        if (u >= have) continue;
        used[nm] = u + 1;
        if (dfs(i + 1)) return true;
        used[nm] = u;
      }
      return false;
    }
    return dfs(0);
  }
  function recipeCraft(e) {
    const key = String(e.id) + "|" + e.name;
    if (DATA.craftCache.has(key)) return DATA.craftCache.get(key);
    const slots = recipeSlotInfo(e);
    let res;
    if (!slots) {
      res = { status: "unknown", slots: null, detail: [] };
    } else {
      const bag = DATA.bagNameCounts || {};
      const detail = slots.map((slot, idx) => {
        const seen = new Set(); const owned = [];
        for (const nm of slot || []) {
          if (seen.has(nm)) continue;
          seen.add(nm);
          const c = bag[nm] || 0;
          if (c > 0) owned.push({ name: nm, count: c });
        }
        owned.sort((a, b) => b.count - a.count);
        return { idx, owned, total: owned.reduce((s, x) => s + x.count, 0) };
      });
      const ok = canAssignSlots(slots, bag);
      res = { status: ok ? "yes" : "no", slots, detail };
    }
    DATA.craftCache.set(key, res);
    return res;
  }
  function recipeMaxCraft(e) {
    const key = String(e.id) + "|" + e.name;
    if (DATA.craftMaxCache.has(key)) return DATA.craftMaxCache.get(key);
    const slots = recipeSlotInfo(e);
    let result = 0;
    if (slots && slots.length) {
      const bag = DATA.bagNameCounts || {};
      const sets = slots.map((s) => Array.from(new Set(s || [])).filter((nm) => Number(bag[nm] || 0) > 0));
      if (sets.every((s) => s.length)) {
        const itemNames = Array.from(new Set(sets.flat()));
        const items = itemNames.map((nm) => ({ name: nm, count: Number(bag[nm] || 0) }));
        const slotSets = sets.map((s) => new Set(s));
        const m = sets.length, n = items.length;
        const upper = Math.min(...sets.map((s) => s.reduce((sum, nm) => sum + Number(bag[nm] || 0), 0)));
        const feasible = (k) => {
          if (k <= 0) return true;
          const src = 0, itemBase = 1, slotBase = 1 + n, sink = slotBase + m;
          const size = sink + 1;
          const cap = Array.from({ length: size }, () => new Array(size).fill(0));
          for (let i = 0; i < n; i++) cap[src][itemBase + i] = items[i].count;
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < m; j++) {
              if (slotSets[j].has(items[i].name)) cap[itemBase + i][slotBase + j] = k;
            }
          }
          for (let j = 0; j < m; j++) cap[slotBase + j][sink] = k;
          let flow = 0;
          while (true) {
            const parent = new Array(size).fill(-1);
            parent[src] = src;
            const q = [src];
            for (let qi = 0; qi < q.length && parent[sink] === -1; qi++) {
              const u = q[qi];
              for (let v = 0; v < size; v++) {
                if (parent[v] === -1 && cap[u][v] > 0) {
                  parent[v] = u;
                  q.push(v);
                  if (v === sink) break;
                }
              }
            }
            if (parent[sink] === -1) break;
            let aug = Infinity;
            for (let v = sink; v !== src; v = parent[v]) aug = Math.min(aug, cap[parent[v]][v]);
            for (let v = sink; v !== src; v = parent[v]) {
              cap[parent[v]][v] -= aug;
              cap[v][parent[v]] += aug;
            }
            flow += aug;
          }
          return flow === k * m;
        };
        let lo = 0, hi = upper;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (feasible(mid)) lo = mid; else hi = mid - 1;
        }
        result = lo;
      }
    }
    DATA.craftMaxCache.set(key, result);
    return result;
  }
  function recipeCraftText(e, craft) {
    const st = (craft || recipeCraft(e)).status;
    if (st === "unknown") return CRAFT_LABEL.unknown;
    if (st === "no") return CRAFT_LABEL.no;
    const max = recipeMaxCraft(e);
    return max > 0 ? `可制作${max}份` : CRAFT_LABEL.no;
  }
  function matchesEnv(entry, w) {
    const season = w.season || "";
    const daypart = w.daypart || "";
    const weather = w.weather || "";
    const ss = String(entry.spawn_season || "");
    const st = String(entry.spawn_time || "");
    const sw = String(entry.spawn_weather || "");
    const seasonOK = !season || !ss || seasonMatches(ss, season);
    const timeOK = !daypart || !st || /全天|任意/.test(st) || st.includes(daypart);
    let weatherOK = true;
    if (w.weather_known && weather) weatherOK = !sw || /任意/.test(sw) || sw.includes(weather);
    return seasonOK && timeOK && weatherOK;
  }
  // 统一筛选模型：每个筛选组内“选中值之间为 OR”，不同筛选组之间为 AND；
  // cr.filters 保存每组被排除的值，未出现的组代表全选。
  function crExcludedSet(def) {
    const f = cr.filters[cr.tab] || {};
    const a = f[def.key];
    return new Set(Array.isArray(a) ? a.map(String) : []);
  }
  function crCodexStarKey(e) {
    const id = String(e.config_id);
    if (!codexUnlocked(id)) return "";
    if (codexRainbow(id)) return "max";
    const s = Number(codexStars(id) || 0);
    return s >= 1 && s <= 3 ? String(s) : "";
  }
  function crRecipeGradeKey(e) {
    const id = String(e.id);
    if (!recipeUnlocked(id)) return "";
    const p = recipeProficiency(id);
    if (p.full) return "max";
    return p.tier >= 1 ? String(p.tier) : "";
  }
  function crValueSet(kind, e, def) {
    switch (def.key) {
      case "region":
        return [codexRegion(e)];
      case "category": {
        const v = e.category;
        return v != null && v !== "" ? [String(v)] : [];
      }
      case "quality": {
        if (isCrCreature(kind) || isCrCooking(kind)) {
          const v = e.quality;
          return v != null && v !== "" ? [String(v)] : [];
        }
        const q = e.quality_index;
        return q != null && q !== "" ? [String(q)] : [];
      }
      case "source": {
        const arr = Array.isArray(e.sources) ? e.sources : (e.src || []);
        return (arr || []).map(String).filter(Boolean);
      }
      case "state":
      case "unlock": {
        if (isCrCreature(kind)) return [codexUnlocked(e.config_id) ? "unlocked" : "locked"];
        if (isCrCooking(kind)) return [recipeUnlocked(e.id) ? "unlocked" : "locked"];
        return [entryOwnedState(e)];
      }
      case "stars": {
        const k = crCodexStarKey(e);
        return k ? [k] : [];
      }
      case "proficiency": {
        const k = crRecipeGradeKey(e);
        return k ? [k] : [];
      }
      case "craftable":
        return [recipeCraft(e).status];
      case "dish_category": {
        const c = recipeDishCategory(e);
        return c ? [c] : [];
      }
      case "spawn_season": {
        const s = String(e.spawn_season || "");
        if (!s) return [];
        // 全年独立成项，不再等价于四季全选。
        if (/全年|四季/.test(s)) return ["全年"];
        const out = [];
        for (const [ch, label] of Object.entries(SEASON_CHAR_TO_LABEL)) {
          if (s.includes(ch)) out.push(label);
        }
        return out.length ? out : [s];
      }
      case "spawn_time": {
        const s = String(e.spawn_time || "");
        if (!s) return [];
        // 白天 / 夜晚 / 全天 三项各自精确匹配，互不包含。
        const hit = CR_TIME_KEYS.filter((x) => s.includes(x));
        return hit.length ? hit : [s];
      }
      case "spawn_weather": {
        const s = String(e.spawn_weather || "");
        if (!s) return [];
        // 雨天 / 雪天 / 任意天气 三项各自精确匹配，互不包含。
        if (/任意|不限/.test(s)) return ["任意天气"];
        const hit = CR_WEATHER_KEYS.filter((x) => x !== "任意天气" && s.includes(x));
        return hit.length ? hit : [s];
      }
      default: {
        const v = e[def.key];
        return v != null && v !== "" ? [String(v)] : [];
      }
    }
  }
  function crValues(kind, def) {
    if (typeof def.values === "function") return def.values();
    const list = collectionEntries(kind);
    const vals = new Set();
    for (const e of list) {
      for (const v of crValueSet(kind, e, def)) {
        if (v !== "") vals.add(String(v));
      }
    }
    return Array.from(vals).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }
  function crGroupPass(kind, e, def, excluded, vals) {
    if (!excluded.size) return true;
    const selected = vals.filter((v) => !excluded.has(v));
    if (!selected.length) return false;
    const vs = crValueSet(kind, e, def);
    return vs.some((v) => selected.includes(v));
  }
  function crQualityRankCodex(q) {
    const i = CODEX_QUALITY_ORDER.indexOf(String(q || ""));
    return i < 0 ? 99 : i;
  }
  function crQualityRankRecipe(q) {
    const v = String(q || "");
    if (v === "gold") return 0;
    if (v === "purple") return 1;
    if (v === "green") return 2;
    return 99;
  }
  function crCodexStarRank(id) {
    if (!codexUnlocked(id)) return 0;
    if (codexRainbow(id)) return 4;
    return Math.max(0, codexStars(id));
  }
  function crSortValue(kind, e, key) {
    if (key === "name") return String(e.name || "");
    if (isCrCreature(kind)) {
      const id = String(e.config_id);
      if (key === "stars") return crCodexStarRank(id);
      if (key === "quality") return crQualityRankCodex(e.quality);
    } else if (isCrCooking(kind)) {
      const id = String(e.id);
      if (key === "proficiency") return recipeProficiency(id).prof;
      if (key === "quality") return crQualityRankRecipe(e.quality);
    } else {
      if (key === "state") {
        const st = entryOwnedState(e);
        return st === "unlocked" ? 0 : (st === "locked" ? 1 : 2);
      }
      if (key === "quality") {
        const q = e.quality_index;
        return q == null || q === "" ? 99 : Number(q);
      }
      if (key === "id") return crEntryNum(kind, e);
    }
    return "";
  }
  function crSortEntries(kind, list) {
    const s = cr.sort[kind] || { key: "name", dir: 1 };
    const key = s.key || "name";
    const dir = s.dir === -1 ? -1 : 1;
    return list.slice().sort((a, b) => {
      const va = crSortValue(kind, a, key), vb = crSortValue(kind, b, key);
      let c = key === "name" ? String(va).localeCompare(String(vb), "zh-CN") : (Number(va) || 0) - (Number(vb) || 0);
      if (!c) c = String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
      if (!c) c = crEntryNum(kind, a) - crEntryNum(kind, b);
      return c * dir;
    });
  }
  function crFilteredList() {
    const kind = cr.tab;
    const q = String((cr.query[kind] || "")).trim().toLowerCase();
    const w = worldData();
    const defs = crFilterDefsFor(kind) || [];
    // 一次性预计算每组的取值与排除集合，避免逐条重复解析筛选条件。
    const ctx = defs.map((def) => ({
      def, vals: crValues(kind, def), excluded: crExcludedSet(def),
    }));
    if (isCrCreature(kind)) {
      const list = codexEntries().filter((e) => {
        if (cr.envOnly) {
          if (!matchesEnv(e, w)) return false;
          if (cr.envRegion) {
            const rg = codexRegion(e);
            if (rg !== cr.envRegion && rg !== "全地区") return false;
          }
        }
        for (const c of ctx) {
          if (!crGroupPass(kind, e, c.def, c.excluded, c.vals)) return false;
        }
        if (q) {
          const rec = DATA.handbook.creature_regions && DATA.handbook.creature_regions[String(e.config_id)];
          const hay = [e.name, CAT_LABEL[e.category] || e.category, codexRegion(e), e.region, rec && rec.raw, e.location, e.spawn_area, e.spawn_season, e.spawn_weather, QUALITY_CODEX[e.quality] || e.quality].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return crSortEntries(kind, list);
    }
    if (isCrCooking(kind)) {
      const list = recipeEntries().filter((e) => {
        for (const c of ctx) {
          if (!crGroupPass(kind, e, c.def, c.excluded, c.vals)) return false;
        }
        if (q) {
          const hay = [e.name, e.method, QUALITY_RECIPE[e.quality] || e.quality, e.ingredients, e.difficulty, e.flavor, e.tastetype, e.description].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return crSortEntries(kind, list);
    }
    const pick = cr.pick[kind] || {};
    const grp = (kind === "furniture" || kind === "appearance") ? cr.groupTab[kind] : "";
    const list = collectionEntries(kind).filter((e) => {
      if (grp) {
        if (grp === "__set__") {
          if (!String(e.set || "").trim()) return false;
        } else if (String(e.group || "") !== grp) {
          return false;
        }
      }
      if ((kind === "furniture" || kind === "appearance")) {
        if (pick.sub && String(e.sub || "") !== pick.sub) return false;
        if (pick.source) {
          const srcs = (Array.isArray(e.sources) ? e.sources : []).map(String);
          if (!srcs.includes(pick.source)) return false;
        }
      }
      for (const c of ctx) {
        if (!crGroupPass(kind, e, c.def, c.excluded, c.vals)) return false;
      }
      if (q) {
        const hay = [e.name, e.en, e.group, e.sub, qualityIndexLabel(e), (e.sources || []).join(" "), e.description, e.set, (e.tags || []).join(" ")].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return crSortEntries(kind, list);
  }
  function crEntries(kind) {
    return collectionEntries(kind);
  }
  // 确保当前 tab 始终有可显示的选中项：优先上次选中，其次列表第一项或目录第一项。
  function ensureCrSelection() {
    const kind = cr.tab;
    const entries = crEntries(kind);
    if (!entries.length) { cr.sel[kind] = null; return; }
    const cur = cr.sel[kind];
    if (cur != null && entries.some((e) => crEntryId(kind, e) === String(cur))) return;
    const list = (DATA.loaded && entries.length) ? crFilteredList() : [];
    cr.sel[kind] = list.length ? crEntryId(kind, list[0]) : null;
  }
  function openCodexRecipe(opts = {}) {
    if (modalKey && modalKey !== "cr") {
      const prev = captureModalForStack();
      if (prev) modalStack.push(prev);
    }
    for (const k of CR_LEAF_TABS) {
      if (typeof cr.query[k] !== "string") cr.query[k] = "";
      if (!cr.filters[k] || typeof cr.filters[k] !== "object") cr.filters[k] = {};
    }
    if (opts.tab != null) {
      const nt = normalizeCrTab(opts.tab);
      cr.tab = nt;
      if (CR_PLANT_TABS.includes(nt)) cr.plantLeaf = nt;
    }
    if (opts.env) {
      cr.tab = "creature";
      cr.envOnly = true;
      cr.filters.creature = {};
      cr.query.creature = "";
      cr.sel.creature = null;
      const reg = detectRegion();
      cr.envRegion = CODEX_REGION_VALUES.includes(reg) ? reg : "";
      cr.envLabel = envText() + (cr.envRegion ? " · " + cr.envRegion : "");
    } else {
      cr.envOnly = false; cr.envLabel = ""; cr.envRegion = "";
      if (opts.reset) {
        const k = cr.tab;
        cr.filters[k] = {};
        cr.query[k] = "";
        cr.sel[k] = null;
      }
    }
    if (opts.selectId != null) {
      const sk = normalizeCrTab(opts.selectKind != null ? opts.selectKind : cr.tab);
      cr.tab = sk;
      if (CR_PLANT_TABS.includes(sk)) cr.plantLeaf = sk;
      cr.sel[sk] = String(opts.selectId);
    }
    saveCrState();
    openModal("cr", "万象收藏", "与地图联动");
    buildCR();
    renderCRView();
    // 万象收藏目录与图鉴进度按需加载；返回后重绘，首屏不等待这些大文件。
    if (!DATA.loaded) {
      ensureCollectionLoaded().then((ok) => {
        if (modalKey === "cr") { ensureCrSelection(); renderCRView(); }
      });
    }
    if (!DATA.variantsLoaded) loadVariants().then(() => { if (modalKey === "cr") refreshCRData(); });
    if (typeof state !== "undefined" && state.starMap) DATA.stars = Object.assign({}, state.starMap);
  }
  function buildCR() {
    modalBodyEl.innerHTML = `
      <div class="pp-cr">
        <div class="pp-cr-main">
          <div class="pp-cr-catrow">
            <div class="pp-seg pp-cr-catseg" id="ppCrSeg" role="tablist" aria-label="万象收藏分类">
              ${COLLECTION_SECTIONS.map((s) => `<button type="button" data-cat="${esc(s.key)}" title="${esc(s.hint || "")}">${esc(s.name)}</button>`).join("")}
            </div>
          </div>
          <div class="pp-seg pp-cr-plantseg" id="ppCrPlantSeg" role="tablist" aria-label="植物分类">
            <button type="button" data-tab="crop">作物</button>
            <button type="button" data-tab="flower">花卉</button>
            <button type="button" data-tab="envplant">环境植物</button>
            <button type="button" data-tab="gather">采摘材料</button>
          </div>
          <div class="pp-cr-top">
            <input id="ppCrSearch" class="pp-search" type="search" autocomplete="off" placeholder="搜索名称、分类、来源或描述…">
            <div class="pp-sort" id="ppCrSort" role="group" aria-label="排序方式"></div>
          </div>
          <div class="pp-cr-grouprow" id="ppCrGroupRow"></div>
          <div class="pp-cr-summary" id="ppCrSummary"></div>
          <div class="pp-cr-grid" id="ppCrGrid"></div>
        </div>
        <aside class="pp-cr-side">
          <div class="pp-cr-filterpane" id="ppCrFilters" aria-label="筛选条件"></div>
          <div class="pp-cr-splitbar" id="ppCrSplitBar" role="button" tabindex="0" aria-expanded="true" title="拖动调整筛选与详情占比 · 单击收起/展开详细信息 · 双击重置">
            <span class="pp-cr-splitbar-chev" id="ppCrSplitChev">▾</span>
            <span class="pp-cr-splitbar-title">详细信息</span>
            <span class="pp-cr-splitbar-grip" aria-hidden="true"><i></i><i></i><i></i></span>
          </div>
          <div class="pp-cr-compact" id="ppCrCompact"></div>
          <div class="pp-detail" id="ppCrDetail"></div>
        </aside>
      </div>`;
    bindCrSplitter();
    $("ppCrSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-cat]");
      if (!b) return;
      const cat = b.getAttribute("data-cat");
      const nextTab = cat === "plant" ? (cr.plantLeaf || "crop") : cat;
      if (nextTab === cr.tab) return;
      cr.tab = nextTab;
      cr.envOnly = false; cr.envLabel = ""; cr.envRegion = "";
      ensureCrSelection();
      saveCrState();
      renderCRView();
    });
    $("ppCrPlantSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-tab]");
      if (!b) return;
      const nextTab = b.getAttribute("data-tab");
      cr.plantLeaf = nextTab;
      if (nextTab === cr.tab) return;
      cr.tab = nextTab;
      cr.envOnly = false; cr.envLabel = ""; cr.envRegion = "";
      ensureCrSelection();
      saveCrState();
      renderCRView();
    });
    const search = $("ppCrSearch");
    search.value = cr.query[cr.tab] || "";
    search.addEventListener("input", () => {
      cr.query[cr.tab] = search.value || "";
      saveCrState();
      renderCrFilterPanel();
      renderCRGrid();
    });
  }
  function refreshCRData() {
    if (modalKey !== "cr") return;
    ensureCrSelection();
    renderCrFilterPanel();
    renderCRGrid();
    renderCRDetail();
  }
  function renderCRView() {
    if (modalKey !== "cr") return;
    if (modalTitleEl) modalTitleEl.textContent = "万象收藏";
    if (modalSubEl) {
      let sub = "与地图联动";
      if (DATA.loaded && Array.isArray(DATA.collection) && DATA.collection.length) {
        const owned = DATA.collection.filter((e) => entryOwned(e)).length;
        sub += ` · 已收集 ${owned}/${DATA.collection.length}`;
      }
      if (modalSubEl.textContent !== sub) modalSubEl.textContent = sub;
    }
    const section = CR_LEAF_SECTION[cr.tab] || "creature";
    const seg = $("ppCrSeg");
    if (seg) seg.querySelectorAll("button[data-cat]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-cat") === section));
    const plantSeg = $("ppCrPlantSeg");
    if (plantSeg) {
      plantSeg.hidden = section !== "plant";
      plantSeg.querySelectorAll("button[data-tab]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-tab") === cr.tab));
    }
    const search = $("ppCrSearch");
    if (search) {
      const holder = {
        creature: "搜索生物名称、出没地或地区…",
        cooking: "搜索菜肴名称、做法、材料或效果…",
        crop: "搜索作物名称、品种或形态…",
        flower: "搜索花卉名称、花种或花色…",
        envplant: "搜索环境植物名称、来源或描述…",
        gather: "搜索采摘材料名称、来源或描述…",
        furniture: "搜索家具名称、类别或来源…",
        appearance: "搜索服饰名称、类别或来源…",
        misc: "搜索杂物名称、品质或来源…",
      };
      search.placeholder = holder[cr.tab] || "搜索名称、分类、来源或描述…";
      const q = cr.query[cr.tab] || "";
      if (search.value !== q) search.value = q;
    }
    ensureCrSelection();
    renderCRSortControl();
    renderCrGroupControls();
    renderCrFilterPanel();
    renderCRGrid();
    renderCRDetail();
  }
  const ppGroupScrollMemo = {};
  function ppTrackGroupScroll(el, key) {
    if (!el) return;
    const pos = ppGroupScrollMemo[key];
    if (pos != null) {
      try { el.scrollLeft = pos; } catch (_) { }
      requestAnimationFrame(() => { try { el.scrollLeft = pos; } catch (_) { } });
    }
    el.addEventListener("scroll", () => { ppGroupScrollMemo[key] = el.scrollLeft; }, { passive: true });
  }
  function ppGroupWheelHandler(ev) {
    const el = ev.target && ev.target.closest ? ev.target.closest(".pp-cr-group-btns, .pp-cr-catseg, .pp-cr-plantseg") : null;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const raw = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
    if (!raw) return;
    const delta = ev.deltaMode === 1 ? raw * 16 : (ev.deltaMode === 2 ? raw * el.clientWidth : raw);
    ev.preventDefault();
    el.scrollLeft += delta;
  }
  function renderCrGroupControls() {
    const row = $("ppCrGroupRow");
    if (!row) return;
    const kind = cr.tab;
    const groups = kind === "furniture" ? CR_FURN_GROUPS : (kind === "appearance" ? CR_APPEAR_GROUPS : null);
    if (!groups) {
      row.hidden = true; row.innerHTML = "";
      return;
    }
    row.hidden = false;
    const entries = collectionEntries(kind) || [];
    const setCount = new Set(entries.map((e) => String(e.set || "").trim()).filter(Boolean)).size;
    const setLabel = kind === "furniture" ? "套组" : "套装";
    let cur = cr.groupTab[kind] || "__set__";
    // 全局物品跳转 / 从其他页面定位到具体条目时，若当前品类或右侧筛选把它藏起来了，自动回到能显示它的条件。
    const selId = cr.sel[kind];
    const selEntry = selId != null ? entries.find((e) => crEntryId(kind, e) === String(selId)) : null;
    if (selEntry) {
      const pk = cr.pick[kind] || (cr.pick[kind] = { sub: "", source: "" });
      if (pk.sub && String(selEntry.sub || "") !== pk.sub) pk.sub = "";
      if (pk.source && !(Array.isArray(selEntry.sources) ? selEntry.sources : []).map(String).includes(pk.source)) pk.source = "";
      const setOk = String(selEntry.set || "").trim() !== "";
      const groupOk = cur === "__set__" ? setOk : (String(selEntry.group || "") === cur);
      if (!groupOk) {
        const eg = String(selEntry.group || "");
        cur = groups.includes(eg) ? eg : (setOk ? "__set__" : (eg || "__set__"));
      }
    }
    cr.groupTab[kind] = cur;
    const prevBtns = row.querySelector(".pp-cr-group-btns");
    if (prevBtns) ppGroupScrollMemo["cr:" + kind + ":" + row.id] = prevBtns.scrollLeft;
    const items = [{ key: "__set__", label: setLabel, count: setCount, unit: "套" }].concat(groups.map((g) => ({
      key: g, label: g, count: entries.filter((e) => String(e.group || "") === g).length, unit: "种",
    })));
    row.innerHTML = `<span class="pp-cr-group-label">品类</span><div class="pp-cr-group-btns">${items.map((it) =>
      `<button type="button" class="pp-cr-group-btn${cur === it.key ? " on" : ""}" data-cr-group="${esc(it.key)}" title="${esc(it.label)} · ${esc(it.count)}${esc(it.unit)}">${esc(it.label)}<span class="pp-cr-group-count">${esc(it.count)}${esc(it.unit)}</span></button>`
    ).join("")}</div>`;
    ppTrackGroupScroll(row.querySelector(".pp-cr-group-btns"), "cr:" + kind + ":" + row.id);
    row.querySelectorAll("[data-cr-group]").forEach((b) => b.addEventListener("click", () => {
      const k = b.getAttribute("data-cr-group");
      if (cr.groupTab[kind] === k) return;
      cr.groupTab[kind] = k;
      cr.sel[kind] = null;
      ensureCrSelection();
      saveCrState();
      renderCRView();
    }));
  }
  function crPickerPanelHtml(kind) {
    if (kind !== "furniture" && kind !== "appearance") return "";
    const entries = collectionEntries(kind) || [];
    const p = cr.pick[kind] || (cr.pick[kind] = { sub: "", source: "" });
    const subVals = Array.from(new Set(entries.map((e) => String(e.sub || "")).filter(Boolean))).sort((a, b) => a.localeCompare(b, "zh-CN"));
    const srcVals = Array.from(new Set(entries.flatMap((e) => (Array.isArray(e.sources) ? e.sources : [])).map(String).filter(Boolean))).sort((a, b) => a.localeCompare(b, "zh-CN"));
    const picker = (key, label, vals, curVal) => `<div class="pp-cr-picker" data-picker="${esc(key)}">
      <button type="button" class="pp-cr-picker-btn" data-picker-toggle="${esc(key)}" aria-expanded="false"><span>${esc(label)}：<b>${esc(curVal || "全部")}</b></span><span class="pp-cr-picker-arrow">▾</span></button>
      <div class="pp-cr-picker-menu">
        <button type="button" class="${curVal ? "" : "on"}" data-pick-key="${esc(key)}" data-pick-val="">全部</button>
        ${vals.map((v) => `<button type="button" class="${curVal === v ? "on" : ""}" data-pick-key="${esc(key)}" data-pick-val="${esc(v)}">${esc(v)}</button>`).join("")}
      </div>
    </div>`;
    return `<div class="pp-crf-pickers">${picker("sub", "形态 / 子类", subVals, p.sub)}${picker("source", "获取来源", srcVals, p.source)}</div>`;
  }
  function bindCrPickerPanel(host, kind) {
    if (!host) return;
    host.querySelectorAll("[data-picker-toggle]").forEach((btn) => btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const wrap = btn.closest(".pp-cr-picker");
      const wasOpen = wrap.classList.contains("open");
      host.querySelectorAll(".pp-cr-picker.open").forEach((x) => { x.classList.remove("open"); const bb = x.querySelector("[data-picker-toggle]"); if (bb) bb.setAttribute("aria-expanded", "false"); });
      if (!wasOpen) { wrap.classList.add("open"); btn.setAttribute("aria-expanded", "true"); }
    }));
    host.querySelectorAll("[data-pick-key]").forEach((btn) => btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const key = btn.getAttribute("data-pick-key");
      const p = cr.pick[kind] || (cr.pick[kind] = { sub: "", source: "" });
      p[key] = btn.getAttribute("data-pick-val") || "";
      // 形态/来源筛选跨品类生效：若当前品类行把匹配项全部挡住，自动切到第一个有匹配项的品类。
      const entries = collectionEntries(kind) || [];
      const matchesPick = (e) => {
        if (p.sub && String(e.sub || "") !== p.sub) return false;
        if (p.source) {
          const srcs = (Array.isArray(e.sources) ? e.sources : []).map(String);
          if (!srcs.includes(p.source)) return false;
        }
        return true;
      };
      const curGroup = cr.groupTab[kind] || "__set__";
      const inGroup = (e) => curGroup === "__set__" ? !!String(e.set || "").trim() : String(e.group || "") === curGroup;
      if (!entries.some((e) => matchesPick(e) && inGroup(e))) {
        const match = entries.find(matchesPick);
        if (match) cr.groupTab[kind] = String(match.group || "").trim() || "__set__";
      }
      cr.sel[kind] = null;
      ensureCrSelection();
      saveCrState();
      renderCRView();
    }));
  }
  function renderCRSortControl() {
    const el = $("ppCrSort");
    if (!el) return;
    const defs = crSortDefsFor(cr.tab);
    const cur = cr.sort[cr.tab] || { key: "name", dir: 1 };
    el.innerHTML = defs.map((d) => {
      const on = cur.key === d.key;
      const arrow = on ? (cur.dir === -1 ? " ↓" : " ↑") : "";
      return `<button type="button" class="pp-sort-btn${on ? " on" : ""}" data-sort-key="${esc(d.key)}" title="按${esc(d.label)}排序；再次点击切换正序/倒序" aria-pressed="${on}">${esc(d.label)}${arrow}</button>`;
    }).join("");
    el.querySelectorAll("button[data-sort-key]").forEach((b) => {
      b.addEventListener("click", () => {
        const key = b.getAttribute("data-sort-key");
        const s = cr.sort[cr.tab] || (cr.sort[cr.tab] = { key: "name", dir: 1 });
        if (s.key === key) s.dir = s.dir === 1 ? -1 : 1;
        else { s.key = key; s.dir = 1; }
        saveCrState();
        renderCRSortControl();
        renderCRGrid();
      });
    });
  }
  function crActiveFilterGroups() {
    const defs = crFilterDefsFor(cr.tab) || [];
    let n = defs.filter((def) => crExcludedSet(def).size > 0).length;
    const p = cr.pick[cr.tab];
    if (p) n += (p.sub ? 1 : 0) + (p.source ? 1 : 0);
    return n;
  }
  function crDisplayFilterDefs(kind) {
    const defs = crFilterDefsFor(kind) || [];
    return defs.filter((def) => {
      if (!def.dynamic) return true;
      const vals = crValues(kind, def);
      return vals.length > 1;
    });
  }
  // 右侧栏顶部筛选面板：明确展示全部条件，占据侧栏约 1/3 高度。
  function renderCrFilterPanel() {
    const host = $("ppCrFilters");
    if (!host) return;
    const prevTop = host.scrollTop;
    const defs = crDisplayFilterDefs(cr.tab);
    const side = host.closest(".pp-cr-side");
    const splitBar = $("ppCrSplitBar");
    if (side) side.classList.toggle("no-filter", !defs.length);
    if (!defs.length) {
      host.hidden = true;
      host.innerHTML = "";
      if (splitBar) splitBar.hidden = true;
      return;
    }
    host.hidden = false;
    if (splitBar) splitBar.hidden = false;
    const filters = cr.filters[cr.tab] || (cr.filters[cr.tab] = {});
    const result = crFilteredList().length;
    const active = crActiveFilterGroups();
    host.innerHTML = `<div class="pp-crf-head">
        <b>筛选条件</b>
        <span class="pp-crf-sum">${active ? `已启用 ${active} 组` : "默认显示全部"} · 当前 ${result} 项</span>
        <button type="button" class="pp-crf-reset" id="ppCrFilterReset"${active ? "" : " disabled"}>重置</button>
      </div>` + crPickerPanelHtml(cr.tab) + defs.map((def) => {
      const vals = crValues(cr.tab, def);
      const excluded = crExcludedSet(def);
      const selected = vals.filter((v) => !excluded.has(v)).length;
      return `<section class="pp-fgroup${excluded.size ? " narrowed" : ""}" data-fgroup="${esc(def.key)}">
        <div class="pp-fgroup-head">
          <span class="pp-fgroup-title">${esc(def.label)}</span>
          <span class="pp-fgroup-count">${selected}/${vals.length}</span>
          <span class="pp-fgroup-acts">
            <button type="button" class="pp-fgroup-invert" data-finvert="${esc(def.key)}" title="反转本组选中状态">反选</button>
            <button type="button" class="pp-fgroup-reset" data-freset="${esc(def.key)}"${excluded.size ? "" : " disabled"}>全选</button>
          </span>
        </div>
        <div class="pp-fgroup-chips">${vals.map((v) => {
          const on = !excluded.has(v);
          return `<button type="button" class="pp-chip ${on ? "on" : "off"}" data-fkey="${esc(def.key)}" data-fval="${esc(v)}" aria-pressed="${on ? "true" : "false"}">${esc(def.labelFn ? def.labelFn(v) : v)}</button>`;
        }).join("")}</div>
      </section>`;
    }).join("");
    host.scrollTop = prevTop;
    bindCrPickerPanel(host, cr.tab);

    const rerender = () => {
      saveCrState();
      renderCrFilterPanel();
      renderCRGrid();
    };
    host.querySelectorAll("button[data-fkey]").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.getAttribute("data-fkey"), v = b.getAttribute("data-fval");
        const def = (crFilterDefsFor(cr.tab) || []).find((d) => d.key === k);
        const vals = def ? crValues(cr.tab, def) : [];
        const f = cr.filters[cr.tab] || (cr.filters[cr.tab] = {});
        const ex = new Set(Array.isArray(f[k]) ? f[k].map(String) : []);
        if (ex.has(v)) ex.delete(v); else ex.add(v);
        // 保留“全不选”状态，避免排除最后一值时被误判为恢复全选。
        const clean = Array.from(ex).filter((x) => !vals.length || vals.includes(x));
        if (clean.length) f[k] = clean;
        else delete f[k];
        rerender();
      });
    });
    host.querySelectorAll("button[data-finvert]").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.getAttribute("data-finvert");
        const def = (crFilterDefsFor(cr.tab) || []).find((d) => d.key === k);
        if (!def) return;
        const vals = crValues(cr.tab, def);
        if (!vals.length) return;
        const f = cr.filters[cr.tab] || (cr.filters[cr.tab] = {});
        const ex = new Set(Array.isArray(f[k]) ? f[k].map(String) : []);
        // 反选：原先选中的变为排除，原先排除的变为选中。
        const nextEx = vals.filter((v) => !ex.has(v));
        if (nextEx.length === vals.length) f[k] = vals.slice();
        else if (nextEx.length) f[k] = nextEx;
        else delete f[k];
        rerender();
      });
    });
    host.querySelectorAll("button[data-freset]").forEach((b) => {
      b.addEventListener("click", () => {
        const f = cr.filters[cr.tab] || (cr.filters[cr.tab] = {});
        delete f[b.getAttribute("data-freset")];
        rerender();
      });
    });
    const reset = host.querySelector("#ppCrFilterReset");
    if (reset) reset.addEventListener("click", () => {
      cr.filters[cr.tab] = {};
      if (cr.tab === "furniture" || cr.tab === "appearance") cr.pick[cr.tab] = { sub: "", source: "" };
      cr.envOnly = false;
      cr.envLabel = "";
      cr.envRegion = "";
      saveCrState();
      renderCRView();
    });
  }
  function starRowHtml(n, lit) {
    const stars = [1, 2, 3].map((i) => `<span class="pp-star ${lit && i <= n ? "on" : "empty"}">${STAR_SVG}</span>`).join("");
    return `<div class="pp-card-stars">${stars}</div>`;
  }
  // 全项目统一星级图标：图鉴卡片、详情及生物统计都用同一 SVG 星形。
  function starIconsHtml(n, cls) {
    const count = Math.max(0, Math.min(3, Math.round(Number(n) || 0)));
    let out = "";
    for (let i = 0; i < count; i++) out += `<span class="pp-star on${cls ? " " + esc(cls) : ""}">${STAR_SVG}</span>`;
    return out;
  }
  function cardStarsHtml(kind, id, locked) {
    if (isCrCreature(kind)) {
      if (!locked && codexRainbow(id)) return `<div class="pp-card-stars maxonly"><span class="pp-max">MAX</span></div>`;
      return starRowHtml(codexStars(id), !locked);
    }
    const p = recipeProficiency(id);
    if (!locked && p.full) return `<div class="pp-card-stars maxonly"><span class="pp-max">MAX</span></div>`;
    return starRowHtml(p.tier, !locked);
  }
  function renderCRGrid() {
    const grid = $("ppCrGrid"), summary = $("ppCrSummary");
    if (!grid) return;
    const kind = cr.tab;
    const list = crFilteredList();
    if (summary) {
      const parts = [`<span>共 ${list.length} 项</span>`];
      if (isCrCreature(kind)) {
        const unlocked = list.filter((e) => codexUnlocked(e.config_id)).length;
        parts.push(`<span>已解锁 ${unlocked} · 未解锁 ${list.length - unlocked}</span>`);
        const rb = list.filter((e) => codexUnlocked(e.config_id) && codexRainbow(e.config_id)).length;
        if (rb) parts.push(`<span class="pp-muted">最高 MAX/炫彩 ${rb}</span>`);
      } else if (isCrCooking(kind)) {
        const learned = list.filter((e) => recipeUnlocked(e.id)).length;
        const maxed = list.filter((e) => recipeUnlocked(e.id) && recipeProficiency(e.id).full).length;
        let ready = 0, lack = 0, unknown = 0;
        for (const e of list) {
          const st = recipeCraft(e).status;
          if (st === "yes") ready++; else if (st === "no") lack++; else unknown++;
        }
        parts.push(`<span>已解锁 ${learned} · MAX ${maxed}</span>`);
        parts.push(`<span>可制作 ${ready} · 材料不足 ${lack}${unknown ? " · 无法判定 " + unknown : ""}</span>`);
      } else {
        const owned = list.filter((e) => entryOwned(e)).length;
        const absent = list.filter((e) => entryAbsent(e)).length;
        parts.push(`<span>已解锁 ${owned} · 未解锁 ${list.length - owned - absent}${absent ? " · 当前存档未生成 " + absent : ""}</span>`);
      }
      if (cr.envOnly) {
        parts.push(`<span class="pp-badge ok">当前环境：${esc(cr.envLabel || envText())}</span><button type="button" class="pp-btn ghost" id="ppCrClearEnv">清除环境筛选</button>`);
      }
      summary.innerHTML = parts.join("");
      const ce = $("ppCrClearEnv");
      if (ce) ce.addEventListener("click", () => {
        cr.envOnly = false; cr.envLabel = ""; cr.envRegion = "";
        saveCrState(); renderCRView();
      });
    }
    if (!list.length) {
      grid.innerHTML = `<div class="pp-empty" style="grid-column:1/-1">没有符合条件的${esc(CR_LEAF_LABEL[kind] || "条目")}</div>`;
      return;
    }
    grid.classList.remove("sectioned");
    if (isCrCreature(kind)) {
      grid.innerHTML = list.map((e) => {
        const id = String(e.config_id);
        const locked = !codexUnlocked(id);
        const sel = cr.sel[kind] != null && String(cr.sel[kind]) === id;
        return `<button type="button" class="pp-card ${locked ? "locked" : ""} ${sel ? "sel" : ""}" data-cid="${esc(id)}">
          <div class="pp-card-art"><img src="${esc(iconUrl(e.icon || iconForCfg(id)))}" alt="">${cardStarsHtml(kind, id, locked)}</div>
          <div class="pp-card-name">${esc(e.name || ("生物 #" + id))}</div>
        </button>`;
      }).join("");
    } else if (isCrCooking(kind)) {
      grid.innerHTML = list.map((e) => {
        const id = String(e.id);
        const locked = !recipeUnlocked(id);
        const sel = cr.sel[kind] != null && String(cr.sel[kind]) === id;
        const craft = recipeCraft(e);
        const canCraft = locked && DATA.ui.showCraftableMark && craft.status === "yes";
        const qtip = canCraft ? "背包材料满足该菜谱所需槽位，尚未解锁" : "";
        return `<button type="button" class="pp-card ${locked ? "locked" : ""} ${sel ? "sel" : ""}" data-cid="${esc(id)}">
          <div class="pp-card-art">
            <img src="${esc(iconUrl(e.icon || iconForCfg(id)))}" alt="">
            ${canCraft ? `<span class="pp-craft-q" data-tip="${esc(qtip)}">?</span>` : ""}
            ${cardStarsHtml(kind, id, locked)}
          </div>
          <div class="pp-card-name">${esc(e.name || ("菜肴 #" + id))}</div>
        </button>`;
      }).join("");
    } else {
      const cardHtml = (e) => {
        const id = crEntryId(kind, e);
        const owned = entryOwned(e);
        const absent = entryAbsent(e);
        const sel = cr.sel[kind] != null && String(cr.sel[kind]) === id;
        const sub = e.sub && e.sub !== e.group ? e.sub : "";
        return `<button type="button" class="pp-card ${owned ? "" : "locked"}${absent ? " absent" : ""} ${sel ? "sel" : ""}" data-cid="${esc(id)}" title="${esc(e.group || "")}${sub ? " · " + esc(sub) : ""}">
          <div class="pp-card-art"><img src="${esc(crEntryIcon(kind, e))}" alt=""></div>
          <div class="pp-card-name">${esc(e.name || ((CR_LEAF_LABEL[kind] || "") + " #" + id))}</div>
        </button>`;
      };
      const asSet = (kind === "furniture" || kind === "appearance") && cr.groupTab[kind] === "__set__";
      if (asSet || kind === "crop" || kind === "flower") {
        const groupFn = asSet
          ? (e) => String(e.set || "").trim() || "未归入套组"
          : (e) => String(e.group || "").trim() || "其他";
        const unit = asSet ? "件" : "种";
        const map = new Map();
        for (const e of list) {
          const k = groupFn(e);
          if (!map.has(k)) map.set(k, []);
          map.get(k).push(e);
        }
        const keys = Array.from(map.keys()).sort((a, b) => a.localeCompare(b, "zh-CN"));
        grid.classList.add("sectioned");
        grid.innerHTML = keys.map((k) => `<section class="pp-cr-groupsec">
          <div class="pp-cr-grouphead"><span class="pp-cr-grouptitle">${esc(k)}</span><span class="pp-cr-groupcount">${map.get(k).length} ${esc(unit)}</span></div>
          <div class="pp-cr-subgrid">${map.get(k).map(cardHtml).join("")}</div>
        </section>`).join("");
      } else {
        grid.innerHTML = list.map(cardHtml).join("");
      }
    }
    grid.querySelectorAll(".pp-card").forEach((card) => {
      card.addEventListener("click", () => {
        const id = card.getAttribute("data-cid");
        cr.sel[cr.tab] = id;
        saveCrState();
        grid.querySelectorAll(".pp-card.sel").forEach((x) => x.classList.remove("sel"));
        card.classList.add("sel");
        renderCRDetail();
      });
    });
  }
  function renderCRCompact() {
    const el = $("ppCrCompact");
    if (!el) return;
    const kind = cr.tab;
    const selId = cr.sel[kind];
    if (!selId) {
      el.innerHTML = `<div class="pp-cr-compact-empty">${DATA.loaded ? `暂无${esc(CR_LEAF_LABEL[kind] || "条目")}` : "正在加载…"}</div>`;
      return;
    }
    if (isCrCreature(kind)) {
      const e = codexEntries().find((x) => String(x.config_id) === String(selId));
      if (!e) { el.innerHTML = `<div class="pp-cr-compact-empty">未找到图鉴数据</div>`; return; }
      const id = String(e.config_id);
      const stars = codexStars(id), unlocked = stars > 0, rb = unlocked && codexRainbow(id);
      const ms = unlocked && DATA.variants.max_size.has(id);
      const c = bagCountsForCodex(id);
      const total = Number(c[1] || 0) + Number(c[2] || 0) + Number(c[3] || 0) + Number(c.max || 0);
      const qLabel = QUALITY_CODEX[e.quality] || e.quality || "—";
      const img = esc(iconUrl(e.icon || iconForCfg(id)));
      const starText = !unlocked ? "最高 —" : (rb ? "最高 MAX" : (stars ? `最高 ${stars}★` : "最高 —"));
      el.innerHTML = `<div class="pp-cr-compact-in">
        <div class="pp-cr-compact-art"><img src="${img}" alt=""></div>
        <div class="pp-cr-compact-main">
          <div class="pp-cr-compact-name">${esc(e.name || ("生物 #" + id))}</div>
          <div class="pp-cr-compact-meta">
            <span>品质 <b>${esc(qLabel)}</b></span>
            <span>背包 <b>${total}</b> 件</span>
            <span class="pp-cr-compact-tag ${unlocked ? "ok" : "warn"}">${unlocked ? "已解锁" : "未解锁"}</span>
            <span>${esc(starText)}${rb ? "" : (ms ? " · 满尺寸" : "")}</span>
          </div>
        </div>
      </div>`;
      return;
    }
    if (!isCrCooking(kind)) {
      const ge = findCrEntry(kind, selId);
      if (!ge) { el.innerHTML = `<div class="pp-cr-compact-empty">未找到${esc(CR_LEAF_LABEL[kind] || "条目")}数据</div>`; return; }
      const id = crEntryId(kind, ge);
      const st = entryOwnedState(ge);
      const ql = qualityIndexLabel(ge);
      const meta = [ge.group, ge.sub && ge.sub !== ge.group ? ge.sub : "", ql].filter(Boolean).join(" · ");
      el.innerHTML = `<div class="pp-cr-compact-in">
        <div class="pp-cr-compact-art"><img src="${esc(crEntryIcon(kind, ge))}" alt=""></div>
        <div class="pp-cr-compact-main">
          <div class="pp-cr-compact-name">${esc(ge.name || ((CR_LEAF_LABEL[kind] || "") + " #" + id))}</div>
          <div class="pp-cr-compact-meta">
            <span>${esc(CR_LEAF_LABEL[kind] || "")}${meta ? " · " + esc(meta) : ""}</span>
            <span class="pp-cr-compact-tag ${st === "unlocked" ? "ok" : "warn"}">${esc(UNLOCK_LABEL[st] || st)}</span>
          </div>
        </div>
      </div>`;
      return;
    }
    const e = recipeEntries().find((x) => String(x.id) === String(selId));
    if (!e) { el.innerHTML = `<div class="pp-cr-compact-empty">未找到菜肴数据</div>`; return; }
    const id = String(e.id);
    const p = recipeProficiency(id);
    const unlocked = recipeUnlocked(id);
    const c = bagCountsForRecipe(id);
    const total = Number(c[1] || 0) + Number(c[2] || 0) + Number(c[3] || 0) + Number(c.max || 0);
    const qLabel = QUALITY_RECIPE[e.quality] || e.quality || "—";
    const img = esc(iconUrl(e.icon || iconForCfg(id)));
    const starText = unlocked ? (p.full ? "最高 MAX" : `最高 ${p.tier}★`) : "最高 —";
    el.innerHTML = `<div class="pp-cr-compact-in">
      <div class="pp-cr-compact-art"><img src="${img}" alt=""></div>
      <div class="pp-cr-compact-main">
        <div class="pp-cr-compact-name">${esc(e.name || ("菜谱 #" + id))}</div>
        <div class="pp-cr-compact-meta">
          <span>品质 <b>${esc(qLabel)}</b></span>
          <span>背包 <b>${total}</b> 件</span>
          <span class="pp-cr-compact-tag ${unlocked ? "ok" : "warn"}">${unlocked ? "已解锁" : "未解锁"}</span>
          <span>${esc(starText)}</span>
        </div>
      </div>
    </div>`;
  }
  function renderCRDetail() {
    renderCRCompact();
    const el = $("ppCrDetail");
    if (!el) return;
    const kind = cr.tab;
    const selId = cr.sel[kind];
    if (!selId) {
      el.innerHTML = `<div class="pp-empty">${DATA.loaded ? `暂无可显示的${esc(CR_LEAF_LABEL[kind] || "条目")}` : "正在加载万象收藏数据…"}</div>`;
      return;
    }
    if (isCrCreature(kind)) {
      const e = codexEntries().find((x) => String(x.config_id) === String(selId));
      if (!e) { el.innerHTML = `<div class="pp-empty">未找到图鉴数据</div>`; return; }
      const id = String(e.config_id);
      const stars = codexStars(id), unlocked = stars > 0, rb = unlocked && codexRainbow(id), ms = unlocked && DATA.variants.max_size.has(id);
      const img = esc(iconUrl(e.icon || iconForCfg(id)));
      const canMap = mapHasConfig(id);
      const qLabel = QUALITY_CODEX[e.quality] || e.quality || "—";
      const cLabel = CAT_LABEL[e.category] || e.category || "—";
      const reg = codexRegion(e);
      const desc = e.description || e.desc || e.intro || e.profile || e.bio || "";
      const starBadge = rb
        ? `<span class="pp-badge gold">最高 MAX</span>`
        : (ms ? `<span class="pp-badge gold">MAX · 满尺寸</span>` : "") + (stars ? `<span class="pp-badge">最高 ${stars}★</span>` : "");
      el.innerHTML = `
        <div class="pp-detail-top">
          <div class="pp-detail-art"><img src="${img}" alt=""></div>
          <div>
            <h3 class="pp-detail-title">${esc(e.name || ("生物 #" + id))}</h3>
            <div class="pp-detail-meta">${esc(cLabel)} · ${esc(qLabel)}${e.level_label ? " · " + esc(e.level_label) : ""}</div>
            <div class="pp-detail-badges">
              <span class="pp-badge ${unlocked ? "ok" : "warn"}">${unlocked ? "已解锁" : "未解锁"}</span>
              ${starBadge}
            </div>
          </div>
        </div>
        ${bagPills("codex", id)}
        <dl>
          <dt>种类</dt><dd>${esc(cLabel)}</dd>
          <dt>品质</dt><dd>${esc(qLabel)}</dd>
          <dt>稀有度</dt><dd>${esc(e.level_label || "—")}</dd>
          <dt>地区</dt><dd title="${esc((DATA.handbook.creature_regions[id] || {}).raw || e.region || "")}">${esc(reg)}</dd>
          <dt>出没地</dt><dd>${esc(e.spawn_area || "—")}</dd>
          <dt>地点</dt><dd>${esc(e.location || "—")}</dd>
          <dt>星海</dt><dd>${esc(e.spawn_galaxy || "—")}</dd>
          <dt>时间</dt><dd>${esc(e.spawn_time || "—")}</dd>
          <dt>季节</dt><dd>${esc(e.spawn_season || "—")}</dd>
          <dt>天气</dt><dd>${esc(e.spawn_weather || "—")}</dd>
        </dl>
        <div class="pp-detail-actions">
          <button type="button" class="pp-btn ${canMap ? "primary" : ""}" id="ppLocateOnMap" ${canMap ? "" : "disabled"}>${canMap ? "在地图中定位" : "当前地图未找到该生物"}</button>
        </div>
        ${desc ? `<div class="pp-desc"><div class="pp-desc-title">介绍</div>${esc(desc)}</div>` : ""}`;
      const lb = $("ppLocateOnMap");
      if (lb && canMap) lb.addEventListener("click", () => locateConfigOnMap(id));
    } else if (isCrCooking(kind)) {
      const e = recipeEntries().find((x) => String(x.id) === String(selId));
      if (!e) { el.innerHTML = `<div class="pp-empty">未找到菜肴数据</div>`; return; }
      const id = String(e.id);
      const p = recipeProficiency(id);
      const unlocked = recipeUnlocked(id);
      const img = esc(iconUrl(e.icon || iconForCfg(id)));
      const hb = DATA.handbook.recipes[e.name] || {};
      const craft = recipeCraft(e);
      const dishCat = recipeDishCategory(e);
      const methodTxt = e.method || e.sub || "—";
      const metaTxt = [dishCat, methodTxt, QUALITY_RECIPE[e.quality] || e.quality || "", e.difficulty || ""].filter(Boolean).join(" · ") || "—";
      const craftBadge = `<span class="pp-badge ${craft.status === "yes" ? "ok" : (craft.status === "no" ? "warn" : "")}">${esc(recipeCraftText(e, craft))}</span>`;
      const rawIngLabels = String(e.ingredients || "").split("、").map((x) => x.trim()).filter(Boolean);
      const slotLabels = rawIngLabels.length
        ? rawIngLabels
        : ((hb.slotItems || []).length ? hb.slotItems.map((_, i) => `槽位 ${i + 1}`) : []);
      const ingLabels = slotLabels;
      const matKinds = Array.from(new Set(ingLabels.length ? ingLabels : (craft.slots ? craft.slots.map((_, i) => `槽位 ${i + 1}`) : []))).filter(Boolean).length;
      const matTitle = rawIngLabels.length ? `材料${matKinds}种` : `自由搭配材料（${matKinds || "—"} 槽）`;
      const slotPairs = [];
      let slotHtml = "";
      const makeSlotCell = (need, numHtml) => `<div class="pp-slot-cell">
        <span class="pp-slot-need" title="${esc(need)}">${rawIngLabels.length ? refNameHtml(need) : esc(need)}</span>${numHtml}
      </div>`;
      if (craft.slots) {
        for (let i = 0; i < craft.slots.length; i += 2) {
          const cells = [i, i + 1].filter((idx) => idx < craft.slots.length).map((idx) => {
            const d = craft.detail[idx] || { owned: [], total: 0 };
            const need = ingLabels[idx] || (`槽位 ${idx + 1}`);
            const numHtml = d.total > 0
              ? `<button type="button" class="pp-slot-num" data-slot-idx="${idx}" title="点击查看背包中可用的材料">${d.total}</button>`
              : `<span class="pp-slot-none">背包无食材</span>`;
            return makeSlotCell(need, numHtml);
          }).join("");
          slotPairs.push(`<div class="pp-slot-pair">${cells}</div>`);
        }
        slotHtml = `<div class="pp-slot-list"><div class="pp-slot-title">${esc(matTitle)}</div><div class="pp-slot-pairs">${slotPairs.join("") || `<div class="pp-slot-empty">背包无食材</div>`}</div></div>`;
      } else {
        for (let i = 0; i < ingLabels.length; i += 2) {
          const cells = ingLabels.slice(i, i + 2).map((need) => makeSlotCell(need, `<span class="pp-slot-none">自由/特殊材料</span>`)).join("");
          slotPairs.push(`<div class="pp-slot-pair">${cells}</div>`);
        }
        slotHtml = `<div class="pp-slot-list"><div class="pp-slot-title">${esc(matTitle)}</div><div class="pp-slot-pairs">${slotPairs.join("") || `<div class="pp-slot-empty">背包无食材</div>`}</div></div>`;
      }
      el.innerHTML = `
        <div class="pp-detail-top">
          <div class="pp-detail-art"><img src="${img}" alt=""></div>
          <div>
            <h3 class="pp-detail-title">${esc(e.name || ("菜谱 #" + id))}</h3>
            <div class="pp-detail-meta">${esc(metaTxt)}</div>
            <div class="pp-detail-badges">
              <span class="pp-badge ${unlocked ? "ok" : "warn"}">${unlocked ? "已解锁" : "未解锁"}</span>
              ${craftBadge}
              ${unlocked ? (p.full ? `<span class="pp-badge gold">熟练度 MAX</span>` : `<span class="pp-badge">熟练度 ${p.prof}/1000</span>`) : ""}
            </div>
          </div>
        </div>
        ${bagPills("recipe", id)}
        ${slotHtml}
        <dl>
          <dt>解锁条件</dt><dd>${esc(hb.unlock || (unlocked ? "已解锁" : "未解锁"))}</dd>
          <dt>种类</dt><dd>${esc(dishCat || "—")}</dd>
          <dt>做法</dt><dd>${esc(methodTxt)}</dd>
          <dt>品质</dt><dd>${esc(QUALITY_RECIPE[e.quality] || e.quality || "—")}</dd>
          <dt>难度</dt><dd>${esc(e.difficulty || "—")}</dd>
          <dt>体力</dt><dd>${esc(e.stamina != null ? e.stamina : "—")}</dd>
          <dt>风味</dt><dd>${esc(e.flavor || "—")}</dd>
          <dt>味型</dt><dd>${esc(e.tastetype || "—")}</dd>
          <dt>熟练度</dt><dd>${unlocked ? (p.full ? "MAX" : `${p.prof}/1000`) : "未学习"}</dd>
        </dl>
        ${e.description ? `<div class="pp-desc">${esc(e.description)}</div>` : ""}`;
      el.querySelectorAll(".pp-slot-num").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const idx = Number(btn.getAttribute("data-slot-idx"));
          const d = (craft.detail || [])[idx];
          if (!d) return;
          const need = ingLabels[idx] || (`槽位 ${idx + 1}`);
          showRecipeMaterialPop(need, d.owned || [], e.name || ("菜肴 #" + id), idx);
        });
      });
    } else {
      const e = findCrEntry(kind, selId);
      if (!e) { el.innerHTML = `<div class="pp-empty">未找到${esc(CR_LEAF_LABEL[kind] || "条目")}数据</div>`; return; }
      const id = crEntryId(kind, e);
      const st = entryOwnedState(e);
      const stLabel = UNLOCK_LABEL[st] || st;
      const ql = qualityIndexLabel(e);
      const srcList = Array.isArray(e.sources) ? e.sources.filter(Boolean) : [];
      const secLabel = CR_LEAF_LABEL[kind] || "";
      const metaBits = [secLabel, e.group, e.sub && e.sub !== e.group ? e.sub : "", ql].filter(Boolean);
      const bagCount = Number(((DATA.extras && DATA.extras.bag_inventory) || {})[String(e.cxid != null ? e.cxid : id)] || 0);
      const desc = e.description || "";
      const tags = Array.isArray(e.tags) ? e.tags.filter(Boolean) : [];
      const dcard = kind === "furniture" ? designCardForFurniture(e) : null;
      el.innerHTML = `
        <div class="pp-detail-top">
          <div class="pp-detail-art"><img src="${esc(crEntryIcon(kind, e))}" alt=""></div>
          <div>
            <h3 class="pp-detail-title">${esc(e.name || (secLabel + " #" + id))}</h3>
            <div class="pp-detail-meta">${esc(metaBits.join(" · "))}${e.en ? " · " + esc(e.en) : ""}</div>
            <div class="pp-detail-badges">
              <span class="pp-badge ${st === "unlocked" ? "ok" : "warn"}">${esc(stLabel)}</span>
              ${ql ? `<span class="pp-badge">${esc(ql)}</span>` : ""}
              ${e.points ? `<span class="pp-badge">图鉴积分 ${esc(e.points)}</span>` : ""}
            </div>
          </div>
        </div>
        ${bagCount > 0 ? `<div class="pp-bagrow"><div class="pp-baghead"><span class="pp-bagtitle">背包拥有</span><span class="pp-bagtotal">共 ${bagCount} 件</span></div></div>` : ""}
        <dl>
          <dt>分类</dt><dd>${esc(secLabel)}</dd>
          <dt>品类</dt><dd>${esc(e.group || "—")}</dd>
          <dt>形态 / 子类</dt><dd>${esc(e.sub || "—")}</dd>
          <dt>品质</dt><dd>${esc(ql || "—")}</dd>
          <dt>获取来源</dt><dd>${srcList.length ? srcList.map((s) => esc(s)).join("；") : "—"}</dd>
          <dt>套装</dt><dd>${esc(e.set || "—")}</dd>
          <dt>标签</dt><dd>${tags.length ? tags.map((s) => esc(s)).join("、") : "—"}</dd>
          <dt>图鉴编号</dt><dd>${esc(entryCxId(e))}</dd>
        </dl>
        ${dcard ? `<div class="pp-detail-actions"><button type="button" class="pp-btn" data-to-card="${esc(dcard.id)}">前往创想卡集查看（${esc(dcard.name || dcard.furniture_name || "创想卡")}）</button></div>` : ""}
        ${desc ? `<div class="pp-desc"><div class="pp-desc-title">介绍</div>${esc(desc)}</div>` : ""}`;
      const goCard = el.querySelector("[data-to-card]");
      if (goCard) goCard.addEventListener("click", () => {
        otherState.cardsSel = goCard.getAttribute("data-to-card");
        otherState.cardsQuery = "";
        otherState.cardsMajor = "全部";
        otherState.cardsSub = "全部";
        openOther({ tab: "cards" });
      });
    }
  }
  let recipeMatPopState = null;
  function closeRecipeMaterialPop() {
    document.querySelectorAll(".pp-mat-mask").forEach((x) => x.remove());
    document.removeEventListener("keydown", onRecipeMaterialEsc, true);
    recipeMatPopState = null;
  }
  function onRecipeMaterialEsc(ev) {
    if (ev.key !== "Escape") return;
    if (!document.querySelector(".pp-mat-mask")) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeRecipeMaterialPop();
  }
  function renderRecipeMatPopList(mask, owned) {
    const total = owned.reduce((s, x) => s + Number(x.count || 0), 0);
    const sub = mask.querySelector(".pp-mat-sub");
    const list = mask.querySelector(".pp-mat-list");
    if (sub) sub.textContent = `背包中可用物品共 ${total} 件`;
    if (list) {
      const top = list.scrollTop;
      list.innerHTML = owned.length ? owned.map((x) => `<div class="pp-mat-item"><span>${esc(x.name)}</span><b>×${esc(x.count)}</b></div>`).join("") : `<div class="pp-empty">背包无食材</div>`;
      list.scrollTop = top;
    }
  }
  function refreshRecipeMaterialPop() {
    if (!recipeMatPopState) return;
    const mask = document.querySelector(".pp-mat-mask:not(.pp-gift-mask)");
    if (!mask) return;
    if (modalKey !== "cr" || !isCrCooking(cr.tab)) return;
    const e = recipeEntries().find((x) => String(x.id) === String(cr.sel[cr.tab]));
    if (!e) return;
    const craft = recipeCraft(e);
    const d = (craft.detail || [])[recipeMatPopState.slotIdx];
    if (!d) return;
    renderRecipeMatPopList(mask, d.owned || []);
  }
  function showRecipeMaterialPop(need, owned, recipeName, slotIdx) {
    closeRecipeMaterialPop();
    const total = owned.reduce((s, x) => s + Number(x.count || 0), 0);
    const mask = document.createElement("div");
    mask.className = "pp-mat-mask";
    mask.innerHTML = `<div class="pp-mat-pop" role="dialog" aria-modal="true" aria-label="背包可用材料">
      <div class="pp-mat-head"><b>${esc(need)}</b><span class="pp-mat-recipe">${esc(recipeName)}</span><button type="button" class="pp-filter-close" data-matclose aria-label="关闭">×</button></div>
      <div class="pp-mat-sub">背包中可用物品共 ${total} 件</div>
      <div class="pp-mat-list">${owned.length ? owned.map((x) => `<div class="pp-mat-item"><span>${esc(x.name)}</span><b>×${esc(x.count)}</b></div>`).join("") : `<div class="pp-empty">背包无食材</div>`}</div>
      <div class="pp-mat-foot"><button type="button" class="pp-btn primary" data-matclose>关闭</button></div>
    </div>`;
    document.body.appendChild(mask);
    recipeMatPopState = { slotIdx: Number(slotIdx) };
    mask.addEventListener("mousedown", (ev) => { if (ev.target === mask) closeRecipeMaterialPop(); });
    mask.querySelectorAll("[data-matclose]").forEach((b) => b.addEventListener("click", closeRecipeMaterialPop));
    document.addEventListener("keydown", onRecipeMaterialEsc, true);
  }
  function mapEntitiesForConfig(cfg) {
    if (typeof state === "undefined" || !state.data) return [];
    const targets = new Set([String(cfg)]);
    for (const fg of (state.data.fish_groups || state.fishGroups || [])) {
      if (fg && String(fg.fish_config || fg.config_id || "") === String(cfg)) {
        if (fg.config_id != null) targets.add(String(fg.config_id));
      }
    }
    return (state.data.entities || []).filter((e) => e && e.grid_xy && targets.has(String(e.config_id)));
  }
  function mapHasConfig(cfg) { return mapEntitiesForConfig(cfg).length > 0; }
  function locateConfigOnMap(cfg) {
    const list = mapEntitiesForConfig(cfg);
    if (!list.length) { toast("当前地图中未找到该生物"); return; }
    const e = list[0];
    closeModal(true);
    try { if (typeof focusNoticeEntity === "function") focusNoticeEntity(e.guid); } catch (_) { }
    toast("已定位到地图上的 " + (typeof nameOf === "function" ? nameOf(e) : ("配置 " + cfg)));
  }
  // 万象收藏全量名称索引：友邻、成就、商店、小栖地等出现收藏内物品名称时可直接跳转并选中。
  let _refIndex = null;
  function normalizeRefKind(kind) {
    if (kind === "codex") return "creature";
    if (kind === "recipe") return "cooking";
    return CR_LEAF_TABS.includes(kind) ? kind : "";
  }
  function refIndex() {
    const cx = codexEntries(), rc = recipeEntries();
    const total = cx.length + rc.length + (Array.isArray(DATA.collection) ? DATA.collection.length : 0);
    if (_refIndex && _refIndex.count === total) return _refIndex;
    const byName = new Map();
    const add = (kind, e) => {
      const n = String(e.name || "").trim();
      if (!n) return;
      const id = String(crEntryId(kind, e));
      if (!id || id === "undefined") return;
      let r = byName.get(n);
      if (!r) { r = {}; byName.set(n, r); }
      if (r[kind] == null) r[kind] = id;
    };
    for (const kind of CR_LEAF_TABS) {
      for (const e of collectionEntries(kind) || []) add(kind, e);
    }
    const names = Array.from(byName.keys()).filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
    const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    _refIndex = {
      count: total, byName, names,
      re: names.length ? new RegExp(names.map(escRe).join("|"), "g") : null,
    };
    return _refIndex;
  }
  function refForName(name, preferKind) {
    const raw = String(name == null ? "" : name).trim();
    if (!raw) return null;
    const idx = refIndex();
    let rec = idx.byName.get(raw) || null;
    let hint = normalizeRefKind(preferKind);
    if (!rec) {
      // Shop / TV names may carry a category prefix such as "创想卡：xxx" or
      // "发型：xxx"; strip it and infer the target collection leaf.
      const m = raw.match(/^([^：:]{1,10})[：:]\s*(.+)$/);
      if (m) {
        const label = m[1].trim();
        const base = m[2].trim();
        if (!hint) {
          if (/创想卡|图纸|家具/.test(label)) hint = "furniture";
          else if (/发型|服饰|服装|外观|妆|瞳|眉|鞋|袜/.test(label)) hint = "appearance";
        }
        rec = idx.byName.get(base) || null;
      }
    }
    if (!rec) return null;
    const pk = hint || normalizeRefKind(preferKind);
    if (pk && rec[pk] != null) return { kind: pk, id: rec[pk] };
    for (const k of ["cooking", "creature", "furniture", "appearance", "misc", "crop", "flower", "envplant", "gather"]) {
      if (rec[k] != null) return { kind: k, id: rec[k] };
    }
    const first = Object.keys(rec)[0];
    return first ? { kind: first, id: rec[first] } : null;
  }
  function jumpBtnHtml(kind, id, label, cls) {
    return `<button type="button" class="${cls ? cls + " " : ""}pp-jump" data-jump-kind="${esc(kind)}" data-jump-id="${esc(id)}">${esc(label)}</button>`;
  }
  function refNameHtml(name, preferKind) {
    const r = refForName(name, preferKind);
    return r ? jumpBtnHtml(r.kind, r.id, name) : esc(name);
  }
  function linkifyRefsHtml(text, preferKind) {
    const raw = String(text == null ? "" : text);
    const idx = refIndex();
    if (!raw || !idx.re) return esc(raw);
    let out = "", last = 0, m;
    idx.re.lastIndex = 0;
    while ((m = idx.re.exec(raw))) {
      const ref = refForName(m[0], preferKind);
      if (!ref) continue;
      if (m.index > last) out += esc(raw.slice(last, m.index));
      out += jumpBtnHtml(ref.kind, ref.id, m[0]);
      last = m.index + m[0].length;
    }
    out += esc(raw.slice(last));
    return out;
  }
  // Map entity -> 万象收藏 entry. Non-creature collection entries are indexed
  // by config id and by display name (with plant-stage suffixes normalised).
  const MAP_COLLECTION_PREFER = {
    tree: ["envplant", "gather", "misc"],
    bush: ["envplant", "gather", "misc"],
    grass: ["gather", "envplant", "misc"],
    flower: ["flower", "gather"],
    crop: ["crop", "gather"],
    mushroom: ["gather", "misc"],
    mineral: ["misc", "gather"],
    collectible: ["misc", "gather"],
    item: ["crop", "misc", "gather"],
    furniture: ["furniture", "cooking", "misc"],
    gameplay: ["cooking", "furniture", "misc"],
    facility: ["furniture", "cooking", "misc"],
    building: ["furniture", "misc"],
    chest: ["furniture", "misc"],
    signpost: ["furniture", "misc"],
    boat: ["furniture", "misc"],
  };
  const MAP_COLLECTION_CONFIG_KINDS = new Set(["tree", "furniture", "gameplay", "facility", "item"]);
  function mapCollectionColorNorm(s) {
    return String(s || "").replace(/^(粉|白|黄|红|蓝|紫|橙|绿)色/, "$1");
  }
  // Plant entities on the map use stage names (花苞/植株/株/苗) and sometimes
  // a "粉色/白色" colour prefix; try the exact name plus the stripped forms.
  function mapCollectionNameCandidates(raw) {
    const out = [], seen = new Set();
    const add = (v) => {
      const s = String(v == null ? "" : v).trim().replace(/\s+/g, "");
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    };
    const base = String(raw == null ? "" : raw).trim().replace(/\s+/g, "");
    if (!base) return out;
    const bases = [base];
    for (const suf of ["花苞", "植株", "树苗", "幼苗", "株", "苗", "苞"]) {
      if (base.endsWith(suf) && base.length > suf.length) bases.push(base.slice(0, -suf.length));
    }
    for (const b of bases) { add(b); add(mapCollectionColorNorm(b)); }
    return out;
  }
  let _mapRefIndex = null, _mapRefIndexCount = -1;
  function mapCollectionRefIndex() {
    if (!DATA.loaded || !Array.isArray(DATA.collection)) return null;
    if (_mapRefIndex && _mapRefIndexCount === DATA.collection.length) return _mapRefIndex;
    const byCfg = new Map(), byName = new Map();
    const addName = (name, ref) => {
      if (!name) return;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(ref);
    };
    for (const e of DATA.collection) {
      if (!e || e.leaf === "creature") continue;
      const kind = String(e.leaf || "");
      if (!kind) continue;
      const id = String(crEntryId(kind, e));
      if (!id || id === "undefined") continue;
      const ref = { kind, id };
      for (const v of [e.cxid, e.id, e.config_id]) {
        if (v == null || v === "") continue;
        const s = String(v);
        if (!byCfg.has(s)) byCfg.set(s, []);
        byCfg.get(s).push(ref);
      }
      const name = String(e.name || "").trim();
      addName(name, ref);
      addName(mapCollectionColorNorm(name), ref);
    }
    _mapRefIndex = { byCfg, byName };
    _mapRefIndexCount = DATA.collection.length;
    return _mapRefIndex;
  }
  function pickMapRef(refs, prefer) {
    if (!refs || !refs.length) return null;
    if (prefer) {
      for (const leaf of prefer) {
        const hit = refs.find((r) => r.kind === leaf);
        if (hit) return hit;
      }
    }
    return refs[0];
  }
  function collectionRefForEntity(e, displayName, kindHint) {
    if (!e) return null;
    const kind = String(kindHint || e.kind || "");
    if (!kind || kind === "player" || kind === "otherplayer" || kind === "npc") return null;
    const idx = mapCollectionRefIndex();
    if (!idx) return null;
    const prefer = MAP_COLLECTION_PREFER[kind] || null;
    for (const cand of mapCollectionNameCandidates(displayName)) {
      const hit = pickMapRef(idx.byName.get(cand), prefer);
      if (hit) return hit;
    }
    const cfg = String(e.config_id == null ? "" : e.config_id);
    if (cfg && cfg !== "0" && MAP_COLLECTION_CONFIG_KINDS.has(kind)) {
      const hit = pickMapRef(idx.byCfg.get(cfg), prefer);
      if (hit) return hit;
    }
    return null;
  }
  function jumpToCodex(kind, id) {
    const tab = normalizeRefKind(kind) || "creature";
    openCodexRecipe({ tab, reset: true, selectKind: tab, selectId: String(id) });
    const scrollSel = () => {
      const card = modalBodyEl && modalBodyEl.querySelector(".pp-card.sel");
      if (card) { try { card.scrollIntoView({ block: "center", inline: "nearest" }); } catch (_) { } }
    };
    requestAnimationFrame(scrollSel);
    setTimeout(scrollSel, 140);
  }

  // ---------------- 其他查询：星订单 / 创想卡集 / 相册 / 小栖地 / 万礼馆 ----------------
  const OTHER_TABS = [
    { key: "star", name: "星订单", hint: "配送等级、订单与收益" },
    { key: "cards", name: "创想卡集", hint: "创想卡资料与制作材料" },
    { key: "album", name: "相册", hint: "游戏相册" },
    { key: "habitat", name: "小栖地", hint: "小栖地与星蓝图" },
    { key: "museum", name: "万礼馆", hint: "万礼馆生物" },
  ];
  const otherState = {
    tab: "star",
    loading: {}, loaded: {}, error: {}, data: {}, _promise: {}, _refreshPending: {},
    cardsQuery: "", cardsMajor: "全部", cardsSub: "全部", cardsSort: { key: "name", dir: 1 }, cardsSel: null,
    albumFilter: "all", albumQuery: "", albumSel: null,
    habTab: "habitat", habSel: null, bpSel: null,
    museumFilter: "all", museumQuery: "", museumShowLocked: false,
  };
  function otherStatsHtml(items) {
    return `<div class="pp-other-stats">${items.map((it) => `<div class="pp-other-stat"><span class="pp-other-stat-k">${esc(it[0])}</span><b class="pp-other-stat-v">${esc(it[1])}</b>${it[2] ? `<span class="pp-other-stat-sub">${esc(it[2])}</span>` : ""}</div>`).join("")}</div>`;
  }
  function otherEmptyHtml(msg) {
    return `<div class="pp-empty">${esc(msg)}</div>`;
  }
  function otherErrorHtml(tab) {
    if (otherState.error[tab]) return otherEmptyHtml(otherState.error[tab]);
    if (otherState.loading[tab] || !otherState.loaded[tab]) return otherEmptyHtml("加载中…");
    return otherEmptyHtml("暂无可显示的数据");
  }
  function openOther(opts = {}) {
    if (modalKey && modalKey !== "other") {
      const prev = captureModalForStack();
      if (prev) modalStack.push(prev);
    }
    const tab = OTHER_TABS.some((t) => t.key === opts.tab) ? opts.tab : (otherState.tab || "star");
    otherState.tab = tab;
    openModal("other", "其他查询", "星订单 / 创想卡集 / 相册 / 小栖地 / 万礼馆");
    buildOther();
    renderOther();
    // Always revalidate the active tab when the window is opened: a capture
    // may have updated the feature files while this window was closed.
    ensureOtherLoaded(tab, true);
    ensureCollectionLoaded().then(() => { if (modalKey === "other") renderOther(); });
    if (typeof state !== "undefined" && state.starMap) DATA.stars = Object.assign({}, state.starMap);
  }
  function buildOther() {
    modalBodyEl.innerHTML = `<div class="pp-other">
      <div class="pp-other-head">
        <div class="pp-seg pp-other-seg" id="ppOtherSeg" role="tablist" aria-label="其他查询分类">
          ${OTHER_TABS.map((t) => `<button type="button" data-otab="${esc(t.key)}" title="${esc(t.hint || "")}">${esc(t.name)}</button>`).join("")}
        </div>
        <span class="pp-other-hint" id="ppOtherHint"></span>
      </div>
      <div class="pp-other-body" id="ppOtherBody"></div>
    </div>`;
    $("ppOtherSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-otab]");
      if (!b) return;
      const tab = b.getAttribute("data-otab");
      if (tab === otherState.tab) return;
      otherState.tab = tab;
      renderOther();
      ensureOtherLoaded(tab, true);
    });
  }
  function ensureOtherLoaded(tab, force) {
    if (!force && otherState.loaded[tab]) return Promise.resolve(true);
    if (otherState.loading[tab]) {
      if (force) otherState._refreshPending[tab] = true;
      return otherState._promise[tab] || Promise.resolve(false);
    }
    otherState.loading[tab] = true;
    otherState.error[tab] = "";
    if (!otherState.loaded[tab] && !otherState.data[tab]) renderOther();
    const p = (async () => {
      try {
        if (tab === "star") {
          otherState.data.star = await jgetCached("/api/features/star-express");
          if (!otherState.data.star) otherState.error[tab] = "星订单数据不可用";
        } else if (tab === "album") {
          otherState.data.album = await jgetCached("/api/features/album");
          if (!otherState.data.album) otherState.error[tab] = "相册数据不可用";
        } else if (tab === "cards") {
          if (!otherState.data.cards || force) otherState.data.cards = await jgetCached("/api/design-cards");
          if (otherState.data.cards) setDesignCards(otherState.data.cards);
          if (!otherState.data.cards) otherState.error[tab] = "创想卡资料不可用";
        } else if (tab === "museum") {
          const [museum, museumCat] = await Promise.all([
            jgetCached("/api/features/museum"),
            otherState.data.museumCat ? Promise.resolve(otherState.data.museumCat) : jgetCached("/api/museum-catalog"),
          ]);
          otherState.data.museum = museum;
          if (museumCat) { otherState.data.museumCat = museumCat; DATA.museumCat = museumCat; }
          if (!otherState.data.museum) otherState.error[tab] = "万礼馆数据不可用";
        } else if (tab === "habitat") {
          const cardsPromise = DATA.designCards ? Promise.resolve(DATA.designCards) : jgetCached("/api/design-cards");
          const [live, cat, bp, bpCat, prices, cardsDoc, museum, museumCat] = await Promise.all([
            jgetCached("/api/features/habitat"),
            otherState.data.habitatCat ? Promise.resolve(otherState.data.habitatCat) : jgetCached("/api/habitat-catalog"),
            jgetCached("/api/features/blueprints"),
            otherState.data.blueprintCat ? Promise.resolve(otherState.data.blueprintCat) : jgetCached("/api/blueprint-catalog"),
            otherState.data.gelianPrices ? Promise.resolve(otherState.data.gelianPrices) : jgetCached("/api/gelian-prices"),
            cardsPromise,
            jgetCached("/api/features/museum"),
            (otherState.data.museumCat || DATA.museumCat) ? Promise.resolve(otherState.data.museumCat || DATA.museumCat) : jgetCached("/api/museum-catalog"),
          ]);
          otherState.data.habitat = live;
          if (cat) otherState.data.habitatCat = cat;
          otherState.data.blueprints = bp;
          if (bpCat) otherState.data.blueprintCat = bpCat;
          if (prices) otherState.data.gelianPrices = prices;
          if (cardsDoc) { setDesignCards(cardsDoc); if (!otherState.data.cards) otherState.data.cards = cardsDoc; }
          if (museum) otherState.data.museum = museum;
          if (museumCat) { otherState.data.museumCat = museumCat; DATA.museumCat = museumCat; }
          if (!otherState.data.habitat && !otherState.data.habitatCat) otherState.error[tab] = "小栖地数据不可用";
        }
        otherState.loaded[tab] = !otherState.error[tab];
      } catch (_) {
        otherState.error[tab] = "加载失败，请重试";
        otherState.loaded[tab] = false;
      } finally {
        otherState.loading[tab] = false;
        delete otherState._promise[tab];
        if (otherState._refreshPending[tab]) {
          otherState._refreshPending[tab] = false;
          ensureOtherLoaded(tab, true);
        }
      }
      if (modalKey === "other" && otherState.tab === tab) renderOther();
      return !!otherState.data[tab] || (tab === "habitat" && !!otherState.data.habitatCat);
    })();
    otherState._promise[tab] = p;
    return p;
  }
  function refreshOther() {
    if (modalKey !== "other") return;
    const tab = otherState.tab;
    if (tab === "cards") { renderOther(); return; }
    if (otherState.loading[tab]) { otherState._refreshPending[tab] = true; return; }
    ensureOtherLoaded(tab, true);
  }
  function renderOther() {
    if (modalKey !== "other") return;
    const seg = $("ppOtherSeg");
    if (seg) seg.querySelectorAll("button[data-otab]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-otab") === otherState.tab));
    const hint = $("ppOtherHint");
    const tabDef = OTHER_TABS.find((t) => t.key === otherState.tab);
    if (hint) hint.textContent = tabDef ? tabDef.hint || "" : "";
    const body = $("ppOtherBody");
    if (!body) return;
    body.onclick = null;
    const tab = otherState.tab;
    if (!otherState.loaded[tab] && otherState.loading[tab]) {
      body.innerHTML = otherEmptyHtml("加载中…");
      return;
    }
    if (tab === "star") { body.innerHTML = renderOtherStar(); }
    else if (tab === "cards") { body.innerHTML = renderOtherCards(); bindOtherCards(); }
    else if (tab === "album") { body.innerHTML = renderOtherAlbum(); bindOtherAlbum(); }
    else if (tab === "habitat") { body.innerHTML = renderOtherHabitat(); bindOtherHabitat(); }
    else if (tab === "museum") { body.innerHTML = renderOtherMuseum(); bindOtherMuseum(); }
  }

  // ---- 星订单 ----
  function starOrderDishInfo(o) {
    const cfg = Number(o.target_config_id || 0);
    const recipeId = cfg + 100000;
    const recipe = recipeEntries().find((r) => String(r.id) === String(recipeId)) || null;
    const dishName = (recipe && recipe.name) || itemName(cfg) || (cfg ? ("料理 #" + cfg) : "未知料理");
    const craftMax = recipe ? recipeMaxCraft(recipe) : 0;
    const craftText = recipe ? recipeCraftText(recipe) : "无法制作";
    const craftCls = craftText.startsWith("可制作") ? "ok" : "warn";
    return { cfg, recipeId, recipe, dishName, craftMax, craftText, craftCls };
  }
  function renderOtherStar() {
    const d = otherState.data.star;
    if (!d) return otherErrorHtml("star");
    const gameTime = Number((DATA.extras && DATA.extras.world && DATA.extras.world.game_time) || 0);
    const isExpired = (o) => {
      const exp = Number(o && o.expire_ts || 0);
      return exp > 0 && gameTime > 0 && exp <= gameTime;
    };
    const tracked = new Set((d.tracked_order_ids || []).map(String));
    const hasAvailOrders = Array.isArray(d.available_client_orders);
    const availOrders = hasAvailOrders ? d.available_client_orders : [];
    const clientOrders = Array.isArray(d.client_orders) ? d.client_orders : [];
    const rawOrders = hasAvailOrders ? availOrders
      : clientOrders.filter((o) => !o.complete_time && !o.is_submitting && !tracked.has(String(o.order_id)));
    const orders = rawOrders.filter((o) => !isExpired(o))
      .slice().sort((a, b) => ((Number(b.reward || 0) + Number(b.extra_fee || 0)) - (Number(a.reward || 0) + Number(a.extra_fee || 0))) || (Number(b.start_time || 0) - Number(a.start_time || 0)));
    const hist = d.history || {};
    const completedIds = Array.isArray(d.completed_order_ids) ? d.completed_order_ids.length : 0;
    const histCount = Number(hist.totalCount != null ? hist.totalCount : (hist.total_count != null ? hist.total_count : 0));
    const totalCount = Number(d.total_finish_count != null ? d.total_finish_count : (histCount || completedIds || 0));
    const histMoney = Number(hist.totalMoney != null ? hist.totalMoney : (hist.total_money != null ? hist.total_money : 0));
    const totalMoney = Number(d.total_money != null ? d.total_money : histMoney);
    const level = Number(d.rider_level || 0);
    const daily = Number(d.daily_finish_count != null ? d.daily_finish_count : (d.daily_accept_count || 0));
    const dailyMax = Number(d.daily_max_count || 3);
    const todayMoney = Number(d.today_money || 0);
    let levelText = "—";
    if (level >= 8) levelText = "8（MAX）";
    else if (level > 0) {
      const thresholds = [0, 4, 10, 16, 25, 34, 46, 58];
      const rem = d.next_level_remaining != null ? Number(d.next_level_remaining) : Math.max(0, (thresholds[level] || 0) - totalCount);
      levelText = `${level}级（剩余${rem}单提升）`;
    }
    const infoHtml = `<div class="pp-star-info">
      <div class="pp-star-info-item"><span>配送等级</span><b>${esc(levelText)}</b></div>
      <div class="pp-star-info-item"><span>今日完成订单</span><b>${esc(daily)}/${esc(dailyMax)}</b></div>
      <div class="pp-star-info-item"><span>总完成订单</span><b>${esc(totalCount)}</b></div>
      <div class="pp-star-info-item"><span>今日收益</span><b>${esc(todayMoney)}</b></div>
      <div class="pp-star-info-item"><span>历史收益</span><b>${esc(totalMoney)}</b></div>
    </div>`;
    const nextRefreshTs = Number(d.next_refresh_ts || 0);
    const nowForRefresh = gameTime > 0 ? gameTime : (Date.now() / 1000);
    const refreshDue = nextRefreshTs > 0 && nowForRefresh >= nextRefreshTs;
    const refreshNoteHtml = refreshDue
      ? `<div class="pp-other-note wide pp-star-refresh-due">已过星订单刷新时间，当前仍显示上次抓取的订单；请在游戏内打开星订单界面后重新抓取。</div>`
      : "";
    const cardsHtml = orders.length ? `<div class="pp-other-orderlist pp-star-orderlist">${orders.map((o) => {
      const info = starOrderDishInfo(o);
      const npc = npcName(o.npc_id, "友邻 #" + o.npc_id);
      const planetRaw = String(o.planet_name == null ? "" : o.planet_name).trim();
      const planetLabel = planetRaw ? (/星$/.test(planetRaw) ? planetRaw : planetRaw + "星") : "—";
      const targetText = `${planetLabel}-${npc}`;
      const reward = Number(o.reward || 0), fee = Number(o.extra_fee || 0);
      const dishJump = info.recipe ? { kind: "cooking", id: String(info.recipeId) } : refForName(info.dishName, "cooking");
      const dishNameHtml = dishJump
        ? `<button type="button" class="pp-star-dish-name pp-jump" data-jump-kind="${esc(dishJump.kind)}" data-jump-id="${esc(dishJump.id)}" title="在万象收藏中查看">${esc(info.dishName)}</button>`
        : `<b>${esc(info.dishName)}</b>`;
      return `<div class="pp-other-ordercard pp-star-card" data-star-oid="${esc(o.order_id_str || o.order_id)}">
        <div class="pp-star-card-head">
          <div class="pp-star-dish-ic">${info.recipe ? `<img src="${esc(iconUrl(info.recipe.icon || iconForCfg(info.recipeId)))}" alt="">` : ""}</div>
          <div class="pp-star-card-title">${dishNameHtml}</div>
        </div>
        <div class="pp-star-lines">
          <div class="pp-star-line"><span>制作：</span><b class="${esc(info.craftCls)}">${esc(info.craftText)}</b></div>
          <div class="pp-star-line"><span>目标：</span><b title="${esc(targetText)}">${esc(targetText)}</b></div>
          <div class="pp-star-line"><span>价格：</span><b>${esc(reward)}+${esc(fee)}碎钱</b></div>
        </div>
      </div>`;
    }).join("")}</div>` : `<div class="pp-empty">暂无可配送订单</div>`;
    return `<div class="pp-other-pane pp-star-pane">${infoHtml}${refreshNoteHtml}${cardsHtml}</div>`;
  }

  // ---- 创想卡集 ----
  const CARD_MAJORS = ["全部", "礼物", "基础家具", "功能", "硬装", "日用装饰", "绿植", "户外", "其他"];
  const CARD_SUBS = {
    "全部": ["全部"],
    "礼物": ["全部"],
    "基础家具": ["全部", "床", "座椅", "桌子", "柜子"],
    "功能": ["全部", "照明", "家具电器", "厨房电器", "卫浴"],
    "硬装": ["全部", "地板", "墙面", "窗户", "隔断"],
    "日用装饰": ["全部", "地毯", "摆件", "挂饰", "居家用品"],
    "绿植": ["全部", "盆栽", "悬挂植物", "景观植物"],
    "户外": ["全部", "建筑", "建筑设施", "建筑组件", "石景"],
    "其他": ["全部", "制作台", "演出道具"],
  };
  function otherCardsAll() {
    const d = otherState.data.cards || DATA.designCards;
    return Array.isArray(d) ? d : ((d && Array.isArray(d.cards)) ? d.cards : []);
  }
  function designCardCleanName(c) {
    const n = String((c && (c.name || c.furniture_name)) || "");
    return n.replace(/^创想卡：/, "") || ("创想卡 #" + (c && c.id));
  }
  function itemCodexDiscovered(id) {
    const s = String(id == null ? "" : id);
    if (!s) return false;
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    if (Number(inv[s] || 0) > 0) return true;
    for (const kind of ["flower", "crop", "envplant", "gather", "furniture", "appearance", "misc", "creature"]) {
      const e = findCrEntry(kind, s);
      if (e && entryOwned(e)) return true;
    }
    return false;
  }
  function designCardBagState(c) {
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    const owned = Number(inv[String(c.id)] || 0);
    const furnId = c.furniture_catalog_id != null ? c.furniture_catalog_id : c.furniture_id;
    const bagFurn = Number(inv[String(furnId != null ? furnId : "")] || 0);
    const mats = Array.isArray(c.mats) ? c.mats : [];
    let craftMax = null;
    if (mats.length) {
      craftMax = Math.min(...mats.map((m) => Math.floor(Number(inv[String(m.id)] || 0) / Math.max(1, Number(m.qty || 1)))));
    }
    const fid = String(furnId != null ? furnId : "");
    const fe = findCrEntry("furniture", fid);
    const codexUnlocked = !!(fe && entryOwned(fe));
    const matsDiscovered = mats.length > 0 && mats.every((m) => itemCodexDiscovered(m.id));
    const matsAreFlowers = mats.length > 0 && mats.every((m) => !!findCrEntry("flower", String(m.id)));
    const isFlowerPot = matsAreFlowers && /盆栽$/.test(String(c.name || c.furniture_name || ""));
    const unlocked = codexUnlocked || owned > 0 || bagFurn > 0 || c.major === "礼物" || (isFlowerPot && matsDiscovered);
    const canCraft = unlocked && craftMax != null && craftMax > 0;
    return { owned, bagFurn, mats, craftMax, canCraft, fe, unlocked, codexUnlocked, matsDiscovered, isFlowerPot };
  }
  function otherCardsFiltered(stateMap) {
    const q = otherState.cardsQuery.trim().toLowerCase();
    const states = stateMap || new Map();
    const getState = (c) => {
      let st = states.get(c);
      if (!st) { st = designCardBagState(c); states.set(c, st); }
      return st;
    };
    let list = otherCardsAll().filter((c) => {
      if (otherState.cardsMajor !== "全部" && c.major !== otherState.cardsMajor) return false;
      if (otherState.cardsMajor !== "全部" && otherState.cardsSub !== "全部" && c.sub !== otherState.cardsSub) return false;
      if (!q) return true;
      const hay = [c.name, c.furniture_name, c.furniture_en, c.major, c.sub, c.source, c.prod_source, c.group, c.tag, c.desc, c.set_name,
        (c.mats || []).map((m) => m.name || itemName(m.id) || "").join(" ")].join(" ").toLowerCase();
      return hay.includes(q);
    });
    const sort = otherState.cardsSort || { key: "name", dir: 1 };
    const dir = sort.dir === -1 ? -1 : 1;
    return list.sort((a, b) => {
      let c = 0;
      if (sort.key === "name") c = designCardCleanName(a).localeCompare(designCardCleanName(b), "zh-CN");
      else if (sort.key === "state") {
        const sa = getState(a), sb = getState(b);
        c = (sa.unlocked ? 0 : 1) - (sb.unlocked ? 0 : 1);
      } else if (sort.key === "quality") {
        c = Number(a.quality_index || 0) - Number(b.quality_index || 0);
      }
      if (!c) c = designCardCleanName(a).localeCompare(designCardCleanName(b), "zh-CN");
      if (!c) c = Number(a.id || 0) - Number(b.id || 0);
      return c * dir;
    });
  }
  function otherCardDetailHtml(c) {
    if (!c) return `<div class="pp-empty">请选择一张创想卡</div>`;
    const st = designCardBagState(c);
    const mats = st.mats;
    const matHtml = mats.length ? `<div class="pp-other-mats">${mats.map((m) => {
      const nm = m.name || itemName(m.id) || ("物品 #" + m.id);
      const ic = m.id ? iconForCfg(m.id) : "";
      return `<span class="pp-other-mat">${ic ? `<img src="${esc(iconUrl(ic))}" alt="">` : ""}<span>${refNameHtml(nm, "misc")}</span><b>×${esc(m.qty != null ? m.qty : "?")}</b></span>`;
    }).join("")}</div>` : (c.mats_text ? `<div class="pp-other-note">${esc(c.mats_text)}</div>` : `<div class="pp-other-note">暂无材料信息</div>`);
    const fid = c.furniture_catalog_id != null ? c.furniture_catalog_id : c.furniture_id;
    const hasFurn = !!st.fe;
    const ql = COLLECTION_QUALITY_LABEL[Number(c.quality_index || 0)] || "";
    const craftText = st.craftMax == null ? "—" : (st.canCraft ? `可制作（约 ${st.craftMax} 次）` : (st.craftMax > 0 ? "未解锁，暂不可制作" : "材料不足"));
    return `<div class="pp-other-detail">
      <div class="pp-detail-top">
        <div class="pp-detail-art"><img src="${esc(iconUrl(c.icon || iconForCfg(c.id)))}" alt=""></div>
        <div>
          <h3 class="pp-detail-title">${esc(designCardCleanName(c))}</h3>
          <div class="pp-detail-meta">${esc([c.major, c.sub && c.sub !== "礼物" ? c.sub : ""].filter(Boolean).join(" · ") || "创想卡")}</div>
          <div class="pp-detail-badges">
            <span class="pp-badge ${st.unlocked ? "ok" : "warn"}">${st.unlocked ? "已解锁" : "未解锁"}</span>
            ${st.fe ? `<span class="pp-badge ${st.codexUnlocked ? "ok" : "warn"}">图鉴${st.codexUnlocked ? "已解锁" : "未解锁"}</span>` : ""}
            <span class="pp-badge ${st.canCraft ? "ok" : "warn"}">${st.canCraft ? "可制作" : "不可制作"}</span>
            <span class="pp-badge ${st.owned > 0 ? "ok" : ""}">创想卡 ${esc(st.owned)}</span>
            <span class="pp-badge ${st.bagFurn > 0 ? "ok" : ""}">制作物品 ${esc(st.bagFurn)}</span>
          </div>
        </div>
      </div>
      <dl>
        <dt>细分</dt><dd>${esc(c.sub || "—")}</dd>
        <dt>对应家具</dt><dd>${esc(c.furniture_name || "—")}</dd>
        <dt>英文名</dt><dd>${esc(c.furniture_en || "—")}</dd>
        <dt>品质</dt><dd>${esc(ql || "—")}</dd>
        <dt>套装</dt><dd>${esc(c.set_name || "—")}</dd>
        <dt>创想卡数量</dt><dd>${esc(st.owned)} 张</dd>
        <dt>制作出的物品数量</dt><dd>${esc(st.bagFurn)} 件</dd>
        <dt>材料可制作数量</dt><dd>${st.craftMax == null ? "—" : esc(st.craftMax) + " 次"}</dd>
        <dt>是否可制作</dt><dd><span class="pp-badge ${st.canCraft ? "ok" : "warn"}">${esc(craftText)}</span></dd>
        <dt>图鉴解锁</dt><dd>${st.fe ? (st.codexUnlocked ? "已解锁（对应家具）" : "未解锁（对应家具）") : "无对应家具"}</dd>
        <dt>获取条件</dt><dd>${esc(c.prod_source || c.source || "—")}</dd>
      </dl>
      <div class="pp-desc"><div class="pp-desc-title">所需材料</div>${matHtml}</div>
      ${c.desc ? `<div class="pp-desc"><div class="pp-desc-title">描述</div>${esc(c.desc)}</div>` : ""}
      ${hasFurn ? `<div class="pp-detail-actions"><button type="button" class="pp-btn" data-other-furn="${esc(fid)}">在万象收藏中查看家具</button></div>` : ""}
    </div>`;
  }
  function renderOtherCards() {
    if (!otherState.loaded.cards && !otherCardsAll().length) return otherErrorHtml("cards");
    const all = otherCardsAll();
    if (!CARD_MAJORS.includes(otherState.cardsMajor)) otherState.cardsMajor = "全部";
    const subs = CARD_SUBS[otherState.cardsMajor] || ["全部"];
    if (!subs.includes(otherState.cardsSub)) otherState.cardsSub = "全部";
    const majorCounts = { "全部": all.length };
    for (const c of all) majorCounts[c.major] = (majorCounts[c.major] || 0) + 1;
    const curSort = otherState.cardsSort || { key: "name", dir: 1 };
    const sortDefs = [["name", "名称"], ["state", "解锁"], ["quality", "品质"]];
    const subRowVisible = otherState.cardsMajor !== "全部" && otherState.cardsMajor !== "礼物";
    return `<div class="pp-other-split pp-oc-split">
      <div class="pp-other-main">
        <div class="pp-other-toolbar pp-oc-toolbar">
          <input id="ppOtherCardSearch" class="pp-search" type="search" autocomplete="off" placeholder="搜索创想卡、对应家具或材料…" value="${esc(otherState.cardsQuery)}">
          <div class="pp-sort" id="ppOtherCardSort" role="group" aria-label="创想卡排序">${sortDefs.map(([k, label]) => {
            const on = curSort.key === k;
            const arrow = on ? (curSort.dir === -1 ? " ↓" : " ↑") : "";
            return `<button type="button" class="pp-sort-btn${on ? " on" : ""}" data-card-sort="${k}">${label}${arrow}</button>`;
          }).join("")}</div>
        </div>
        <div class="pp-cr-grouprow pp-oc-majorrow" id="ppOtherCardMajors" data-major="${esc(otherState.cardsMajor)}">
          <div class="pp-cr-group-btns">${CARD_MAJORS.map((m) => `<button type="button" class="pp-cr-group-btn${otherState.cardsMajor === m ? " on" : ""}" data-card-major="${esc(m)}">${esc(m)}<span class="pp-cr-group-count">${majorCounts[m] || 0}</span></button>`).join("")}</div>
        </div>
        <div class="pp-cr-grouprow" id="ppOtherCardSubs"${subRowVisible ? "" : " hidden"}>
          <span class="pp-cr-group-label">细分</span>
          <div class="pp-cr-group-btns">${subRowVisible ? subs.map((s) => `<button type="button" class="pp-cr-group-btn${otherState.cardsSub === s ? " on" : ""}" data-card-sub="${esc(s)}">${esc(s)}</button>`).join("") : ""}</div>
        </div>
        <div class="pp-oc-grid" id="ppOtherCardGrid"></div>
      </div>
      <aside class="pp-other-side" id="ppOtherCardDetail"></aside>
    </div>`;
  }
  function renderOtherCardDetail(c) {
    const detail = $("ppOtherCardDetail");
    if (!detail) return;
    detail.innerHTML = otherCardDetailHtml(c);
    const fb = detail.querySelector("[data-other-furn]");
    if (fb) fb.addEventListener("click", () => {
      const fid = fb.getAttribute("data-other-furn");
      openCodexRecipe({ tab: "furniture", reset: true, selectKind: "furniture", selectId: String(fid) });
    });
  }
  function updateOtherCards() {
    const grid = $("ppOtherCardGrid");
    if (!grid) return;
    const stateMap = new Map();
    const list = otherCardsFiltered(stateMap);
    if (otherState.cardsSel == null || !list.some((c) => String(c.id) === String(otherState.cardsSel))) {
      otherState.cardsSel = list.length ? String(list[0].id) : null;
    }
    grid.innerHTML = list.length ? list.map((c) => {
      const id = String(c.id);
      const sel = otherState.cardsSel === id;
      const st = stateMap.get(c) || designCardBagState(c);
      const showQ = st.unlocked && !!st.fe && !st.codexUnlocked && st.canCraft;
      return `<button type="button" class="pp-oc-card pp-other-card ${sel ? "sel" : ""}${st.unlocked ? "" : " locked"}" data-other-card="${esc(id)}" title="${esc([c.major, c.sub].filter(Boolean).join(" · "))}">
        <div class="pp-oc-art"><img src="${esc(iconUrl(c.icon || iconForCfg(c.id)))}" alt="">
          ${showQ ? `<span class="pp-craft-q" data-tip="图鉴未解锁，背包材料可制作 ${esc(st.craftMax)} 次">?</span>` : ""}
          ${st.bagFurn > 0 ? `<span class="pp-oc-own">×${esc(st.bagFurn)}</span>` : ""}
        </div>
        <div class="pp-oc-name">${esc(designCardCleanName(c))}</div>
        <div class="pp-oc-sub">${esc([c.major, c.sub && c.sub !== "礼物" ? c.sub : ""].filter(Boolean).join(" · "))}</div>
      </button>`;
    }).join("") : `<div class="pp-empty" style="grid-column:1/-1">没有符合条件的创想卡</div>`;
    const cur = list.find((c) => String(c.id) === String(otherState.cardsSel));
    renderOtherCardDetail(cur);
  }
  function rerenderOtherCards() {
    const body = $("ppOtherBody");
    if (!body) return;
    const majorRow = $("ppOtherCardMajors"), subRow = $("ppOtherCardSubs");
    const majorBtns = majorRow && majorRow.querySelector(".pp-cr-group-btns");
    if (majorBtns) ppGroupScrollMemo["cards:majors"] = majorBtns.scrollLeft;
    const subBtns = subRow && subRow.querySelector(".pp-cr-group-btns");
    if (subBtns) ppGroupScrollMemo["cards:subs:" + (majorRow.getAttribute("data-major") || otherState.cardsMajor)] = subBtns.scrollLeft;
    body.innerHTML = renderOtherCards();
    bindOtherCards();
  }
  function bindOtherCards() {
    const search = $("ppOtherCardSearch");
    if (search) search.addEventListener("input", () => { otherState.cardsQuery = search.value || ""; updateOtherCards(); });
    const sortEl = $("ppOtherCardSort");
    if (sortEl) sortEl.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-card-sort]");
      if (!b) return;
      const key = b.getAttribute("data-card-sort");
      const s = otherState.cardsSort || (otherState.cardsSort = { key: "name", dir: 1 });
      if (s.key === key) s.dir = s.dir === 1 ? -1 : 1;
      else { s.key = key; s.dir = 1; }
      rerenderOtherCards();
    });
    const majors = $("ppOtherCardMajors");
    if (majors) majors.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-card-major]");
      if (!b) return;
      otherState.cardsMajor = b.getAttribute("data-card-major") || "全部";
      otherState.cardsSub = "全部";
      otherState.cardsSel = null;
      rerenderOtherCards();
    });
    const subs = $("ppOtherCardSubs");
    if (subs) subs.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-card-sub]");
      if (!b) return;
      otherState.cardsSub = b.getAttribute("data-card-sub") || "全部";
      otherState.cardsSel = null;
      rerenderOtherCards();
    });
    const majorRow = $("ppOtherCardMajors"), subRow = $("ppOtherCardSubs");
    ppTrackGroupScroll(majorRow && majorRow.querySelector(".pp-cr-group-btns"), "cards:majors");
    ppTrackGroupScroll(subRow && subRow.querySelector(".pp-cr-group-btns"), "cards:subs:" + otherState.cardsMajor);
    const grid = $("ppOtherCardGrid");
    if (grid) grid.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-other-card]");
      if (!b) return;
      const id = b.getAttribute("data-other-card");
      if (String(otherState.cardsSel) === String(id)) return;
      otherState.cardsSel = id;
      grid.querySelectorAll(".pp-oc-card.sel").forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      const cur = otherCardsAll().find((c) => String(c.id) === String(id)) || null;
      renderOtherCardDetail(cur);
    });
    updateOtherCards();
  }

  // ---- 相册 ----
  function otherAlbumList() {
    const d = otherState.data.album;
    const photos = (d && Array.isArray(d.photos)) ? d.photos : [];
    const q = otherState.albumQuery.trim().toLowerCase();
    return photos.filter((p) => {
      if (otherState.albumFilter === "favorite" && !p.is_favorite) return false;
      if (["local", "shared", "task"].includes(otherState.albumFilter) && p.kind !== otherState.albumFilter) return false;
      if (otherState.albumFilter === "missing" && p.exists) return false;
      if (!q) return true;
      const hay = [p.comment, p.photo_id, p.kind, p.path, p.task_id, p.comment_npc_id ? npcName(p.comment_npc_id) : ""].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  function formatSize(n) {
    const v = Number(n || 0);
    if (v >= 1048576) return (v / 1048576).toFixed(1) + " MB";
    if (v >= 1024) return Math.round(v / 1024) + " KB";
    return v + " B";
  }
  function albumKindLabel(kind) {
    return { local: "本地", shared: "分享", task: "任务" }[kind] || kind || "照片";
  }
  function albumImageUrl(photoId, size) {
    return `/api/album/image/${encodeURIComponent(String(photoId))}?size=${size === "thumb" ? "thumb" : "full"}`;
  }
  let albumBigSeq = 0;
  function renderOtherAlbumBig(cur) {
    const big = $("ppOtherAlbumBig");
    if (!big) return;
    const seq = ++albumBigSeq;
    const current = () => seq === albumBigSeq && big.isConnected;
    big.classList.remove("ready", "pp-img-missing");
    big.removeAttribute("data-fb");
    if (!cur) {
      big.innerHTML = `<div class="pp-empty">请选择一张照片</div>`;
      return;
    }
    const pid = String(cur.photo_id);
    const fullUrl = albumImageUrl(pid, "full");
    const thumbUrl = cur.thumb_exists === false ? "" : albumImageUrl(pid, "thumb");
    big.innerHTML = `${thumbUrl ? `<img class="pp-album-preview" src="${esc(thumbUrl)}" alt="" aria-hidden="true">` : ""}<img class="pp-album-full" src="${esc(fullUrl)}" alt="${esc(pid)}" data-name="照片 ${esc(pid)}" decoding="async">`;
    const full = big.querySelector(".pp-album-full");
    const preview = big.querySelector(".pp-album-preview");
    const finish = () => {
      if (!current() || full.parentNode !== big) return;
      big.classList.remove("pp-img-missing");
      big.removeAttribute("data-fb");
      big.classList.add("ready");
      if (preview) setTimeout(() => { if (preview.parentNode === big) preview.remove(); }, 240);
    };
    if (!full) { finish(); return; }
    full.addEventListener("load", finish, { once: true });
    full.addEventListener("error", () => {
      if (!current() || full.parentNode !== big) return;
      if (preview) {
        full.style.display = "none";
        preview.style.filter = "none";
        preview.style.opacity = "1";
        big.classList.remove("pp-img-missing");
        big.removeAttribute("data-fb");
        big.classList.add("ready");
      } else {
        big.innerHTML = `<div class="pp-img-missing">原图加载失败</div>`;
      }
    }, { once: true });
    if (full.complete && full.naturalWidth) finish();
  }
  function renderOtherAlbumInfo(cur) {
    const info = $("ppOtherAlbumInfo");
    if (!info) return;
    if (!cur) { info.innerHTML = ""; return; }
    const kindCls = cur.kind === "task" ? "gold" : (cur.kind === "shared" ? "ok" : "");
    const comment = cur.comment ? esc(cur.comment) + (cur.comment_npc_id ? `（${esc(npcName(cur.comment_npc_id))}）` : "") : "—";
    info.innerHTML = `<div class="pp-album-info-row"><span>分类</span><b><span class="pp-badge ${kindCls}">${esc(albumKindLabel(cur.kind))}</span>${cur.is_favorite ? ` <span class="pp-badge gold">收藏</span>` : ""}</b></div>
      <div class="pp-album-info-row"><span>时间</span><b>${esc(rawTime(cur.created_at) || "—")}</b></div>
      <div class="pp-album-info-row"><span>评论</span><b>${comment}</b></div>
      <div class="pp-album-info-row"><span>原图大小</span><b>${esc(cur.exists ? formatSize(cur.size) : "原图缺失")} · 缩略图 ${esc(cur.thumb_exists ? formatSize(cur.thumb_size) : "缺失")}</b></div>
      <div class="pp-album-info-row"><span>照片 ID</span><b>${esc(String(cur.photo_id || "—"))}</b></div>`;
  }
  function preloadAlbumNeighbors(list, selId) {
    const arr = Array.isArray(list) ? list : [];
    const idx = arr.findIndex((p) => String(p.photo_id) === String(selId));
    if (idx < 0) return;
    for (const off of [1, -1, 2, -2]) {
      const p = arr[idx + off];
      if (!p || p.exists === false) continue;
      const im = new Image();
      im.decoding = "async";
      im.src = albumImageUrl(p.photo_id, "full");
    }
  }
  function updateOtherAlbumView() {
    const list = otherAlbumList();
    otherState._albumList = list;
    const cnt = $("ppOtherAlbumCount");
    if (cnt) cnt.textContent = `共 ${((otherState.data.album || {}).photos || []).length} 张 · 当前 ${list.length} 张`;
    if (otherState.albumSel == null || !list.some((p) => String(p.photo_id) === String(otherState.albumSel))) {
      otherState.albumSel = list.length ? String(list[0].photo_id) : null;
    }
    const thumbs = $("ppOtherAlbumThumbs");
    if (thumbs) {
      thumbs.innerHTML = list.length ? list.map((p) => {
        const pid = String(p.photo_id);
        const sel = String(otherState.albumSel) === pid;
        const kindCls = p.kind === "task" ? "gold" : (p.kind === "shared" ? "ok" : "");
        return `<button type="button" class="pp-album-thumb${sel ? " sel" : ""}" data-album-sel="${esc(pid)}" title="${esc(p.comment || pid)}">
          <span class="pp-album-thumb-img"><img src="${esc(albumImageUrl(pid, "thumb"))}" alt="${esc(pid)}" loading="lazy"></span>
          <span class="pp-album-thumb-main"><span class="pp-badge ${kindCls}">${esc(albumKindLabel(p.kind))}</span><span class="pp-album-thumb-size">原图 ${esc(formatSize(p.size))}</span></span>
        </button>`;
      }).join("") : `<div class="pp-empty">没有符合条件的照片</div>`;
    }
    const cur = list.find((p) => String(p.photo_id) === String(otherState.albumSel)) || null;
    renderOtherAlbumBig(cur);
    renderOtherAlbumInfo(cur);
    preloadAlbumNeighbors(list, otherState.albumSel);
  }
  function renderOtherAlbum() {
    const d = otherState.data.album;
    if (!d) return otherErrorHtml("album");
    const c = d.counts || {};
    const photos = Array.isArray(d.photos) ? d.photos : [];
    if (!photos.length) {
      return `<div class="pp-other-pane"><div class="pp-empty">暂无相册照片</div></div>`;
    }
    const filters = [["all", "全部"], ["local", "本地"], ["shared", "分享"], ["task", "任务"], ["favorite", "收藏"], ["missing", "文件缺失"]];
    return `<div class="pp-other-pane pp-album-pane">
      <div class="pp-other-toolbar">
        <div class="pp-seg pp-other-miniseg" id="ppOtherAlbumSeg">${filters.map(([k, n]) => `<button type="button" data-album-filter="${k}" class="${otherState.albumFilter === k ? "on" : ""}">${n}</button>`).join("")}</div>
        <input id="ppOtherAlbumSearch" class="pp-search" type="search" autocomplete="off" placeholder="搜索评论、NPC 或照片 ID…" value="${esc(otherState.albumQuery)}">
        <span class="pp-muted" id="ppOtherAlbumCount"></span>
      </div>
      <div class="pp-album-layout">
        <div class="pp-album-main">
          <div class="pp-album-big" id="ppOtherAlbumBig"></div>
          <div class="pp-album-info" id="ppOtherAlbumInfo"></div>
        </div>
        <aside class="pp-album-side" id="ppOtherAlbumThumbs"></aside>
      </div>
    </div>`;
  }
  function bindOtherAlbum() {
    const seg = $("ppOtherAlbumSeg");
    if (seg) seg.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-album-filter]");
      if (!b) return;
      otherState.albumFilter = b.getAttribute("data-album-filter") || "all";
      otherState.albumSel = null;
      seg.querySelectorAll("[data-album-filter]").forEach((x) => x.classList.toggle("on", x === b));
      updateOtherAlbumView();
    });
    const search = $("ppOtherAlbumSearch");
    if (search) search.addEventListener("input", () => { otherState.albumQuery = search.value || ""; otherState.albumSel = null; updateOtherAlbumView(); });
    const thumbs = $("ppOtherAlbumThumbs");
    if (thumbs) thumbs.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-album-sel]");
      if (!b) return;
      const pid = b.getAttribute("data-album-sel");
      if (String(otherState.albumSel) === String(pid)) return;
      otherState.albumSel = pid;
      thumbs.querySelectorAll(".pp-album-thumb.sel").forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      const list = otherState._albumList || otherAlbumList();
      const cur = list.find((p) => String(p.photo_id) === String(pid)) || null;
      renderOtherAlbumBig(cur);
      renderOtherAlbumInfo(cur);
      preloadAlbumNeighbors(list, pid);
    });
    updateOtherAlbumView();
  }

  // ---- 小栖地 ----
  let _habCatCache = new Map();
  let _habCardMapCache = null, _habCardMapRef = null;
  let _habPriceCache = null, _habPriceRef = null;
  function otherHabRows() {
    const d = otherState.data.habitat || {};
    const live = Array.isArray(d.habitats) ? d.habitats : [];
    const cat = Array.isArray(otherState.data.habitatCat) ? otherState.data.habitatCat : [];
    const liveById = new Map(live.map((r) => [Number(r.config_id), r]));
    const catById = new Map(cat.map((r) => [Number(r.id), r]));
    const ids = Array.from(new Set([...cat.map((r) => Number(r.id)), ...live.map((r) => Number(r.config_id))]));
    return ids.map((id) => ({ id, cat: catById.get(id) || null, live: liveById.get(id) || null })).filter((x) => x.cat || x.live);
  }
  function habPriority(row) {
    const l = row.live || {};
    if (l.discovered && !l.placed) return 0;
    if (l.discovered) return 1;
    return 2;
  }
  function otherHabFiltered() {
    return otherHabRows().slice().sort((a, b) => (habPriority(a) - habPriority(b)) || (Number(a.id) - Number(b.id)));
  }
  function habReqDisplayName(r) {
    const nm = r.n || (r.id ? itemName(r.id) : "") || "材料";
    if (r.cat === "奇特果实" || nm === "奇特果实") return "梦幻果王果实";
    return nm;
  }
  function cfgItemName(cfg) {
    const k = String(cfg == null ? "" : cfg);
    if (!k) return "物品";
    const direct = itemName(k);
    if (direct) return direct;
    for (const kind of ["furniture", "appearance", "crop", "flower", "envplant", "misc", "creature"]) {
      const e = findCrEntry(kind, k);
      if (e && e.name) return e.name;
    }
    return "物品 #" + k;
  }
  function habEntrySources(id) {
    const sid = String(id || "");
    if (!sid || sid === "0") return [];
    for (const kind of ["misc", "furniture", "crop", "flower", "envplant", "cooking", "appearance", "creature"]) {
      const e = findCrEntry(kind, sid);
      if (e) return Array.isArray(e.sources) ? e.sources.map(String) : [];
    }
    return [];
  }
  function habExchangeSource(id) {
    return habEntrySources(id).find((s) => s.includes("兑换")) || "";
  }
  function habBuildCardMap() {
    const cards = otherCardsAll();
    if (_habCardMapCache && _habCardMapRef === cards) return _habCardMapCache;
    const m = {};
    for (const c of cards) {
      if (c.furniture_id != null && m[String(c.furniture_id)] == null) m[String(c.furniture_id)] = c;
      if (c.furniture_catalog_id != null && m[String(c.furniture_catalog_id)] == null) m[String(c.furniture_catalog_id)] = c;
    }
    _habCardMapCache = m;
    _habCardMapRef = cards;
    return m;
  }
  function habPriceMap() {
    const d = otherState.data.gelianPrices || {};
    const src = (d && d.prices) ? d.prices : d;
    if (_habPriceCache && _habPriceRef === src) return _habPriceCache;
    _habPriceCache = (src && typeof src === "object") ? src : {};
    _habPriceRef = src;
    return _habPriceCache;
  }
  function habCategoryCandidates(cat) {
    const c = String(cat || "").trim();
    if (!c) return [];
    if (_habCatCache.has(c)) return _habCatCache.get(c);
    const out = new Map();
    const add = (kind, e) => {
      const id = kind === "cooking"
        ? String(e.cxid != null ? e.cxid : (Number(e.id) - 100000))
        : String(crEntryId(kind, e));
      if (id && id !== "undefined") out.set(id, { id, n: e.name || itemName(id) || cfgItemName(id), kind });
    };
    const colorPrefix = /^(白色|紫色|红色)&花株$/.exec(c);
    for (const kind of ["crop", "flower", "envplant", "cooking", "furniture", "misc"]) {
      if (c === "食物" && kind !== "cooking") continue;
      for (const e of collectionEntries(kind) || []) {
        if (kind === "cooking" && (String(e.id) === "2040002" || /过期食物/.test(String(e.name || "")))) continue;
        if (c === "奇特果实") {
          if ((kind === "crop" || kind === "misc") && /果王/.test(String(e.name || ""))) add(kind, e);
          continue;
        }
        let hit = false;
        if (c === "食物" && kind === "cooking") hit = true;
        else if (c === "花株" && kind === "flower") hit = true;
        else if (colorPrefix && kind === "flower") {
          const colorMap = { "白色": ["白", "奶白", "雪白", "银白"], "紫色": ["紫", "堇紫", "紫霞"], "红色": ["红", "嫣红", "绯红"] };
          hit = (colorMap[colorPrefix[1]] || []).some((x) => String(e.sub || "").includes(x));
        } else if (kind === "cooking") {
          hit = String(e.group || "") === c || String(e.name || "").includes(c) || (c === "生日蛋糕" && String(e.name || "").includes("蛋糕"));
        } else {
          hit = String(e.sub || "") === c || String(e.group || "") === c || String(e.name || "").includes(c)
            || (kind === "envplant" && (c === "树" || c === "灌木") && String(e.name || "").includes(c));
        }
        if (hit) add(kind, e);
        if (out.size > 260) { const arr = Array.from(out.values()); _habCatCache.set(c, arr); return arr; }
      }
    }
    const arr = Array.from(out.values());
    _habCatCache.set(c, arr);
    return arr;
  }
  function habSatisfyItem(id, nm, qty, state, cardMap, prices) {
    const notes = [];
    let need = qty, owned = 0, crafted = 0, bought = 0, cost = 0, tokensBought = 0, tokensCost = 0;
    const take = Math.min(need, Number(state.mat[id] || 0));
    if (take > 0) { state.mat[id] = Number(state.mat[id] || 0) - take; need -= take; owned = take; }
    const card = cardMap[id];
    while (need > 0 && card && Array.isArray(card.mats) && card.mats.length) {
      const can = Math.min(...card.mats.map((m) => Math.floor(Number(state.mat[String(m.id)] || 0) / Math.max(1, Number(m.qty || 1)))));
      if (!(can > 0)) break;
      const n = Math.min(need, can);
      for (const m of card.mats) state.mat[String(m.id)] = Number(state.mat[String(m.id)] || 0) - n * Math.max(1, Number(m.qty || 1));
      need -= n; crafted += n;
    }
    const price = Number(prices[id] || 0);
    if (need > 0 && price > 0) {
      const c = need * price;
      if (state.coins >= c) { state.coins -= c; bought = need; cost = c; need = 0; }
    }
    const exchangePrice = museumExchangePrice(id);
    if (need > 0 && exchangePrice > 0) {
      const canBuy = Math.min(need, Math.floor(Number(state.tokens || 0) / exchangePrice));
      if (canBuy > 0) {
        state.tokens = Number(state.tokens || 0) - canBuy * exchangePrice;
        need -= canBuy;
        tokensBought = canBuy;
        tokensCost = canBuy * exchangePrice;
      }
    }
    const exchange = habExchangeSource(id);
    const note = {
      id, name: nm, qty, owned, crafted, bought, cost,
      tokensBought, tokensCost, exchangePrice, exchange, missing: need, price,
    };
    if (need > 0) {
      if (exchangePrice > 0) note.tokenShort = Math.max(0, need * exchangePrice - Number(state.tokens || 0));
      notes.push(note);
      return { ok: false, notes, state };
    }
    notes.push(note);
    return { ok: true, notes, state };
  }
  function habTrySatisfy(r, state, cardMap, prices) {
    const notes = [];
    const qty = Math.max(0, Number(r.qty || r.n || 0));
    if (!qty) return { ok: true, notes, state };
    if (r.id && Number(r.id) > 0) {
      const id = String(r.id);
      return habSatisfyItem(id, r.n || itemName(id) || cfgItemName(id), qty, state, cardMap, prices);
    }
    const examples = Array.isArray(r.examples) ? r.examples.filter((e) => e && e.id) : [];
    const cands = [];
    const seen = new Set();
    for (const ex of examples) { const k = String(ex.id); if (!seen.has(k)) { seen.add(k); cands.push({ id: ex.id, n: ex.n || itemName(ex.id) || cfgItemName(ex.id) }); } }
    for (const c of habCategoryCandidates(r.cat)) { const k = String(c.id); if (!seen.has(k)) { seen.add(k); cands.push({ id: c.id, n: c.n }); } }
    if (!cands.length) return { ok: true, notes, state };
    // 优先尝试背包已有数量多的候选，减少购买/制作消耗。
    const order = cands.slice().sort((a, b) => {
      const ca = Number(state.mat[String(a.id)] || 0), cb = Number(state.mat[String(b.id)] || 0);
      return (cb > 0 ? 1 : 0) - (ca > 0 ? 1 : 0) || cb - ca;
    });
    let bestFail = null;
    for (const ex of order) {
      const trial = { mat: Object.assign({}, state.mat), coins: state.coins, tokens: state.tokens };
      const res = habSatisfyItem(String(ex.id), ex.n, qty, trial, cardMap, prices);
      if (res.ok) { Object.assign(state, trial); notes.push(...res.notes); return { ok: true, notes, state }; }
      const spend = Math.abs(trial.coins - state.coins) + Math.abs((trial.tokens || 0) - (state.tokens || 0));
      if (!bestFail || spend < bestFail.cost) bestFail = { cost: spend, note: res.notes[res.notes.length - 1] };
    }
    const failNote = Object.assign({}, (bestFail && bestFail.note) || {});
    failNote.name = r.cat || r.n || failNote.name || "材料";
    failNote.cat = true;
    if (!failNote.missing) failNote.missing = qty;
    notes.push(failNote);
    return { ok: false, notes, state };
  }
  function habReqsFeasibility(reqs) {
    const bag = (DATA.extras && DATA.extras.bag_inventory) || {};
    const tokens = museumTokenBalance();
    const startState = { mat: Object.assign({}, bag), coins: Number(bag["200002"] || 0), tokens };
    const cardMap = habBuildCardMap(), prices = habPriceMap();
    const details = [];
    let ok = true, totalBought = 0, totalCrafted = 0, totalExchange = 0;
    for (const r of (reqs || [])) {
      const res = habTrySatisfy(r, startState, cardMap, prices);
      details.push(...res.notes);
      for (const n of res.notes) {
        if (n.crafted) totalCrafted += n.crafted;
        if (n.bought) totalBought += n.cost || 0;
        if (n.tokensBought) totalExchange += n.tokensCost || 0;
      }
      if (!res.ok) ok = false;
    }
    return {
      ok, details, coins: Number(bag["200002"] || 0), coinsLeft: startState.coins,
      tokens, tokensLeft: startState.tokens, totalBought, totalCrafted, totalExchange,
    };
  }
  function otherHabFeasibility(row) {
    const c = row.cat || {};
    const reqs = Array.isArray(c.reqs) ? c.reqs : [];
    return habReqsFeasibility(reqs);
  }
  function otherFeasBoxHtml(f, opts) {
    const o = opts || {};
    const okTitle = o.okTitle || "布置可行：材料 / 制作 / 格连商店购买 / 万礼馆兑换均足够";
    const warnTitle = o.warnTitle || "布置材料、碎钱或万象礼券不足";
    const emptyText = o.emptyText || "该栖地无需额外材料。";
    const meta = [`碎钱余额 ${f.coins}`, `万象礼券余额 ${f.tokens}`];
    if (f.ok) {
      meta.push(`预计购买花费 ${f.totalBought} · 剩余 ${f.coinsLeft}`);
      if (f.totalExchange) meta.push(`礼券兑换花费 ${f.totalExchange} · 剩余 ${f.tokensLeft}`);
      if (f.totalCrafted) meta.push(`需制作 ${f.totalCrafted} 件`);
    } else {
      if (f.totalCrafted) meta.push(`需制作 ${f.totalCrafted} 件`);
      if (f.totalBought) meta.push(`预计购买花费 ${f.totalBought} · 剩余 ${f.coinsLeft}`);
      if (f.totalExchange) meta.push(`礼券兑换花费 ${f.totalExchange} · 剩余 ${f.tokensLeft}`);
    }
    const lines = (f.details || []).map((n) => {
      const parts = [];
      if (n.owned) parts.push(`背包 ${n.owned}`);
      if (n.crafted) parts.push(`可制作 ${n.crafted}`);
      if (n.bought) parts.push(`商店购买 ${n.bought}（${n.cost} 碎钱）`);
      if (n.tokensBought) parts.push(`万礼馆兑换 ${n.tokensBought}（${n.tokensCost} 万象礼券）`);
      if (n.missing) {
        if (n.exchangePrice > 0) {
          const needTok = n.missing * n.exchangePrice;
          parts.push(`缺少 ${n.missing} · 万礼馆兑换需 ${needTok} 万象礼券${n.tokenShort > 0 ? "（礼券不足）" : ""}`);
        } else if (n.exchange) parts.push(`缺少 ${n.missing} · 可通过${n.exchange}`);
        else if (n.price > 0) parts.push(`缺少 ${n.missing} · 商店单价 ${n.price} 碎钱`);
        else parts.push(`缺少 ${n.missing}`);
      }
      const showName = n.cat && n.name === "奇特果实" ? "梦幻果王果实" : n.name;
      const label = refNameHtml(showName, "misc");
      return `<div class="pp-other-feas-row"><span>${label} ×${esc(n.qty)}${n.cat ? "（品类）" : ""}</span><b>${esc(parts.join(" · ") || "—")}</b></div>`;
    }).join("");
    return `<div class="pp-other-feas ${f.ok ? "ok" : "warn"}">
      <div class="pp-other-feas-title">${f.ok ? okTitle : warnTitle}</div>
      <div class="pp-other-feas-meta">${esc(meta.join(" · "))}</div>
      ${lines || `<div class="pp-other-note">${esc(emptyText)}</div>`}
    </div>`;
  }
  function otherHabFeasHtml(row) {
    const l = row.live || {};
    if (!l.discovered) return `<div class="pp-other-note">尚未发现该栖地；发现后可分析材料与碎钱是否足够。</div>`;
    const f = (otherState._habFeas && otherState._habFeas.get(Number(row.id))) || otherHabFeasibility(row);
    return otherFeasBoxHtml(f);
  }
  function otherHabDetailHtml(row) {
    if (!row) return `<div class="pp-empty">请选择一处小栖地</div>`;
    const c = row.cat || {}, l = row.live || {};
    const name = c.n || ("栖地 #" + row.id);
    const reqs = Array.isArray(c.reqs) ? c.reqs : [];
    const reqHtml = reqs.length ? `<div class="pp-other-reqs">${reqs.map((r) => {
      const nm = habReqDisplayName(r);
      const ic = r.id ? iconForCfg(r.id) : "";
      const exParts = [];
      const exchange = r.id ? habExchangeSource(r.id) : "";
      if (exchange) {
        const p = museumExchangePrice(r.id);
        const qty = Math.max(1, Number(r.qty || 1));
        exParts.push(p > 0 ? `可通过${exchange}（${p} 万象礼券${qty > 1 ? `/件，共 ${p * qty}` : ""}）` : `可通过${exchange}`);
      }
      if (Array.isArray(r.examples) && r.examples.length) exParts.push(`可用：${r.examples.map((e) => e.n || e.id).join("、")}`);
      const ex = exParts.length ? `<span class="pp-other-req-ex">${esc(exParts.join(" · "))}</span>` : "";
      return `<div class="pp-other-req">${ic ? `<img src="${esc(iconUrl(ic))}" alt="">` : ""}<span class="pp-other-req-name">${refNameHtml(nm, "misc")}</span><b>${esc(r.qty != null ? "×" + r.qty : "")}</b>${ex}</div>`;
    }).join("")}</div>` : `<div class="pp-other-note">暂无建造需求资料</div>`;
    const badges = [];
    if (l.discovered) badges.push(`<span class="pp-badge ok">已发现</span>`); else badges.push(`<span class="pp-badge">未发现</span>`);
    if (l.placed) badges.push(`<span class="pp-badge">已布置</span>`);
    if (l.creature_unlocked) badges.push(`<span class="pp-badge gold">生物已解锁</span>`);
    if (l.reward_claimed) badges.push(`<span class="pp-badge gold">奖励已领取</span>`);
    return `<div class="pp-other-detail">
      <h3 class="pp-detail-title">${esc(name)}</h3>
      <div class="pp-detail-meta">栖地配置 #${esc(row.id)}</div>
      <div class="pp-detail-badges">${badges.join("")}</div>
      <div class="pp-desc"><div class="pp-desc-title">布置可行性</div>${otherHabFeasHtml(row)}</div>
      <div class="pp-desc"><div class="pp-desc-title">建造 / 修复需求</div>${reqHtml}</div>
      ${(l.items || []).length ? `<div class="pp-desc"><div class="pp-desc-title">场地物品配置</div><div class="pp-other-kvlist">${(l.items || []).slice(0, 40).map((x) => `<span class="pp-other-kv"><b>物品</b>${refNameHtml(itemName(x) || ("#" + x), "furniture")}</span>`).join("")}</div></div>` : ""}
    </div>`;
  }
  function otherBlueprints() {
    const live = otherState.data.blueprints || {};
    return Array.isArray(live.blueprints) ? live.blueprints : [];
  }
  function currentPlayerInfo() {
    const p = (typeof state !== "undefined" && state.data && state.data.player) || {};
    const uid = p.uid != null ? p.uid : (p.player_uid != null ? p.player_uid : 0);
    return { uid: Number(uid) || 0, nickname: String(p.nickname || "") };
  }
  function playerNickByUid(uid) {
    if (uid == null || uid === "" || typeof state === "undefined" || !state.playerDirectory) return "";
    for (const k of Object.keys(state.playerDirectory)) {
      const p = state.playerDirectory[k] || {};
      const puid = p.uid != null ? p.uid : p.player_uid;
      if (String(puid) === String(uid) && p.nickname) return String(p.nickname);
    }
    return "";
  }
  function blueprintIsOwn(bp) {
    if (!bp) return false;
    if (typeof bp.is_own === "boolean") return bp.is_own;
    const me = currentPlayerInfo();
    return !!(me.uid && Number(bp.creator_uid) === me.uid);
  }
  function blueprintFootprintText(bp) {
    const fp = bp && bp.footprint ? bp.footprint : {};
    const w = Number(fp.width || bp.width || 0), h = Number(fp.height || bp.height || 0);
    if (!(w > 0 && h > 0)) return "—";
    const cells = Number(fp.cells || 0);
    return `${w} × ${h}${cells > 0 ? `（${cells} 格）` : ""}`;
  }
  function otherBlueprintCardHtml(bp, sel) {
    const guid = String(bp.bp_guid != null ? bp.bp_guid : "");
    const own = blueprintIsOwn(bp);
    const items = Array.isArray(bp.items) ? bp.items : [];
    return `<button type="button" class="pp-other-bp pp-bp-card${sel ? " sel" : ""}" data-other-bp="${esc(guid)}">
      <div class="pp-other-bp-head"><span class="pp-other-bp-name">${esc(bp.name || ("蓝图 #" + guid))}</span><span class="pp-badge ${own ? "ok" : ""}">${own ? "定制" : "收录"}</span></div>
      <div class="pp-other-bp-meta">${esc(blueprintFootprintText(bp))} · ${esc(items.length)} 种物品 · ${esc(bp.entity_count != null ? bp.entity_count : 0)} 实体</div>
      <div class="pp-other-bp-time">${esc(rawTime(bp.created_at) || "—")}</div>
    </button>`;
  }
  function otherBlueprintGroupsHtml() {
    const rows = otherBlueprints();
    if (!rows.length) return `<div class="pp-empty">暂无星蓝图</div>`;
    const own = rows.filter((bp) => blueprintIsOwn(bp));
    const others = rows.filter((bp) => !blueprintIsOwn(bp));
    const group = (title, arr) => `<section class="pp-bp-group">
      <div class="pp-cr-grouphead"><span class="pp-cr-grouptitle">${esc(title)}</span><span class="pp-cr-groupcount">${arr.length} 张</span></div>
      ${arr.length ? `<div class="pp-other-bp-list">${arr.map((bp) => otherBlueprintCardHtml(bp, String(otherState.bpSel) === String(bp.bp_guid))).join("")}</div>` : `<div class="pp-other-note">暂无${esc(title)}星蓝图</div>`}
    </section>`;
    return `${group("定制", own)}${group("收录", others)}`;
  }
  function otherBlueprintDetailHtml(bp) {
    if (!bp) return `<div class="pp-empty">请选择一张星蓝图</div>`;
    const own = blueprintIsOwn(bp);
    const me = currentPlayerInfo();
    const creator = own
      ? ("本人" + (me.nickname ? `（${me.nickname}）` : ""))
      : (bp.creator_name || playerNickByUid(bp.creator_uid) || (bp.creator_uid != null && bp.creator_uid !== "" ? `UID ${bp.creator_uid}` : "—"));
    const items = Array.isArray(bp.items) ? bp.items : [];
    const reqs = items.map((it) => ({
      id: it.config_id,
      n: cfgItemName(it.config_id),
      qty: Math.max(1, Number(it.count || 1)),
    }));
    const f = habReqsFeasibility(reqs);
    const badges = [`<span class="pp-badge ${own ? "ok" : ""}">${own ? "定制" : "收录"}</span>`];
    if (bp.share_code) badges.push(`<span class="pp-badge">可分享</span>`);
    return `<div class="pp-other-detail">
      <h3 class="pp-detail-title">${esc(bp.name || ("蓝图 #" + bp.bp_guid))}</h3>
      <div class="pp-detail-meta">星蓝图 · 配置 #${esc(bp.bp_guid != null ? bp.bp_guid : "—")}</div>
      <div class="pp-detail-badges">${badges.join("")}</div>
      <dl>
        <dt>创建者</dt><dd>${esc(creator)}</dd>
        <dt>占地面积</dt><dd>${esc(blueprintFootprintText(bp))}</dd>
        <dt>实体数量</dt><dd>${esc(bp.entity_count != null ? bp.entity_count : "—")} 个</dd>
        <dt>物品种类</dt><dd>${esc(items.length)} 种</dd>
        <dt>创建时间</dt><dd>${esc(rawTime(bp.created_at) || "—")}</dd>
        ${bp.share_code ? `<dt>分享码</dt><dd class="pp-bp-code">${esc(bp.share_code)}</dd>` : ""}
      </dl>
      <div class="pp-desc"><div class="pp-desc-title">所需物品充足性</div>${otherFeasBoxHtml(f, { okTitle: "物品充足：背包 / 制作 / 商店购买 / 万礼馆兑换均足够", warnTitle: "所需物品不足：部分物品缺少或碎钱 / 万象礼券不足", emptyText: "该蓝图无需额外物品。" })}</div>
    </div>`;
  }
  function updateOtherBpDetail() {
    const detail = $("ppOtherBpDetail");
    if (!detail) return;
    const rows = otherBlueprints();
    const cur = rows.find((bp) => String(bp.bp_guid) === String(otherState.bpSel)) || null;
    detail.innerHTML = otherBlueprintDetailHtml(cur);
  }
  function updateOtherBpResults() {
    const host = $("ppOtherBpGroups");
    if (!host) return;
    const rows = otherBlueprints();
    if (!rows.length) otherState.bpSel = null;
    else if (otherState.bpSel == null || !rows.some((bp) => String(bp.bp_guid) === String(otherState.bpSel))) {
      const firstOwn = rows.find((bp) => blueprintIsOwn(bp));
      otherState.bpSel = String((firstOwn || rows[0]).bp_guid);
    }
    host.innerHTML = otherBlueprintGroupsHtml();
    updateOtherBpDetail();
  }
  function otherBlueprintCatHtml() {
    const cat = Array.isArray(otherState.data.blueprintCat) ? otherState.data.blueprintCat : [];
    return cat.length ? `<div class="pp-other-bp-list">${cat.map((x) => {
      const ic = iconForCfg(x.id);
      return `<div class="pp-other-bp">
        <div class="pp-other-bp-head">${ic ? `<img src="${esc(iconUrl(ic))}" alt="">` : ""}<span class="pp-other-bp-name">${esc(x.n || ("图纸 #" + x.id))}</span><span class="pp-badge">${esc(x.cat || "图纸")}</span></div>
        <div class="pp-other-kvlist">${x.s ? `<span class="pp-other-kv"><b>来源</b>${esc(x.s)}</span>` : ""}${x.id ? `<span class="pp-other-kv"><b>配置</b>${esc(x.id)}</span>` : ""}</div>
        ${x.d ? `<div class="pp-other-bp-desc">${esc(x.d)}</div>` : ""}
      </div>`;
    }).join("")}</div>` : `<div class="pp-other-note">暂无星蓝图模板资料。</div>`;
  }
  function rerenderOtherHab() {
    const body = $("ppOtherBody");
    if (!body) return;
    body.innerHTML = renderOtherHabitat();
    bindOtherHabitat();
  }
  function renderOtherHabitat() {
    const live = otherState.data.habitat || {};
    const cat = Array.isArray(otherState.data.habitatCat) ? otherState.data.habitatCat : [];
    if (!live.available && !cat.length) return otherErrorHtml("habitat");
    const c = live.counts || {};
    const totalRows = otherHabRows().length;
    const bpCat = Array.isArray(otherState.data.blueprintCat) ? otherState.data.blueprintCat.length : 0;
    const tabs = [["habitat", "小栖地"], ["templates", "星蓝图模板"], ["mine", "星蓝图"]];
    const tabBar = `<div class="pp-other-subtabs" id="ppOtherHabTabs">${tabs.map(([k, n]) => `<button type="button" data-hab-tab="${k}" class="${otherState.habTab === k ? "on" : ""}">${n}</button>`).join("")}</div>`;
    if (otherState.habTab === "templates") {
      return `<div class="pp-other-pane">${tabBar}<div class="pp-other-section"><div class="pp-other-section-title">星蓝图模板（${bpCat}）</div>${otherBlueprintCatHtml()}</div></div>`;
    }
    if (otherState.habTab === "mine") {
      return `<div class="pp-other-split pp-other-hab pp-bp-split">
        <div class="pp-other-main">
          ${tabBar}
          <div class="pp-bp-groups" id="ppOtherBpGroups"></div>
        </div>
        <aside class="pp-other-side" id="ppOtherBpDetail"></aside>
      </div>`;
    }
    const body = `<div class="pp-other-split pp-other-hab">
      <div class="pp-other-main">
        ${tabBar}
        ${otherStatsHtml([
          ["已发现", (c.known || 0) + " / " + (totalRows || cat.length || "—")],
          ["已布置", c.placed || 0],
          ["生物解锁", (c.creature_unlocked || 0) + " / 5"],
          ["奖励已领", c.reward_claimed || 0],
          ["碎钱余额", shopCurrency("200002")],
        ])}
        <div class="pp-hab-groups" id="ppOtherHabGrid"></div>
      </div>
      <aside class="pp-other-side" id="ppOtherHabDetail"></aside>
    </div>`;
    return body;
  }
  function updateOtherHabDetail() {
    const detail = $("ppOtherHabDetail");
    if (!detail) return;
    const list = otherState._habList || [];
    const cur = list.find((x) => Number(x.id) === Number(otherState.habSel)) || null;
    detail.innerHTML = otherHabDetailHtml(cur);
  }
  function updateOtherHabResults() {
    const grid = $("ppOtherHabGrid");
    if (!grid) return;
    const list = otherHabFiltered();
    otherState._habList = list;
    if (otherState.habSel == null || !list.some((x) => Number(x.id) === Number(otherState.habSel))) {
      otherState.habSel = list.length ? Number(list[0].id) : null;
    }
    const feasMap = new Map();
    for (const row of list) feasMap.set(Number(row.id), otherHabFeasibility(row));
    otherState._habFeas = feasMap;
    const starOf = (row) => {
      const s = Number(row.cat && row.cat.star);
      return s >= 1 && s <= 3 ? s : 0;
    };
    const stars = [1, 2, 3].filter((s) => list.some((row) => starOf(row) === s));
    if (list.some((row) => starOf(row) === 0)) stars.push(0);
    const cardHtml = (row) => {
      const c = row.cat || {}, l = row.live || {};
      const name = c.n || ("栖地 #" + row.id);
      const sel = Number(otherState.habSel) === Number(row.id);
      const star = starOf(row);
      const badges = [];
      if (l.placed) badges.push(`<span class="pp-hab-b ok">已布置</span>`);
      else if (l.discovered) badges.push(`<span class="pp-hab-b ok">已发现</span>`);
      else badges.push(`<span class="pp-hab-b">未发现</span>`);
      if (l.creature_unlocked) badges.push(`<span class="pp-hab-b gold">生物解锁</span>`);
      const feasible = !!(!l.placed && l.discovered && (row.cat && (row.cat.reqs || []).length) && (feasMap.get(Number(row.id)) || {}).ok);
      return `<button type="button" class="pp-oc-card pp-other-card pp-hab-card ${sel ? "sel" : ""}" data-other-hab="${esc(row.id)}">
        ${feasible ? `<span class="pp-craft-q" data-tip="材料、碎钱与万象礼券足够，可直接布置">?</span>` : ""}
        <div class="pp-oc-name">${esc(name)}</div>
        <div class="pp-oc-sub">#${esc(row.id)}</div>
        ${star ? `<div class="pp-hab-stars">${starIconsHtml(star)}</div>` : ""}
        <div class="pp-hab-badges">${badges.join("")}</div>
      </button>`;
    };
    grid.innerHTML = list.length ? stars.map((star) => {
      const arr = list.filter((row) => starOf(row) === star);
      const title = star ? `${star} 星栖地` : "未分类栖地";
      return `<section class="pp-hab-group">
        <div class="pp-cr-grouphead"><span class="pp-cr-grouptitle">${star ? `<span class="pp-hab-stars">${starIconsHtml(star)}</span> ` : ""}${esc(title)}</span><span class="pp-cr-groupcount">${arr.length} 处</span></div>
        <div class="pp-hab-grid">${arr.map(cardHtml).join("")}</div>
      </section>`;
    }).join("") : `<div class="pp-empty" style="grid-column:1/-1">没有符合条件的小栖地</div>`;
    updateOtherHabDetail();
  }
  function bindOtherHabitat() {
    const tabs = $("ppOtherHabTabs");
    if (tabs) tabs.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-hab-tab]");
      if (!b) return;
      otherState.habTab = b.getAttribute("data-hab-tab") || "habitat";
      rerenderOtherHab();
    });
    const grid = $("ppOtherHabGrid");
    if (grid) grid.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-other-hab]");
      if (!b) return;
      const id = Number(b.getAttribute("data-other-hab"));
      if (Number(otherState.habSel) === id) return;
      otherState.habSel = id;
      grid.querySelectorAll(".pp-hab-card.sel").forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      updateOtherHabDetail();
    });
    const bpGroups = $("ppOtherBpGroups");
    if (bpGroups) bpGroups.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-other-bp]");
      if (!b) return;
      const id = b.getAttribute("data-other-bp");
      if (String(otherState.bpSel) === String(id)) return;
      otherState.bpSel = id;
      bpGroups.querySelectorAll(".pp-bp-card.sel").forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      updateOtherBpDetail();
    });
    if (otherState.habTab === "habitat") updateOtherHabResults();
    else if (otherState.habTab === "mine") updateOtherBpResults();
  }

  // ---- 万礼馆 ----
  function museumCatalog() {
    const cat = otherState.data.museumCat || DATA.museumCat || {};
    return {
      halls: Array.isArray(cat.halls) ? cat.halls : [],
      zones: Array.isArray(cat.zones) ? cat.zones : [],
      boards: Array.isArray(cat.boards) ? cat.boards : [],
      creature_zone: cat.creature_zone || {},
      exchange_token_id: cat.exchange_token_id != null ? String(cat.exchange_token_id) : "200005",
      exchange_prices: cat.exchange_prices || {},
    };
  }
  function museumExchangeTokenId() {
    return museumCatalog().exchange_token_id || "200005";
  }
  function museumExchangePrices() {
    const out = {};
    const raw = museumCatalog().exchange_prices || {};
    for (const k of Object.keys(raw)) {
      const n = Number(raw[k] || 0);
      if (n > 0) out[String(k)] = n;
    }
    const live = otherState.data.museum || {};
    const slots = Array.isArray(live.exchange_slots) ? live.exchange_slots : [];
    for (const s of slots) {
      if (!s || s.selling_item_id == null) continue;
      const n = Number(s.price || 0);
      if (n > 0) out[String(s.selling_item_id)] = n;
    }
    return out;
  }
  function museumExchangePrice(id) {
    if (id == null || id === "") return 0;
    const prices = museumExchangePrices();
    return Number(prices[String(id)] || 0) || 0;
  }
  function museumTokenBalance() {
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    return Number(inv[museumExchangeTokenId()] || 0) || 0;
  }
  function otherMuseumPlacedMap() {
    const d = otherState.data.museum || {};
    const out = {};
    if (d.exhibits_by_cfg && typeof d.exhibits_by_cfg === "object") {
      for (const k of Object.keys(d.exhibits_by_cfg)) out[k] = d.exhibits_by_cfg[k];
    } else if (Array.isArray(d.exhibits)) {
      for (const ex of d.exhibits) {
        const k = String(ex.config_id);
        (out[k] || (out[k] = [])).push({ gallery_id: ex.gallery_id, area: ex.area, slot: ex.slot });
      }
    }
    if (!Object.keys(out).length && Array.isArray(d.display_cubes)) {
      for (const s of d.display_cubes) {
        if (s.config_id) out[String(s.config_id)] = [{ gallery_id: 0, area: 0, slot: s.slot }];
      }
    }
    return out;
  }
  function museumDonatedStar(it) {
    if (!it) return 0;
    const s = Math.round(Number(it.star || 0));
    if (s >= 1 && s <= 3) return s;
    const scale = Number(it.size_scale != null ? it.size_scale : it.sizeScale);
    if (!Number.isFinite(scale) || scale <= 0) return 0;
    if (scale >= 90) return 3;
    if (scale >= 30) return 2;
    return 1;
  }
  function museumBagStarInfo(cfg) {
    const key = String(cfg);
    const stars = (DATA.extras && DATA.extras.bag_stars) || {};
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    const mv = (DATA.extras && DATA.extras.bag_max_variants) || {};
    const b = stars[key] || {};
    const byStar = {
      1: Number(b["1"] || 0), 2: Number(b["2"] || 0), 3: Number(b["3"] || 0),
      4: Number(b["4"] || 0), 0: Number(b["0"] || 0),
    };
    const starTotal = byStar[1] + byStar[2] + byStar[3] + byStar[4] + byStar[0];
    const invCount = Number(inv[key] || 0);
    let maxStar = 0;
    for (const s of [1, 2, 3, 4]) if (byStar[s] > 0) maxStar = Math.max(maxStar, s);
    const maxVariants = Number(mv[key] || 0);
    return {
      byStar, total: starTotal || invCount, maxStar, maxVariants,
      hasRainbow: maxVariants > 0,
    };
  }
  function museumBagStarTip(bag) {
    if (!bag) return "背包有更高星级";
    const parts = [];
    if (bag.maxStar > 0) parts.push(`${bag.maxStar}★`);
    if (bag.hasRainbow) parts.push("MAX");
    return parts.length ? `背包中有 ${parts.join(" / ")}` : "背包有更高星级";
  }
  function museumCreatureMap() {
    const map = new Map();
    for (const e of codexEntries()) {
      if (e && e.config_id != null) map.set(String(e.config_id), e);
    }
    return map;
  }
  function museumAllRows() {
    const d = otherState.data.museum || {};
    const donated = Array.isArray(d.donated_items) ? d.donated_items : [];
    const placedMap = otherMuseumPlacedMap();
    const cat = museumCatalog();
    const creatures = museumCreatureMap();
    const donatedByCfg = {};
    for (const it of donated) donatedByCfg[String(it.config_id)] = it;
    const stars = (DATA.extras && DATA.extras.bag_stars) || {};
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    const mv = (DATA.extras && DATA.extras.bag_max_variants) || {};
    const cfgs = new Set(Object.keys(donatedByCfg));
    const bagCfgs = new Set([...Object.keys(stars), ...Object.keys(inv), ...Object.keys(mv)]);
    for (const cfg of bagCfgs) {
      if (!creatures.has(String(cfg))) continue;
      if (museumBagStarInfo(cfg).total > 0) cfgs.add(String(cfg));
    }
    if (otherState.museumShowLocked) {
      for (const [cfg, e] of creatures) {
        if (!codexUnlocked(cfg)) cfgs.add(cfg);
      }
    }
    const rows = [];
    for (const cfg of cfgs) {
      const it = donatedByCfg[cfg] || null;
      const ent = creatures.get(cfg) || findCrEntry("creature", cfg);
      if (!ent && !it) continue;
      const isDonated = !!it;
      const placed = Array.isArray(placedMap[cfg]) && placedMap[cfg].length > 0;
      const bag = museumBagStarInfo(cfg);
      const inBag = bag.total > 0;
      const cStar = codexStars(cfg) || 0;
      const codexLocked = !codexUnlocked(cfg);
      const donatedStar = isDonated ? museumDonatedStar(it) : 0;
      const displayStar = isDonated ? (donatedStar || cStar) : bag.maxStar;
      const donatedRainbow = !!(it && it.color_variant);
      const bagRainbow = inBag && bag.hasRainbow;
      const rainbow = donatedRainbow || (!isDonated && bagRainbow);
      const bagOnly = !isDonated && inBag;
      const bagHigh = inBag && (bag.maxStar >= 2 || bagRainbow);
      const bagRainbowUpgrade = isDonated && inBag && bagRainbow && !donatedRainbow;
      const bagHigher = isDonated && inBag && (
        (!donatedRainbow && donatedStar > 0 && bag.maxStar > donatedStar) || bagRainbowUpgrade
      );
      const zoneKey = cat.creature_zone[cfg] || "";
      const zone = cat.zones.find((z) => z.key === zoneKey) || null;
      const hallId = zone ? zone.hall_id : ((ent && ent.category === "insect") ? 14 : 13);
      const hall = (cat.halls.find((h) => h.id === hallId) || {}).name || (hallId === 14 ? "自然馆" : "水族馆");
      const zoneName = zone ? zone.name : "其他";
      const priority = bagOnly ? 0 : (isDonated && !placed ? 1 : (bagHigher ? 2 : 3));
      rows.push({
        cfg, it, ent, isDonated, placed, exhibits: placedMap[cfg] || [], bag, inBag, cStar,
        donatedStar, displayStar,
        codexLocked, rainbow, donatedRainbow, bagRainbow, bagRainbowUpgrade,
        bagOnly, bagHigh, bagHigher,
        zoneKey: zone ? zone.key : (hallId + ":" + zoneName),
        zoneName, hallId, hall, priority,
        zoneOrder: zone ? (zone.order_idx || 0) : 999,
      });
    }
    return rows;
  }
  function otherMuseumRows() {
    const q = otherState.museumQuery.trim().toLowerCase();
    const rows = museumAllRows().filter((r) => {
      if (!otherState.museumShowLocked && r.codexLocked && !r.isDonated && !r.inBag) return false;
      if (otherState.museumFilter === "notplaced" && r.isDonated) return false;
      if (otherState.museumFilter === "upgrade" && !r.bagHigher) return false;
      if (otherState.museumFilter === "variant" && !r.rainbow) return false;
      if (!q) return true;
      const hay = [r.cfg, r.ent && r.ent.name, r.ent && r.ent.group, r.ent && r.ent.en, r.hall, r.zoneName].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
    const byZone = new Map();
    for (const r of rows) {
      let z = byZone.get(r.zoneKey);
      if (!z) { z = { key: r.zoneKey, hall: r.hall, hallId: r.hallId, name: r.zoneName, order: r.zoneOrder, minPriority: r.priority, rows: [] }; byZone.set(r.zoneKey, z); }
      z.minPriority = Math.min(z.minPriority, r.priority);
      z.rows.push(r);
    }
    const zones = Array.from(byZone.values()).sort((a, b) =>
      (a.hallId - b.hallId) || (a.minPriority - b.minPriority) || (a.order - b.order) || a.name.localeCompare(b.name, "zh-CN"));
    for (const z of zones) z.rows.sort((a, b) => (a.priority - b.priority) || (b.cStar - a.cStar) || (a.ent && b.ent ? String(a.ent.name || "").localeCompare(String(b.ent.name || ""), "zh-CN") : (a.cfg - b.cfg)));
    return zones;
  }
  function otherMuseumName(cfg) {
    const ent = findCrEntry("creature", String(cfg));
    return ent ? (ent.name || ("生物 #" + cfg)) : ("生物 #" + cfg);
  }
  function otherMuseumIcon(cfg) {
    const ent = findCrEntry("creature", String(cfg));
    return iconUrl((ent && ent.icon) || iconForCfg(cfg));
  }
  function museumUnlockedCreatureCount() {
    let n = 0;
    for (const e of collectionEntries("creature") || []) if (entryOwned(e)) n++;
    return n;
  }
  function museumLockedCreatureCount() {
    let n = 0;
    for (const e of collectionEntries("creature") || []) if (!codexUnlocked(e.config_id)) n++;
    return n;
  }
  function updateOtherMuseumResults() {
    const host = $("ppOtherMuseumGroups");
    if (!host) return;
    const zones = otherMuseumRows();
    const cnt = $("ppOtherMuseumCount");
    if (cnt) cnt.textContent = `显示 ${zones.reduce((s, z) => s + z.rows.length, 0)} 种 · 展区 ${zones.length} 个`;
    const hallOrder = [];
    for (const z of zones) if (!hallOrder.includes(z.hall)) hallOrder.push(z.hall);
    const orderedHalls = Array.from(new Set([...museumCatalog().halls.map((h) => h.name), ...hallOrder])).filter(Boolean);
    host.innerHTML = orderedHalls.length ? `<div class="pp-museum-two">${orderedHalls.map((hall) => {
      const hz = zones.filter((z) => z.hall === hall);
      const speciesCount = hz.reduce((s, z) => s + z.rows.length, 0);
      return `<section class="pp-museum-col">
        <header class="pp-museum-colhead"><b>${esc(hall)}</b><span>${hz.length} 个展区 · ${speciesCount} 种</span></header>
        <div class="pp-museum-col-body">
          ${hz.length ? hz.map((z) => {
            return `<section class="pp-museum-zone">
            <div class="pp-cr-grouphead"><span class="pp-cr-grouptitle">${esc(z.name)}</span><span class="pp-cr-groupcount">${z.rows.length} 种</span></div>
            <div class="pp-museum-grid">${z.rows.map((r) => {
              const cfg = String(r.cfg);
              const stars = r.displayStar;
              const starHtml = r.rainbow ? `<span class="pp-max">MAX</span>` : (stars ? starIconsHtml(stars) : `<span class="pp-museum-star-empty">—</span>`);
              const img = otherMuseumIcon(Number(cfg));
              const donatedAt = r.isDonated && r.it && r.it.donated_at ? rawTime(r.it.donated_at) : "—";
              return `<div class="pp-museum-card${r.codexLocked ? " codexlocked" : ""}" data-museum-cfg="${esc(cfg)}">
                <div class="pp-oc-art"><img src="${esc(img)}" alt="">${r.bagHigher ? `<span class="pp-craft-q" data-tip="${esc(museumBagStarTip(r.bag))}">?</span>` : ""}</div>
                <div class="pp-museum-text">
                  <div class="pp-museum-line1"><button type="button" class="pp-museum-name" data-jump-kind="creature" data-jump-id="${esc(cfg)}" title="在万象收藏中查看">${esc(otherMuseumName(Number(cfg)))}</button><span class="pp-museum-star">${starHtml}</span></div>
                  <div class="pp-museum-line2">${esc(donatedAt)}</div>
                </div>
              </div>`;
            }).join("")}</div>
          </section>`;
          }).join("") : `<div class="pp-empty">没有符合条件的${esc(hall)}生物</div>`}
        </div>
      </section>`;
    }).join("")}</div>` : `<div class="pp-empty">没有符合条件的万礼馆生物</div>`;
  }
  function renderOtherMuseum() {
    const d = otherState.data.museum;
    if (!d) return otherErrorHtml("museum");
    const c = d.counts || {};
    const items = Array.isArray(d.donated_items) ? d.donated_items : [];
    if (!items.length && d.available === false) {
      return `<div class="pp-other-pane"><div class="pp-empty">暂无万礼馆寄存数据</div></div>`;
    }
    const all = museumAllRows();
    const lockedCount = museumLockedCreatureCount();
    const bagOnlyCount = all.filter((r) => r.bagOnly).length;
    const upgrades = all.filter((r) => r.bagHigher).length;
    const filters = [["all", "全部"], ["notplaced", "未提交"], ["upgrade", "背包高星级"], ["variant", "幻彩"]];
    const totalSpecies = (collectionEntries("creature") || []).length;
    const unlockedSpecies = museumUnlockedCreatureCount();
    const museumCount = c.total != null ? c.total : items.length;
    const tokenId = museumExchangeTokenId();
    const tokenBalance = Number((((DATA.extras && DATA.extras.bag_inventory) || {})[tokenId]) || 0) || 0;
    const statsHtml = `<div class="pp-other-stats pp-museum-stats">
      <div class="pp-other-stat pp-stat-wide pp-museum-stat-main">
        <span class="pp-other-stat-k">生物统计</span>
        <div class="pp-museum-stat-vals">
          <span><b>${esc(museumCount)}</b><em>万礼馆中</em></span>
          <span><b>${esc(unlockedSpecies)}</b><em>图鉴解锁种类</em></span>
          <span><b>${esc(totalSpecies)}</b><em>图鉴生物总数</em></span>
        </div>
      </div>
      <div class="pp-other-stat"><span class="pp-other-stat-k">未提交</span><b class="pp-other-stat-v">${esc(bagOnlyCount)}</b></div>
      <div class="pp-other-stat"><span class="pp-other-stat-k">背包高星级</span><b class="pp-other-stat-v">${esc(upgrades)}</b></div>
      <div class="pp-other-stat"><span class="pp-other-stat-k">幻彩个体</span><b class="pp-other-stat-v">${esc(c.color_variant || 0)}</b></div>
      <div class="pp-other-stat"><span class="pp-other-stat-k">图鉴未解锁</span><b class="pp-other-stat-v">${esc(lockedCount)}</b></div>
      <div class="pp-other-stat pp-museum-token" title="万礼馆兑换货币（背包 ${esc(tokenId)}）"><span class="pp-other-stat-k">万象礼券</span><b class="pp-other-stat-v">${esc(tokenBalance)}</b></div>
    </div>`;
    return `<div class="pp-other-pane pp-other-museum">
      <div class="pp-other-toolbar">
        <div class="pp-seg pp-other-miniseg" id="ppOtherMuseumSeg">${filters.map(([k, n]) => `<button type="button" data-museum-filter="${k}" class="${otherState.museumFilter === k ? "on" : ""}">${n}</button>`).join("")}</div>
        <input id="ppOtherMuseumSearch" class="pp-search" type="search" autocomplete="off" placeholder="搜索生物名称或配置 ID…" value="${esc(otherState.museumQuery)}">
        <button type="button" class="pp-btn small${otherState.museumShowLocked ? " active" : ""}" id="ppOtherMuseumLocked" aria-pressed="${otherState.museumShowLocked ? "true" : "false"}" title="显示图鉴中尚未解锁的生物">${otherState.museumShowLocked ? "隐藏图鉴未解锁" : "显示图鉴未解锁"}</button>
        <span class="pp-muted" id="ppOtherMuseumCount"></span>
      </div>
      ${statsHtml}
      <div id="ppOtherMuseumGroups" class="pp-museum-groups"></div>
    </div>`;
  }
  function bindOtherMuseum() {
    const seg = $("ppOtherMuseumSeg");
    if (seg) seg.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-museum-filter]");
      if (!b) return;
      otherState.museumFilter = b.getAttribute("data-museum-filter") || "all";
      seg.querySelectorAll("[data-museum-filter]").forEach((x) => x.classList.toggle("on", x === b));
      updateOtherMuseumResults();
    });
    const search = $("ppOtherMuseumSearch");
    if (search) search.addEventListener("input", () => { otherState.museumQuery = search.value || ""; updateOtherMuseumResults(); });
    const lockedBtn = $("ppOtherMuseumLocked");
    if (lockedBtn) lockedBtn.addEventListener("click", () => {
      otherState.museumShowLocked = !otherState.museumShowLocked;
      renderOther();
    });
    updateOtherMuseumResults();
  }

  // ---------------- shop: Gelian + Luomi TV ----------------
  let shopMemoCopy = true;
  try {
    if (localStorage.getItem("pp-shop-memo-copy") === "0") shopMemoCopy = false;
  } catch (_) { }
  function shopItemIsMemo(it) {
    if (!it) return false;
    if (it.memo === true) return true;
    const stock = Number(it.stock);
    return Number(it.page) === 1 && Number(it.amount) === 10 && stock >= 0 && stock <= 10;
  }
  function shopItemIsSeed(it) {
    if (!it) return false;
    // 名称含“种子”时优先判定，避免后端 stock/amount 标记缺失把种子归入其他商品。
    if (/种子/.test(String(it.name || ""))) return true;
    if (it.seed === true) return true;
    const stock = Number(it.stock);
    return Number(it.page) === 1 && Number(it.amount) === 20 && stock >= 0 && stock <= 20;
  }
  function shopCurrency(id) {
    const inv = (DATA.extras && DATA.extras.bag_inventory) || {};
    return Number(inv[String(id)] || 0) || 0;
  }
  function shopItemCodexLocked(id) {
    if (!DATA.loaded || id == null || id === "") return false;
    for (const kind of ["furniture", "appearance", "crop", "flower", "envplant", "misc"]) {
      const e = findCrEntry(kind, id);
      if (e) return !entryOwned(e);
    }
    return false;
  }
  function openShop() {
    openModal("shop", "商店一览", "格连商店 · 络米电视购 · 今日商品");
    renderShop();
    if (!DATA.extras) loadExtras();
  }
  const TV_PAGE_LABEL = { 1: "每日上新", 9: "潮星好物", 10: "星选路面" };
  function tvPages() {
    const tv = (DATA.extras && DATA.extras.tv_shop) || {};
    let pages = [];
    if (Array.isArray(tv.pages) && tv.pages.length) pages = tv.pages;
    else if (Array.isArray(tv.items) && tv.items.length) pages = [{ page_id: 1, goods: tv.items }];
    // 移除“服饰二”（page 15），仅保留每日上新 / 潮星好物 / 星选路面
    return pages.filter((pg, pi) => Number(pg.page_id != null ? pg.page_id : pi + 1) !== 15);
  }
  async function copyPlainText(text, okMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
      }
      toast(okMsg);
    } catch (_) { toast("复制失败，请检查剪贴板权限"); }
  }
  function renderShop() {
    if (modalKey !== "shop") return;
    if (!DATA.loaded) ensureCollectionLoaded().then((ok) => { if (ok && modalKey === "shop") renderShop(); });
    const shop = (DATA.extras && DATA.extras.shop) || {};
    const gelian = (shop.items || []).map((it) => Object.assign({}, it, { name: itemName(it.id) || it.name || ("物品 #" + it.id) }));
    const tv = (DATA.extras && DATA.extras.tv_shop) || {};
    const pages = tvPages();
    let tvCount = 0;
    for (const pg of pages) tvCount += (pg.goods || []).length;
    const sub = `格连 ${gelian.length} 件 · 络米 ${tvCount} 件 · 游戏日 ${shop.day_key || tv.day_key || "—"}`;
    if (modalTitleEl) modalTitleEl.title = sub;
    const curCoins = shopCurrency("200002");
    const curSteps = shopCurrency("200003");
    modalBodyEl.innerHTML = `<div class="pp-shop-page">
      <div class="pp-shop-two">
        <section class="pp-shop-col">
          <header class="pp-shop-colhead">
            <div class="pp-shop-coltitle"><b>格连商店</b><span class="pp-shop-cur money" title="格连商店货币（碎钱）"><i></i>碎钱 <b>${esc(curCoins)}</b></span><span>${gelian.length} 件</span></div>
            <div class="pp-shop-headacts">
              <label class="pp-shop-memoopt" title="勾选后，复制本店名称时包含“备忘所需”商品"><input type="checkbox" id="ppShopMemoCopy" ${shopMemoCopy ? "checked" : ""}> 备忘所需纳入复制</label>
              <button type="button" class="pp-btn small" id="ppShopCopyLeft">复制本店名称</button>
            </div>
          </header>
          <div class="pp-shop-col-body" id="ppShopLeft"></div>
        </section>
        <section class="pp-shop-col">
          <header class="pp-shop-colhead">
            <div class="pp-shop-coltitle"><b>络米电视购</b><span class="pp-shop-cur step" title="络米电视购货币（足迹）"><i></i>足迹 <b>${esc(curSteps)}</b></span><span>${tvCount} 件</span></div>
            <button type="button" class="pp-btn small" id="ppShopCopyRight">复制本店名称</button>
          </header>
          <div class="pp-shop-col-body" id="ppShopRight"></div>
        </section>
      </div>
    </div>`;
    let curLeftNames = [], curRightNames = [];
    const draw = () => {
      const prevLeft = $("ppShopLeft"), prevRight = $("ppShopRight");
      const leftScroll = prevLeft ? prevLeft.scrollTop : 0;
      const rightScroll = prevRight ? prevRight.scrollTop : 0;
      const gl = gelian;
      const sortOutLast = (arr, isOut) => arr.slice().sort((a, b) => Number(!!isOut(a)) - Number(!!isOut(b)));
      const glOut = (it) => Number(it.stock) <= 0;
      const glMemo = sortOutLast(gl.filter(shopItemIsMemo), glOut);
      const glSeed = sortOutLast(gl.filter((it) => !shopItemIsMemo(it) && shopItemIsSeed(it)), glOut);
      const glNormal = sortOutLast(gl.filter((it) => !shopItemIsMemo(it) && !shopItemIsSeed(it)), glOut);
      curLeftNames = sortOutLast(gl, glOut).filter((it) => shopMemoCopy || !shopItemIsMemo(it)).map((it) => it.name).filter(Boolean);
      const left = $("ppShopLeft"), right = $("ppShopRight");
      const cardHtml = (it, memo) => {
        const icon = iconUrl(it.icon || iconForCfg(it.id));
        const soldOut = glOut(it);
        const metaBits = [];
        if (it.discount && it.discount !== 100) metaBits.push(`折扣 ${it.discount}%`);
        if (it.amount && it.amount > 1) metaBits.push(`每次 ${it.amount}`);
        if (it.stock >= 2000000000) metaBits.push("库存不限");
        else if (it.stock >= 0) metaBits.push(`库存 ${it.stock}`);
        const lockedQ = shopItemCodexLocked(it.id);
        return `<div class="pp-shop-card${memo ? " memo" : ""}${soldOut ? " soldout" : ""}">
          ${lockedQ ? `<span class="pp-craft-q pp-shop-q" data-tip="图鉴存在但未解锁">?</span>` : ""}
          <div class="pp-shop-art">${icon ? `<img src="${esc(icon)}" alt="">` : `<span class="pp-muted">#</span>`}</div>
          <div class="pp-shop-info">
            <div class="pp-shop-name" title="${esc(it.name)}">${refNameHtml(it.name)}${soldOut ? ` <span class="pp-badge warn">已售罄</span>` : ""}</div>
            <div class="pp-shop-price"><span class="pp-price">${esc(it.price)}</span> 碎钱</div>
            <div class="pp-shop-meta">${esc(metaBits.join(" · ") || "—")}</div>
          </div>
        </div>`;
      };
      const glGroup = (cls, title, arr, memo) => arr.length ? `<div class="pp-tv-group${cls ? " " + cls : ""}">
        <div class="pp-tv-gtitle">${esc(title)} <span>${arr.length} 件</span></div>
        <div class="pp-tv-cards">${arr.map((it) => cardHtml(it, memo)).join("")}</div>
      </div>` : "";
      if (!gl.length) left.innerHTML = `<div class="pp-empty">今日格连商店暂无商品</div>`;
      else left.innerHTML = [
        glGroup("memo", "备忘所需", glMemo, true),
        glGroup("seed", "缤纷园艺", glSeed, false),
        glGroup("", "其他商品", glNormal, false),
      ].join("");
      curRightNames = [];
      let html = "";
      pages.forEach((pg, pi) => {
        const pid = pg.page_id != null ? pg.page_id : pi + 1;
        const goods = sortOutLast((pg.goods || []).map((g) => {
          const cid = g.config_id;
          const nm = itemName(cid) || ("商品 #" + cid);
          return Object.assign({}, g, { _name: nm });
        }), (g) => {
          const limit = Number(g.limit || 0), sold = Number(g.sold || 0);
          return limit > 0 && sold >= limit;
        });
        if (!goods.length) return;
        curRightNames.push((TV_PAGE_LABEL[pid] || ("第 " + pid + " 页")) + "：");
        goods.forEach((g) => curRightNames.push(g._name));
        const hideNew = Number(pid) === 9 || Number(pid) === 10;
        html += `<div class="pp-tv-group"><div class="pp-tv-gtitle">${esc(TV_PAGE_LABEL[pid] || ("第 " + pid + " 页"))} <span>${goods.length} 件</span></div><div class="pp-tv-cards">${goods.map((g) => {
          const icon = iconUrl(iconForCfg(g.config_id));
          const limit = Number(g.limit || 0), sold = Number(g.sold || 0);
          const soldOut = limit > 0 && sold >= limit;
          const limTxt = limit > 0 ? `限购 ${Math.max(0, limit - sold)}/${limit}` : "不限购";
          const metaBits = [limTxt];
          if (Number(g.bag_limit || 0) > 0) metaBits.push(`持有上限 ${g.bag_limit}`);
          metaBits.push(`已售 ${sold}`);
          const lockedQ = shopItemCodexLocked(g.config_id);
          return `<div class="pp-shop-card ${soldOut ? "soldout" : ""}">
            ${lockedQ ? `<span class="pp-craft-q pp-shop-q" data-tip="图鉴存在但未解锁">?</span>` : ""}
            <div class="pp-shop-art">${icon ? `<img src="${esc(icon)}" alt="">` : `<span class="pp-muted">#</span>`}</div>
            <div class="pp-shop-info">
              <div class="pp-shop-name" title="${esc(g._name)}">${refNameHtml(g._name)}${g.is_new && !hideNew ? ` <span class="pp-badge gold">新品</span>` : ""}${soldOut ? ` <span class="pp-badge warn">已售罄</span>` : ""}</div>
              <div class="pp-shop-price"><span class="pp-price">${esc(g.price)}</span> 足迹</div>
              <div class="pp-shop-meta">${esc(metaBits.join(" · "))}</div>
            </div>
          </div>`;
        }).join("")}</div></div>`;
      });
      right.innerHTML = html || `<div class="pp-empty">今日络米电视购暂无商品</div>`;
      if (left) left.scrollTop = leftScroll;
      if (right) right.scrollTop = rightScroll;
    };
    draw();
    $("ppShopCopyLeft").addEventListener("click", () => {
      if (!curLeftNames.length) { toast("格连商店没有可复制的商品"); return; }
      copyPlainText(curLeftNames.join("\n"), `已复制格连商店 ${curLeftNames.length} 个商品名称`);
    });
    $("ppShopMemoCopy").addEventListener("change", (ev) => {
      shopMemoCopy = !!ev.target.checked;
      try { localStorage.setItem("pp-shop-memo-copy", shopMemoCopy ? "1" : "0"); } catch (_) { }
      draw();
    });
    $("ppShopCopyRight").addEventListener("click", () => {
      if (!curRightNames.length) { toast("络米电视购没有可复制的商品"); return; }
      copyPlainText(curRightNames.join("\n"), `已复制络米电视购 ${curRightNames.length} 个商品名称`);
    });
  }

  // ---------------- NPC status (split view: list + detail) ----------------
  const NPC_SKIP_IDS = new Set();
  const NPC_AVATAR_COLORS = ["#4f8f6b", "#3f7fa8", "#b07a2f", "#9a5bb5", "#b4534d", "#3f9a9a", "#7a6a2f", "#5a6fb8", "#a85f86", "#4d8f9a"];
  let npcSel = "";
  let npcSearch = "";
  try {
    npcSel = localStorage.getItem("pp-npc-selected") || "";
    npcSearch = localStorage.getItem("pp-npc-search") || "";
  } catch (_) { }
  function npcAvatarColor(id, name) {
    const s = String(id) + "|" + String(name || "");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return NPC_AVATAR_COLORS[h % NPC_AVATAR_COLORS.length];
  }
  function npcAvatarFile(id) {
    const m = DATA.icons && DATA.icons.npc_avatars;
    return m ? m[String(id)] || "" : "";
  }
  function npcAvatarHtml(id, name, cls) {
    const n = String(name || npcName(id) || "?").trim();
    const ch = n ? Array.from(n)[0] : "?";
    const file = npcAvatarFile(id);
    const base = `<span class="${cls || "pp-npc-avatar"}${file ? " has-img" : ""}" style="background:${npcAvatarColor(id, name)}" aria-hidden="true" data-name="${esc(n)}">`;
    if (file) return `${base}<img class="pp-npc-avatar-img" src="${esc(iconUrl(file))}" alt="${esc(n)}"></span>`;
    return `${base}${esc(ch)}</span>`;
  }
  function openNpc() {
    openModal("npc", "友邻状态", "左侧选择友邻 · 右侧查看全部档案");
    renderNpc();
    if (!DATA.extras) loadExtras();
  }
  function npcDateOnly(iso) {
    if (!iso) return "—";
    return String(iso).slice(0, 10);
  }
  function npcDateTime(iso) {
    return iso ? String(iso).replace("T", " ") : "—";
  }
  function npcGender(prof) {
    const g = prof && prof.gender;
    if (!g) return "";
    return g === "female" ? "女" : g === "male" ? "男" : String(g);
  }
  function npcBirthday(prof) {
    return (prof && prof.birthday && prof.birthday.label) ? prof.birthday.label : "";
  }
  function npcLabelSet(n) {
    if (!n || !Array.isArray(n.labels)) return null;
    return new Set((n.labels || []).map(Number));
  }
  function npcStorySet(n) {
    if (!n || !Array.isArray(n.story_finished)) return new Set();
    return new Set((n.story_finished || []).map(Number));
  }
  function npcGiftTagItems(g) {
    if (!g) return [];
    const map = (DATA.handbook && DATA.handbook.npc_gift_tags) || {};
    const raw = g.kind === "tag" ? map[g.name] : (Array.isArray(g.items) ? g.items : null);
    const list = Array.isArray(raw) ? raw
      : (Array.isArray(g.list) ? g.list
        : (Array.isArray(g.names) ? g.names : (Array.isArray(g.preview) ? g.preview : [])));
    return list.map((x) => {
      if (Array.isArray(x)) return { id: x[0] != null ? String(x[0]) : "", name: String(x[1] || "") };
      if (typeof x === "string") return { id: "", name: x };
      return { id: x && x.id != null ? String(x.id) : "", name: String((x && (x.name || x.label)) || "") };
    }).filter((x) => x.name);
  }
  function npcGiftChip(g, labelSet, live, npcLabel) {
    if (!g) return "";
    const name = g.name || ("物品 #" + (g.itemId != null ? g.itemId : ""));
    const fullItems = g.kind === "tag" ? npcGiftTagItems(g) : [];
    const countNum = g.kind === "tag" ? (fullItems.length || Number(g.itemCount || 0)) : 0;
    const count = countNum ? `（${countNum} 件）` : "";
    const idx = g.unlock_index != null ? Number(g.unlock_index) : null;
    const locked = !labelSet || (idx != null && !labelSet.has(idx));
    const previews = fullItems.length ? fullItems.slice(0, 4).map((x) => x.name) : (Array.isArray(g.preview) ? g.preview : []);
    const tipBase = g.kind === "tag" && previews.length ? `例：${previews.join("、")}` : "";
    const tip = locked ? (`未解锁${idx != null ? "（资料 #" + idx + "）" : ""}${tipBase ? " · " + tipBase : ""}`) : tipBase;
    const baseCls = "pp-npc-gift-chip " + esc(g.kind || "item") + (locked ? " locked" : "");
    const inner = `${esc(name)}${esc(count)}${locked ? `<small class="pp-npc-lock">未解锁</small>` : ""}`;
    const ref = refForName(name, "recipe");
    const multi = g.kind === "tag" && (countNum > 1 || fullItems.length > 1 || (Array.isArray(g.preview) && g.preview.length > 0) || Array.isArray(g.items));
    if (multi) {
      const gt = (tip ? tip + " · " : "") + "点击查看包含的物品";
      return `<button type="button" class="${baseCls} pp-gift-more" data-npc-gift="${esc(JSON.stringify(g))}" data-npc-label="${esc(npcLabel || "")}" title="${esc(gt)}">${inner}<small class="pp-npc-more">查看</small></button>`;
    }
    if (ref) {
      const jtip = (tip ? tip + " · " : "") + "点击查看图鉴";
      return `<button type="button" class="${baseCls} pp-jump-chip" data-jump-kind="${esc(ref.kind)}" data-jump-id="${esc(ref.id)}" title="${esc(jtip)}">${inner}</button>`;
    }
    return `<span class="${baseCls}"${tip ? ` title="${esc(tip)}"` : ""}>${inner}</span>`;
  }
  let npcGiftPopState = null;
  let pendingGiftReturn = null;
  let onNpcGiftEsc = null;
  function closeNpcGiftPop() {
    document.querySelectorAll(".pp-gift-mask").forEach((x) => x.remove());
    if (onNpcGiftEsc) document.removeEventListener("keydown", onNpcGiftEsc, true);
    onNpcGiftEsc = null;
    npcGiftPopState = null;
  }
  function resolveGiftItem(it) {
    const name = String(it.name || "").trim();
    const link = refForName(name);
    let icon = "";
    if (link) {
      const e = findCrEntry(link.kind, link.id);
      if (e) icon = crEntryIcon(link.kind, e);
    }
    if (!icon && it.id) icon = iconUrl(iconForCfg(it.id));
    const count = Number((DATA.bagNameCounts || {})[name] || 0);
    let unlocked = true;
    if (link) {
      if (link.kind === "creature") unlocked = codexUnlocked(link.id);
      else if (link.kind === "cooking") unlocked = recipeUnlocked(link.id);
      else {
        const e = findCrEntry(link.kind, link.id);
        unlocked = e ? entryOwned(e) : true;
      }
    }
    return { name, id: it.id || "", link, icon, count, unlocked };
  }
  function refreshNpcGiftPop() {
    const mask = document.querySelector(".pp-gift-mask");
    const st = npcGiftPopState;
    if (!mask || !st) return;
    const grid = mask.querySelector(".pp-gift-grid");
    showNpcGiftPop(st.g, st.npcLabel, { scrollTop: grid ? grid.scrollTop : 0 });
  }
  function showNpcGiftPop(g, npcLabel, opts = {}) {
    if (!g) return;
    const rawItems = npcGiftTagItems(g);
    const items = rawItems.map(resolveGiftItem);
    items.sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    const ownedKinds = items.filter((x) => x.count > 0).length;
    const ownedTotal = items.reduce((s, x) => s + x.count, 0);
    const sub = items.length
      ? `共 ${items.length} 件物品 · 背包已有 ${ownedKinds} 种 / ${ownedTotal} 件 · 默认按背包数量排序`
      : (Number(g.itemCount || 0) ? `共 ${g.itemCount} 件物品（当前数据未收录具体清单）` : "暂无具体物品");
    closeNpcGiftPop();
    const mask = document.createElement("div");
    mask.className = "pp-mat-mask pp-gift-mask";
    mask.innerHTML = `<div class="pp-mat-pop pp-gift-pop" role="dialog" aria-modal="true" aria-label="喜好包含物品">
      <div class="pp-mat-head"><b>${esc(npcLabel ? npcLabel + " · " : "")}${esc(g.name || "喜好")}</b><span class="pp-mat-recipe">${esc(g.kind === "tag" ? "标签喜好" : "物品喜好")}</span><button type="button" class="pp-filter-close" data-giftclose aria-label="关闭">×</button></div>
      <div class="pp-mat-sub">${esc(sub)}</div>
      <div class="pp-gift-grid">${items.length ? items.map((it) => {
        const iconHtml = it.icon ? `<img src="${esc(it.icon)}" alt="">` : `<span class="pp-gift-fallback">${esc(Array.from(it.name)[0] || "?")}</span>`;
        const cls = `pp-gift-item${it.count > 0 ? " owned" : ""}${it.unlocked ? "" : " locked"}`;
        const tip = `${it.name} · 数量 ${it.count}${it.unlocked ? "" : " · 未解锁"}${it.link ? " · 点击前往万象收藏查看" + (CR_LEAF_LABEL[it.link.kind] || "") : ""}`;
        const inner = `<span class="pp-gift-icon">${iconHtml}</span><span class="pp-gift-text"><span class="pp-gift-name">${esc(it.name)}</span><span class="pp-gift-num${it.count > 0 ? " owned" : ""}" title="背包拥有 ${it.count} 件">×${it.count}</span></span>`;
        return it.link
          ? `<button type="button" class="${cls}" data-gift-jump-kind="${esc(it.link.kind)}" data-gift-jump-id="${esc(it.link.id)}" title="${esc(tip)}">${inner}</button>`
          : `<div class="${cls}" title="${esc(tip)}">${inner}</div>`;
      }).join("") : `<div class="pp-empty" style="grid-column:1/-1">暂无具体物品</div>`}</div>
      <div class="pp-mat-foot"><button type="button" class="pp-btn primary" data-giftclose>关闭</button></div>
    </div>`;
    document.body.appendChild(mask);
    npcGiftPopState = { g, npcLabel };
    if (opts.scrollTop) {
      const grid = mask.querySelector(".pp-gift-grid");
      if (grid) grid.scrollTop = opts.scrollTop;
    }
    const close = () => closeNpcGiftPop();
    onNpcGiftEsc = (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      close();
    };
    mask.addEventListener("mousedown", (ev) => { if (ev.target === mask) close(); });
    mask.querySelectorAll("[data-giftclose]").forEach((b) => b.addEventListener("click", close));
    mask.querySelectorAll("[data-gift-jump-kind]").forEach((b) => {
      b.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const st = npcGiftPopState;
        const scroll = mask.querySelector(".pp-gift-grid");
        pendingGiftReturn = st ? { g: st.g, npcLabel: st.npcLabel, scrollTop: scroll ? scroll.scrollTop : 0 } : null;
        closeNpcGiftPop();
        jumpToCodex(b.getAttribute("data-gift-jump-kind"), b.getAttribute("data-gift-jump-id"));
      });
    });
    document.addEventListener("keydown", onNpcGiftEsc, true);
  }
  function npcModel() {
    const npc = (DATA.extras && DATA.extras.npc) || {};
    const profiles = (DATA.handbook && DATA.handbook.npc_profiles) || {};
    const live = new Map();
    for (const n of (npc.npcs || [])) {
      const id = String(n.id);
      if (NPC_SKIP_IDS.has(id)) continue;
      if (n.unlocked === false) continue; // 未解锁友邻按档案缺省项显示，不冒充已遇见
      live.set(id, n);
    }
    const rows = [];
    for (const [id, n] of live) rows.push({ id, n, prof: profiles[id] || null, live: true });
    for (const id of Object.keys(profiles)) {
      if (NPC_SKIP_IDS.has(id) || live.has(id)) continue;
      const prof = profiles[id] || {};
      if (prof.kind === "core") continue; // 核心/永久 NPC 不属于好感友邻列表
      rows.push({ id, n: null, prof, live: false });
    }
    rows.sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1;
      const la = a.n && a.n.level != null ? Number(a.n.level) : -1;
      const lb = b.n && b.n.level != null ? Number(b.n.level) : -1;
      if (la !== lb) return lb - la;
      return Number(a.id) - Number(b.id);
    });
    return { npc, rows, liveRows: rows.filter((r) => r.live) };
  }
  function npcListSub(r) {
    const prof = r.prof || {};
    const lv = (r.live && r.n && r.n.level != null) ? ("Lv." + r.n.level) : "Lv.—";
    return [lv, (prof && prof.nickname) || "—"].join(" · ");
  }
  function npcSideItemHtml(r, selected) {
    const name = npcName(r.id, r.live && r.n ? r.n.name : (r.prof && r.prof.name));
    const unsettled = !!(r.live && r.n && r.n.settled === false);
    const settleUnknown = !!(r.live && r.n && r.n.settled == null);
    const missing = !r.live;
    const dots = r.live && r.n ? `<span class="pp-npc-dots">
        <span class="pp-npc-dot ${r.n.chatted_today ? "on" : ""}" title="${r.n.chatted_today ? "今日已闲聊" : "今日未闲聊"}"></span>
        <span class="pp-npc-dot gift ${r.n.gifted_today ? "on" : ""}" title="${r.n.gifted_today ? "今日已送礼" : "今日未送礼"}"></span>
      </span>` : "";
    return `<button type="button" class="pp-npc-item${selected ? " sel" : ""}${unsettled ? " unsettled" : ""}${missing ? " missing" : ""}" data-npc-id="${esc(r.id)}" aria-pressed="${selected ? "true" : "false"}" title="${missing ? "尚未遇见" : (unsettled ? "未定居友邻" : (settleUnknown ? "定居状态未知" : ""))}">
      ${npcAvatarHtml(r.id, name)}
      <span class="pp-npc-item-main">
        <span class="pp-npc-item-name">${esc(name)}</span>
        <span class="pp-npc-item-sub">${esc(npcListSub(r))}</span>
      </span>
      ${dots}
    </button>`;
  }
  function npcHeroHtml(r) {
    const prof = r.prof || {};
    const n = r.n || {};
    const name = npcName(r.id, (r.live && n.name) || prof.name);
    const subBits = [];
    if (prof.role) subBits.push(prof.role);
    if (prof.nickname) subBits.push("昵称 " + prof.nickname);
    const badges = [];
    if (r.live) {
      if (n.level != null) badges.push(`<span class="pp-npc-badge gold">亲密度 Lv.${esc(n.level)}</span>`);
      badges.push(n.chatted_today ? `<span class="pp-npc-badge ok">今日已闲聊</span>` : `<span class="pp-npc-badge warn">今日未闲聊</span>`);
      badges.push(n.gifted_today ? `<span class="pp-npc-badge ok">今日已送礼</span>` : `<span class="pp-npc-badge warn">今日未送礼</span>`);
      if (n.favour != null) badges.push(`<span class="pp-npc-badge">好感度 ${esc(n.favour)}</span>`);
      if (npcBirthday(prof)) badges.push(`<span class="pp-npc-badge">生日 ${esc(npcBirthday(prof))}</span>`);
      if (npcGender(prof)) badges.push(`<span class="pp-npc-badge">${esc(npcGender(prof))}</span>`);
    } else {
      if (npcBirthday(prof)) badges.push(`<span class="pp-npc-badge">生日 ${esc(npcBirthday(prof))}</span>`);
      if (npcGender(prof)) badges.push(`<span class="pp-npc-badge">${esc(npcGender(prof))}</span>`);
      badges.push(`<span class="pp-npc-badge muted">暂无该友邻记录</span>`);
    }
    return `<div class="pp-npc-hero${r.live ? "" : " missing"}">
      ${npcAvatarHtml(r.id, name, "pp-npc-avatar lg")}
      <div class="pp-npc-hero-main">
        <div class="pp-npc-hero-name">${esc(name)} <span class="pp-muted">#${esc(r.id)}</span></div>
        ${subBits.length ? `<div class="pp-npc-hero-sub">${esc(subBits.join(" · "))}</div>` : ""}
        <div class="pp-npc-badges">${badges.join("")}</div>
      </div>
    </div>`;
  }
  function npcStarBayHtml(n, npc) {
    if (!n) return "";
    const reach = (n.favor_level_reach || []).map((g) => {
      const t = g.reachTime ? fmtTime(Number(g.reachTime) * 1000) : "—";
      return `<div class="pp-npc-reach-item" title="${esc(t)}"><b>Lv.${esc(g.level ?? "?")}</b><span>${esc(t)}</span></div>`;
    }).join("");
    const memory = [
      ["首次相遇", npcDateOnly(n.first_meet_at), n.first_meet_at ? npcDateTime(n.first_meet_at) : ""],
      ["邀约次数", n.invitation_count != null ? n.invitation_count : "—"],
      ["同行次数", n.top_travel_partner_count != null ? n.top_travel_partner_count : "—"],
      ["星速完成", n.star_express_finish_count != null ? n.star_express_finish_count : "—"],
      ["最佳旅伴", n.top_travel_partner_id ? npcName(n.top_travel_partner_id) : "—"],
      ["定居状态", n.settled === false ? "未定居" : (n.settled == null ? "未知" : (n.settled_days != null ? `已定居 ${n.settled_days} 天` : "已定居"))],
      ["首次定居", n.first_land_at ? npcDateOnly(n.first_land_at) : "—", n.first_land_at ? npcDateTime(n.first_land_at) : ""],
      ["今日闲聊次数", n.today_talk_count != null ? n.today_talk_count : "—"],
      ["礼物记录", (n.gift_records != null ? n.gift_records : 0) + " 条"],
    ].map(([k, v, tip]) => `<div class="pp-npc-memory-item"${tip ? ` title="${esc(tip)}"` : ""}><span class="pp-npc-stat-k">${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
    const note = (npc && npc.gift_note) || "";
    return `<div class="pp-npc-section">
      <div class="pp-npc-section-title">星湾资料</div>
      <div class="pp-npc-subline"><span class="pp-npc-subtitle">好感等级达成时间</span><div class="pp-npc-reach-grid">${reach || `<span class="pp-muted">暂无达成记录</span>`}</div></div>
      <div class="pp-npc-subline"><span class="pp-npc-subtitle"${note ? ` title="${esc(note)}"` : ""}>伙伴记忆</span><div class="pp-npc-memory-grid">${memory}</div></div>
    </div>`;
  }
  function npcProfileHtml(prof, n, isLive) {
    if (!prof) return `<div class="pp-npc-section"><div class="pp-npc-section-title">友邻档案</div><div class="pp-empty" style="padding:10px 0">暂无该友邻的扩展档案</div></div>`;
    const labelSet = npcLabelSet(n);
    const storySet = npcStorySet(n);
    const npcLabel = npcName(prof.id != null ? prof.id : (n && n.id), prof.name || (n && n.name));
    const giftRow = (label, arr, cls) => (arr && arr.length)
      ? `<div class="pp-npc-gift-row"><span class="pp-npc-gift-k ${cls || ""}">${label}</span><span class="pp-npc-gift-v">${arr.map((g) => npcGiftChip(g, labelSet, isLive, npcLabel)).join("")}</span></div>`
      : "";
    const giftsHtml = giftRow("最爱", prof.gifts && prof.gifts.love, "love") + giftRow("喜欢", prof.gifts && prof.gifts.like, "like") + giftRow("讨厌", prof.gifts && prof.gifts.dislike, "dislike");
    const about = Array.isArray(prof.about_labels) ? prof.about_labels : [];
    const aboutHtml = about.map((a) => {
      const locked = !labelSet || !labelSet.has(Number(a.index));
      const text = a.text || ("资料 #" + a.index);
      const tip = [locked ? "未解锁" : "已解锁", a.unlock_text || ""].filter(Boolean).join(" · ");
      return `<div class="pp-npc-about-item${locked ? " locked" : ""}" title="${esc(tip)}"><span class="pp-npc-about-text">${esc(text)}</span><span class="pp-npc-about-state">${locked ? "未解锁" : "已解锁"}</span></div>`;
    }).join("");
    const stories = Array.isArray(prof.stories) ? prof.stories : [];
    const storyHtml = stories.map((st) => {
      const order = Number(st.order || 0);
      const done = isLive && storySet.has(order);
      const tip = `完成条件：亲密度 Lv.${st.favor_level || "?"} · ${done ? "已完成" : "未完成"}`;
      return `<div class="pp-npc-story-item${done ? " done" : " locked"}" title="${esc(tip)}"><span>${esc(st.title || ("剧情 #" + order))}</span><small>${done ? "已解锁" : "未解锁"}</small></div>`;
    }).join("");
    const levels = {};
    for (const a of (prof.abilities || [])) {
      const lv = Number(a.level || 0);
      if (!levels[lv]) levels[lv] = [];
      levels[lv].push(a);
    }
    const lvKeys = Object.keys(levels).map(Number).sort((a, b) => a - b);
    const curLv = isLive && n && n.level != null ? Number(n.level) : 0;
    const abilityRows = lvKeys.map((lv) => {
      const cls = curLv && lv <= curLv ? " unlocked" : (curLv && lv === curLv + 1 ? " next" : "");
      const items = levels[lv].map((a) => `<span class="pp-npc-ability-item ${a.common ? "common" : "unique"}" title="${esc(a.desc || "")}"><b>${esc(a.name)}</b>${a.common ? "" : " ✦"}</span>`).join("");
      return `<div class="pp-npc-level-row${cls}"><span class="pp-npc-level-tag">Lv.${esc(lv)}</span><div class="pp-npc-level-items">${items}</div></div>`;
    }).join("");
    const bondRows = (prof.bond || []).map((b) => {
      const lv = Number(b.level || 0);
      const cls = curLv && lv === curLv + 1 ? " next" : (curLv && lv <= curLv ? " unlocked" : "");
      return `<div class="pp-npc-level-row${cls}"><span class="pp-npc-level-tag">晋升 Lv.${esc(lv)}</span><div class="pp-npc-level-items"><span>${esc(b.unlock || "—")}</span></div></div>`;
    }).join("");
    const maxLv = lvKeys.length ? lvKeys[lvKeys.length - 1] : 0;
    const nextBond = isLive && curLv ? (prof.bond || []).find((b) => Number(b.level) === curLv + 1) : null;
    let bindTip = "";
    if (isLive && curLv) {
      if (maxLv && curLv >= maxLv) bindTip = `<div class="pp-npc-bind-next">已达最高亲密度等级</div>`;
      else if (nextBond) bindTip = `<div class="pp-npc-bind-next"><b>下一级 Lv.${esc(curLv + 1)} 要求</b>：${esc(nextBond.unlock || "—")}</div>`;
      else bindTip = `<div class="pp-npc-bind-next">下一级暂无额外任务要求</div>`;
    }
    const hobbiesTxt = Array.isArray(prof.hobbies) && prof.hobbies.length ? prof.hobbies.join("、") : "";
    const facts = [
      prof.role ? `<span>身份 <b>${esc(prof.role)}</b></span>` : "",
      Array.isArray(prof.player_nicknames) && prof.player_nicknames.length ? `<span>可称呼 <b>${esc(prof.player_nicknames.join("、"))}</b></span>` : "",
      hobbiesTxt ? `<span>爱好 <b>${esc(hobbiesTxt)}</b></span>` : "",
      prof.schedule ? `<span>作息 <b>外出 ${esc(prof.schedule.out || "—")} / 回家 ${esc(prof.schedule.home || "—")}</b></span>` : "",
      prof.recipe && prof.recipe.name ? `<span>专属菜谱 ${refNameHtml(prof.recipe.name, "recipe")}</span>` : "",
      prof.bestie_outfit && prof.bestie_outfit.name ? `<span>挚友服 <b>${refNameHtml(prof.bestie_outfit.name, "appearance")}</b></span>` : "",
    ].filter(Boolean).join("");
    const giftBlock = (giftsHtml || aboutHtml || storyHtml) ? `<div class="pp-npc-section">
        <div class="pp-npc-section-title" title="礼物偏好与关于资料按星湾解锁状态显示；剧情完成后标记为已解锁">礼物偏好及资料</div>
        ${giftsHtml ? `<div class="pp-npc-gifts">${giftsHtml}</div>` : ""}
        ${aboutHtml ? `<div class="pp-npc-subline"><span class="pp-npc-subtitle">关于资料</span><div class="pp-npc-abouts">${aboutHtml}</div></div>` : ""}
        ${storyHtml ? `<div class="pp-npc-subline"><span class="pp-npc-subtitle">星湾剧情</span><div class="pp-npc-stories">${storyHtml}</div></div>` : ""}
      </div>` : "";
    const bindBlock = (abilityRows || bondRows || bindTip) ? `<div class="pp-npc-section">
        <div class="pp-npc-section-title">亲密度能力与羁绊</div>
        ${bindTip}
        <div class="pp-npc-bindgrid">
          <div class="pp-npc-bindcol"><div class="pp-npc-subtitle">各等级能力</div>${abilityRows || `<span class="pp-muted">暂无能力数据</span>`}</div>
          <div class="pp-npc-bindcol"><div class="pp-npc-subtitle">晋升要求</div>${bondRows || `<span class="pp-muted">暂无羁绊要求</span>`}</div>
        </div>
      </div>` : "";
    return `<div class="pp-npc-section">
        <div class="pp-npc-section-title">基础资料</div>
        <div class="pp-npc-facts">${facts || `<span class="pp-muted">暂无基础资料</span>`}</div>
      </div>
      ${giftBlock}
      ${bindBlock}`;
  }
  function npcDetailHtml(row, npc) {
    if (!row) return `<div class="pp-empty" style="margin:auto">请从左侧选择一位友邻</div>`;
    return `${npcHeroHtml(row)}
      ${row.live && row.n ? npcStarBayHtml(row.n, npc) : ""}
      ${npcProfileHtml(row.prof, row.n, !!(row.live && row.n))}`;
  }
  function renderNpc() {
    if (modalKey !== "npc") return;
    const { npc, rows, liveRows } = npcModel();
    const active = (npc.npcs || []).filter((x) => !NPC_SKIP_IDS.has(String(x.id)) && x.unlocked !== false);
    const chatted = active.filter((x) => x.chatted_today).length;
    const gifted = active.filter((x) => x.gifted_today).length;
    const settled = npc.settled_count != null ? Number(npc.settled_count) : active.filter((x) => x.settled === true).length;
    const settleCap = npc.settle_cap != null && Number(npc.settle_cap) > 0 ? Number(npc.settle_cap) : liveRows.length;
    if (!npcSel || !rows.some((r) => r.id === npcSel)) npcSel = rows.length ? rows[0].id : "";
    const q = npcSearch.trim().toLowerCase();
    const shown = q ? rows.filter((r) => {
      const nm = npcName(r.id, (r.live && r.n && r.n.name) || (r.prof && r.prof.name)) || "";
      const nick = (r.prof && r.prof.nickname) || "";
      return (nm + " " + nick + " " + r.id).toLowerCase().includes(q);
    }) : rows;
    const selRow = rows.find((r) => r.id === npcSel) || null;
    const liveCount = liveRows.length;
    const summaryTxt = liveCount
      ? `定居 ${settled}/${settleCap} · 闲聊 ${chatted}/${liveCount} · 送礼 ${gifted}/${liveCount}`
      : "定居 —/— · 闲聊 —/— · 送礼 —/—";
    const staleNote = !npc.available ? `<div class="pp-npc-stale">暂无好感数据</div>` : "";
    const oldList = $("ppNpcList"), oldMain = $("ppNpcMain");
    const prevListTop = oldList ? oldList.scrollTop : 0, prevListLeft = oldList ? oldList.scrollLeft : 0;
    const oldSel = oldList && oldList.querySelector(".pp-npc-item.sel") ? oldList.querySelector(".pp-npc-item.sel").getAttribute("data-npc-id") : "";
    const prevMainTop = oldMain ? oldMain.scrollTop : 0;
    modalBodyEl.innerHTML = `<div class="pp-npc">
      <aside class="pp-npc-side">
        <div class="pp-npc-sidehead">
          <div class="pp-npc-summary">${esc(summaryTxt)}</div>
          ${staleNote}
          <input type="search" class="pp-npc-search" id="ppNpcSearch" placeholder="搜索友邻" value="${esc(npcSearch)}">
        </div>
        <div class="pp-npc-list" id="ppNpcList">${shown.map((r) => npcSideItemHtml(r, r.id === npcSel)).join("") || `<div class="pp-empty" style="padding:14px 6px">没有匹配的友邻</div>`}</div>
      </aside>
      <section class="pp-npc-main" id="ppNpcMain">${npcDetailHtml(selRow, npc)}</section>
    </div>`;
    modalBodyEl.querySelectorAll("[data-npc-gift]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        try {
          const g = JSON.parse(btn.getAttribute("data-npc-gift") || "null");
          if (g) showNpcGiftPop(g, btn.getAttribute("data-npc-label") || "");
        } catch (_) { }
      });
    });
    const listEl = $("ppNpcList");
    if (listEl) {
      listEl.scrollTop = prevListTop;
      listEl.scrollLeft = prevListLeft;
      listEl.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-npc-id]");
        if (!btn) return;
        npcSel = btn.getAttribute("data-npc-id");
        try { localStorage.setItem("pp-npc-selected", npcSel); } catch (_) { }
        renderNpc();
      });
    }
    const mainEl = $("ppNpcMain");
    if (mainEl && oldSel && oldSel === npcSel) mainEl.scrollTop = prevMainTop;
    const searchEl = $("ppNpcSearch");
    if (searchEl) searchEl.addEventListener("input", () => {
      npcSearch = searchEl.value || "";
      try { localStorage.setItem("pp-npc-search", npcSearch); } catch (_) { }
      renderNpc();
      const se = $("ppNpcSearch");
      if (se) { se.focus(); try { se.setSelectionRange(se.value.length, se.value.length); } catch (_) { } }
    });
  }

  // ---------------- wildlife stats (local JSON history) ----------------
  const WL_KIND = { fish: "水生生物", insect: "陆地生物", coast: "海岸生物" };
  const WL_GRADE_DEFS = [["★", "1", "一星"], ["★★", "2", "二星"], ["★★★", "3", "三星"], ["MAX", "max", "MAX"]];
  const wlView = { region: "", island: 0, visit: 0, span: "all", start: "", end: "", today: false, data: null, loading: false, error: "", _idx: null };
  try {
    const ws = JSON.parse(localStorage.getItem("pp-wl-state") || "null");
    if (ws && typeof ws === "object") {
      if (typeof ws.region === "string") wlView.region = ws.region;
      if (typeof ws.start === "string") wlView.start = ws.start;
      if (typeof ws.end === "string") wlView.end = ws.end;
      if (ws.today === true) wlView.today = true;
      if (Number(ws.island) > 0) wlView.island = Number(ws.island);
    }
  } catch (_) { }
  function saveWlState() {
    try {
      localStorage.setItem("pp-wl-state", JSON.stringify({
        region: wlView.region || "", island: wlView.island || 0,
        start: wlView.start || "", end: wlView.end || "", today: !!wlView.today,
      }));
    } catch (_) { }
  }
  function wlTodayStart() {
    // 游戏每日 06:00 刷新：当前 03:xx 的“今日”从昨日 06:00 开始。
    const now = new Date();
    const shifted = new Date(now.getTime() - 6 * 3600 * 1000);
    return Math.floor(new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate(), 6, 0, 0, 0).getTime() / 1000);
  }
  function wlFmtLocal(unixSec) {
    const d = new Date(unixSec * 1000);
    const p2 = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }
  function wlEpoch(str, tailSec) {
    if (!str) return 0;
    const t = new Date(str).getTime();
    if (!isFinite(t)) return 0;
    return Math.floor(t / 1000) + (tailSec || 0);
  }
  function wlCodexIndex() {
    if (wlView._idx) return wlView._idx;
    const idx = new Map();
    for (const e of (DATA.codex || [])) {
      const k = String(e.config_id != null ? e.config_id : (e.id != null ? e.id : ""));
      if (k) idx.set(k, e);
    }
    if (idx.size) wlView._idx = idx;
    return idx;
  }
  function openWildlife() {
    openModal("wildlife", "生物统计", "按星球与时间统计本地记录");
    if (wlView.today) { wlView.start = wlFmtLocal(wlTodayStart()); wlView.end = ""; }
    wlView.error = ""; wlView.data = null;
    renderWildlife();
    loadWildlife();
  }
  let wlLoadSeq = 0;
  async function loadWildlife(retry) {
    const seq = ++wlLoadSeq;
    wlView.loading = true;
    if (modalKey === "wildlife") renderWildlife();
    try {
      const start = wlView.today ? wlTodayStart() : wlEpoch(wlView.start, 0);
      const end = wlView.today ? 0 : wlEpoch(wlView.end, 59);
      const q = "island=" + encodeURIComponent(wlView.island || 0)
        + "&region=" + encodeURIComponent(wlView.region || "")
        + "&span=all&start=" + encodeURIComponent(start)
        + "&end=" + encodeURIComponent(end);
      const r = await fetch("/api/wildlife?" + q, { cache: "no-store" });
      let j = null;
      try { j = await r.json(); } catch (_) { j = null; }
      if (seq !== wlLoadSeq) return;
      if (j && j.ok) {
        wlView.data = j; wlView.error = "";
        if (j.island) wlView.island = Number(j.island);
        saveWlState();
      } else if (r.status === 409 && retry !== false) {
        wlView.loading = false;
        return loadWildlife(false);
      } else {
        wlView.error = "生物统计暂不可用（" + ((j && j.error) || ("HTTP " + r.status)) + "）";
      }
    } catch (_) {
      if (seq !== wlLoadSeq) return;
      wlView.error = "无法连接本地服务";
    }
    if (seq !== wlLoadSeq) return;
    wlView.loading = false;
    if (modalKey === "wildlife") renderWildlife();
  }
  async function wlPost(body) {
    try {
      const r = await fetch("/api/wildlife", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PetitPlanet-Action": "1" },
        body: JSON.stringify(body),
      });
      let j = null;
      try { j = await r.json(); } catch (_) { j = null; }
      if (!j || !j.ok) {
        toast(j && j.error === "history_changed" ? "记录已更新，请重试" : ("操作失败：" + ((j && j.error) || ("HTTP " + r.status))));
        return null;
      }
      return j;
    } catch (_) { toast("无法连接本地服务"); return null; }
  }
  function wlAggregate(d) {
    const byCfg = new Map();
    const stars = {}, qualities = {};
    let total = 0;
    for (const row of (d.counts || [])) {
      const n = Number(row.n || 0);
      if (!n) continue;
      const key = row.config ? String(row.config) : "0";
      let g = byCfg.get(key);
      if (!g) { g = { cfg: key, kind: row.kind || "", total: 0, stars: {}, qualities: {} }; byCfg.set(key, g); }
      g.total += n;
      const st = row.star || "unknown", q = row.quality || "unknown";
      g.stars[st] = (g.stars[st] || 0) + n;
      g.qualities[q] = (g.qualities[q] || 0) + n;
      stars[st] = (stars[st] || 0) + n;
      qualities[q] = (qualities[q] || 0) + n;
      total += n;
    }
    const list = [...byCfg.values()].sort((a, b) => {
      const ra = crQualityRankCodex(wlSubject(a).quality), rb = crQualityRankCodex(wlSubject(b).quality);
      return ra - rb || b.total - a.total || Number(a.cfg) - Number(b.cfg);
    });
    return { list, total, stars, qualities, species: list.filter((g) => g.cfg !== "0").length };
  }
  function wlSubject(g) {
    const e = wlCodexIndex().get(String(g.cfg));
    if (e) {
      return { codexId: String(e.config_id ?? g.cfg), name: e.name || ("图鉴 #" + g.cfg), icon: e.icon || iconForCfg(g.cfg), category: CAT_LABEL[e.category] || WL_KIND[g.kind] || "生物", quality: e.quality || "" };
    }
    const nm = itemName(g.cfg);
    return { codexId: "", name: nm || (g.cfg === "0" ? "未识别个体" : ("生物 #" + g.cfg)), icon: iconForCfg(g.cfg), category: WL_KIND[g.kind] || "生物", quality: "" };
  }
  function wlMaxCount(stars) {
    const s = stars || {};
    return Number(s.rainbow || 0) + Number(s.max || 0);
  }
  function wlFmtCount(n) {
    n = Number(n) || 0;
    if (n < 1000) return String(n);
    const k = n / 1000;
    if (k < 9.95) return k.toFixed(1) + "k";
    return Math.round(k) + "k";
  }
  function wlGradeCells(obj) {
    const counts = obj || {};
    return WL_GRADE_DEFS.map(([label, key, title]) => {
      const n = key === "max" ? wlMaxCount(counts) : Number(counts[key] || 0);
      const zero = n > 0 ? "" : " is-zero";
      const lbl = key === "max" ? `<span class="pp-max">MAX</span>` : starIconsHtml(Number(key) || 0);
      return `<span class="pp-wl-grade-item g-${esc(key)}${zero}" title="${esc(title)}：${esc(n)} 只"><span class="pp-wl-grade-lbl">${lbl}</span><b>${esc(wlFmtCount(n))}</b></span>`;
    }).join("");
  }
  // 生物统计网格：最少 3 列、最大 5 列，每列最小 250px。
  function updateWlGridCols() {
    if (modalKey !== "wildlife" || !modalBodyEl) return;
    const page = modalBodyEl.querySelector(".pp-wl-page");
    const grid = modalBodyEl.querySelector(".pp-wl-grid");
    if (!page || !grid) return;
    const cs = getComputedStyle(page);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const w = Math.max(0, page.clientWidth - padL - padR);
    const gap = 8, minW = 250;
    const cols = Math.max(3, Math.min(5, Math.floor((w + gap) / (minW + gap))));
    grid.style.setProperty("--wl-cols", String(cols));
  }
  function renderWildlife() {
    if (modalKey !== "wildlife") return;
    const d = wlView.data;
    if (wlView.loading && !d) {
      modalBodyEl.innerHTML = `<div class="pp-simple"><div class="pp-empty">加载中…</div></div>`;
      return;
    }
    if (wlView.error) {
      modalBodyEl.innerHTML = `<div class="pp-simple"><div class="pp-empty">${esc(wlView.error)}<br><button type="button" class="pp-btn small" id="ppWlRetry" style="margin-top:8px">重试</button></div></div>`;
      const b = $("ppWlRetry"); if (b) b.addEventListener("click", () => loadWildlife());
      return;
    }
    if (!d) {
      modalBodyEl.innerHTML = `<div class="pp-simple"><div class="pp-empty">等待统计服务响应…</div></div>`;
      return;
    }
    const islands = Array.isArray(d.islands) ? d.islands : [];
    const regions = Array.from(new Set(islands.map((i) => String(i.region || "")).filter((x) => x !== ""))).sort((a, b) => a.localeCompare(b, "zh-CN"));
    const hasUnknownRegion = islands.some((i) => !i.region);
    const regionOpts = `<option value="">全部地区</option>` +
      regions.map((rg) => `<option value="${esc(rg)}"${wlView.region === rg ? " selected" : ""}>${esc(rg)}</option>`).join("") +
      (hasUnknownRegion ? `<option value="__unknown__"${wlView.region === "__unknown__" ? " selected" : ""}>未知地区</option>` : "");
    const activeRegion = wlView.region === "__unknown__" ? "" : wlView.region;
    const visibleIslands = wlView.region
      ? islands.filter((i) => (wlView.region === "__unknown__" ? !i.region : i.region === wlView.region))
      : islands;
    const islandOpts = visibleIslands.length
      ? visibleIslands.map((i) => `<option value="${esc(i.id)}"${i.id === d.island ? " selected" : ""}>${esc(i.name || ("星球 #" + i.id))}${i.id === d.active_island ? "（当前）" : ""}</option>`).join("")
      : `<option value="0">暂无星球</option>`;
    const cur = visibleIslands.find((i) => i.id === d.island) || visibleIslands[0] || null;
    const agg = d ? wlAggregate(d) : { list: [], total: 0, stars: {}, qualities: {}, species: 0 };
    const range = wlView.today ? "今日" : ((wlView.start || wlView.end) ? "所选时段" : "全部时间");
    const qual = agg.qualities || {}, star = agg.stars || {};
    const miniDefs = [
      ["白色", Number(qual.white || 0), "q-white", true],
      ["紫色", Number(qual.purple || 0), "q-purple", true],
      ["金色", Number(qual.gold || 0), "q-gold", true],
      [starIconsHtml(1), Number(star["1"] || 0), "s-star", false],
      [starIconsHtml(2), Number(star["2"] || 0), "s-star", false],
      [starIconsHtml(3), Number(star["3"] || 0), "s-star", false],
      [`<span class="pp-max">MAX</span>`, wlMaxCount(star), "s-max", false],
    ];
    const miniHtml = miniDefs.map(([label, val, cls, plain]) =>
      `<div class="pp-wl-card ${cls}"><div class="pp-wl-card-k">${plain ? esc(label) : label}</div><div class="pp-wl-card-v">${esc(val)}</div></div>`).join("");
    const cardsHtml = agg.list.map((g) => {
      const s = wlSubject(g);
      const art = s.icon
        ? `<span class="pp-wl-art" data-name="${esc(s.name)}"><img src="${esc(iconUrl(s.icon))}" alt=""></span>`
        : `<span class="pp-wl-art" data-name="${esc(s.name)}" style="font-weight:800;font-size:12px;color:var(--muted)">${esc(Array.from(s.name)[0] || "?")}</span>`;
      const nameHtml = s.codexId
        ? `<button type="button" class="pp-wl-item-nm pp-wl-name-link" data-wl-codex="${esc(s.codexId)}" title="点击查看图鉴：${esc(s.name)}">${esc(s.name)}</button>`
        : `<span class="pp-wl-item-nm">${esc(s.name)}</span>`;
      return `<div class="pp-wl-item">
        <div class="pp-wl-item-top">
          <div class="pp-wl-item-art">${art}</div>
          <div class="pp-wl-item-main">
            <div class="pp-wl-item-name" title="${esc(s.name)} ×${esc(g.total)}">${nameHtml}<span class="pp-wl-item-count">×${esc(g.total)}</span></div>
            ${s.category ? `<div class="pp-wl-item-sub">${esc(s.category)}</div>` : ""}
          </div>
        </div>
        <div class="pp-wl-grade-row">${wlGradeCells(g.stars)}</div>
      </div>`;
    }).join("");
    if (!islands.length) {
      modalBodyEl.innerHTML = `<div class="pp-simple"><div class="pp-empty">尚无生物统计记录</div></div>`;
      return;
    }
    const prevPage = modalBodyEl.querySelector(".pp-wl-page");
    const prevPageTop = prevPage ? prevPage.scrollTop : 0;
    modalBodyEl.innerHTML = `<div class="pp-wl-page">
      <div class="pp-wl-bar">
        <label class="pp-wl-field">地区 <select class="pp-wl-select" id="ppWlRegion">${regionOpts}</select></label>
        <label class="pp-wl-field">星球 <select class="pp-wl-select" id="ppWlIsland">${islandOpts}</select></label>
        <label class="pp-wl-field">从 <input type="datetime-local" step="60" class="pp-wl-time" id="ppWlStart" value="${esc(wlView.start || "")}"></label>
        <label class="pp-wl-field">到 <input type="datetime-local" step="60" class="pp-wl-time" id="ppWlEnd" value="${esc(wlView.end || "")}"></label>
        <button type="button" class="pp-btn small${wlView.today ? " active" : ""}" id="ppWlTimeToggle" title="点击在全部时间 / 今日统计之间切换">${wlView.today ? "今日统计" : "全部时间"}</button>
        <button type="button" class="pp-btn small danger pp-wl-del" id="ppWlDelete"${cur ? "" : " disabled"}>删除星球</button>
      </div>
      <div class="pp-wl-cards">
        <div class="pp-wl-card"><div class="pp-wl-card-k">物种数</div><div class="pp-wl-card-v">${esc(agg.species)}</div></div>
        <div class="pp-wl-card"><div class="pp-wl-card-k">个体总数</div><div class="pp-wl-card-v">${esc(agg.total)}</div></div>
        ${miniHtml}
      </div>
      ${cur ? `<div class="pp-wl-current"><b>${esc(cur.name || ("星球 #" + cur.id))}</b>${cur.region ? ` · ${esc(cur.region)}` : ""}<span class="pp-muted"> · ${esc(range)} · ${esc(agg.species)} 种 / ${esc(agg.total)} 只</span></div>` : ""}
      ${cardsHtml ? `<div class="pp-wl-grid">${cardsHtml}</div>` : `<div class="pp-empty">当前范围内暂无观测记录</div>`}
    </div>`;
    const wlPage = modalBodyEl.querySelector(".pp-wl-page");
    if (wlPage && prevPage) wlPage.scrollTop = prevPageTop;
    updateWlGridCols();
    requestAnimationFrame(updateWlGridCols);
    const bind = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
    modalBodyEl.querySelectorAll("[data-wl-codex]").forEach((el) => el.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const id = el.getAttribute("data-wl-codex");
      if (id) jumpToCodex("codex", id);
    }));
    bind("ppWlRegion", "change", (e) => { wlView.region = e.target.value || ""; wlView.island = 0; saveWlState(); loadWildlife(); });
    bind("ppWlIsland", "change", (e) => { wlView.island = Number(e.target.value) || 0; saveWlState(); loadWildlife(); });
    bind("ppWlStart", "change", (e) => {
      wlView.today = false; wlView.start = e.target.value || "";
      if (wlView.start && wlView.end && wlEpoch(wlView.start, 0) > wlEpoch(wlView.end, 59)) { toast("开始时间不能晚于结束时间"); wlView.start = ""; e.target.value = ""; }
      saveWlState(); loadWildlife();
    });
    bind("ppWlEnd", "change", (e) => {
      wlView.today = false; wlView.end = e.target.value || "";
      if (wlView.start && wlView.end && wlEpoch(wlView.start, 0) > wlEpoch(wlView.end, 59)) { toast("结束时间不能早于开始时间"); wlView.end = ""; e.target.value = ""; }
      saveWlState(); loadWildlife();
    });
    bind("ppWlTimeToggle", "click", () => {
      if (wlView.today) {
        wlView.today = false; wlView.start = ""; wlView.end = "";
      } else {
        wlView.today = true; wlView.start = wlFmtLocal(wlTodayStart()); wlView.end = "";
      }
      saveWlState(); loadWildlife();
    });
    bind("ppWlDelete", "click", async () => {
      if (!cur) return;
      const label = cur.name || ("星球 #" + cur.id);
      const confirmed = await ppConfirm({
        title: "删除星球统计",
        message: `删除「${label}」的全部生物统计？此操作不可撤销。`,
        okText: "删除",
        cancelText: "取消",
        danger: true,
      });
      if (!confirmed) return;
      const r = await wlPost({ action: "delete", island: cur.id, revision: d.revision });
      if (r) {
        if (wlView.island === cur.id) wlView.island = 0;
        saveWlState();
        toast("已删除该星球统计");
        loadWildlife();
      }
    });
  }

  // ---------------- achievements (grid + handbook names/stages) ----------------
  const achState = { category: "", onlyUnfinished: false, showHidden: true, pinned: new Set(), search: "", stageView: {} };
  try {
    const raw = JSON.parse(localStorage.getItem("pp-ach-pins") || "[]");
    if (Array.isArray(raw)) achState.pinned = new Set(raw.map(String));
  } catch (_) { }
  function saveAchPins() {
    try {
      localStorage.setItem("pp-ach-pins", JSON.stringify([...achState.pinned]));
      localStorage.setItem("pp-ach-state", JSON.stringify({
        category: achState.category, onlyUnfinished: achState.onlyUnfinished, showHidden: achState.showHidden, search: achState.search,
      }));
    } catch (_) { }
  }
  function openAch() {
    openModal("ach", "足迹成就", "真实名称 / 分类 / 阶段进度 · 支持置顶与筛选");
    renderAch();
    if (!DATA.extras) loadExtras();
  }
  function achModel() {
    const exAch = (DATA.extras && DATA.extras.achievements) || {};
    const exItems = exAch.items || [];
    const exByGroup = new Map();
    for (const it of exItems) exByGroup.set(String(it.group), it);
    const hbAch = (DATA.handbook.achievements) || {};
    const hbGroups = hbAch.groups || {};
    const groups = new Map();
    for (const gid of Object.keys(hbGroups)) groups.set(String(gid), hbGroups[gid]);
    for (const it of exItems) {
      const gid = String(it.group);
      if (!groups.has(gid)) groups.set(gid, { name: it.name || ("成就组 " + gid), description: "", category: it.category || "其他", journey: "", secret: !!it.hidden, stages: [{ number: 1, target: Number(it.target || 1), requirement: "" }] });
    }
    const rows = [];
    for (const [gid, g] of groups) {
      const it = exByGroup.get(gid) || null;
      const done = !!(it && it.done);
      const stages = Array.isArray(g.stages) ? g.stages : [];
      let stageIdx = 0;
      if (stages.length) {
        const rawStep = Number(it && it.step != null ? it.step : 1);
        stageIdx = Math.max(0, Math.min(stages.length - 1, rawStep - 1));
      }
      const st = stages[stageIdx] || {};
      const nextSt = stages[stageIdx + 1] || null;
      const target = Number((it && it.target != null && it.target > 0 ? it.target : st.target) || 1);
      const current = done ? target : Number(it && it.current != null ? it.current : 0);
      rows.push({
        group: Number(gid), key: gid, name: g.name || ("成就组 " + gid), desc: g.description || "",
        category: g.category || "其他", journey: g.journey || "", hidden: !!(g.secret || (it && it.hidden)),
        done, current, target, stages, stageIdx, stageCount: stages.length || 1,
        stageText: st.requirement || "", nextText: nextSt ? (nextSt.requirement || "") : "",
        finishAt: it && it.finish_at ? it.finish_at : 0, rewardTaken: !!(it && it.reward_taken), exItem: it,
      });
    }
    rows.sort((a, b) => a.group - b.group);
    return { rows, categories: hbAch.categories || {}, journeys: hbAch.journeys || {}, exItems };
  }
  let achComposing = false;
  function captureModalFocus() {
    const el = document.activeElement;
    if (!el || !modalBodyEl || !modalBodyEl.contains(el)) return null;
    const out = { id: el.id || "" };
    try {
      if (typeof el.selectionStart === "number") { out.start = el.selectionStart; out.end = el.selectionEnd; }
    } catch (_) { }
    return out.id ? out : null;
  }
  function restoreModalFocus(st) {
    if (!st || !st.id) return;
    const el = $(st.id);
    if (!el || !modalBodyEl || !modalBodyEl.contains(el)) return;
    try {
      el.focus({ preventScroll: true });
      if (st.start != null && typeof el.setSelectionRange === "function") el.setSelectionRange(st.start, st.end);
    } catch (_) { }
  }
  function renderAch() {
    if (modalKey !== "ach") return;
    const focusState = captureModalFocus();
    const m = achModel();
    const all = m.rows;
    const cats = Array.from(new Set(all.map((x) => x.category || "其他"))).sort((x, y) => x.localeCompare(y, "zh-CN"));
    if (achState.category && !cats.includes(achState.category)) achState.category = "";
    const q = achState.search.trim().toLowerCase();
    let list = all.filter((x) => {
      if (achState.category && x.category !== achState.category) return false;
      if (!achState.showHidden && x.hidden) return false;
      if (achState.onlyUnfinished && x.done) return false;
      if (q && !((x.name || "") + " " + (x.category || "") + " " + (x.journey || "") + " " + (x.desc || "") + " " + (x.stageText || "")).toLowerCase().includes(q)) return false;
      return true;
    });
    list.sort((x, y) => {
      const px = achState.pinned.has(x.key) ? 0 : 1;
      const py = achState.pinned.has(y.key) ? 0 : 1;
      if (px !== py) return px - py;
      if (x.done !== y.done) return x.done ? 1 : -1;
      return (x.group - y.group);
    });
    const done = all.filter((x) => x.done).length;
    modalBodyEl.innerHTML = `<div class="pp-simple">
      <div class="pp-toolbar">
        <select id="ppAchCat" class="pp-btn" style="min-width:130px"><option value="">全部类别</option>${cats.map((c) => `<option value="${esc(c)}" ${achState.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <label class="pp-check"><input type="checkbox" id="ppAchUnfinished" ${achState.onlyUnfinished ? "checked" : ""}> 仅未完成</label>
        <label class="pp-check"><input type="checkbox" id="ppAchHidden" ${achState.showHidden ? "checked" : ""}> 显示隐藏成就</label>
        <input id="ppAchSearch" class="pp-search" style="max-width:190px;height:29px" type="search" placeholder="搜索成就…" value="${esc(achState.search)}">
        <span class="pp-muted">完成 ${done} / ${all.length}</span>
      </div>
      <div class="pp-ach-grid">${list.map((x) => {
        const pin = achState.pinned.has(x.key);
        const stages = Array.isArray(x.stages) ? x.stages : [];
        const stageCount = stages.length || 1;
        const maxIdx = Math.max(0, stageCount - 1);
        const defaultIdx = stages.length ? (x.done ? maxIdx : Math.max(0, Math.min(maxIdx, x.stageIdx))) : 0;
        const rawView = achState.stageView[x.key];
        const viewIdx = Math.max(0, Math.min(maxIdx, rawView == null ? defaultIdx : (Number(rawView) || 0)));
        const vst = stages[viewIdx] || {};
        const reqText = String(vst.requirement || "").trim() || (vst.target != null ? `目标进度 ${vst.target}` : "");
        const reward = Number(vst.reward || 0);
        const luca = Number(vst.luca || 0);
        const viewLabel = `第 ${viewIdx + 1} / ${stageCount} 阶`;
        const prog = x.target > 0 ? Math.min(100, Math.round(100 * x.current / x.target)) : (x.done ? 100 : 0);
        const finish = x.finishAt ? fmtTime(x.finishAt * 1000) : "";
        const stageLine = x.done
          ? `全部 ${stageCount} 阶段已完成`
          : (x.stageCount > 1 ? `当前第 ${x.stageIdx + 1} / ${x.stageCount} 阶 · 进度 ${x.current}/${x.target}` : `进度 ${x.current}/${x.target}`);
        const canPrev = viewIdx > 0, canNext = viewIdx < maxIdx;
        return `<div class="pp-ach-row pp-ach-card ${x.done ? "done" : ""} ${x.hidden ? "hidden-ach" : ""}" data-ach-row="${esc(x.key)}">
          <div class="pp-ach-top">
            <div class="pp-ach-name">${esc(x.name)}
              ${x.hidden ? `<span class="pp-badge gold">隐藏</span>` : ""}
              ${x.done ? `<span class="pp-badge ok">已完成</span>` : `<span class="pp-badge">进行中</span>`}
            </div>
            <div class="pp-ach-nav" role="group" aria-label="切换成就阶段">
              <button type="button" class="pp-ach-nav-btn" data-ach-nav="prev" data-ach-key="${esc(x.key)}"${canPrev ? "" : " disabled"} title="上一阶段" aria-label="上一阶段">‹</button>
              <span class="pp-ach-nav-pos" title="当前查看阶段">${esc(viewIdx + 1)}/${esc(stageCount)}</span>
              <button type="button" class="pp-ach-nav-btn" data-ach-nav="next" data-ach-key="${esc(x.key)}"${canNext ? "" : " disabled"} title="下一阶段" aria-label="下一阶段">›</button>
            </div>
          </div>
          <div class="pp-ach-main">
            <div class="pp-ach-sub">${esc(x.category)}${x.journey ? " · " + esc(x.journey) : ""} · ${esc(stageLine)}</div>
            <div class="pp-progress"><i style="width:${prog}%"></i></div>
            ${reqText ? `<div class="pp-ach-req">${stageCount > 1 ? esc(viewLabel) : "条件"}：${linkifyRefsHtml(reqText)}</div>` : ""}
            ${(x.desc && x.desc !== reqText) ? `<div class="pp-ach-desc" title="${esc(x.desc)}">${linkifyRefsHtml(x.desc)}</div>` : ""}
            ${finish ? `<div class="pp-ach-sub">完成于 ${esc(finish)}${x.rewardTaken ? " · 已领奖" : ""}</div>` : ""}
          </div>
          <div class="pp-ach-foot">
            <div class="pp-ach-reward">奖励：${reward > 0 ? `<b>万象徽章 ×${esc(reward)}</b>` : (luca > 0 ? "" : `<span class="pp-muted">暂无奖励数据</span>`)}${luca > 0 ? `${reward > 0 ? ` <span class="pp-ach-reward-sep">·</span> ` : ""}<b class="luca">露卡 ×${esc(luca)}</b>` : ""}</div>
            <div class="pp-ach-actions"><button type="button" class="pp-pin ${pin ? "on" : ""}" data-pin="${esc(x.key)}">${pin ? "已置顶" : "置顶"}</button></div>
          </div>
        </div>`;
      }).join("") || `<div class="pp-empty" style="grid-column:1/-1">没有符合条件的成就</div>`}</div>
      ${all.length ? "" : `<div class="pp-empty">暂无成就数据</div>`}
    </div>`;
    const cat = $("ppAchCat"); if (cat) cat.addEventListener("change", () => { achState.category = cat.value; saveAchPins(); renderAch(); });
    const unf = $("ppAchUnfinished"); if (unf) unf.addEventListener("change", () => { achState.onlyUnfinished = unf.checked; saveAchPins(); renderAch(); });
    const hid = $("ppAchHidden"); if (hid) hid.addEventListener("change", () => { achState.showHidden = hid.checked; saveAchPins(); renderAch(); });
    const srch = $("ppAchSearch");
    if (srch) {
      srch.addEventListener("compositionstart", () => { achComposing = true; });
      srch.addEventListener("compositionend", () => { achComposing = false; achState.search = srch.value || ""; saveAchPins(); renderAch(); });
      srch.addEventListener("input", () => { achState.search = srch.value || ""; saveAchPins(); if (!achComposing) renderAch(); });
    }
    modalBodyEl.querySelectorAll("[data-pin]").forEach((b) => b.addEventListener("click", () => {
      const k = b.getAttribute("data-pin");
      if (achState.pinned.has(k)) achState.pinned.delete(k); else achState.pinned.add(k);
      saveAchPins();
      renderAch();
    }));
    modalBodyEl.querySelectorAll("[data-ach-nav]").forEach((b) => b.addEventListener("click", () => {
      const k = b.getAttribute("data-ach-key");
      const row = all.find((x) => x.key === k);
      if (!row) return;
      const stages = Array.isArray(row.stages) ? row.stages : [];
      const maxIdx = Math.max(0, (stages.length || 1) - 1);
      const defIdx = stages.length ? (row.done ? maxIdx : Math.max(0, Math.min(maxIdx, row.stageIdx))) : 0;
      const cur = achState.stageView[k] == null ? defIdx : Math.max(0, Math.min(maxIdx, Number(achState.stageView[k]) || 0));
      const next = Math.max(0, Math.min(maxIdx, cur + (b.getAttribute("data-ach-nav") === "next" ? 1 : -1)));
      achState.stageView[k] = next;
      const scroller = modalBodyEl ? modalBodyEl.querySelector(".pp-simple") : null;
      const sc = scroller ? scroller.scrollTop : 0;
      renderAch();
      const scroller2 = modalBodyEl ? modalBodyEl.querySelector(".pp-simple") : null;
      if (scroller2) scroller2.scrollTop = sc;
    }));
    restoreModalFocus(focusState);
  }

  // ---------------- weather forecast ----------------
  function normWeatherName(s) {
    return String(s == null ? "" : s).replace(/晴天有云/g, "晴云").replace(/晴天无云/g, "晴天");
  }
  function basicWeatherName(id) {
    if (id == null || id === "") return "—";
    const w = DATA.handbook.weather || {};
    const v = (w.basic_names && w.basic_names[String(id)]) || (w.id_names && w.id_names[String(id)]) ||
      (w.state_names && w.state_names[String(id)]) || (w.mode_names && w.mode_names[String(id)]) || ("天气 #" + id);
    return normWeatherName(v);
  }
  let fcDayIdx = 0;
  const FC_WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const FC_WEATHER_LEVEL = { "晴天": 0.18, "晴云": 0.36, "多云": 0.52, "雨云": 0.68, "小雨": 0.78, "中雨": 0.88, "大雨": 1.0, "小雪": 0.72, "暴雪": 0.96 };
  function fcParseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0) : null;
  }
  function fcDayLabel(d, i) {
    const dt = fcParseDate(d && d.date);
    const md = dt ? `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}` : (d && d.date ? d.date.slice(5) : ("第" + (i + 1) + "天"));
    const wk = dt ? FC_WEEK[dt.getDay()] : "";
    return { md, wk, isToday: i === 0 };
  }
  function fcHourTs(day, h, idx) {
    if (h && h.ts != null && Number(h.ts) > 0) return Number(h.ts);
    const base = fcParseDate(day && day.date);
    if (!base) return 0;
    const clock = h && h.clock_hour != null ? Number(h.clock_hour) : ((idx + 6) % 24);
    const addDays = Math.floor((6 + idx) / 24);
    return Math.floor(new Date(base.getFullYear(), base.getMonth(), base.getDate() + addDays, clock, 0, 0).getTime() / 1000);
  }
  function fcWeatherClass(name) {
    const n = String(name || "");
    if (n.includes("暴雪")) return "w-blizzard";
    if (n.includes("雪")) return "w-snow";
    if (n.includes("大雨") || n.includes("暴雨")) return "w-heavyrain";
    if (n.includes("雨云")) return "w-raincloud";
    if (n.includes("雨")) return "w-rain";
    if (n.includes("晴云")) return "w-partly";
    if (n.includes("晴")) return "w-sunny";
    if (n.includes("云") || n.includes("阴")) return "w-cloud";
    return "w-default";
  }
  function fcArt(name) {
    const n = String(name || "");
    const sun = `<circle cx="44" cy="13" r="8" fill="#ffd45c" stroke="#e7ad35" stroke-width="1.2"/><g stroke="#efb63a" stroke-width="1.8" stroke-linecap="round"><path d="M44 1.5v3M44 21.5v3M32.5 13h3M52.5 13h3M35.8 4.8l2.1 2.1M50.1 19.1l2.1 2.1M52.2 4.8l-2.1 2.1M37.9 19.1l-2.1 2.1"/></g>`;
    const cloud = (fill, stroke) => `<path d="M21 39h35a7.2 7.2 0 0 0 1.2-14.3 11 11 0 0 0-20.2-4.2A10 10 0 0 0 20 26.6 6.4 6.4 0 0 0 21 39z" fill="${fill}" stroke="${stroke}" stroke-width="1.1"/>`;
    const whiteCloud = cloud("#ffffff", "#c7d7e4");
    const grayCloud = cloud("#dfe8ef", "#b8c9d8");
    const darkCloud = cloud("#9fb1c3", "#7d92a7");
    const drops = (xs) => `<g stroke="#4d86bf" stroke-width="2.2" stroke-linecap="round" opacity=".85">${xs.map((x, i) => `<line x1="${x}" y1="${i % 2 ? 42 : 40}" x2="${x - 3}" y2="${i % 2 ? 47 : 45}"/>`).join("")}</g>`;
    const flakes = `<g fill="#eef9ff" stroke="#7db6d9" stroke-width="1"><circle cx="26" cy="43" r="2.3"/><circle cx="37" cy="45" r="2.1"/><circle cx="48" cy="42" r="2.4"/><circle cx="56" cy="34" r="1.6"/></g>`;
    let body = whiteCloud;
    if (n.includes("暴雪")) body = darkCloud + `<g stroke="#6fa9cf" stroke-width="1.5" stroke-linecap="round" opacity=".8"><path d="M8 32h14M6 40h12M18 45h14"/></g>` + flakes;
    else if (n.includes("雪")) body = whiteCloud + flakes;
    else if (n.includes("大雨") || n.includes("暴雨")) body = darkCloud + drops([24, 32, 40, 48, 56]);
    else if (n.includes("中雨")) body = grayCloud + drops([27, 38, 49, 56]);
    else if (n.includes("雨云")) body = darkCloud;
    else if (n.includes("雨")) body = whiteCloud + drops([29, 40, 51]);
    else if (n.includes("晴云")) body = sun + `<path d="M17 39h33a6.8 6.8 0 0 0 1-13.5 10.5 10.5 0 0 0-19.2-4A9.6 9.6 0 0 0 16 26.3 6 6 0 0 0 17 39z" fill="#fff" stroke="#c7d7e4" stroke-width="1.1"/>`;
    else if (n.includes("晴")) body = sun;
    else if (n.includes("云") || n.includes("阴")) body = grayCloud + `<path d="M29 42h25a6 6 0 0 0 1-11.9 9 9 0 0 0-16.5-3.5A8.2 8.2 0 0 0 28 31.5 5 5 0 0 0 29 42z" fill="#ffffff" fill-opacity=".78" stroke="#c7d7e4" stroke-width="1"/>`;
    else body = whiteCloud;
    return `<svg viewBox="0 0 64 48" aria-hidden="true">${body}</svg>`;
  }
  function openForecast() {
    openModal("forecast", "天气预报", "气象钟 · 每日 06:00 更新");
    fcDayIdx = 0;
    renderForecast();
    if (!DATA.extras) loadExtras();
  }
  function renderForecast() {
    if (modalKey !== "forecast") return;
    const f = (DATA.extras && DATA.extras.forecast) || {};
    const w = worldData();
    const rawDays = Array.isArray(f.days) ? f.days.slice(0, 7) : [];
    const days = rawDays.length ? rawDays : (f.today ? [f.today] : []);
    if (!days.length) {
      modalBodyEl.innerHTML = `<div class="pp-simple">
        <div class="pp-forecast-env"><span class="pp-badge ok">当前环境：${esc(envText())}</span></div>
        <div class="pp-fc-section"><div class="pp-fc-title">当前天气</div>
          <div class="pp-hour-grid"><div class="pp-hour-card"><span class="pp-hour-t">天气</span><b>${esc(w.weather_known === false ? "未知" : normWeatherName(w.weather || "—"))}</b></div><div class="pp-hour-card"><span class="pp-hour-t">季节</span><b>${esc(w.season_label || w.season || "—")}</b></div><div class="pp-hour-card"><span class="pp-hour-t">时段</span><b>${esc(w.daypart || "—")}</b></div></div></div>
      </div>`;
      return;
    }
    if (fcDayIdx < 0 || fcDayIdx >= days.length) fcDayIdx = 0;
    const day = days[fcDayIdx] || days[0];
    const hours = Array.isArray(day.hours) ? day.hours.slice(0, 24) : [];
    let snapTs = Number(f.now_ts || 0);
    if (!snapTs) {
      const exAt = String((DATA.extras && DATA.extras.captured_at) || "");
      const parsed = exAt ? Date.parse(exAt) : NaN;
      if (Number.isFinite(parsed)) snapTs = parsed / 1000;
    }
    const nowTs = Number(snapTs || w.game_time || (Date.now() / 1000));
    if (modalTitleEl) {
      modalTitleEl.title = (f.source === "config_calendar" ? "天气：按游戏天气配置与日期推算" : "天气：来自气象钟逐时预报") + " · 每日 06:00 更新";
    }
    const dayTabs = days.map((d, i) => {
      const lb = fcDayLabel(d, i);
      return `<button type="button" class="pp-fc-day${i === fcDayIdx ? " sel" : ""}" data-fc-day="${i}">
        <b>${esc(lb.md)}</b><small>${esc(lb.isToday ? "今天" : lb.wk)}</small>
      </button>`;
    }).join("");
    const cells = hours.map((h, idx) => {
      const ts = fcHourTs(day, h, idx);
      const clock = h && h.clock_hour != null ? Number(h.clock_hour) : ((idx + 6) % 24);
      const hh = pad2(clock);
      const past = ts > 0 && (ts + 3600 <= nowTs);
      const current = ts > 0 && ts <= nowTs && nowTs < ts + 3600;
      const nm = basicWeatherName(h.basic_type != null ? h.basic_type : (h.id != null ? h.id : "")) || normWeatherName(h.name || "—");
      const cls = "pp-fc-cell " + fcWeatherClass(nm) + (past ? " past" : "") + (current ? " current" : "");
      const wind = Number(h.wind_speed || 0) > 0 ? `<small class="pp-fc-wind">风 ${esc(h.wind_speed)} 级</small>` : "";
      const curTag = current ? `<em class="pp-fc-now">当前</em>` : "";
      return `<div class="${cls}" title="${esc(h.date || day.date || "")} ${hh}:00–${hh}:59">
        <span class="pp-fc-art" aria-hidden="true">${fcArt(nm)}</span>
        <div class="pp-fc-cell-top"><span class="pp-fc-time">${hh}:00–${hh}:59</span>${curTag}</div>
        <b class="pp-fc-weather">${esc(nm)}</b>
        ${wind}
      </div>`;
    }).join("");
    const dt = fcParseDate(day.date);
    const selMd = dt ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} · ${FC_WEEK[dt.getDay()]}` : (day.date || "—");
    modalBodyEl.innerHTML = `<div class="pp-simple pp-fc-page">
      <div class="pp-forecast-env"><span class="pp-badge ok">当前环境：${esc(envText())}</span><span class="pp-fc-seldate">${esc(selMd)}</span></div>
      <div class="pp-fc-days" role="tablist">${dayTabs}</div>
      <div class="pp-fc-stage">
        <div class="pp-fc-grid">${cells || `<div class="pp-empty">该日逐时天气数据为空</div>`}</div>
      </div>
    </div>`;
    modalBodyEl.querySelectorAll("[data-fc-day]").forEach((btn) => btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-fc-day"));
      if (isFinite(idx)) { fcDayIdx = idx; renderForecast(); }
    }));
  }

  // ---------------- about / logs ----------------
  function openAbout() {
    const ver = (typeof APP_VERSION !== "undefined" && APP_VERSION) ? APP_VERSION : "v1.1.2-6";
    openModal("about", "关于", "项目信息、参考来源与免责声明");
    modalBodyEl.innerHTML = `<div class="pp-simple pp-about">
      <div class="pp-about-head">
        <div class="pp-about-logo">星</div>
        <div>
          <div class="pp-about-title">星布谷地 · 资源地图</div>
          <div class="pp-about-sub">本地重构版 · 版本 ${esc(ver)} · 本地数据工具</div>
        </div>
      </div>
      <section class="pp-about-card">
        <h3>项目说明</h3>
        <p>本工具在本机地图上展示角色、生物、采集物、设施与万象收藏进度，并提供万象收藏查询、生物统计、友邻档案、足迹成就、天气预报与商店信息等辅助功能。</p>
        <p>数据仅在 <b>127.0.0.1</b> 本机服务与内置窗口之间传输，不上传云端；玩家名称与 UID 仅在本机显示，并可在侧栏逐个隐藏。</p>
      </section>
      <section class="pp-about-card">
        <h3>数据与资源参考</h3>
        <ul>
          <li>游戏内实时资源、配置名称、地形/图标/模型数据：来自本机游戏数据与游戏资源整理。</li>
          <li>图鉴与菜谱静态结构、出现条件参考：公开项目 <b>CozyGameData</b>（live_1.0）及 Petit Star / 星布谷地社区整理资料。</li>
          <li>图鉴补充数据与图标校对参考：<b>planet_wiki-jesongit</b> 公开 Wiki 数据。</li>
          <li>3D 渲染：Three.js（MIT License）；本地服务运行时：Python、Pillow、numpy。</li>
        </ul>
      </section>
      <section class="pp-about-card">
        <h3>免责声明</h3>
        <ul>
          <li>本项目是独立的非官方辅助工具，与游戏官方及其关联方无任何关系，未获得官方认可、赞助或授权。</li>
          <li>游戏名称、图标、模型、文本等素材版权归游戏及其权利人所有；本工具仅用于个人学习、非商业研究与本地辅助显示。</li>
          <li>工具按“现状”提供，不对数据完整性、时效性或使用后果作任何保证；请遵守游戏用户协议与相关法律法规。</li>
          <li>本项目免费开放、源码公开，禁止任何形式的付费售卖或商业分发。</li>
        </ul>
      </section>
    </div>`;
  }
  async function loadLogsInto(el) {
    if (!el) return;
    el.textContent = "加载中…";
    const j = await jget("/api/log?ts=" + Date.now());
    if (!j || !j.ok) { el.textContent = "日志不可用（本地服务未连接）"; return; }
    const text = String(j.text || "");
    if (!text.trim()) { el.textContent = (j.exists === false ? "尚未生成日志文件：state/launcher.log" : "日志为空"); return; }
    const lines = text.split(/\r?\n/).filter((x) => x !== "");
    el.textContent = lines.slice(-600).join("\n");
    el.scrollTop = el.scrollHeight;
  }
  function openLogs() {
    openModal("logs", "查看日志", "state/launcher.log · 最近 600 行");
    modalBodyEl.innerHTML = `<div class="pp-log-page">
      <div class="pp-log-bar">
        <button type="button" class="pp-btn small ghost" id="ppLogCopy">复制全部</button>
        <span class="pp-muted">日志位于程序目录的 state/launcher.log</span>
      </div>
      <pre class="pp-log" id="ppLogPre"></pre>
    </div>`;
    const pre = $("ppLogPre");
    const cp = $("ppLogCopy"); if (cp) cp.addEventListener("click", () => {
      const txt = pre ? pre.textContent : "";
      if (!txt) { toast("暂无日志可复制"); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => toast("已复制日志"), () => toast("复制失败"));
      } else {
        const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); toast("已复制日志"); } catch (_) { toast("复制失败"); }
        ta.remove();
      }
    });
    loadLogsInto(pre);
  }

  // ---------------- JSON data export ----------------
  const EXPORT_ITEMS = [
    { key: "codex", label: "图鉴", desc: "仅含解锁状态与最高解锁星级" },
    { key: "recipes", label: "菜谱", desc: "解锁状态与熟练度等级" },
    { key: "bag", label: "背包", desc: "全部背包物品及星级/炫彩数量" },
    { key: "achievements", label: "成就", desc: "成就名、进度与完成情况" },
    { key: "friends", label: "友邻", desc: "友邻亲密度与今日状态" },
    { key: "shop", label: "商店", desc: "格连商店与络米电视购分区、限购及价格" },
  ];
  let exportSel = null;
  function loadExportSelection() {
    if (exportSel) return exportSel;
    exportSel = new Set(EXPORT_ITEMS.map((x) => x.key));
    try {
      const raw = JSON.parse(localStorage.getItem("pp-export-selection") || "null");
      if (Array.isArray(raw)) {
        const valid = new Set(EXPORT_ITEMS.map((x) => x.key));
        exportSel = new Set(raw.map(String).filter((k) => valid.has(k)));
      }
    } catch (_) { }
    return exportSel;
  }
  function saveExportSelection() {
    try { localStorage.setItem("pp-export-selection", JSON.stringify(Array.from(loadExportSelection()))); } catch (_) { }
  }
  function exportCodexData() {
    const entries = codexEntries().map((e) => {
      const id = String(e.config_id);
      const maxStars = codexStars(id);
      return { config_id: id, name: e.name || "", unlocked: maxStars > 0, max_stars: maxStars };
    });
    return { total: entries.length, unlocked: entries.filter((x) => x.unlocked).length, entries };
  }
  function exportRecipesData() {
    const entries = recipeEntries().map((e) => {
      const id = String(e.id);
      const p = recipeProficiency(id);
      return {
        id, name: e.name || "", unlocked: recipeUnlocked(id),
        proficiency: p.prof, proficiency_level: p.full ? "MAX" : p.tier,
      };
    });
    return { total: entries.length, unlocked: entries.filter((x) => x.unlocked).length, entries };
  }
  function exportBagData() {
    const ex = DATA.extras || {};
    const inv = ex.bag_inventory || {}, stars = ex.bag_stars || {}, mv = ex.bag_max_variants || {};
    const ids = Array.from(new Set([...Object.keys(inv), ...Object.keys(stars), ...Object.keys(mv)]));
    const entries = ids.map((id) => {
      const bs = bagStarsForCfg(id);
      return {
        config_id: String(id), name: itemName(id) || "",
        count: Number(inv[id] || 0),
        stars: { "1": bs[1], "2": bs[2], "3": bs[3], "4": bs[4] },
        max_variants: Number(mv[id] || 0),
      };
    }).filter((x) => x.count > 0 || x.max_variants > 0 || Object.keys(x.stars).some((k) => x.stars[k] > 0))
      .sort((a, b) => Number(a.config_id) - Number(b.config_id));
    const total = entries.reduce((s, x) => s + (x.count || 0), 0);
    return { total_count: total, total_kinds: entries.length, entries };
  }
  function exportAchievementsData() {
    const m = achModel();
    const exAch = (DATA.extras && DATA.extras.achievements) || {};
    const entries = m.rows.map((r) => ({
      id: r.key, name: r.name, category: r.category,
      progress: r.current, target: r.target, completed: !!r.done,
      current_stage: r.stageIdx + 1, total_stages: r.stageCount,
    }));
    return {
      available: exAch.available !== false,
      completed_count: entries.filter((x) => x.completed).length,
      total: entries.length, entries,
    };
  }
  function exportFriendsData() {
    const ex = DATA.extras || {};
    const npc = ex.npc || {};
    const m = npcModel();
    const entries = m.liveRows.map((r) => {
      const n = r.n || {};
      const prof = r.prof || {};
      return {
        id: String(r.id), name: npcName(r.id, n.name || prof.name),
        level: n.level, favour: n.favour,
        chatted_today: !!n.chatted_today, gifted_today: !!n.gifted_today,
        today_talk_count: n.today_talk_count, gift_records: n.gift_records || 0,
        settled: n.settled, settled_days: n.settled_days,
        first_meet_at: n.first_meet_at || "", first_land_at: n.first_land_at || "",
        invitation_count: n.invitation_count, top_travel_partner_count: n.top_travel_partner_count,
        star_express_finish_count: n.star_express_finish_count,
        favor_level_reach: n.favor_level_reach || [], labels: n.labels || [],
      };
    });
    return {
      captured_at: npc.captured_at || ex.captured_at || "", day_key: npc.day_key || ex.day_key || "",
      companion_available: !!npc.companion_available, settled_count: npc.settled_count, settle_cap: npc.settle_cap,
      entries,
    };
  }
  function exportShopData() {
    const ex = DATA.extras || {};
    const shop = ex.shop || {};
    const gelian = (shop.items || []).map((it) => {
      const name = itemName(it.id) || it.name || ("物品 #" + it.id);
      const stock = Number(it.stock);
      const unlimited = stock >= 2000000000;
      const merged = Object.assign({}, it, { name });
      return {
        config_id: String(it.id), name, price: it.price, amount: it.amount != null ? it.amount : 1,
        stock: Number.isFinite(stock) ? stock : null, unlimited,
        limit_text: unlimited ? "不限购" : (Number.isFinite(stock) ? `库存 ${stock}` : "未知"),
        discount: it.discount != null ? it.discount : 100,
        is_memo: shopItemIsMemo(merged), is_seed: shopItemIsSeed(merged),
      };
    });
    const glMemo = gelian.filter((x) => x.is_memo);
    const glSeed = gelian.filter((x) => !x.is_memo && x.is_seed);
    const glNormal = gelian.filter((x) => !x.is_memo && !x.is_seed);
    const tvSections = tvPages().map((pg, pi) => {
      const pid = Number(pg.page_id != null ? pg.page_id : pi + 1);
      const items = (pg.goods || []).map((g) => {
        const limit = Number(g.limit || 0), sold = Number(g.sold || 0);
        const remaining = limit > 0 ? Math.max(0, limit - sold) : null;
        return {
          config_id: String(g.config_id), name: itemName(g.config_id) || ("商品 #" + g.config_id),
          price: g.price, limit, sold, remaining, unlimited: limit <= 0,
          sold_out: limit > 0 && sold >= limit,
          limit_text: limit > 0 ? `限购 ${remaining}/${limit}` : "不限购",
          bag_limit: Number(g.bag_limit || 0),
        };
      });
      return { page_id: pid, name: TV_PAGE_LABEL[pid] || (`第 ${pid} 页`), items };
    });
    return {
      day_key: shop.day_key || ((ex.tv_shop || {}).day_key) || "",
      stores: [
        {
          name: "格连商店",
          sections: [
            { name: "备忘所需", items: glMemo },
            { name: "缤纷园艺", items: glSeed },
            { name: "其他商品", items: glNormal },
          ],
        },
        { name: "络米电视购", sections: tvSections },
      ],
    };
  }
  const EXPORT_BUILDERS = {
    codex: exportCodexData, recipes: exportRecipesData, bag: exportBagData,
    achievements: exportAchievementsData, friends: exportFriendsData, shop: exportShopData,
  };
  async function exportSelectedJson() {
    const sel = loadExportSelection();
    const keys = EXPORT_ITEMS.map((x) => x.key).filter((k) => sel.has(k));
    if (!keys.length) { toast("请先选择要导出的数据"); return; }
    const needsCollection = keys.includes("codex") || keys.includes("recipes");
    const btn = $("ppSetExportJson");
    if (btn) { btn.disabled = true; btn.textContent = "正在整理…"; }
    try {
      if (!DATA.loaded) await loadStatic();
      if (needsCollection) {
        const ok = await ensureCollectionLoaded();
        if (!ok || !DATA.loaded) throw new Error("图鉴/菜谱数据尚未加载完成，请稍后重试");
      }
      await Promise.all([loadStarsAndVariants(), loadExtras()]);
      const out = {};
      for (const k of keys) out[k] = EXPORT_BUILDERS[k]();
      const payload = { version: 1, exported_at: new Date().toISOString(), data: out };
      const text = JSON.stringify(payload, null, 2);
      const d = new Date();
      const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
      const fn = `PetitPlanet-data-${stamp}${keys.length === 1 ? "-" + keys[0] : ""}.json`;
      if (hasHost()) {
        postHost({ type: "exportJson", content: text, filename: fn });
        toast("请在保存对话框中选择导出位置…");
      } else {
        const url = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
        const a = document.createElement("a"); a.href = url; a.download = fn; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast(`已导出 ${keys.length} 项数据为 JSON`);
      }
    } catch (err) {
      toast("导出失败：" + (err && err.message ? err.message : err));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "导出所选 JSON"; }
    }
  }

  // ---------------- inline settings ----------------
  function updateCurrentVersion() {
    const app = DATA.appSettings || {};
    if (app.version) return String(app.version);
    if (DATA.updateState && DATA.updateState.current_version) return String(DATA.updateState.current_version);
    return (typeof APP_VERSION !== "undefined" && APP_VERSION) ? String(APP_VERSION) : "MaoDieHH";
  }
  function autoUpdateEnabled() {
    const app = DATA.appSettings || {};
    if (app.autoCheckUpdate != null) return !!app.autoCheckUpdate;
    try { return localStorage.getItem("pp-auto-check-update") === "1"; } catch (_) { return false; }
  }
  function updateStatusText() {
    const st = DATA.updateState, ui = DATA.updateUi || {};
    if (ui.error) return ui.error;
    if (ui.message) return ui.message;
    if (ui.preparing) return "正在下载补丁包并准备更新…";
    if (ui.checking) return "正在检查更新…";
    if (!st) return "尚未检查更新";
    if (!st.ok) return "检查更新失败，请稍后重试";
    if (!st.has_update) return "当前已是最新版本";
    if (!st.can_install) return `发现新版本 ${st.latest_version}，但暂无可用的更新包`;
    return `发现新版本 ${st.latest_version}（当前 ${st.current_version || updateCurrentVersion()}）`;
  }
  function renderUpdatePanel() {
    if (modalKey !== "settings") return;
    const st = DATA.updateState, ui = DATA.updateUi || {};
    const cur = $("ppUpdateCurrent");
    if (cur) cur.textContent = updateCurrentVersion();
    const status = $("ppUpdateStatus");
    if (status) {
      status.textContent = updateStatusText();
      status.classList.toggle("error", !!(ui.error || (st && st.ok === false)));
      status.classList.toggle("ok", !!(st && st.ok && !st.has_update && !ui.checking && !ui.preparing && !ui.error));
    }
    const checkBtn = $("ppSetCheckUpdate");
    if (checkBtn) {
      checkBtn.disabled = !!(ui.checking || ui.preparing || ui.applying);
      checkBtn.textContent = ui.checking ? "检查中…" : "检查更新";
    }
    const instBtn = $("ppSetInstallUpdate");
    if (instBtn) {
      const show = !!(st && st.ok && st.has_update && st.can_install);
      instBtn.hidden = !show;
      instBtn.disabled = !!(ui.checking || ui.preparing || ui.applying);
      instBtn.textContent = ui.applying ? "正在应用更新…" : (ui.preparing ? "正在下载…" : `下载并更新 ${st && st.latest_version ? st.latest_version : ""}`.trim());
    }
    const auto = $("ppSetAutoUpdate");
    if (auto) auto.checked = autoUpdateEnabled();
  }
  async function checkForUpdates(force, silent) {
    if (DATA._updateCheckPromise) return DATA._updateCheckPromise;
    DATA.updateUi = Object.assign({}, DATA.updateUi, { checking: true, error: "", message: "" });
    renderUpdatePanel();
    const p = (async () => {
      try {
        const res = await fetch("/api/update/check" + (force ? "?force=1" : ""), { cache: "no-store" });
        let j = null;
        try { j = await res.json(); } catch (_) { }
        if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || ("HTTP " + res.status));
        DATA.updateState = j;
        DATA.updateUi = Object.assign({}, DATA.updateUi, { checking: false, error: "", message: "" });
        if (!silent) toast(j.has_update ? `发现新版本 ${j.latest_version}` : "当前已是最新版本");
        else if (j.has_update) toast(`发现新版本 ${j.latest_version}，可在设置中更新`);
      } catch (e) {
        DATA.updateUi = Object.assign({}, DATA.updateUi, { checking: false, error: "检查更新失败：" + (e && e.message ? e.message : "网络错误") });
      } finally {
        DATA._updateCheckPromise = null;
        renderUpdatePanel();
      }
      return DATA.updateState;
    })();
    DATA._updateCheckPromise = p;
    return p;
  }
  async function prepareUpdate() {
    const st = DATA.updateState;
    if (!st || !st.ok || !st.has_update || !st.can_install || DATA.updateUi.preparing || DATA.updateUi.applying) return;
    DATA.updateUi = Object.assign({}, DATA.updateUi, { preparing: true, error: "", message: "正在下载补丁包…" });
    renderUpdatePanel();
    try {
      const res = await fetch("/api/update/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PetitPlanet-Action": "1" },
        body: JSON.stringify({ version: st.latest_version }),
      });
      let j = null;
      try { j = await res.json(); } catch (_) { }
      if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || ("HTTP " + res.status));
      if (hasHost()) {
        DATA.updateUi = Object.assign({}, DATA.updateUi, { preparing: false, applying: true, error: "", message: "正在替换文件并重新启动软件…" });
        renderUpdatePanel();
        postHost({ type: "installUpdate", version: j.version });
      } else {
        DATA.updateUi = Object.assign({}, DATA.updateUi, { preparing: false, message: "补丁包已下载并解压；请在启动器内点击更新以自动替换并重启。" });
        renderUpdatePanel();
      }
    } catch (e) {
      DATA.updateUi = Object.assign({}, DATA.updateUi, { preparing: false, error: "更新失败：" + (e && e.message ? e.message : "未知错误"), message: "" });
      renderUpdatePanel();
    }
  }
  window.ppUpdateApplying = function (version) {
    DATA.updateUi = Object.assign({}, DATA.updateUi, { applying: true, preparing: false, error: "", message: `正在替换文件并重新启动${version ? "到 " + version : ""}…` });
    renderUpdatePanel();
  };
  window.ppUpdateFailed = function (message) {
    DATA.updateUi = Object.assign({}, DATA.updateUi, { applying: false, preparing: false, message: "", error: "更新失败：" + (message || "未知错误") });
    renderUpdatePanel();
  };
  function maybeAutoCheckUpdate() {
    if (!autoUpdateEnabled() || DATA._autoUpdateChecked) return;
    DATA._autoUpdateChecked = true;
    checkForUpdates(false, true);
  }
  function openSettings() {
    openModal("settings", "设置", "外观、地图显示、导出与快捷键 · 自动保存");
    renderSettings();
    postHost({ type: "requestAppSettings" });
  }
  function currentUiSettings() {
    let base = {};
    try { if (typeof window.getUiSettings === "function") base = window.getUiSettings() || {}; } catch (_) { }
    return Object.assign({
      mouseMode: "native", autoInterval: 10, labels: true,
      altHideQuality: false, altHideRainbow: false, altHideUncollected: false,
      bioIconScale: 100, showCraftableMark: !!DATA.ui.showCraftableMark,
    }, base, { showCraftableMark: !!DATA.ui.showCraftableMark });
  }
  function renderSettings() {
    if (modalKey !== "settings") return;
    const ui = currentUiSettings();
    const app = DATA.appSettings || {};
    const theme = app.theme || (document.documentElement.dataset.theme === "dark" ? "dark" : (DATA.theme || "light"));
    const hkCap = app.hotkeyCapture != null ? app.hotkeyCapture : (app.hotkey_capture != null ? app.hotkey_capture : "");
    const hkAuto = app.hotkeyToggleAuto != null ? app.hotkeyToggleAuto : (app.hotkey_toggle_auto != null ? app.hotkey_toggle_auto : "");
    const expSel = loadExportSelection();
    const exportHtml = EXPORT_ITEMS.map((it) => `<label class="pp-export-item" title="${esc(it.desc)}"><input type="checkbox" data-export-key="${esc(it.key)}" ${expSel.has(it.key) ? "checked" : ""}><span class="pp-export-text"><b>${esc(it.label)}</b><small>${esc(it.desc)}</small></span></label>`).join("");
    const accentBtnHtml = ACCENT_PRESETS.map((p) => `<button type="button" class="pp-accent-btn${accentState.preset === p.id ? " sel" : ""}" data-accent-preset="${esc(p.id)}" aria-pressed="${accentState.preset === p.id ? "true" : "false"}"><i data-accent-dot></i><span>${esc(p.label)}</span></button>`).join("")
      + `<button type="button" class="pp-accent-btn${accentState.preset === "custom" ? " sel" : ""}" data-accent-preset="custom" aria-pressed="${accentState.preset === "custom" ? "true" : "false"}"><i data-accent-dot></i><span>自定义</span></button>`;
    const autoCheck = autoUpdateEnabled();
    modalBodyEl.innerHTML = `<div class="pp-simple pp-settings">
      <div class="pp-set-grid">
        <div class="pp-set-col">
        <section class="pp-set-card">
          <div class="pp-set-title">抓取与快捷键</div>
          <label class="pp-set-row"><span>自动抓取间隔（秒）</span><input id="ppSetInterval" class="pp-set-input" type="number" min="5" max="60" value="${esc(ui.autoInterval)}"></label>
          <label class="pp-set-row"><span>单次抓取快捷键</span><input id="ppSetHotkeyCap" class="pp-set-input" type="text" value="${esc(hkCap)}" placeholder="Ctrl+Shift+F8"></label>
          <label class="pp-set-row"><span>持续抓取快捷键</span><input id="ppSetHotkeyAuto" class="pp-set-input" type="text" value="${esc(hkAuto)}" placeholder="Ctrl+Shift+F9"></label>
          <div class="pp-set-title" style="margin-top:14px">外观</div>
          <label class="pp-set-row"><span>主题</span><select id="ppSetTheme" class="pp-set-input"><option value="light" ${theme === "light" ? "selected" : ""}>浅色</option><option value="dark" ${theme === "dark" ? "selected" : ""}>深色</option></select></label>
          <div class="pp-set-colorrow"><span>主题色</span><span class="pp-accent-current" id="ppAccentCurrent"><i></i><em>—</em></span></div>
          <div class="pp-accent-grid" role="group" aria-label="主题色">${accentBtnHtml}</div>
          <label class="pp-set-row" style="margin-top:10px"><span>鼠标模式</span><select id="ppSetMouse" class="pp-set-input"><option value="native" ${ui.mouseMode === "native" ? "selected" : ""}>原生</option><option value="game" ${ui.mouseMode === "game" ? "selected" : ""}>游戏</option></select></label>
        </section>
        <section class="pp-set-card pp-update-card">
          <div class="pp-set-title pp-update-head"><span>更新检查</span><em id="ppUpdateCurrent" title="当前版本">${esc(updateCurrentVersion())}</em></div>
          <label class="pp-set-check"><input id="ppSetAutoUpdate" type="checkbox" ${autoCheck ? "checked" : ""}> 启动时自动检查更新</label>
          <div class="pp-update-row">
            <div class="pp-update-actions">
              <button type="button" class="pp-btn" id="ppSetCheckUpdate">检查更新</button>
              <button type="button" class="pp-btn primary" id="ppSetInstallUpdate" hidden>下载并更新</button>
            </div>
            <div class="pp-update-status" id="ppUpdateStatus">尚未检查更新</div>
          </div>
        </section>
        </div>
        <div class="pp-set-col">
        <section class="pp-set-card">
          <div class="pp-set-title">地图与显示</div>
          <label class="pp-set-row"><span>生物图标大小 <em id="ppSetScaleValue">${esc(ui.bioIconScale)}%</em></span><input id="ppSetScale" class="pp-set-range" type="range" min="40" max="125" step="5" value="${esc(ui.bioIconScale)}"></label>
          <label class="pp-set-check"><input id="ppSetLabels" type="checkbox" ${ui.labels ? "checked" : ""}> 显示地图标签</label>
          <label class="pp-set-check"><input id="ppSetCraftMark" type="checkbox" ${ui.showCraftableMark ? "checked" : ""}> 未解锁菜谱材料足够时显示问号标记</label>
          <label class="pp-set-check"><input id="ppSetAltQ" type="checkbox" ${ui.altHideQuality ? "checked" : ""}> 隐藏品质标记</label>
          <label class="pp-set-check"><input id="ppSetAltR" type="checkbox" ${ui.altHideRainbow ? "checked" : ""}> 隐藏炫彩标记</label>
          <label class="pp-set-check"><input id="ppSetAltU" type="checkbox" ${ui.altHideUncollected ? "checked" : ""}> 隐藏未收集标记</label>
          <div class="pp-set-actions">
            <button type="button" class="pp-btn" id="ppSetExport">导出地图 PNG</button>
            <button type="button" class="pp-btn ghost" id="ppSetReset">恢复默认</button>
            <button type="button" class="pp-btn ghost" id="ppSetAbout">关于</button>
            <button type="button" class="pp-btn ghost" id="ppSetLog">查看日志</button>
          </div>
        </section>
        <section class="pp-set-card pp-export-card">
          <div class="pp-set-title pp-export-head"><span>数据导出</span><em id="ppSetExportCount"></em></div>
          <div class="pp-export-grid" id="ppSetExportGrid">${exportHtml}</div>
          <div class="pp-export-actions">
            <button type="button" class="pp-btn small ghost" id="ppSetExportAll">全选</button>
            <button type="button" class="pp-btn small ghost" id="ppSetExportNone">清空</button>
            <button type="button" class="pp-btn small primary" id="ppSetExportJson">导出所选 JSON</button>
          </div>
        </section>
        </div>
      </div>

    </div>`;
    const updateExportSummary = () => {
      const sel = loadExportSelection();
      const n = EXPORT_ITEMS.filter((x) => sel.has(x.key)).length;
      const el = $("ppSetExportCount");
      if (el) el.textContent = `已选 ${n} / ${EXPORT_ITEMS.length}`;
    };
    updateExportSummary();
    const vals = () => ({
      mouseMode: $("ppSetMouse").value,
      autoInterval: Math.max(5, Math.min(60, Math.round(Number($("ppSetInterval").value) || 10))),
      labels: $("ppSetLabels").checked,
      altHideQuality: $("ppSetAltQ").checked,
      altHideRainbow: $("ppSetAltR").checked,
      altHideUncollected: $("ppSetAltU").checked,
      bioIconScale: Math.max(40, Math.min(125, Math.round(Number($("ppSetScale").value) || 100))),
      showCraftableMark: $("ppSetCraftMark").checked,
    });
    const pushUi = () => {
      const v = vals();
      DATA.ui.showCraftableMark = !!v.showCraftableMark;
      try { localStorage.setItem("pp-show-craftable", v.showCraftableMark ? "1" : "0"); } catch (_) { }
      const merged = Object.assign({}, currentUiSettings(), v, { showCraftableMark: v.showCraftableMark });
      try { if (typeof window.applyUiSettings === "function") window.applyUiSettings(merged); } catch (_) { }
      if (typeof postUiSettings === "function") postUiSettings();
      postHost({ type: "uiSettings", settings: merged });
      if (modalKey === "cr") renderCRGrid();
      const sv = $("ppSetScaleValue"); if (sv) sv.textContent = v.bioIconScale + "%";
    };
    const pushApp = () => {
      const th = $("ppSetTheme").value === "dark" ? "dark" : "light";
      const autoCheckVal = !!($("ppSetAutoUpdate") && $("ppSetAutoUpdate").checked);
      try { localStorage.setItem("pp-auto-check-update", autoCheckVal ? "1" : "0"); } catch (_) { }
      const s = {
        theme: th,
        hotkeyCapture: ($("ppSetHotkeyCap").value || "").trim(),
        hotkeyToggleAuto: ($("ppSetHotkeyAuto").value || "").trim(),
        accentPreset: accentState.preset,
        accentCustom: accentState.custom,
        autoCheckUpdate: autoCheckVal,
      };
      DATA.appSettings = Object.assign({}, DATA.appSettings || {}, s);
      if (document.documentElement.dataset.theme !== th && typeof applyTheme === "function") {
        try { applyTheme(th, true, false); } catch (_) { }
      }
      applyAccentColor();
      postHost({ type: "saveAppSettings", settings: s });
    };
    ["ppSetMouse", "ppSetInterval", "ppSetLabels", "ppSetAltQ", "ppSetAltR", "ppSetAltU", "ppSetScale"].forEach((id) => {
      const el = $(id); if (el) el.addEventListener("change", pushUi);
    });
    const sc = $("ppSetScale"); if (sc) sc.addEventListener("input", () => { const sv = $("ppSetScaleValue"); if (sv) sv.textContent = sc.value + "%"; });
    const cm = $("ppSetCraftMark"); if (cm) cm.addEventListener("change", pushUi);
    ["ppSetTheme", "ppSetHotkeyCap", "ppSetHotkeyAuto"].forEach((id) => {
      const el = $(id); if (el) el.addEventListener("change", pushApp);
    });
    modalBodyEl.querySelectorAll("[data-accent-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-accent-preset");
        if (id === "custom") {
          const initial = accentState.preset === "custom" ? accentState.custom : resolvedAccentHex();
          openAccentRgbPicker(initial, (hex) => {
            setAccentState("custom", hex);
            pushApp();
            toast(`主题色已更新：${hex}`);
          });
          return;
        }
        setAccentState(id, accentState.custom);
        pushApp();
      });
    });
    $("ppSetExport").addEventListener("click", () => { closeModal(); exportMapPng(); });
    $("ppSetAbout").addEventListener("click", openAbout);
    $("ppSetLog").addEventListener("click", openLogs);
    const autoUpdateCb = $("ppSetAutoUpdate");
    if (autoUpdateCb) autoUpdateCb.addEventListener("change", () => {
      DATA._autoUpdateChecked = false;
      pushApp();
      if (autoUpdateCb.checked) {
        DATA._autoUpdateChecked = true;
        checkForUpdates(false, true);
      }
    });
    const checkUpdateBtn = $("ppSetCheckUpdate");
    if (checkUpdateBtn) checkUpdateBtn.addEventListener("click", () => checkForUpdates(true, false));
    const installUpdateBtn = $("ppSetInstallUpdate");
    if (installUpdateBtn) installUpdateBtn.addEventListener("click", prepareUpdate);
    modalBodyEl.querySelectorAll("input[data-export-key]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const sel = loadExportSelection();
        const k = cb.getAttribute("data-export-key");
        if (cb.checked) sel.add(k); else sel.delete(k);
        saveExportSelection();
        updateExportSummary();
      });
    });
    $("ppSetExportAll").addEventListener("click", () => {
      const sel = loadExportSelection(); sel.clear();
      EXPORT_ITEMS.forEach((x) => sel.add(x.key));
      saveExportSelection();
      modalBodyEl.querySelectorAll("input[data-export-key]").forEach((cb) => { cb.checked = true; });
      updateExportSummary();
    });
    $("ppSetExportNone").addEventListener("click", () => {
      const sel = loadExportSelection(); sel.clear();
      saveExportSelection();
      modalBodyEl.querySelectorAll("input[data-export-key]").forEach((cb) => { cb.checked = false; });
      updateExportSummary();
    });
    $("ppSetExportJson").addEventListener("click", exportSelectedJson);
    $("ppSetReset").addEventListener("click", () => {
      $("ppSetInterval").value = 10; $("ppSetMouse").value = "native"; $("ppSetTheme").value = "light";
      $("ppSetLabels").checked = true; $("ppSetCraftMark").checked = true;
      $("ppSetAltQ").checked = false; $("ppSetAltR").checked = false; $("ppSetAltU").checked = false;
      $("ppSetScale").value = 100; $("ppSetScaleValue").textContent = "100%";
      $("ppSetHotkeyCap").value = "Ctrl+Shift+F8"; $("ppSetHotkeyAuto").value = "Ctrl+Shift+F9";
      if ($("ppSetAutoUpdate")) $("ppSetAutoUpdate").checked = false;
      DATA._autoUpdateChecked = false;
      setAccentState("green", ACCENT_CUSTOM_FALLBACK);
      pushUi(); pushApp(); toast("已恢复默认设置");
    });
    applyAccentColor();
    renderUpdatePanel();
    maybeAutoCheckUpdate();
  }

  // ---------------- UI settings bridge ----------------
  function installUiSettingsHook() {
    const origApply = window.applyUiSettings;
    window.applyUiSettings = function (s) {
      if (s && s.showCraftableMark != null) {
        const v = !!s.showCraftableMark;
        if (DATA.ui.showCraftableMark !== v) {
          DATA.ui.showCraftableMark = v;
          try { localStorage.setItem("pp-show-craftable", v ? "1" : "0"); } catch (_) { }
          if (modalKey === "cr") renderCRGrid();
        }
      }
      if (typeof origApply === "function") return origApply.apply(this, arguments);
    };
    const origGet = window.getUiSettings;
    window.getUiSettings = function () {
      const base = typeof origGet === "function" ? (origGet.apply(this, arguments) || {}) : {};
      base.showCraftableMark = !!DATA.ui.showCraftableMark;
      return base;
    };
  }
  // Composite currently visible map canvases, crop to non-background pixels
  // with a safety margin, then send the PNG to the WPF host for saving.
  function exportMapPng() {
    try {
      const stage = $("stage");
      if (!stage) { toast("地图尚未就绪"); return; }
      try { if (typeof redraw === "function") redraw(true); } catch (_) { }
      const rect = stage.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
      const out = document.createElement("canvas");
      out.width = w; out.height = h;
      const ctx = out.getContext("2d");
      ctx.fillStyle = "#0d1419"; ctx.fillRect(0, 0, w, h);
      const ids = ["terrain", "terrain3d", "models2d", "models3d", "entities"];
      for (const id of ids) {
        const c = $(id);
        if (!c || c.style.display === "none") continue;
        try { if (c.width > 0 && c.height > 0) ctx.drawImage(c, 0, 0, w, h); } catch (_) { }
      }
      let data;
      try { data = ctx.getImageData(0, 0, w, h); } catch (e) { toast("地图画布无法读取"); return; }
      const px = data.data;
      const bgSamples = [[4, 4], [w - 5, 4], [4, h - 5], [w - 5, h - 5]].map(([x, y]) => {
        const i = (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4;
        return [px[i], px[i + 1], px[i + 2]];
      });
      const diff = (r, g, b) => {
        let best = 999;
        for (const s of bgSamples) {
          const d = Math.abs(r - s[0]) + Math.abs(g - s[1]) + Math.abs(b - s[2]);
          if (d < best) best = d;
        }
        return best;
      };
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) {
        const row = y * w * 4;
        for (let x = 0; x < w; x++) {
          const i = row + x * 4;
          if (px[i + 3] > 8 && diff(px[i], px[i + 1], px[i + 2]) > 36) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < x0 || y1 < y0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
      const margin = Math.max(24, Math.round(Math.min(w, h) * 0.04));
      x0 = Math.max(0, x0 - margin); y0 = Math.max(0, y0 - margin);
      x1 = Math.min(w - 1, x1 + margin); y1 = Math.min(h - 1, y1 + margin);
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
      const crop = document.createElement("canvas");
      crop.width = cw; crop.height = ch;
      crop.getContext("2d").drawImage(out, x0, y0, cw, ch, 0, 0, cw, ch);
      const url = crop.toDataURL("image/png");
      const d = new Date();
      const fn = `PetitPlanet-map-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.png`;
      if (hasHost()) {
        postHost({ type: "exportMap", dataUrl: url, filename: fn });
        toast(`已生成地图 PNG（${cw}×${ch}），请在保存对话框中选择位置…`);
      } else {
        const a = document.createElement("a"); a.href = url; a.download = fn; a.click();
        toast("已导出地图 PNG");
      }
    } catch (err) {
      toast("导出失败：" + (err && err.message ? err.message : err));
    }
  }
  window.ppExportResult = function (res) {
    if (!res || typeof res !== "object") return;
    if (res.ok) toast(res.message || "导出成功");
    else if (res.cancelled) toast(res.message || "已取消导出");
    else toast("导出失败：" + (res.error || res.message || "未知错误"));
  };
  window.ppExtrasOnState = onState;
  window.ppIsModalOpen = () => !!modalKey;
  window.ppOpenCodexRecipe = openCodexRecipe;
  window.ppOpenOther = openOther;
  window.ppOpenShop = openShop;
  window.ppOpenNpc = openNpc;
  window.ppNavBack = function () { return navGo(-1); };
  window.ppNavForward = function () { return navGo(1); };
  window.ppOpenWildlife = openWildlife;
  window.ppOpenAch = openAch;
  window.ppOpenSettings = openSettings;
  window.ppOpenAbout = openAbout;
  window.ppOpenLogs = openLogs;
  window.ppJumpToCodex = jumpToCodex;
  window.ppCollectionRefForEntity = collectionRefForEntity;
  window.ppCodexHasConfig = function (id) {
    const s = String(id == null ? "" : id);
    return !!s && s !== "0" && codexEntries().some((e) => String(e.config_id) === s);
  };
  window.ppRecipeIdByName = function (name) {
    const rec = refIndex().byName.get(String(name || "").trim());
    return rec && rec.recipe != null ? String(rec.recipe) : "";
  };
  window.ppOpenForecast = openForecast;
  window.exportMapPng = exportMapPng;
  async function bootExtras() {
    try { document.addEventListener("wheel", ppGroupWheelHandler, { passive: false }); } catch (_) { }
    try { await init(); } catch (err) { try { console.error(err); } catch (_) { } }
    try { window.dispatchEvent(new Event("pp-extras-ready")); } catch (_) { }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootExtras, { once: true });
  else bootExtras();
})();
