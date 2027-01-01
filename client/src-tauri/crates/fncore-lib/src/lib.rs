//! `fncore-lib` — 可嵌入宿主进程的 FieldNotes 无头运行时。
//!
//! 与独立守护进程不同，本库不依赖 `current_exe()` 决议目录：
//! 调用方通过 `fn_start(base_dir, data_dir, web_port, no_web)` 显式注入中性部署目录，
//! 由 `fn_stop()` 有序释放 Web 监听、调度时钟、MaaFramework 与子进程。

mod logger;

use fnagent_aggregator::AggregatorState;
use fnagent_config::AppConfigState;
use fnagent_core as runtime;
use fnagent_maa::{CoreEvent, EventBus, MaaState};
use fnagent_web::WebSettings;
use std::ffi::{c_char, c_int};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
use tokio::sync::watch;

/// 领域事件总线广播通道容量，与无头守护进程保持一致。
const EVENT_BUS_CAPACITY: usize = 256;
/// `fn_start` 等待运行时就绪的最长时间。
const READY_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq)]
struct RuntimeDirs {
    base_dir: PathBuf,
    data_dir: PathBuf,
}

struct CoreState {
    stop_tx: watch::Sender<bool>,
    worker: Option<JoinHandle<()>>,
}

static CORE: OnceLock<Mutex<Option<CoreState>>> = OnceLock::new();

fn core_slot() -> &'static Mutex<Option<CoreState>> {
    CORE.get_or_init(|| Mutex::new(None))
}

/// 启动无头核心（幂等：重复调用直接返回成功）。
pub fn start(
    base_dir: PathBuf,
    data_dir: PathBuf,
    web_port: u16,
    no_web: bool,
) -> Result<(), String> {
    let slot = core_slot();
    let mut guard = slot.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if guard.is_some() {
        log::info!("fncore already running, ignoring duplicate fn_start");
        return Ok(());
    }

    let log_path = data_dir.join("debug").join("fncore.log");
    logger::init(&log_path, log::LevelFilter::Info)?;
    fnagent_storage::set_runtime_dirs(Some(base_dir.clone()), Some(data_dir.clone()));
    fnagent_platform::set_user_agent_runtime("Headless");

    let dirs = RuntimeDirs { base_dir, data_dir };
    let web_settings = WebSettings {
        enabled: !no_web,
        port: if web_port == 0 {
            fnagent_web::DEFAULT_PORT
        } else {
            web_port
        },
        allow_lan: false,
        public_origin: None,
        public_origin_source: "none",
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();

    let worker = std::thread::Builder::new()
        .name("fncore-worker".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build();
            let result = match runtime {
                Ok(runtime) => {
                    let result = runtime.block_on(serve(dirs, web_settings, stop_rx, ready_tx));
                    drop(runtime);
                    result
                }
                Err(err) => {
                    let message = format!("build Tokio runtime: {err}");
                    let _ = ready_tx.send(Err(message.clone()));
                    Err::<bool, String>(message)
                }
            };
            if let Err(err) = result {
                log::error!("fncore worker exited with error: {err}");
            }
            log::logger().flush();
        })
        .map_err(|err| format!("spawn fncore worker: {err}"))?;

    match ready_rx.recv_timeout(READY_TIMEOUT) {
        Ok(Ok(())) => {
            *guard = Some(CoreState {
                stop_tx,
                worker: Some(worker),
            });
            log::info!("fncore started");
            Ok(())
        }
        Ok(Err(err)) => {
            let _ = stop_tx.send(true);
            let _ = worker.join();
            Err(err)
        }
        Err(err) => {
            let _ = stop_tx.send(true);
            let _ = worker.join();
            Err(format!("fncore startup timed out or worker died: {err}"))
        }
    }
}

