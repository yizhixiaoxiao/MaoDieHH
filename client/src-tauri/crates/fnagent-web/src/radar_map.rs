//! 资源地图本地服务（共享核心）。
//!
//! 桌面端 Tauri 命令与浏览器/无头 Web 服务共用同一份实现：管理随发行包附带的
//! 本地抓取服务，读写显示设置，并触发单次抓取。

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{inside::withheld, Host};
use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use fnagent_storage::{get_app_data_dir, get_exe_directory, write_atomic};
use serde::Deserialize;

const PREFERRED_PORT: u16 = 8791;
const PORT_SPAN: u16 = 20;
const APP_MARKER: &str = "maodiehh-radar-map";

#[derive(Default)]
struct Runtime {
    starting: bool,
    manual_busy: bool,
    info: String,
    error: String,
    error_until: Option<Instant>,
    shown_capture_error_at: f64,
    capture_seq: u64,
}

pub struct RadarService {
    child: Mutex<Option<Child>>,
    port: Mutex<u16>,
    settings: Mutex<Value>,
    runtime: Mutex<Runtime>,
    start_lock: Mutex<()>,
    hotkey_tid: AtomicU32,
    hotkey_message: Mutex<String>,
    refresh_hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    settings_hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    started_hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl RadarService {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            port: Mutex::new(0),
            settings: Mutex::new(load_settings()),
            runtime: Mutex::new(Runtime::default()),
            start_lock: Mutex::new(()),
            hotkey_tid: AtomicU32::new(0),
            hotkey_message: Mutex::new(String::new()),
            refresh_hook: Mutex::new(None),
            settings_hook: Mutex::new(None),
            started_hook: Mutex::new(None),
        }
    }

    pub fn set_refresh_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.refresh_hook.lock().unwrap() = hook;
    }

    pub fn set_settings_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.settings_hook.lock().unwrap() = hook;
    }

    pub fn set_started_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.started_hook.lock().unwrap() = hook;
    }

    pub fn hotkey_thread_id(&self) -> u32 {
        self.hotkey_tid.load(Ordering::SeqCst)
    }

    pub fn set_hotkey_thread_id(&self, tid: u32) {
        self.hotkey_tid.store(tid, Ordering::SeqCst);
    }

    pub fn set_hotkey_message(&self, message: String) {
        *self.hotkey_message.lock().unwrap() = message;
    }

    pub fn settings_snapshot(&self) -> Value {
        self.settings.lock().unwrap().clone()
    }

    pub fn is_running(&self) -> bool {
        *self.port.lock().unwrap() != 0
    }

    fn call_hook(hook: &Mutex<Option<Arc<dyn Fn() + Send + Sync>>>) {
        if let Some(callback) = hook.lock().unwrap().clone() {
            callback();
        }
    }

    pub fn ensure_server(&self) -> Result<(), String> {
        let _guard = self
            .start_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        {
            let port = *self.port.lock().unwrap();
            if port != 0 && is_our_server(port) {
                return Ok(());
            }
            *self.port.lock().unwrap() = 0;
        }
        {
            let mut rt = self.runtime.lock().unwrap();
            rt.starting = true;
            rt.error.clear();
            rt.error_until = None;
        }
        let result = start_inner(self);
        {
            let mut rt = self.runtime.lock().unwrap();
            rt.starting = false;
            if let Err(e) = &result {
                rt.error = e.clone();
                rt.error_until = Some(Instant::now() + Duration::from_secs(12));
            }
        }
        drop(_guard);
        if result.is_ok() {
            Self::call_hook(&self.started_hook);
        }
        result
    }

    pub fn shutdown(&self) {
        let port = *self.port.lock().unwrap();
        *self.port.lock().unwrap() = 0;
        let child = self.child.lock().unwrap().take();
        if port != 0 {
            let _ = http_call(
                port,
                "POST",
                "/api/shutdown",
                None,
                &[("X-MaoDieHH-Stop", "1")],
                Duration::from_millis(300),
                Duration::from_millis(1500),
            );
        }
        if let Some(mut child) = child {
            for _ in 0..15 {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    _ => std::thread::sleep(Duration::from_millis(100)),
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn status(&self) -> Value {
        status_json(self)
    }

    pub fn capture(self: &Arc<Self>, trigger: String) -> Result<Value, String> {
        self.ensure_server()?;
        let mode = self
            .settings
            .lock()
            .unwrap()
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("single")
            .to_string();
        if mode == "auto" {
            toggle_auto_now(self, None)?;
        } else {
            start_single_capture_now(self, trigger)?;
        }
        Ok(status_json(self))
    }

    pub fn start_single_capture(self: &Arc<Self>, trigger: String) -> Result<(), String> {
        start_single_capture_now(self, trigger)
    }

    pub fn toggle_auto(&self, explicit_on: Option<bool>) -> Result<(), String> {
        toggle_auto_now(self, explicit_on)
    }

    pub fn save_settings(&self, settings: Value) -> Result<Value, String> {
        let mut current = self.settings.lock().unwrap().clone();
        let Some(incoming) = settings.as_object() else {
            return Ok(status_json(self));
        };
        if let Some(v) = incoming.get("theme").and_then(Value::as_str) {
            current["theme"] = json!(if v == "dark" { "dark" } else { "light" });
        }
        if let Some(v) = incoming.get("hotkeyCapture").and_then(Value::as_str) {
            current["hotkeyCapture"] = json!(v.chars().take(64).collect::<String>());
        }
        if let Some(v) = incoming.get("hotkeyToggleAuto").and_then(Value::as_str) {
            current["hotkeyToggleAuto"] = json!(v.chars().take(64).collect::<String>());
        }
        if let Some(v) = incoming.get("accentPreset").and_then(Value::as_str) {
            if ["custom", "green", "blue", "purple", "orange", "rose"].contains(&v) {
                current["accentPreset"] = json!(v);
            }
        }
        if let Some(v) = incoming
            .get("accentCustom")
            .and_then(Value::as_str)
            .and_then(normalize_accent_hex)
        {
            current["accentCustom"] = json!(v);
        }
        if let Some(v) = incoming.get("autoCheckUpdate").and_then(Value::as_bool) {
            current["autoCheckUpdate"] = json!(v);
        }
        *self.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        Self::call_hook(&self.settings_hook);
        Ok(status_json(self))
    }

    pub fn save_ui_settings(&self, settings: Value) -> Result<Value, String> {
        let mut current = self.settings.lock().unwrap().clone();
        let mut ui = current.get("ui").cloned().unwrap_or(Value::Null);
        normalize_ui(&mut ui, Some(&settings));
        current["ui"] = ui;
        *self.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        Ok(status_json(self))
    }

    pub fn set_capture_mode(&self, mode: &str) -> Result<Value, String> {
        let wanted = if mode == "auto" { "auto" } else { "single" };
        {
            let mut current = self.settings.lock().unwrap().clone();
            current["mode"] = json!(wanted);
            *self.settings.lock().unwrap() = current.clone();
            persist_settings(&current)?;
        }
        if wanted == "single" {
            let port = *self.port.lock().unwrap();
            if port != 0 {
                let auto_on = fetch_health(port, Duration::from_millis(250), Duration::from_millis(900))
                    .and_then(|h| h.get("auto_on").and_then(Value::as_bool))
                    .unwrap_or(false);
                if auto_on {
                    let _ = http_call(
                        port,
                        "POST",
                        "/api/auto",
                        Some("{\"on\":false}"),
                        &[],
                        Duration::from_secs(1),
                        Duration::from_secs(4),
                    );
                    set_info(self, "已停止持续抓取");
                }
            }
        }
        Ok(status_json(self))
    }

    pub fn set_extent(&self, extent: &str) -> Result<Value, String> {
        let mut current = self.settings.lock().unwrap().clone();
        current["extent"] = json!(if extent == "plan" { "plan" } else { "main" });
        *self.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        Ok(status_json(self))
    }
}

impl Default for RadarService {
    fn default() -> Self {
        Self::new()
    }
}

fn version_label() -> String {
    format!("v{}-maodiehh", env!("CARGO_PKG_VERSION"))
}

fn default_settings() -> Value {
    json!({
        "mode": "single",
        "extent": "main",
        "theme": "light",
        "accentPreset": "green",
        "accentCustom": "#7B5EA7",
        "hotkeyCapture": "Ctrl+Shift+F8",
        "hotkeyToggleAuto": "Ctrl+Shift+F9",
        "autoCheckUpdate": false,
        "ui": {
            "mouseMode": "native",
            "autoInterval": 10,
            "labels": true,
            "altHideQuality": false,
            "altHideRainbow": false,
            "altHideUncollected": false,
            "showCraftableMark": true,
            "bioIconScale": 100
        }
    })
}

fn settings_path() -> Result<PathBuf, String> {
    Ok(get_app_data_dir()?.join("config").join("radar-map.json"))
}

fn normalize_accent_hex(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", trimmed.to_ascii_uppercase()))
    } else {
        None
    }
}

fn normalize_ui(target: &mut Value, source: Option<&Value>) {
    let Some(src) = source.and_then(Value::as_object) else {
        return;
    };
    if let Some(mode) = src.get("mouseMode").and_then(Value::as_str) {
        if mode == "game" || mode == "native" {
            target["mouseMode"] = json!(mode);
        }
    }
    if let Some(iv) = src.get("autoInterval").and_then(Value::as_f64) {
        target["autoInterval"] = json!(iv.round().clamp(5.0, 60.0) as i64);
    }
    for key in [
        "labels",
        "altHideQuality",
        "altHideRainbow",
        "altHideUncollected",
        "showCraftableMark",
    ] {
        if let Some(v) = src.get(key).and_then(Value::as_bool) {
            target[key] = json!(v);
        }
    }
    if let Some(scale) = src.get("bioIconScale").and_then(Value::as_f64) {
        target["bioIconScale"] = json!(scale.round().clamp(40.0, 125.0) as i64);
    }
}

fn normalize_settings(raw: Value) -> Value {
    let mut out = default_settings();
    let Some(src) = raw.as_object() else {
        return out;
    };
    out["mode"] = json!(if src.get("mode").and_then(Value::as_str) == Some("auto") {
        "auto"
    } else {
        "single"
    });
    out["extent"] = json!(if src.get("extent").and_then(Value::as_str) == Some("plan") {
        "plan"
    } else {
        "main"
    });
    out["theme"] = json!(if src.get("theme").and_then(Value::as_str) == Some("dark") {
        "dark"
    } else {
        "light"
    });
    let preset = src
        .get("accentPreset")
        .and_then(Value::as_str)
        .unwrap_or("green");
    out["accentPreset"] = json!(if ["custom", "green", "blue", "purple", "orange", "rose"].contains(&preset)
    {
        preset
    } else {
        "green"
    });
    if let Some(custom) = src
        .get("accentCustom")
        .and_then(Value::as_str)
        .and_then(normalize_accent_hex)
    {
        out["accentCustom"] = json!(custom);
    }
    if let Some(v) = src.get("hotkeyCapture").and_then(Value::as_str) {
        out["hotkeyCapture"] = json!(v.chars().take(64).collect::<String>());
    }
    if let Some(v) = src.get("hotkeyToggleAuto").and_then(Value::as_str) {
        out["hotkeyToggleAuto"] = json!(v.chars().take(64).collect::<String>());
    }
    if let Some(v) = src.get("autoCheckUpdate").and_then(Value::as_bool) {
        out["autoCheckUpdate"] = json!(v);
    }
    let ui_source = src.get("ui").cloned();
    let mut ui = out["ui"].clone();
    normalize_ui(&mut ui, ui_source.as_ref());
    out["ui"] = ui;
    out
}

fn load_settings() -> Value {
    let Ok(path) = settings_path() else {
        return default_settings();
    };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return default_settings();
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(v) => normalize_settings(v),
        Err(_) => default_settings(),
    }
}

