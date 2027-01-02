//! 悬浮窗伴侣进程（`MaoDieHH.exe --overlay-companion`）的驱动循环。
//!
//! 注入版的页面跑在浏览器里，没法直接创建置顶透明悬浮窗。注入核心（`fnagent-web` 的
//! `overlay_companion` 中继）按需把桌面壳以 `--overlay-companion` 拉起：本进程不启动后端、
//! 不建主窗口、不注册全局热键，只管理悬浮窗，并轮询文件收件箱执行浏览器发来的同步命令，
//! 同时把心跳（含小地图当前状态）写回 `status.json` 供浏览器合并显示。

use fnagent_storage::{get_app_data_dir, write_atomic};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use super::minimap::{self, MinimapState, MinimapSyncedSettings};
use super::overlay::fishing::window as fishing_window;
use super::overlay::fishing::FishingOverlayOptions;
use super::overlay::star_order;

const POLL: Duration = Duration::from_millis(60);
const HEARTBEAT: Duration = Duration::from_millis(400);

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

pub(crate) fn start(app: AppHandle) {
    tauri::async_runtime::spawn(run_loop(app));
}

async fn run_loop(app: AppHandle) {
    let Ok(dir) = companion_dir() else {
        log::error!("[悬浮窗伴侣] 无法解析数据目录，退出");
        app.exit(1);
        return;
    };
    let inbox = dir.join("inbox");
    let results = dir.join("results");
    let _ = std::fs::create_dir_all(&inbox);
    let _ = std::fs::create_dir_all(&results);
    for sub in [&inbox, &results] {
        if let Ok(rd) = std::fs::read_dir(sub) {
            for entry in rd.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    let _ = std::fs::remove_file(dir.join("quit"));
    let state = app.state::<Arc<MinimapState>>().inner().clone();
    log::info!("[悬浮窗伴侣] 启动 pid={} dir={}", std::process::id(), dir.display());

    let mut last_heartbeat: Option<Instant> = None;
    loop {
        if dir.join("quit").exists() {
            let _ = std::fs::remove_file(dir.join("quit"));
            let _ = std::fs::remove_file(dir.join("status.json"));
            log::info!("[悬浮窗伴侣] 收到退出信号，进程结束");
            super::overlay::close(&app);
            app.exit(0);
            return;
        }

        if last_heartbeat.map_or(true, |at| at.elapsed() >= HEARTBEAT) {
            write_status(&dir, &app, &state);
            last_heartbeat = Some(Instant::now());
        }

        let mut pending: Vec<(String, PathBuf)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&inbox) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.ends_with(".json") {
                    pending.push((name, entry.path()));
                }
            }
        }
        pending.sort();
        for (_, path) in pending {
            process_file(&app, &state, &dir, &path).await;
            let _ = std::fs::remove_file(&path);
        }
        tokio::time::sleep(POLL).await;
    }
}

fn write_status(dir: &Path, app: &AppHandle, state: &Arc<MinimapState>) {
    let payload = json!({
        "pid": std::process::id(),
        "updatedAt": unix_ms(),
        "minimap": minimap::companion_status_snapshot(app, state),
        "fishing": super::overlay::fishing::companion_status_snapshot(),
    });
    let _ = write_atomic(&dir.join("status.json"), payload.to_string().as_bytes());
}

fn read_args_number(args: &Value, keys: &[&str]) -> Option<f64> {
    keys.iter()
        .find_map(|key| args.get(*key).and_then(Value::as_f64))
}

fn read_args_bool(args: &Value, keys: &[&str]) -> Option<bool> {
    keys.iter()
        .find_map(|key| args.get(*key).and_then(Value::as_bool))
}

async fn process_file(app: &AppHandle, state: &Arc<MinimapState>, dir: &Path, path: &Path) {
    let raw = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            log::warn!("[悬浮窗伴侣] 读取命令文件失败: {error}");
            return;
        }
    };
    let value: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
        Ok(value) => value,
        Err(error) => {
            log::warn!("[悬浮窗伴侣] 解析命令文件失败: {error}");
            return;
        }
    };
    let seq = value.get("seq").and_then(Value::as_u64).unwrap_or(0);
    let command = value
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let args = value.get("args").cloned().unwrap_or_else(|| json!({}));
    let outcome = dispatch(app, state, &command, args).await;
    let result = match outcome {
        Ok(value) => json!({ "ok": true, "result": value }),
        Err(error) => {
            log::warn!("[悬浮窗伴侣] 命令 {command} 失败: {error}");
            json!({ "ok": false, "error": error })
        }
    };
    if seq > 0 {
        let target = dir.join("results").join(format!("{seq}.json"));
        let _ = write_atomic(&target, result.to_string().as_bytes());
    }
}

async fn dispatch(
    app: &AppHandle,
    state: &Arc<MinimapState>,
    command: &str,
    args: Value,
) -> Result<Value, String> {
    match command {
        "sync_minimap_settings" => {
            let settings_value = args.get("settings").cloned().unwrap_or(Value::Null);
            let settings: MinimapSyncedSettings = serde_json::from_value(settings_value)
                .map_err(|e| format!("小地图设置无效: {e}"))?;
            let broadcast = args.get("broadcast").and_then(Value::as_bool);
            minimap::sync_minimap_settings_with_state(app.clone(), state.clone(), settings, broadcast)?;
            Ok(Value::Null)
        }
        "open_minimap_window" => {
            let rect = minimap::open_minimap_window_with_state(
                app.clone(),
                state.clone(),
                read_args_number(&args, &["x"]),
                read_args_number(&args, &["y"]),
                read_args_number(&args, &["width"]),
                read_args_number(&args, &["height"]),
                read_args_bool(&args, &["editMode", "edit_mode"]),
            )
            .await?;
            Ok(serde_json::to_value(rect).unwrap_or(Value::Null))
        }
        "close_minimap_window" => {
            minimap::close_minimap_window_with_state(app.clone(), state.clone()).await?;
            Ok(Value::Null)
        }
        "set_minimap_edit_mode" => {
            let editing = read_args_bool(&args, &["editing"]).unwrap_or(false);
            let mode = minimap::set_minimap_edit_mode_with_state(app.clone(), state.clone(), editing).await?;
            Ok(Value::Bool(mode))
        }
        "set_minimap_window_mode" => {
            let window_mode = args
                .get("windowMode")
                .or_else(|| args.get("window_mode"))
                .and_then(Value::as_str)
                .unwrap_or("overlay")
                .to_string();
            let mode = minimap::set_minimap_window_mode_with_state(app.clone(), state.clone(), window_mode).await?;
            Ok(Value::String(mode))
        }
        "sync_fishing_overlay" => {
            let options_value = args.get("options").cloned().unwrap_or(Value::Null);
            let options: FishingOverlayOptions = serde_json::from_value(options_value)
                .map_err(|e| format!("钓鱼悬浮窗选项无效: {e}"))?;
            fishing_window::sync_fishing_overlay(app.clone(), options).await?;
            Ok(Value::Null)
        }
        "sync_star_order_reminder" => {
            let enabled = args.get("enabled").and_then(Value::as_bool).unwrap_or(false);
            let muted = args.get("muted").and_then(Value::as_bool).unwrap_or(false);
            let settings = args.get("settings").cloned().unwrap_or_else(|| json!({}));
            star_order::sync_star_order_from_json(app, enabled, muted, settings)?;
            Ok(Value::Null)
        }
        other => Err(format!("不支持的悬浮窗命令: {other}")),
    }
}
