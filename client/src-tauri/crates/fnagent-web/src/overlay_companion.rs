//! 注入版 WebUI（浏览器）→ 桌面悬浮窗伴侣进程（`MaoDieHH.exe --overlay-companion`）的中继。
//!
//! 注入版没有 Tauri 壳，页面在浏览器里运行，无法直接创建置顶透明悬浮窗。这里提供一组
//! HTTP 接口：查询伴侣状态、拉起/停止伴侣进程，并把浏览器发来的悬浮窗同步命令写入伴侣
//! 进程轮询的文件收件箱。真正的窗口操作仍由桌面壳（`src/commands/overlay_companion.rs`）执行。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use fnagent_storage::{get_app_data_dir, write_atomic};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{inside::withheld, Host};

const HEARTBEAT_STALE_MS: u64 = 5_000;
const SPAWN_WAIT: Duration = Duration::from_millis(8_000);
const RESULT_WAIT: Duration = Duration::from_millis(2_500);
const STOP_WAIT: Duration = Duration::from_millis(2_500);
const POLL: Duration = Duration::from_millis(60);

static SEQ: AtomicU64 = AtomicU64::new(1);

/// 浏览器可中继给伴侣的悬浮窗命令白名单。
const ALLOWED_COMMANDS: &[&str] = &[
    "sync_minimap_settings",
    "open_minimap_window",
    "close_minimap_window",
    "set_minimap_edit_mode",
    "set_minimap_window_mode",
    "sync_fishing_overlay",
    "sync_star_order_reminder",
];

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn companion_dir() -> Result<PathBuf, String> {
    Ok(get_app_data_dir()?
        .join("cache")
        .join("runtime")
        .join("overlay-companion"))
}

fn read_json_file(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// 读取伴侣心跳；`running` 以心跳是否新鲜为准（伴侣每 ~400ms 刷新一次）。
fn status_value() -> Value {
    let Ok(dir) = companion_dir() else {
        return json!({ "running": false });
    };
    let Some(mut status) = read_json_file(&dir.join("status.json")) else {
        return json!({ "running": false });
    };
    let updated = status.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    let fresh = unix_ms().saturating_sub(updated) <= HEARTBEAT_STALE_MS;
    if let Some(obj) = status.as_object_mut() {
        obj.insert("running".into(), Value::Bool(fresh));
    }
    status
}

fn companion_exe_name() -> &'static str {
    if cfg!(windows) {
        "MaoDieHH.exe"
    } else {
        "MaoDieHH"
    }
}