fn persist_settings(settings: &Value) -> Result<(), String> {
    let path = settings_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建资源地图配置目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化配置失败：{e}"))?;
    write_atomic(&path, text.as_bytes()).map_err(|e| format!("保存资源地图配置失败：{e}"))
}

fn theme_is_dark(settings: &Value) -> bool {
    settings.get("theme").and_then(Value::as_str) == Some("dark")
}

fn resolve_accent(settings: &Value, dark: bool) -> String {
    let preset = settings
        .get("accentPreset")
        .and_then(Value::as_str)
        .unwrap_or("green")
        .to_ascii_lowercase();
    if preset == "custom" {
        if let Some(custom) = settings
            .get("accentCustom")
            .and_then(Value::as_str)
            .and_then(normalize_accent_hex)
        {
            return custom;
        }
    }
    match preset.as_str() {
        "blue" => if dark { "#58A6CC" } else { "#2F7EA6" }.to_string(),
        "purple" => if dark { "#9283D9" } else { "#6B5BB5" }.to_string(),
        "orange" => if dark { "#DE9448" } else { "#B86A24" }.to_string(),
        "rose" => if dark { "#DB6B80" } else { "#B4465B" }.to_string(),
        _ => if dark { "#4F9A78" } else { "#3D7F5F" }.to_string(),
    }
}

