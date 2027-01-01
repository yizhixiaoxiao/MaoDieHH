//! 资源地图：桌面端壳层。
//!
//! 管理随发行包附带的本地抓取服务、保存显示设置与热键，以及导出文件。
//! 同一份实现在 `fnagent-web` 里，桌面和注入版的 Web 面板共用；这里只负责
//! Tauri 命令、事件与全局热键的接线。

use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use fnagent_web::RadarService;

pub struct RadarMapState {
    pub service: Arc<RadarService>,
}

impl RadarMapState {
    pub fn new(app: &AppHandle) -> Self {
        let service = Arc::new(RadarService::new());

        let refresh_app = app.clone();
        service.set_refresh_hook(Some(Arc::new(move || {
            let _ = refresh_app.emit("radar-map-refresh", ());
        })));

        let settings_app = app.clone();
        service.set_settings_hook(Some(Arc::new(move || {
            hotkeys::reload_hotkeys(&settings_app);
        })));

        let started_app = app.clone();
        service.set_started_hook(Some(Arc::new(move || {
            hotkeys::ensure_hotkey_thread(&started_app);
        })));

        Self { service }
    }
}

/// 前台退出时调用：先请本地服务自行收尾，再兜底结束子进程。
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<RadarMapState>() {
        state.service.shutdown();
    }
}

fn service(app: &AppHandle) -> Arc<RadarService> {
    app.state::<RadarMapState>().service.clone()
}

#[tauri::command]
pub async fn radar_map_start(app: AppHandle) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        service.ensure_server()?;
        Ok(service.status())
    })
    .await
    .map_err(|e| format!("启动资源地图任务失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_status(app: AppHandle) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || Ok(service.status()))
        .await
        .map_err(|e| format!("查询资源地图状态失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_capture(app: AppHandle, trigger: Option<String>) -> Result<Value, String> {
    let service = service(&app);
    let trigger = trigger.unwrap_or_else(|| "manual".to_string());
    tauri::async_runtime::spawn_blocking(move || service.capture(trigger))
        .await
        .map_err(|e| format!("资源地图抓取任务失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_save_settings(app: AppHandle, settings: Value) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || service.save_settings(settings))
        .await
        .map_err(|e| format!("保存资源地图设置失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_save_ui_settings(app: AppHandle, settings: Value) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || service.save_ui_settings(settings))
        .await
        .map_err(|e| format!("保存资源地图界面设置失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_set_capture_mode(app: AppHandle, mode: String) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || service.set_capture_mode(&mode))
        .await
        .map_err(|e| format!("切换抓取模式失败：{e}"))?
}

#[tauri::command]
pub async fn radar_map_set_extent(app: AppHandle, extent: String) -> Result<Value, String> {
    let service = service(&app);
    tauri::async_runtime::spawn_blocking(move || service.set_extent(&extent))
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

    fn register_now(service: &RadarService) {
        unsafe {
            let _ = UnregisterHotKey(None, HOTKEY_CAPTURE_ID);
            let _ = UnregisterHotKey(None, HOTKEY_TOGGLE_ID);
        }
        let settings = service.settings_snapshot();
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
        service.set_hotkey_message(msgs.join("；"));
    }

    pub fn ensure_hotkey_thread(app: &AppHandle) {
        let service = service(app);
        if service.hotkey_thread_id() != 0 {
            return;
        }
        let thread_service = service.clone();
        let spawned = std::thread::Builder::new()
            .name("radar-map-hotkeys".to_string())
            .spawn(move || {
                let service = thread_service;
                let tid = unsafe { windows::Win32::System::Threading::GetCurrentThreadId() };
                // Force the thread message queue into existence before publishing the id.
                unsafe {
                    let mut dummy: MSG = std::mem::zeroed();
                    let _ = PeekMessageW(&mut dummy, None, 0, 0, PM_NOREMOVE);
                }
                service.set_hotkey_thread_id(tid);
                register_now(&service);
                loop {
                    let mut msg: MSG = unsafe { std::mem::zeroed() };
                    let ret = unsafe { GetMessageW(&mut msg, None, 0, 0) };
                    if ret.0 <= 0 {
                        break;
                    }
                    if msg.message == WM_RELOAD {
                        register_now(&service);
                    } else if msg.message == WM_HOTKEY {
                        let id = msg.wParam.0 as i32;
                        if id == HOTKEY_CAPTURE_ID {
                            if service.is_running() {
                                let _ = service.start_single_capture("hotkey".to_string());
                            }
                        } else if id == HOTKEY_TOGGLE_ID {
                            let service = service.clone();
                            std::thread::spawn(move || {
                                if service.is_running() {
                                    let _ = service.toggle_auto(None);
                                }
                            });
                        }
                    }
                }
            });
        if spawned.is_err() {
            service.set_hotkey_thread_id(0);
        }
    }

    pub fn reload_hotkeys(app: &AppHandle) {
        let tid = service(app).hotkey_thread_id();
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
