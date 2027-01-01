//! 资源地图：内嵌自 petitplanet-resource-map-extended 的本地服务与宿主桥接。
//!
//! 扩展版的资源地图原本是一个独立的 C# WebView2 启动器；MaoDieHH 把它的
//! Python 运行时、地图素材和前端页面收进 `resource/radar-map/`，由这里负责
//! 拉起本机 127.0.0.1 上的静态/抓取服务，并把页面与 Tauri 前端之间的消息
//! （抓取、持续抓取、设置、导出、热键）接起来。

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use fnagent_storage::{get_app_data_dir, get_exe_directory, write_atomic};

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
}

pub struct RadarMapState {
    child: Mutex<Option<Child>>,
    port: Mutex<u16>,
    settings: Mutex<Value>,
    runtime: Mutex<Runtime>,
    start_lock: Mutex<()>,
    hotkey_tid: AtomicU32,
    hotkey_message: Mutex<String>,
}

impl RadarMapState {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            port: Mutex::new(0),
            settings: Mutex::new(load_settings()),
            runtime: Mutex::new(Runtime::default()),
            start_lock: Mutex::new(()),
            hotkey_tid: AtomicU32::new(0),
            hotkey_message: Mutex::new(String::new()),
        }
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
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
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

fn start_inner(state: &RadarMapState) -> Result<(), String> {
    let base = get_exe_directory()?;
    let radar_dir = base.join("resource").join("radar-map");
    let python = radar_dir.join("runtime").join("python.exe");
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
            .env("PP_WEB_DIR", &web)
            .env("PP_APP_VERSION", version_label())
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

fn ensure_server(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<RadarMapState>();
    let _guard = state
        .start_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    {
        let port = *state.port.lock().unwrap();
        if port != 0 && is_our_server(port) {
            hotkeys::ensure_hotkey_thread(app);
            return Ok(());
        }
        *state.port.lock().unwrap() = 0;
    }
    {
        let mut rt = state.runtime.lock().unwrap();
        rt.starting = true;
        rt.error.clear();
        rt.error_until = None;
    }
    let result = start_inner(&state);
    {
        let mut rt = state.runtime.lock().unwrap();
        rt.starting = false;
        if let Err(e) = &result {
            rt.error = e.clone();
            rt.error_until = Some(Instant::now() + Duration::from_secs(12));
        }
    }
    if result.is_ok() {
        hotkeys::ensure_hotkey_thread(app);
    }
    result
}

/// 前台退出时调用：先请本地服务自行收尾，再兜底结束子进程。
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<RadarMapState>() else {
        return;
    };
    let port = *state.port.lock().unwrap();
    *state.port.lock().unwrap() = 0;
    let child = state.child.lock().unwrap().take();
    if port != 0 {
        let _ = http_call(
            port,
            "POST",
            "/api/shutdown",
            None,
            &[("X-PetitPlanet-Stop", "1")],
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

// ---------------------------------------------------------------------------
// Status snapshot
// ---------------------------------------------------------------------------

fn status_json(state: &RadarMapState) -> Value {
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
    })
}

// ---------------------------------------------------------------------------
// Capture / continuous capture actions
// ---------------------------------------------------------------------------

fn set_info(state: &RadarMapState, text: impl Into<String>) {
    let mut rt = state.runtime.lock().unwrap();
    rt.info = text.into();
    rt.error.clear();
    rt.error_until = None;
}

fn set_runtime_error(state: &RadarMapState, text: impl Into<String>, seconds: u64) {
    let mut rt = state.runtime.lock().unwrap();
    rt.error = text.into();
    rt.error_until = Some(Instant::now() + Duration::from_secs(seconds));
}

fn start_single_capture(app: &AppHandle, trigger: String) -> Result<(), String> {
    let state = app.state::<RadarMapState>();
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
    let app = app.clone();
    std::thread::Builder::new()
        .name("radar-map-capture".to_string())
        .spawn(move || {
            let state = app.state::<RadarMapState>();
            let result = http_call(
                port,
                "POST",
                "/api/snapshot/capture",
                None,
                &[("X-PetitPlanet-Trigger", trigger.as_str())],
                Duration::from_secs(3),
                Duration::from_secs(930),
            );
            let mut rt = state.runtime.lock().unwrap();
            rt.manual_busy = false;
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
                        drop(rt);
                        use tauri::Emitter;
                        let _ = app.emit("radar-map-refresh", ());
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
        })
        .map_err(|e| format!("启动抓取线程失败：{e}"))?;
    Ok(())
}

fn toggle_auto_blocking(app: &AppHandle, explicit_on: Option<bool>) -> Result<(), String> {
    let state = app.state::<RadarMapState>();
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

fn capture_action_blocking(app: &AppHandle, trigger: String) -> Result<Value, String> {
    ensure_server(app)?;
    let state = app.state::<RadarMapState>();
    let mode = state
        .settings
        .lock()
        .unwrap()
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("single")
        .to_string();
    if mode == "auto" {
        toggle_auto_blocking(app, None)?;
    } else {
        start_single_capture(app, trigger)?;
    }
    Ok(status_json(&state))
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn radar_map_start(app: AppHandle) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        ensure_server(&app_for_task)?;
        Ok(status_json(&app_for_task.state::<RadarMapState>()))
    })
    .await
    .map_err(|e| format!("启动资源地图任务失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_status(app: AppHandle) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || Ok(status_json(&app_for_task.state::<RadarMapState>())))
        .await
        .map_err(|e| format!("查询资源地图状态失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_capture(app: AppHandle, trigger: Option<String>) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        capture_action_blocking(&app_for_task, trigger.unwrap_or_else(|| "manual".to_string()))
    })
    .await
    .map_err(|e| format!("资源地图抓取任务失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_save_settings(app: AppHandle, settings: Value) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let state = app_for_task.state::<RadarMapState>();
        let mut current = state.settings.lock().unwrap().clone();
        let Some(incoming) = settings.as_object() else {
            return Ok(status_json(&state));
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
        *state.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        hotkeys::reload_hotkeys(&app_for_task);
        Ok(status_json(&state))
    })
    .await
    .map_err(|e| format!("保存资源地图设置失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_save_ui_settings(app: AppHandle, settings: Value) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let state = app_for_task.state::<RadarMapState>();
        let mut current = state.settings.lock().unwrap().clone();
        let mut ui = current.get("ui").cloned().unwrap_or(Value::Null);
        normalize_ui(&mut ui, Some(&settings));
        current["ui"] = ui;
        *state.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        Ok(status_json(&state))
    })
    .await
    .map_err(|e| format!("保存资源地图界面设置失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_set_capture_mode(app: AppHandle, mode: String) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let wanted = if mode == "auto" { "auto" } else { "single" };
        let state = app_for_task.state::<RadarMapState>();
        {
            let mut current = state.settings.lock().unwrap().clone();
            current["mode"] = json!(wanted);
            *state.settings.lock().unwrap() = current.clone();
            persist_settings(&current)?;
        }
        if wanted == "single" {
            let port = *state.port.lock().unwrap();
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
                    set_info(&state, "已停止持续抓取");
                }
            }
        }
        Ok(status_json(&state))
    })
    .await
    .map_err(|e| format!("切换抓取模式失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_set_extent(app: AppHandle, extent: String) -> Result<Value, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let state = app_for_task.state::<RadarMapState>();
        let mut current = state.settings.lock().unwrap().clone();
        current["extent"] = json!(if extent == "plan" { "plan" } else { "main" });
        *state.settings.lock().unwrap() = current.clone();
        persist_settings(&current)?;
        Ok(status_json(&state))
    })
    .await
    .map_err(|e| format!("保存地图显示范围失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_write_export(path: String, kind: String, data: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err("导出路径为空".to_string());
        }
        let target = PathBuf::from(trimmed);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("创建导出目录失败：{e}"))?;
            }
        }
        let (bytes, summary_kind) = if kind == "map" {
            let b64 = data.split_once(',').map(|(_, b)| b).unwrap_or(data.as_str());
            let cleaned: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(cleaned.as_bytes())
                .map_err(|e| format!("地图图像数据无效：{e}"))?;
            (bytes, "map")
        } else {
            (data.into_bytes(), "json")
        };
        std::fs::write(&target, &bytes).map_err(|e| format!("写入导出文件失败：{e}"))?;
        Ok(json!({
            "ok": true,
            "path": target.to_string_lossy(),
            "fileName": target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            "bytes": bytes.len(),
            "kind": summary_kind,
        }))
    })
    .await
    .map_err(|e| format!("导出任务失败：{e}"))?
}