fn app_settings_json(settings: &Value) -> Value {
    let dark = theme_is_dark(settings);
    json!({
        "theme": if dark { "dark" } else { "light" },
        "hotkeyCapture": settings.get("hotkeyCapture").and_then(Value::as_str).unwrap_or(""),
        "hotkeyToggleAuto": settings.get("hotkeyToggleAuto").and_then(Value::as_str).unwrap_or(""),
        "accentPreset": settings.get("accentPreset").and_then(Value::as_str).unwrap_or("green"),
        "accentCustom": settings.get("accentCustom").and_then(Value::as_str).unwrap_or("#7B5EA7"),
        "accentColor": resolve_accent(settings, dark),
        "autoCheckUpdate": settings.get("autoCheckUpdate").and_then(Value::as_bool).unwrap_or(false),
        "version": version_label(),
    })
}

fn ui_interval(settings: &Value) -> i64 {
    settings
        .pointer("/ui/autoInterval")
        .and_then(Value::as_f64)
        .map(|v| v.round().clamp(5.0, 60.0) as i64)
        .unwrap_or(10)
}

// ---------------------------------------------------------------------------
// Minimal HTTP client for the loopback-only Python service.
// ---------------------------------------------------------------------------

fn http_call(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
    headers: &[(&str, &str)],
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<(u16, String), String> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout)
        .map_err(|e| format!("连接本地服务失败：{e}"))?;
    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let body_bytes = body.unwrap_or("").as_bytes();
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\nContent-Length: {}\r\n",
        body_bytes.len()
    );
    if body.is_some() {
        req.push_str("Content-Type: application/json; charset=utf-8\r\n");
    }
    let mut has_action = false;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("X-MaoDieHH-Action") {
            has_action = true;
        }
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    // The map service rejects every write unless this header is present, and it
    // is also what forbids a plain web page from POSTing to the local port.
    // Panel-driven writes (capture, auto-off, shutdown) used to omit it and got
    // 403 forbidden, which surfaced as "抓取失败：forbidden".
    if !has_action && !method.eq_ignore_ascii_case("GET") {
        req.push_str("X-MaoDieHH-Action: 1\r\n");
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("发送请求失败：{e}"))?;
    if !body_bytes.is_empty() {
        stream
            .write_all(body_bytes)
            .map_err(|e| format!("发送请求失败：{e}"))?;
    }
    let _ = stream.flush();
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 64 * 1024 * 1024 {
                    break;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("读取本地服务响应失败：{e}")),
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let Some(split) = text.find("\r\n\r\n") else {
        return Err("本地服务响应格式异常".to_string());
    };
    let head = &text[..split];
    let body = text[split + 4..].to_string();
    let status_line = head.lines().next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    Ok((code, body))
}