/// 有序停止无头核心（幂等：未运行时返回 `Ok(())`）。
pub fn stop() -> Result<(), String> {
    let slot = core_slot();
    let state = slot
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    let Some(state) = state else {
        return Ok(());
    };
    let _ = state.stop_tx.send(true);
    if let Some(worker) = state.worker {
        worker
            .join()
            .map_err(|_| "fncore worker thread panicked".to_string())?;
    }
    log::info!("fncore stopped");
    log::logger().flush();
    Ok(())
}

async fn wait_for_stop(stop_rx: &mut watch::Receiver<bool>) {
    loop {
        if *stop_rx.borrow() {
            return;
        }
        if stop_rx.changed().await.is_err() {
            return;
        }
    }
}

async fn serve(
    dirs: RuntimeDirs,
    web_settings: WebSettings,
    mut stop_rx: watch::Receiver<bool>,
    ready_tx: mpsc::Sender<Result<(), String>>,
) -> Result<bool, String> {
    let app_config = Arc::new(
        AppConfigState::acquire(&dirs.base_dir, &dirs.data_dir).map_err(|e| e.to_string())?,
    );
    if let Err(err) = fnagent_config::migrate_legacy_at_startup(&app_config, &dirs.data_dir) {
        log::error!("Credential migration failed (legacy fields preserved): {err}");
    }
    fnagent_telemetry::init_at_startup(&app_config);

    let maa_state = Arc::new(MaaState::default());
    let events = Arc::new(EventBus::new(EVENT_BUS_CAPACITY));
    let aggregator = Arc::new(
        AggregatorState::new(Some(dirs.data_dir.join("cache").join("aggregator")))
            .map_err(|err| format!("Failed to initialize aggregator state: {err}"))?,
    );

    match maa_state.library.load(None) {
        Ok(version) => log::info!("MaaFramework loaded, version: {version}"),
        Err(err) => {
            log::error!("MaaFramework startup initialization failed (continuing without DLL): {err}");
        }
    }

    let integrity_events = events.clone();
    tokio::task::spawn_blocking(move || {
        let report = runtime::integrity::run_startup_check(&integrity_events);
        log::info!("Core startup integrity check: {}", report.summary());
    });

    let startup = fnagent_app::schedule::startup(&app_config.snapshot().value, false, None);
    let clock = fnagent_app::unattended(
        app_config.clone(),
        maa_state.clone(),
        events.clone(),
        startup,
        || {},
    );
    // Headless builds have no WebView to handle QQ/Weixin command requests, so
    // forward them over the shared event bus (WebSocket listeners answer them).
    let qq_start: fnagent_app::bot::StartNotifier = {
        let events = events.clone();
        Arc::new(move |instance_id: String, request_id: String| {
            events.emit(CoreEvent::QqCommandStart {
                instance_id,
                request_id,
            })
        })
    };
    let qq_stats: fnagent_app::bot::StatNotifier = {
        let events = events.clone();
        Arc::new(move |kind: &'static str, request_id: String| {
            events.emit(CoreEvent::QqStatsRequest {
                kind: kind.to_string(),
                request_id,
            })
        })
    };
    tokio::spawn(fnagent_app::bot::run_qq(
        app_config.clone(),
        maa_state.clone(),
        qq_start.clone(),
        qq_stats.clone(),
    ));
    tokio::spawn(fnagent_app::bot::run_weixin(
        app_config.clone(),
        maa_state.clone(),
        qq_start,
        qq_stats,
    ));

    let radar = Arc::new(fnagent_web::RadarService::new());
    let result = if web_settings.enabled {
        let mut server = fnagent_web::WebServer::bind(
            web_settings,
            false,
            app_config.clone(),
            maa_state.clone(),
            events.clone(),
            aggregator,
            radar.clone(),
        )
        .await
        .map_err(|e| e.to_string())?
        .spawn();
        let restart = server.restart_requested();
        let _ = ready_tx.send(Ok(()));
        tokio::select! {
            () = restart => server.stop().await.map(|()| false).map_err(|e| e.to_string()),
            () = clock => Err("Scheduler exited unexpectedly".into()),
            result = server.serve_terminal(|code| log::info!("MaoDieHH pairing code (one-time, 10 min): {code}")) => Err(format!("Web service terminated unexpectedly: {result:?}")),
            () = wait_for_stop(&mut stop_rx) => server.stop().await.map(|()| false).map_err(|e| e.to_string()),
        }
    } else {
        let _ = ready_tx.send(Ok(()));
        tokio::select! {
            () = clock => Err("Scheduler exited unexpectedly".into()),
            () = wait_for_stop(&mut stop_rx) => Ok(false),
        }
    };

    fnagent_app::shutdown(&maa_state).await;
    let radar_for_shutdown = radar.clone();
    tokio::task::spawn_blocking(move || {
        radar_for_shutdown.shutdown();
        runtime::cleanup_core_before_exit(Some(&maa_state));
        fnagent_telemetry::on_app_exit();
    })
    .await
    .map_err(|e| e.to_string())?;
    log::logger().flush();
    result
}