fn companion_exe() -> Result<PathBuf, String> {
    let name = companion_exe_name();
    // 注入版宿主进程的 exe 是游戏/宿主，不是 MaoDieHH；伴侣与数据目录同包，优先取数据目录下的 exe。
    if let Ok(dir) = get_app_data_dir() {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    let current = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
    let sibling = current.with_file_name(name);
    if sibling.is_file() {
        return Ok(sibling);
    }
    Err(format!(
        "未找到桌面壳程序 {name}（应与注入版位于同一目录）"
    ))
}

fn reset_control_files(dir: &Path) {
    for sub in ["inbox", "results"] {
        if let Ok(rd) = std::fs::read_dir(dir.join(sub)) {
            for entry in rd.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    let _ = std::fs::remove_file(dir.join("quit"));
    let _ = std::fs::remove_file(dir.join("status.json"));
}

fn spawn_companion() -> Result<(), String> {
    let exe = companion_exe()?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("--overlay-companion");
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP：不随宿主/核心进程退出，也不弹控制台窗口。
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("启动悬浮窗伴侣进程失败（{}）: {e}", exe.display()))
}

async fn ensure_running() -> Result<Value, String> {
    let status = status_value();
    if status.get("running").and_then(Value::as_bool) == Some(true) {
        return Ok(status);
    }
    let dir = companion_dir()?;
    let _ = std::fs::create_dir_all(dir.join("inbox"));
    let _ = std::fs::create_dir_all(dir.join("results"));
    reset_control_files(&dir);
    spawn_companion()?;
    let deadline = Instant::now() + SPAWN_WAIT;
    loop {
        let status = status_value();
        if status.get("running").and_then(Value::as_bool) == Some(true) {
            return Ok(status);
        }
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(POLL).await;
    }
    Err("悬浮窗伴侣进程未在预期时间内就绪。请确认 MaoDieHH.exe 与注入版位于同一目录，或手动运行 MaoDieHH.exe --overlay-companion".to_string())
}

async fn stop_companion() -> Result<Value, String> {
    let status = status_value();
    if status.get("running").and_then(Value::as_bool) != Some(true) {
        return Ok(json!({ "running": false }));
    }
    let dir = companion_dir()?;
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(dir.join("quit"), b"quit");
    let deadline = Instant::now() + STOP_WAIT;
    loop {
        let status = status_value();
        if status.get("running").and_then(Value::as_bool) != Some(true) {
            return Ok(json!({ "running": false }));
        }
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(POLL).await;
    }
    Ok(json!({ "running": true }))
}

#[derive(Deserialize)]
pub(super) struct InvokeRequest {
    command: String,
    #[serde(default)]
    args: Value,
}

async fn invoke_companion(request: InvokeRequest) -> Result<Value, String> {
    if !ALLOWED_COMMANDS.contains(&request.command.as_str()) {
        return Err(format!("不支持的悬浮窗命令: {}", request.command));
    }
    let args = if request.args.is_null() {
        json!({})
    } else {
        request.args
    };
    let _ = ensure_running().await?;
    let dir = companion_dir()?;
    let inbox = dir.join("inbox");
    let _ = std::fs::create_dir_all(&inbox);
    let _ = std::fs::create_dir_all(dir.join("results"));

    // 同一命令只保留最新一条待处理请求，避免旧的拖动/同步请求堆积回放。
    let suffix = format!("-{}.json", request.command);
    if let Ok(rd) = std::fs::read_dir(&inbox) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(&suffix) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let payload = json!({ "seq": seq, "command": request.command, "args": args });
    let file_name = format!("{seq:020}-{}.json", request.command);
    write_atomic(&inbox.join(&file_name), payload.to_string().as_bytes())
        .map_err(|e| format!("写入悬浮窗命令失败: {e}"))?;

    // 等伴侣处理并写回结果；超时则按已受理返回（命令仍在收件箱里等待处理）。
    let result_path = dir.join("results").join(format!("{seq}.json"));
    let deadline = Instant::now() + RESULT_WAIT;
    loop {
        if let Some(result) = read_json_file(&result_path) {
            let _ = std::fs::remove_file(&result_path);
            let ok = result.get("ok").and_then(Value::as_bool).unwrap_or(false);
            if ok {
                return Ok(result.get("result").cloned().unwrap_or(Value::Null));
            }
            return Err(result
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("悬浮窗伴侣执行失败")
                .to_string());
        }
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(POLL).await;
    }
    Ok(Value::Null)
}

fn answer<T: serde::Serialize>(result: Result<T, String>) -> axum::response::Response {
    match result {
        Ok(value) => Json(json!({ "ok": true, "result": value })).into_response(),
        Err(error) => {
            log::warn!("[悬浮窗伴侣] {error}");
            withheld(StatusCode::INTERNAL_SERVER_ERROR)(error).into_response()
        }
    }
}

pub(super) async fn get_status(State(_state): State<Host>) -> axum::response::Response {
    Json(status_value()).into_response()
}

pub(super) async fn start(State(_state): State<Host>) -> axum::response::Response {
    answer(ensure_running().await.map(|_| status_value()))
}

pub(super) async fn stop(State(_state): State<Host>) -> axum::response::Response {
    answer(stop_companion().await)
}

pub(super) async fn invoke(
    State(_state): State<Host>,
    Json(request): Json<InvokeRequest>,
) -> axum::response::Response {
    answer(invoke_companion(request).await)
}