struct ServerInfo {
    app: String,
    #[allow(dead_code)]
    version: String,
}

fn server_info(port: u16) -> Option<ServerInfo> {
    let (code, body) = http_call(
        port,
        "GET",
        "/api/app-info",
        None,
        &[],
        Duration::from_millis(250),
        Duration::from_millis(600),
    )
    .ok()?;
    if code != 200 {
        return None;
    }
    let v: Value = serde_json::from_str(&body).ok()?;
    Some(ServerInfo {
        app: v.get("app")?.as_str()?.to_string(),
        version: v.get("version").and_then(Value::as_str).unwrap_or("").to_string(),
    })
}

fn is_our_server(port: u16) -> bool {
    server_info(port)
        .map(|info| info.app == APP_MARKER)
        .unwrap_or(false)
}

fn fetch_health(port: u16, connect_timeout: Duration, io_timeout: Duration) -> Option<Value> {
    let (code, body) = http_call(port, "GET", "/api/health", None, &[], connect_timeout, io_timeout).ok()?;
    if code != 200 {
        return None;
    }
    serde_json::from_str::<Value>(&body).ok()
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

fn start_inner(state: &RadarService) -> Result<(), String> {
    let base = get_exe_directory()?;
    let radar_dir = base.join("resource").join("radar-map");
    let python = radar_dir.join("runtime").join("maodiehh-helper.exe");
    let server = radar_dir.join("snapshot_server.py");
    let web = radar_dir.join("web");
    for required in [&python, &server, &web.join("snapshot_view.html")] {
        if !required.exists() {
            return Err(format!(
                "资源地图文件缺失：{}，请重新下载完整的 MaoDieHH 发行包",
                required.display()
            ));
        }
    }

    let mut last_err = String::new();
    for offset in 0..PORT_SPAN {
        let port = PREFERRED_PORT + offset;
        if is_our_server(port) {
            *state.port.lock().unwrap() = port;
            state.runtime.lock().unwrap().info = "服务已就绪".to_string();
            return Ok(());
        }
        let addr: SocketAddr = ([127, 0, 0, 1], port).into();
        if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
            last_err = format!("端口 {port} 已被其他程序占用");
            continue;
        }

        let mut cmd = Command::new(&python);
        cmd.arg("-B")
            .arg(&server)
            .arg(port.to_string())
            .current_dir(&radar_dir)
            .env("MAODIEHH_RADAR_WEB_DIR", &web)
            .env("MAODIEHH_RADAR_VERSION", version_label())
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW: the bundled Python runtime must not flash a console.
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(e) => {
                last_err = format!("启动资源地图运行时失败：{e}");
                continue;
            }
        };
        let deadline = Instant::now() + Duration::from_secs(25);
        let mut ready = false;
        while Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                last_err = format!("资源地图服务提前退出（{status}）");
                break;
            }
            if is_our_server(port) {
                ready = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        if ready {
            *state.child.lock().unwrap() = Some(child);
            *state.port.lock().unwrap() = port;
            state.runtime.lock().unwrap().info = "服务已就绪".to_string();
            return Ok(());
        }
        let _ = child.kill();
        let _ = child.wait();
        if last_err.is_empty() {
            last_err = format!("资源地图服务启动超时（端口 {port}）");
        }
    }
    Err(if last_err.is_empty() {
        "无法启动资源地图本地服务".to_string()
    } else {
        last_err
    })
}