// ---------------------------------------------------------------------------
// Global hotkeys (Windows). Hotkeys keep working while the radar page is closed.
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod hotkeys {
    use super::*;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
        MOD_SHIFT, MOD_WIN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY,
    };

    const HOTKEY_CAPTURE_ID: i32 = 0x1001;
    const HOTKEY_TOGGLE_ID: i32 = 0x1002;
    const WM_RELOAD: u32 = WM_APP + 0x41;

    fn parse_hotkey(text: &str) -> Result<(u32, u32), String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("空".to_string());
        }
        let parts: Vec<&str> = trimmed
            .split('+')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            return Err("格式错误".to_string());
        }
        let key = parts[parts.len() - 1];
        let mut mods = 0u32;
        for m in &parts[..parts.len() - 1] {
            match m.to_ascii_lowercase().as_str() {
                "ctrl" | "control" => mods |= MOD_CONTROL.0,
                "shift" => mods |= MOD_SHIFT.0,
                "alt" => mods |= MOD_ALT.0,
                "win" | "windows" => mods |= MOD_WIN.0,
                _ => return Err("未知修饰键".to_string()),
            }
        }
        let vk;
        if key.chars().count() == 1 {
            let c = key.chars().next().unwrap_or(' ');
            if c.is_ascii_alphanumeric() {
                if mods == 0 {
                    return Err("字母和数字需要搭配修饰键".to_string());
                }
                vk = c.to_ascii_uppercase() as u32;
            } else {
                return Err("不支持的按键".to_string());
            }
        } else if let Some(rest) = key.strip_prefix('F').or_else(|| key.strip_prefix('f')) {
            let n: u32 = rest.parse().map_err(|_| "不支持的按键".to_string())?;
            if !(1..=12).contains(&n) {
                return Err("不支持的按键".to_string());
            }
            vk = 0x70 + n - 1;
        } else {
            return Err("不支持的按键".to_string());
        }
        Ok((mods, vk))
    }

    fn register_now(state: &RadarMapState) {
        unsafe {
            let _ = UnregisterHotKey(None, HOTKEY_CAPTURE_ID);
            let _ = UnregisterHotKey(None, HOTKEY_TOGGLE_ID);
        }
        let settings = state.settings.lock().unwrap().clone();
        let mut msgs: Vec<String> = Vec::new();
        let entries = [
            (
                HOTKEY_CAPTURE_ID,
                settings
                    .get("hotkeyCapture")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string(),
            ),
            (
                HOTKEY_TOGGLE_ID,
                settings
                    .get("hotkeyToggleAuto")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string(),
            ),
        ];
        for (id, combo) in entries {
            if combo.is_empty() {
                continue;
            }
            match parse_hotkey(&combo) {
                Err(e) => msgs.push(format!("快捷键 {combo} 未生效：{e}")),
                Ok((mods, vk)) => {
                    let modifiers = HOT_KEY_MODIFIERS(mods | MOD_NOREPEAT.0);
                    if let Err(e) = unsafe { RegisterHotKey(None, id, modifiers, vk) } {
                        msgs.push(format!(
                            "快捷键 {combo} 未生效：可能已被其他程序占用（{e}）"
                        ));
                    }
                }
            }
        }
        *state.hotkey_message.lock().unwrap() = msgs.join("；");
    }

    pub fn ensure_hotkey_thread(app: &AppHandle) {
        let state = app.state::<RadarMapState>();
        if state.hotkey_tid.load(Ordering::SeqCst) != 0 {
            return;
        }
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("radar-map-hotkeys".to_string())
            .spawn(move || {
                let state = app.state::<RadarMapState>();
                let tid = unsafe { windows::Win32::System::Threading::GetCurrentThreadId() };
                // Force the thread message queue into existence before publishing the id.
                unsafe {
                    let mut dummy: MSG = std::mem::zeroed();
                    let _ = PeekMessageW(&mut dummy, None, 0, 0, PM_NOREMOVE);
                }
                state.hotkey_tid.store(tid, Ordering::SeqCst);
                register_now(&state);
                loop {
                    let mut msg: MSG = unsafe { std::mem::zeroed() };
                    let ret = unsafe { GetMessageW(&mut msg, None, 0, 0) };
                    if ret.0 <= 0 {
                        break;
                    }
                    if msg.message == WM_RELOAD {
                        register_now(&state);
                    } else if msg.message == WM_HOTKEY {
                        let id = msg.wParam.0 as i32;
                        if id == HOTKEY_CAPTURE_ID {
                            let state_ref = app.state::<RadarMapState>();
                            if *state_ref.port.lock().unwrap() != 0 {
                                let _ = start_single_capture(&app, "hotkey".to_string());
                            }
                        } else if id == HOTKEY_TOGGLE_ID {
                            let app_for_toggle = app.clone();
                            std::thread::spawn(move || {
                                let state_ref = app_for_toggle.state::<RadarMapState>();
                                if *state_ref.port.lock().unwrap() != 0 {
                                    let _ = toggle_auto_blocking(&app_for_toggle, None);
                                }
                            });
                        }
                    }
                }
            });
        if spawned.is_err() {
            state.hotkey_tid.store(0, Ordering::SeqCst);
        }
    }

    pub fn reload_hotkeys(app: &AppHandle) {
        let state = app.state::<RadarMapState>();
        let tid = state.hotkey_tid.load(Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_RELOAD, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(not(windows))]
mod hotkeys {
    use super::*;

    pub fn ensure_hotkey_thread(_app: &AppHandle) {}

    pub fn reload_hotkeys(_app: &AppHandle) {}
}