/// 导出 C ABI：`fn_start_utf8` 供非 Windows 平台与跨语言宿主使用。
#[allow(improper_ctypes_definitions)]
#[no_mangle]
pub unsafe extern "C" fn fn_start_utf8(
    base_dir: *const c_char,
    data_dir: *const c_char,
    web_port: u16,
    no_web: bool,
) -> c_int {
    if base_dir.is_null() || data_dir.is_null() {
        return -1;
    }
    let base = std::ffi::CStr::from_ptr(base_dir).to_string_lossy().into_owned();
    let data = std::ffi::CStr::from_ptr(data_dir).to_string_lossy().into_owned();
    match start(PathBuf::from(base), PathBuf::from(data), web_port, no_web) {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("fncore: fn_start failed: {err}");
            -2
        }
    }
}

#[cfg(windows)]
#[allow(improper_ctypes_definitions)]
#[no_mangle]
pub unsafe extern "C" fn fn_start(
    base_dir: *const u16,
    data_dir: *const u16,
    web_port: u16,
    no_web: bool,
) -> c_int {
    if base_dir.is_null() || data_dir.is_null() {
        return -1;
    }
    let wide_len = |ptr: *const u16| {
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        len
    };
    let base = String::from_utf16_lossy(std::slice::from_raw_parts(base_dir, wide_len(base_dir)));
    let data = String::from_utf16_lossy(std::slice::from_raw_parts(data_dir, wide_len(data_dir)));
    match start(PathBuf::from(base), PathBuf::from(data), web_port, no_web) {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("fncore: fn_start failed: {err}");
            -2
        }
    }
}

#[cfg(not(windows))]
#[allow(improper_ctypes_definitions)]
#[no_mangle]
pub unsafe extern "C" fn fn_start(
    base_dir: *const c_char,
    data_dir: *const c_char,
    web_port: u16,
    no_web: bool,
) -> c_int {
    fn_start_utf8(base_dir, data_dir, web_port, no_web)
}

/// 导出 C ABI：停止无头核心并释放全部监听与子进程。
#[no_mangle]
pub extern "C" fn fn_stop() -> c_int {
    match stop() {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("fncore: fn_stop failed: {err}");
            -3
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_start_and_stop_are_idempotent_and_write_neutral_log() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_path_buf();
        let data = dir.path().to_path_buf();
        stop().unwrap();
        start(base.clone(), data.clone(), 18731, true).unwrap();
        start(base.clone(), data.clone(), 18731, true).unwrap();
        stop().unwrap();
        stop().unwrap();

        let log = std::fs::read_to_string(data.join("debug").join("fncore.log")).unwrap();
        assert!(log.contains("fncore started"));
        assert!(log.contains("fncore stopped"));
        assert!(!log.to_ascii_lowercase().contains("maapetit"));
    }
}