// ---------------------------------------------------------------------------
// Status snapshot
// ---------------------------------------------------------------------------

fn status_json(state: &RadarService) -> Value {
    let port = *state.port.lock().unwrap();
    let health = if port != 0 {
        fetch_health(
            port,
            Duration::from_millis(250),
            Duration::from_millis(900),
        )
    } else {
        None
    };
    let settings = state.settings.lock().unwrap().clone();
    let mut rt = state.runtime.lock().unwrap();

    if let Some(until) = rt.error_until {
        if Instant::now() >= until {
            rt.error.clear();
            rt.error_until = None;
        }
    }

    let running = health.is_some();
    let capturing = health
        .as_ref()
        .and_then(|h| h.get("capturing"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let auto_on = health
        .as_ref()
        .and_then(|h| h.get("auto_on"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let server_interval = health
        .as_ref()
        .and_then(|h| h.get("auto_interval"))
        .and_then(Value::as_f64)
        .unwrap_or_else(|| ui_interval(&settings) as f64);

    if let Some(h) = &health {
        if let Some(err) = h.get("last_error").and_then(Value::as_str) {
            if !err.is_empty() {
                let err_at = h
                    .get("last_error_at")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                if err_at > 0.0 && (err_at - rt.shown_capture_error_at).abs() > 0.0005 {
                    rt.shown_capture_error_at = err_at;
                    rt.error = format!("抓取错误：{err}");
                    rt.error_until = Some(Instant::now() + Duration::from_secs(8));
                }
            } else {
                rt.shown_capture_error_at = 0.0;
            }
        }
    }

    let starting = rt.starting;
    let manual_busy = rt.manual_busy;
    let busy = starting || manual_busy || capturing;
    let (status, kind) = if starting {
        ("启动中…".to_string(), "info")
    } else if !running {
        ("服务已停止".to_string(), "muted")
    } else if !rt.error.is_empty() {
        (rt.error.clone(), "error")
    } else if capturing || manual_busy {
        (
            if auto_on {
                "持续抓取中…".to_string()
            } else {
                "正在抓取…".to_string()
            },
            "ok",
        )
    } else if !rt.info.is_empty() {
        (rt.info.clone(), "info")
    } else {
        ("服务已就绪".to_string(), "ok")
    };

    json!({
        "running": running,
        "starting": starting,
        "busy": busy,
        "capturing": capturing,
        "manualBusy": manual_busy,
        "autoOn": auto_on,
        "mode": settings.get("mode").and_then(Value::as_str).unwrap_or("single"),
        "extent": settings.get("extent").and_then(Value::as_str).unwrap_or("main"),
        "status": status,
        "statusKind": kind,
        "lastError": if kind == "error" { status.clone() } else { String::new() },
        "url": if running { format!("http://127.0.0.1:{port}/") } else { String::new() },
        "autoInterval": server_interval.round() as i64,
        "version": version_label(),
        "appSettings": app_settings_json(&settings),
        "ui": settings.get("ui").cloned().unwrap_or(Value::Null),
        "hotkeyMessage": state.hotkey_message.lock().unwrap().clone(),
        "captureSeq": rt.capture_seq,
    })
}

// ---------------------------------------------------------------------------
// Capture / continuous capture actions
// ---------------------------------------------------------------------------

fn set_info(state: &RadarService, text: impl Into<String>) {
    let mut rt = state.runtime.lock().unwrap();
    rt.info = text.into();
    rt.error.clear();
    rt.error_until = None;
}

fn set_runtime_error(state: &RadarService, text: impl Into<String>, seconds: u64) {
    let mut rt = state.runtime.lock().unwrap();
    rt.error = text.into();
    rt.error_until = Some(Instant::now() + Duration::from_secs(seconds));
}

fn start_single_capture_now(service: &Arc<RadarService>, trigger: String) -> Result<(), String> {
    let state = service.clone();
    let port = *state.port.lock().unwrap();
    if port == 0 {
        return Err("资源地图服务未运行".to_string());
    }
    {
        let mut rt = state.runtime.lock().unwrap();
        if rt.manual_busy || rt.starting {
            return Ok(());
        }
        rt.manual_busy = true;
        rt.info = "正在抓取…".to_string();
        rt.error.clear();
        rt.error_until = None;
    }
    std::thread::Builder::new()
        .name("radar-map-capture".to_string())
        .spawn(move || {
            let result = http_call(
                port,
                "POST",
                "/api/snapshot/capture",
                None,
                &[("X-MaoDieHH-Trigger", trigger.as_str())],
                Duration::from_secs(3),
                Duration::from_secs(930),
            );
            let mut rt = state.runtime.lock().unwrap();
            rt.manual_busy = false;
            let mut captured = false;
            match result {
                Ok((code, body)) => {
                    let parsed = serde_json::from_str::<Value>(&body).ok();
                    let ok = (200..300).contains(&code)
                        && parsed
                            .as_ref()
                            .and_then(|v| v.get("ok"))
                            .and_then(Value::as_bool)
                            .unwrap_or(code < 300);
                    if ok {
                        let now = chrono::Local::now().format("%H:%M:%S").to_string();
                        rt.info = format!("抓取完成：{now}");
                        rt.error.clear();
                        rt.error_until = None;
                        rt.capture_seq = rt.capture_seq.wrapping_add(1);
                        captured = true;
                    } else {
                        let mut msg = parsed
                            .as_ref()
                            .and_then(|v| v.get("error"))
                            .and_then(Value::as_str)
                            .unwrap_or("未知错误")
                            .to_string();
                        if msg == "capture_in_progress" {
                            msg = "已有抓取任务进行中".to_string();
                        }
                        let err_at = parsed
                            .as_ref()
                            .and_then(|v| v.get("last_error_at"))
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0);
                        if err_at > 0.0 {
                            rt.shown_capture_error_at = err_at;
                        }
                        rt.error = format!("抓取失败：{msg}");
                        rt.error_until = Some(Instant::now() + Duration::from_secs(12));
                    }
                }
                Err(e) => {
                    rt.error = format!("抓取失败：{e}");
                    rt.error_until = Some(Instant::now() + Duration::from_secs(12));
                }
            }
            drop(rt);
            if captured {
                RadarService::call_hook(&state.refresh_hook);
            }
        })
        .map_err(|e| format!("启动抓取线程失败：{e}"))?;
    Ok(())
}

fn toggle_auto_now(service: &RadarService, explicit_on: Option<bool>) -> Result<(), String> {
    let state = service;
    let port = *state.port.lock().unwrap();
    if port == 0 {
        return Err("资源地图服务未运行".to_string());
    }
    let current = fetch_health(port, Duration::from_millis(400), Duration::from_millis(1200));
    let auto_on = current
        .as_ref()
        .and_then(|h| h.get("auto_on"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let want = explicit_on.unwrap_or(!auto_on);
    let interval = {
        let settings = state.settings.lock().unwrap().clone();
        ui_interval(&settings)
    };
    let body = json!({ "on": want, "interval": interval }).to_string();
    match http_call(
        port,
        "POST",
        "/api/auto",
        Some(&body),
        &[],
        Duration::from_secs(2),
        Duration::from_secs(6),
    ) {
        Ok((code, text)) => {
            let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let ok = (200..300).contains(&code)
                && v.get("ok").and_then(Value::as_bool).unwrap_or(false);
            if ok {
                let on = v.get("on").and_then(Value::as_bool).unwrap_or(want);
                let iv = v
                    .get("interval")
                    .and_then(Value::as_f64)
                    .unwrap_or(interval as f64)
                    .round();
                if on {
                    set_info(&state, format!("已开启持续抓取（{iv} 秒）"));
                } else {
                    set_info(&state, "已停止持续抓取");
                }
            } else {
                let msg = v
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("未知错误");
                set_runtime_error(&state, format!("持续抓取失败：{msg}"), 12);
            }
            Ok(())
        }
        Err(e) => {
            set_runtime_error(&state, format!("持续抓取失败：{e}"), 12);
            Ok(())
        }
    }
}

fn answer<T: serde::Serialize>(result: Result<T, String>) -> axum::response::Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => {
            log::warn!("[资源地图] {error}");
            withheld(StatusCode::INTERNAL_SERVER_ERROR)(error).into_response()
        }
    }
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| format!("资源地图任务失败：{error}"))?
}

#[derive(Deserialize)]
pub(super) struct CaptureRequest {
    #[serde(default)]
    trigger: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct SettingsRequest {
    settings: Value,
}

#[derive(Deserialize)]
pub(super) struct ModeRequest {
    mode: String,
}

#[derive(Deserialize)]
pub(super) struct ExtentRequest {
    extent: String,
}

pub(super) async fn get_status(State(state): State<Host>) -> axum::response::Response {
    let service = state.radar.clone();
    answer(blocking(move || Ok(service.status())).await)
}

pub(super) async fn start(State(state): State<Host>) -> axum::response::Response {
    let service = state.radar.clone();
    answer(
        blocking(move || {
            service.ensure_server()?;
            Ok(service.status())
        })
        .await,
    )
}

pub(super) async fn capture(
    State(state): State<Host>,
    Json(request): Json<CaptureRequest>,
) -> axum::response::Response {
    let service = state.radar.clone();
    let trigger = request.trigger.unwrap_or_else(|| "manual".to_string());
    answer(blocking(move || service.capture(trigger)).await)
}

pub(super) async fn save_settings(
    State(state): State<Host>,
    Json(request): Json<SettingsRequest>,
) -> axum::response::Response {
    let service = state.radar.clone();
    answer(blocking(move || service.save_settings(request.settings)).await)
}

pub(super) async fn save_ui_settings(
    State(state): State<Host>,
    Json(request): Json<SettingsRequest>,
) -> axum::response::Response {
    let service = state.radar.clone();
    answer(blocking(move || service.save_ui_settings(request.settings)).await)
}

pub(super) async fn set_capture_mode(
    State(state): State<Host>,
    Json(request): Json<ModeRequest>,
) -> axum::response::Response {
    let service = state.radar.clone();
    let mode = request.mode;
    answer(blocking(move || service.set_capture_mode(&mode)).await)
}

pub(super) async fn set_extent(
    State(state): State<Host>,
    Json(request): Json<ExtentRequest>,
) -> axum::response::Response {
    let service = state.radar.clone();
    let extent = request.extent;
    answer(blocking(move || service.set_extent(&extent)).await)
}
