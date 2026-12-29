//! FN 内置 Custom Actions
//!
//! 提供 FN 特有的自定义动作实现，如 FN_SLEEP 等


use chrono::TimeZone;
use log::{info, warn};
use maa_framework::custom::FnAction;
use maa_framework::resource::Resource;


// ============================================================================
// FN_SLEEP Custom Action
// ============================================================================

/// FN_SLEEP 动作名称常量
const FN_SLEEP_ACTION: &str = "FN_SLEEP_ACTION";

/// FN_SLEEP custom action 回调函数
/// 从 custom_action_param 中读取 sleep_time（秒），执行等待操作
fn is_tasker_stopping(ctx: &maa_framework::context::Context) -> bool {
    let tasker_ptr = ctx.tasker_handle();
    if tasker_ptr.is_null() {
        return false;
    }

    // SAFETY: tasker_ptr 来自 Context::tasker_handle()，生命周期由 MaaFramework 管理，
    // 在 custom action 回调期间保证有效。此处仅做只读状态查询。
    unsafe { maa_framework::sys::MaaTaskerStopping(tasker_ptr) != 0 }
}

fn request_tasker_stop(ctx: &maa_framework::context::Context) -> bool {
    let tasker_ptr = ctx.tasker_handle();
    if tasker_ptr.is_null() {
        warn!("[FN] Tasker handle is null, cannot request stop");
        return false;
    }

    // SAFETY: tasker_ptr 来自 Context::tasker_handle()，生命周期由 MaaFramework 管理，
    // 在 custom action 回调期间保证有效。此处仅发送停止请求，不持有该指针。
    unsafe { maa_framework::sys::MaaTaskerPostStop(tasker_ptr) != 0 }
}

fn wait_with_stop_check(ctx: &maa_framework::context::Context, total_secs: u64) -> bool {
    const STEP: std::time::Duration = std::time::Duration::from_millis(200);
    let total = std::time::Duration::from_secs(total_secs);
    let start = std::time::Instant::now();

    while start.elapsed() < total {
        if is_tasker_stopping(ctx) {
            info!("[FN_WAIT] Stop requested, interrupting wait");
            return false;
        }

        let remain = total.saturating_sub(start.elapsed());
        std::thread::sleep(remain.min(STEP));
    }
    true
}

fn fncore_sleep_action_fn(
    ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    let param_str = args.param;
    info!("[FN_SLEEP] Received param: {}", param_str);

    // 解析 JSON 获取 sleep_time
    let sleep_seconds: u64 = match serde_json::from_str::<serde_json::Value>(param_str) {
        Ok(json) => json.get("sleep_time").and_then(|v| v.as_u64()).unwrap_or(5),
        Err(e) => {
            warn!(
                "[FN_SLEEP] Failed to parse param JSON: {}, using default 5s",
                e
            );
            5
        }
    };

    info!("[FN_SLEEP] Sleeping for {} seconds...", sleep_seconds);

    // 执行可中断睡眠（响应 stop）
    if !wait_with_stop_check(ctx, sleep_seconds) {
        warn!("[FN_SLEEP] Interrupted by stop request");
        return false;
    }

    info!("[FN_SLEEP] Sleep completed");
    true
}

// ============================================================================
// FN_WAITUNTIL Custom Action
// ============================================================================

/// FN_WAITUNTIL 动作名称常量
const FN_WAITUNTIL_ACTION: &str = "FN_WAITUNTIL_ACTION";

/// 夏令时向前跳变（gap）时，向后搜索首个有效本地时间的最大分钟数（现实中夏令时跳变均 <= 2 小时）
const MAX_DST_GAP_ADVANCE_MINUTES: i64 = 180;

fn pick_future_instant<Tz: chrono::TimeZone>(
    resolved: chrono::LocalResult<chrono::DateTime<Tz>>,
    now_utc: chrono::NaiveDateTime,
) -> Option<chrono::DateTime<Tz>> {
    match resolved {
        chrono::LocalResult::Single(dt) if dt.naive_utc() > now_utc => Some(dt),
        chrono::LocalResult::Ambiguous(earliest, latest) => {
            if earliest.naive_utc() > now_utc {
                Some(earliest)
            } else if latest.naive_utc() > now_utc {
                Some(latest)
            } else {
                None
            }
        }
        chrono::LocalResult::Single(_) | chrono::LocalResult::None => None,
    }
}

/// 计算距离下一个本地挂钟时刻 `target_hour:target_minute:00`（严格晚于 `now`）的等待时长。
///
/// 正确处理夏令时切换日：
/// - 拨慢重叠加时（`Ambiguous`）：优先选择尚未到来的最早时刻（先 `earliest`，否则 `latest`），均已过则顺延次日。
/// - 拨快跳过空洞（`None`）：若当日挂钟时间已过该区间则顺延次日；否则按分钟步进至跳变后的首个有效时刻。
/// - 跨日顺延：按次日挂钟日期重新解析本地时间，而非固定加 86,400 秒，避免 23/25 小时切换日产生 1 小时偏差。
fn compute_wait_until_duration<Tz, F>(
    now: chrono::DateTime<Tz>,
    target_hour: u32,
    target_minute: u32,
    resolve_local: F,
) -> Option<chrono::Duration>
where
    Tz: chrono::TimeZone,
    F: Fn(chrono::NaiveDateTime) -> chrono::LocalResult<chrono::DateTime<Tz>>,
{
    let now_utc = now.naive_utc();
    let now_local = now.naive_local();
    let today = now_local.date();

    for date in [Some(today), today.succ_opt()].into_iter().flatten() {
        let target_naive = date.and_hms_opt(target_hour, target_minute, 0)?;
        match resolve_local(target_naive) {
            chrono::LocalResult::None => {
                // 当日挂钟时间已越过该不存在区间（例如夏令时跳过 02:30 且当前已是 15:00），直接顺延次日
                if target_naive <= now_local {
                    continue;
                }
                // 目标落在未来的夏令时向前跳变区间内：按分钟步进至跳变后的首个有效时刻
                for offset_minutes in 1..=MAX_DST_GAP_ADVANCE_MINUTES {
                    let Some(shifted) =
                        target_naive.checked_add_signed(chrono::Duration::minutes(offset_minutes))
                    else {
                        break;
                    };
                    if let Some(dt) = pick_future_instant(resolve_local(shifted), now_utc) {
                        return Some(dt.naive_utc().signed_duration_since(now_utc));
                    }
                }
            }
            resolved => {
                if let Some(dt) = pick_future_instant(resolved, now_utc) {
                    return Some(dt.naive_utc().signed_duration_since(now_utc));
                }
            }
        }
    }

    None
}

/// FN_WAITUNTIL custom action 回调函数
/// 从 custom_action_param 中读取 target_time（HH:MM 格式），等待到该时间点
/// 仅支持 24 小时内：若目标时间已过则等待到次日该时间
fn fncore_waituntil_action_fn(
    ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    let param_str = args.param;
    info!("[FN_WAITUNTIL] Received param: {}", param_str);

    let Ok(json) = serde_json::from_str::<serde_json::Value>(param_str) else {
        warn!("[FN_WAITUNTIL] Failed to parse param JSON");
        return false;
    };

    let Some(target_time) = json
        .get("target_time")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    else {
        warn!("[FN_WAITUNTIL] Missing or empty 'target_time' parameter");
        return false;
    };
    let target_time = target_time.to_string();

    // 解析 HH:MM 格式
    let parts: Vec<&str> = target_time.split(':').collect();
    if parts.len() < 2 {
        warn!("[FN_WAITUNTIL] Invalid time format: {}", target_time);
        return false;
    }

    let target_hour: u32 = match parts[0].parse() {
        Ok(h) if h < 24 => h,
        _ => {
            warn!("[FN_WAITUNTIL] Invalid hour: {}", parts[0]);
            return false;
        }
    };

    let target_minute: u32 = match parts[1].parse() {
        Ok(m) if m < 60 => m,
        _ => {
            warn!("[FN_WAITUNTIL] Invalid minute: {}", parts[1]);
            return false;
        }
    };

    // 计算当前时间与目标时间的差值（兼容夏令时跳变与跨日偏移变化）
    let now = chrono::Local::now();
    let Some(wait_duration) =
        compute_wait_until_duration(now, target_hour, target_minute, |dt| {
            chrono::Local.from_local_datetime(&dt)
        })
    else {
        warn!(
            "[FN_WAITUNTIL] Failed to resolve target local time {:02}:{:02}",
            target_hour, target_minute
        );
        return false;
    };

    let wait_secs = wait_duration.num_seconds().max(0) as u64;
    info!(
        "[FN_WAITUNTIL] Waiting until {}:{:02} ({}s from now)",
        target_hour, target_minute, wait_secs
    );

    if !wait_with_stop_check(ctx, wait_secs) {
        warn!("[FN_WAITUNTIL] Interrupted by stop request");
        return false;
    }

    info!("[FN_WAITUNTIL] Wait completed, target time reached");
    true
}

// ============================================================================
// FN_LAUNCH Custom Action
// ============================================================================

/// FN_LAUNCH 动作名称常量
pub const FN_LAUNCH_ACTION: &str = "FN_LAUNCH_ACTION";

/// FN_LAUNCH custom action 回调函数
/// 从 custom_action_param 中读取 program, args, wait_for_exit，启动外部程序
fn fncore_launch_action_fn(
    _ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    let param_str = args.param;

    let json: serde_json::Value = match serde_json::from_str(param_str) {
        Ok(v) => v,
        Err(e) => {
            warn!("[FN_LAUNCH] Failed to parse param JSON: {}", e);
            return false;
        }
    };

    let program = match json.get("program").and_then(|v| v.as_str()) {
        Some(p) if !p.trim().is_empty() => p.to_string(),
        _ => {
            warn!("[FN_LAUNCH] Missing or empty 'program' parameter");
            return false;
        }
    };

    let args_str = json
        .get("args")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if fnagent_config::has_sealed_prefix(&args_str) {
        warn!("[FN_LAUNCH] Refusing to execute sealed enc:v2: args");
        return false;
    }

    let wait_for_exit = json
        .get("wait_for_exit")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let skip_if_running = json
        .get("skip_if_running")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let use_cmd = json
        .get("use_cmd")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    // 如果启用了跳过检查且程序已在运行，直接返回成功
    if skip_if_running && fnagent_platform::check_process_running(&program) {
        info!(
            "[FN_LAUNCH] Program '{}' is already running, skipping launch",
            program
        );
        return true;
    }

    info!(
        "[FN_LAUNCH] Launching: program={}, wait_for_exit={}",
        program, wait_for_exit
    );

    let args_vec: Vec<String> = if args_str.trim().is_empty() {
        Vec::new()
    } else {
        match shell_words::split(&args_str) {
            Ok(parsed) => parsed,
            Err(e) => {
                warn!(
                    "[FN_LAUNCH] Failed to parse arguments with shell_words ({}); falling back to whitespace split",
                    e
                );
                args_str.split_whitespace().map(|s| s.to_string()).collect()
            }
        }
    };

    let mut cmd = fnagent_platform::build_launch_command(&program, &args_vec, use_cmd);

    // 默认使用程序所在目录作为工作目录
    if let Some(parent) = std::path::Path::new(&program).parent() {
        if parent.exists() {
            cmd.current_dir(parent);
        }
    }

    if wait_for_exit {
        match cmd.status() {
            Ok(status) => {
                let exit_code = status.code().unwrap_or(-1);
                info!("[FN_LAUNCH] Process exited with code: {}", exit_code);
                true
            }
            Err(e) => {
                log::error!("[FN_LAUNCH] Failed to run program: {}", e);
                false
            }
        }
    } else {
        match cmd.spawn() {
            Ok(_) => {
                info!("[FN_LAUNCH] Process spawned (not waiting)");
                true
            }
            Err(e) => {
                log::error!("[FN_LAUNCH] Failed to spawn program: {}", e);
                false
            }
        }
    }
}

// ============================================================================
// FN_WEBHOOK Custom Action
// ============================================================================

/// FN_WEBHOOK 动作名称常量
pub const FN_WEBHOOK_ACTION: &str = "FN_WEBHOOK_ACTION";

const FN_WEBHOOK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// FN_WEBHOOK custom action 回调函数
/// 从 custom_action_param 中读取 url，执行 HTTP GET 请求
fn fncore_webhook_action_fn(
    ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    send_webhook_with_stop(args.param, || is_tasker_stopping(ctx))
}

#[cfg(test)]
fn send_webhook(param_str: &str) -> bool {
    send_webhook_with_stop(param_str, || false)
}

async fn wait_for_webhook_stop(is_stopping: &impl Fn() -> bool) {
    const STEP: std::time::Duration = std::time::Duration::from_millis(200);
    loop {
        if is_stopping() {
            return;
        }
        tokio::time::sleep(STEP).await;
    }
}

fn handle_webhook_outcome(outcome: Result<u16, fnagent_notification::QueueWebhookError>) -> bool {
    use fnagent_notification::QueueWebhookError;
    match outcome {
        Ok(status) => {
            info!("[FN_WEBHOOK] Response status: {}", status);
            true
        }
        Err(QueueWebhookError::InvalidUrl) => {
            warn!("[FN_WEBHOOK] Invalid or disallowed webhook URL");
            false
        }
        Err(QueueWebhookError::PrivateDenied) => {
            warn!("[FN_WEBHOOK] Refusing private or local webhook destination");
            false
        }
        Err(QueueWebhookError::ClientInit) => {
            log::error!("[FN_WEBHOOK] Failed to build HTTP client");
            false
        }
        Err(QueueWebhookError::Timeout) => {
            log::error!("[FN_WEBHOOK] Request timed out");
            false
        }
        Err(QueueWebhookError::Redirect(status)) => {
            warn!("[FN_WEBHOOK] Redirect response rejected: {}", status);
            false
        }
        Err(QueueWebhookError::HttpStatus(status)) => {
            warn!("[FN_WEBHOOK] Non-success status code: {}", status);
            false
        }
        Err(QueueWebhookError::RequestFailed) => {
            log::error!("[FN_WEBHOOK] Request failed");
            false
        }
    }
}

fn send_webhook_with_stop(param_str: &str, is_stopping: impl Fn() -> bool) -> bool {
    let json: serde_json::Value = match serde_json::from_str(param_str) {
        Ok(v) => v,
        Err(_) => {
            warn!("[FN_WEBHOOK] Failed to parse param JSON");
            return false;
        }
    };

    let url = match json.get("url").and_then(|v| v.as_str()) {
        Some(u) if !u.trim().is_empty() => u.to_string(),
        _ => {
            warn!("[FN_WEBHOOK] Missing or empty 'url' parameter");
            return false;
        }
    };

    if fnagent_config::has_sealed_prefix(&url) {
        warn!("[FN_WEBHOOK] Refusing to send request with sealed enc:v2: url");
        return false;
    }

    if is_stopping() {
        warn!("[FN_WEBHOOK] Interrupted by stop request");
        return false;
    }

    info!("[FN_WEBHOOK] Sending GET request");

    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(_) => {
            log::error!("[FN_WEBHOOK] Failed to initialize async runtime");
            return false;
        }
    };

    let outcome = runtime.block_on(async {
        tokio::select! {
            biased;
            () = wait_for_webhook_stop(&is_stopping) => None,
            result = fnagent_notification::send_queue_webhook_get(&url, FN_WEBHOOK_TIMEOUT) => Some(result),
        }
    });

    // Dropping the runtime would wait for uncancellable blocking DNS work.
    runtime.shutdown_background();
    match outcome {
        Some(result) => handle_webhook_outcome(result),
        None => {
            warn!("[FN_WEBHOOK] Interrupted by stop request");
            false
        }
    }
}

// ============================================================================
// FN_NOTIFY Custom Action
// ============================================================================

/// FN_NOTIFY 动作名称常量
const FN_NOTIFY_ACTION: &str = "FN_NOTIFY_ACTION";

/// FN_NOTIFY custom action 回调函数
/// 从 custom_action_param 中读取 title, body，发送系统通知
fn fncore_notify_action_fn(
    _ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    send_notification(args.param, |title, body| {
        notify_rust::Notification::new()
            .summary(title)
            .body(body)
            .show()
            .is_ok()
    })
}

fn send_notification(param_str: &str, show: impl FnOnce(&str, &str) -> bool) -> bool {
    let json: serde_json::Value = match serde_json::from_str(param_str) {
        Ok(v) => v,
        Err(_) => {
            warn!("[FN_NOTIFY] Failed to parse param JSON");
            return false;
        }
    };

    let title = json.get("title").and_then(|v| v.as_str()).unwrap_or("FN");

    let body = json.get("body").and_then(|v| v.as_str()).unwrap_or("");

    info!("[FN_NOTIFY] Sending notification");

    if show(title, body) {
        info!("[FN_NOTIFY] Notification sent successfully");
        true
    } else {
        log::error!("[FN_NOTIFY] Failed to send notification");
        false
    }
}

#[test]
fn queue_actions_keep_payload_out_of_logs() {
    use fnagent_notification::QueueWebhookError;
    use std::sync::Mutex;

    struct Capture(Mutex<Vec<String>>);
    static LOG: Capture = Capture(Mutex::new(Vec::new()));
    impl log::Log for Capture {
        fn enabled(&self, _: &log::Metadata<'_>) -> bool {
            true
        }
        fn log(&self, record: &log::Record<'_>) {
            if record.target() == module_path!() {
                self.0.lock().unwrap().push(record.args().to_string());
            }
        }
        fn flush(&self) {}
    }
    const CHILD_OK: &str = "queue log assertions passed";
    if std::env::var_os("MAA_QUEUE_LOG_CHILD").is_none() {
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fncore_actions::queue_actions_keep_payload_out_of_logs",
                "--nocapture",
            ])
            .env("MAA_QUEUE_LOG_CHILD", "1")
            .env("NO_PROXY", "127.0.0.1")
            .env("no_proxy", "127.0.0.1")
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        // An unmatched --exact filter also exits successfully.
        assert!(String::from_utf8_lossy(&result.stdout).contains(CHILD_OK));
        return;
    }
    log::set_logger(&LOG).unwrap();
    log::set_max_level(log::LevelFilter::Trace);
    assert!(!send_notification(
        "private-marker-invalid",
        |_, _| unreachable!()
    ));
    for accepted in [true, false] {
        let payload = r#"{"title":"private-marker-title","body":"private-marker-body"}"#;
        assert_eq!(
            send_notification(payload, |title, body| {
                assert_eq!(
                    (title, body),
                    ("private-marker-title", "private-marker-body")
                );
                accepted
            }),
            accepted
        );
    }
    assert!(!send_webhook("private-marker-invalid"));
    assert!(!send_webhook(r#"{"url":"private-marker-invalid"}"#));
    assert!(!send_webhook(r#"{"url":"enc:v2:private-marker"}"#));
    assert!(!send_webhook(
        r#"{"url":"http://169.254.169.254/private-marker-meta"}"#
    ));
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    assert!(!send_webhook(
        &serde_json::json!({"url": format!("http://{addr}/private-marker-url")}).to_string()
    ));
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert!(!send_webhook_with_stop(
        r#"{"url":"https://1.1.1.1/private-marker-stopped"}"#,
        || true
    ));
    assert!(handle_webhook_outcome(Ok(200)));
    assert!(!handle_webhook_outcome(Err(QueueWebhookError::Redirect(302))));
    assert!(!handle_webhook_outcome(Err(QueueWebhookError::HttpStatus(503))));
    let logs = LOG.0.lock().unwrap().join("\n");
    assert!(logs.contains("503") && logs.contains("302") && logs.contains("Failed to send notification"));
    assert!(!logs.contains("private-marker"));
    println!("{CHILD_OK}");
}

// ============================================================================
// FN_KILLPROC Custom Action
// ============================================================================

/// FN_KILLPROC 动作名称常量
pub const FN_KILLPROC_ACTION: &str = "FN_KILLPROC_ACTION";

fn fncore_killproc_action_impl(
    ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
    stop: &dyn Fn(i64) -> bool,
) -> bool {
    let param_str = args.param;
    info!("[FN_KILLPROC] Received param: {}", param_str);

    let json: serde_json::Value = match serde_json::from_str(param_str) {
        Ok(v) => v,
        Err(e) => {
            warn!("[FN_KILLPROC] Failed to parse param JSON: {}", e);
            return false;
        }
    };

    let kill_self = json
        .get("kill_self")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    if kill_self {
        info!("[FN_KILLPROC] Requesting graceful self-stop");

        // Resolve the native task while its callback still owns the context.
        if !stop(ctx.task_id()) {
            return false;
        }
        if !request_tasker_stop(ctx) {
            warn!("[FN_KILLPROC] Native stop deferred to the run owner");
        }
        return true;
    }

    let process_name = match json.get("process_name").and_then(|v| v.as_str()) {
        Some(p) if !p.trim().is_empty() => p.to_string(),
        _ => {
            warn!("[FN_KILLPROC] Missing or empty 'process_name' parameter");
            return false;
        }
    };

    info!("[FN_KILLPROC] Killing process: {}", process_name);
    kill_process_by_name(&process_name)
}

/// 按名称结束进程
fn kill_process_by_name(name: &str) -> bool {
    use std::process::Command;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        match Command::new("taskkill")
            .args(["/F", "/IM", name])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(output) => {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                if output.status.success() {
                    info!("[FN_KILLPROC] taskkill succeeded: {}", stdout.trim());
                    true
                } else {
                    warn!(
                        "[FN_KILLPROC] taskkill failed: stdout={}, stderr={}",
                        stdout.trim(),
                        stderr.trim()
                    );
                    false
                }
            }
            Err(e) => {
                log::error!("[FN_KILLPROC] Failed to execute taskkill: {}", e);
                false
            }
        }
    }

    #[cfg(not(windows))]
    {
        // macOS / Linux: 使用 killall，失败则 fallback 到 pkill
        match Command::new("killall").arg(name).output() {
            Ok(output) => {
                if output.status.success() {
                    info!("[FN_KILLPROC] killall succeeded");
                    true
                } else {
                    match Command::new("pkill").arg("-f").arg(name).output() {
                        Ok(o) if o.status.success() => {
                            info!("[FN_KILLPROC] pkill succeeded");
                            true
                        }
                        _ => {
                            let stderr = String::from_utf8_lossy(&output.stderr);
                            warn!("[FN_KILLPROC] killall/pkill failed: {}", stderr.trim());
                            false
                        }
                    }
                }
            }
            Err(e) => {
                log::error!("[FN_KILLPROC] Failed to execute killall: {}", e);
                false
            }
        }
    }
}

// ============================================================================
// FN_POWER Custom Action
// ============================================================================

/// FN_POWER 动作名称常量
pub const FN_POWER_ACTION: &str = "FN_POWER_ACTION";

/// FN_POWER custom action 回调函数
/// 从 custom_action_param 中读取 power_action，执行关机/重启/息屏/睡眠/静音/取消静音操作
fn fncore_power_action_fn(
    _ctx: &maa_framework::context::Context,
    args: &maa_framework::custom::ActionArgs,
) -> bool {
    let param_str = args.param;
    info!("[FN_POWER] Received param: {}", param_str);

    let json: serde_json::Value = match serde_json::from_str(param_str) {
        Ok(v) => v,
        Err(e) => {
            warn!("[FN_POWER] Failed to parse param JSON: {}", e);
            return false;
        }
    };

    let action = json
        .get("power_action")
        .and_then(|v| v.as_str())
        .unwrap_or("shutdown");

    info!("[FN_POWER] Executing power action: {}", action);

    match action {
        "shutdown" => execute_power_shutdown(),
        "restart" => execute_power_restart(),
        "screenoff" => execute_power_screenoff(),
        "sleep" => execute_power_sleep(),
        "mute" => execute_power_set_mute(true),
        "unmute" => execute_power_set_mute(false),
        _ => {
            warn!("[FN_POWER] Unknown power action: {}", action);
            false
        }
    }
}

fn execute_power_shutdown() -> bool {
    use std::process::Command;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        match Command::new("shutdown")
            .args(["/s", "/f", "/t", "0"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(_) => {
                info!("[FN_POWER] Shutdown command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Shutdown failed: {}", e);
                false
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        match Command::new("osascript")
            .args(["-e", "tell app \"System Events\" to shut down"])
            .spawn()
        {
            Ok(_) => {
                info!("[FN_POWER] Shutdown command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Shutdown failed: {}", e);
                false
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        match Command::new("systemctl").arg("poweroff").spawn() {
            Ok(_) => {
                info!("[FN_POWER] Shutdown command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Shutdown failed: {}", e);
                false
            }
        }
    }
}

fn execute_power_restart() -> bool {
    use std::process::Command;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        match Command::new("shutdown")
            .args(["/r", "/f", "/t", "0"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(_) => {
                info!("[FN_POWER] Restart command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Restart failed: {}", e);
                false
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        match Command::new("osascript")
            .args(["-e", "tell app \"System Events\" to restart"])
            .spawn()
        {
            Ok(_) => {
                info!("[FN_POWER] Restart command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Restart failed: {}", e);
                false
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        match Command::new("systemctl").arg("reboot").spawn() {
            Ok(_) => {
                info!("[FN_POWER] Restart command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Restart failed: {}", e);
                false
            }
        }
    }
}

fn execute_power_screenoff() -> bool {
    #[cfg(windows)]
    {
        use winsafe::co::SC;
        use winsafe::msg::WmSysCommand;
        use winsafe::{HWND, POINT};
        unsafe {
            // NOTE: POINT::from(2) is equal to LPARAM(2)

            HWND::BROADCAST.SendMessage(WmSysCommand {
                request: SC::MONITORPOWER,
                position: POINT::from(2),
            });
        }
        info!("[FN_POWER] Screen off command issued (Windows)");
        true
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        match Command::new("pmset").arg("displaysleepnow").spawn() {
            Ok(_) => {
                info!("[FN_POWER] Screen off command issued (macOS)");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Screen off failed: {}", e);
                false
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        use std::env;
        use std::process::Command;
        if let Ok(value) = env::var("XDG_SESSION_TYPE") {
            if value == "wayland" {
                log::error!("[FN_POWER] Screen off on Wayland is not available");
                return false;
            }
        }
        match Command::new("xset").args(["dpms", "force", "off"]).spawn() {
            Ok(_) => {
                info!("[FN_POWER] Screen off command issued (Linux)");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Screen off failed: {}", e);
                false
            }
        }
    }
}

fn execute_power_sleep() -> bool {
    use std::process::Command;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        match Command::new("rundll32.exe")
            .args(["powrprof.dll,SetSuspendState", "0,1,0"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(_) => {
                info!("[FN_POWER] Sleep command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Sleep failed: {}", e);
                false
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        match Command::new("pmset").arg("sleepnow").spawn() {
            Ok(_) => {
                info!("[FN_POWER] Sleep command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Sleep failed: {}", e);
                false
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        match Command::new("systemctl").arg("suspend").spawn() {
            Ok(_) => {
                info!("[FN_POWER] Sleep command issued");
                true
            }
            Err(e) => {
                log::error!("[FN_POWER] Sleep failed: {}", e);
                false
            }
        }
    }
}

fn execute_power_set_mute(muted: bool) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
        use windows::Win32::Media::Audio::{
            eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
        };
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
        };

        struct ComUninitializeGuard(bool);

        impl Drop for ComUninitializeGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }

        let _com_guard =
            ComUninitializeGuard(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() });
        let result: windows::core::Result<()> = (|| unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
            let endpoint_volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
            endpoint_volume.SetMute(muted, std::ptr::null())?;
            Ok(())
        })();

        match result {
            Ok(()) => {
                info!(
                    "[FN_POWER] Audio {} (Windows)",
                    if muted { "muted" } else { "unmuted" }
                );
                true
            }
            Err(e) => {
                log::error!(
                    "[FN_POWER] Failed to {} audio (Windows): {}",
                    if muted { "mute" } else { "unmute" },
                    e
                );
                false
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;

        let script = if muted {
            "set volume with output muted"
        } else {
            "set volume without output muted"
        };
        match Command::new("osascript").args(["-e", script]).status() {
            Ok(status) if status.success() => {
                info!(
                    "[FN_POWER] Audio {} (macOS)",
                    if muted { "muted" } else { "unmuted" }
                );
                true
            }
            Ok(status) => {
                log::error!(
                    "[FN_POWER] Failed to {} audio (macOS), exit status: {}",
                    if muted { "mute" } else { "unmute" },
                    status
                );
                false
            }
            Err(e) => {
                log::error!(
                    "[FN_POWER] Failed to {} audio (macOS): {}",
                    if muted { "mute" } else { "unmute" },
                    e
                );
                false
            }
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        use std::process::Command;

        let mute_value = if muted { "1" } else { "0" };
        let commands: [(&str, &[&str]); 2] = [
            ("wpctl", &["set-mute", "@DEFAULT_AUDIO_SINK@", mute_value]),
            ("pactl", &["set-sink-mute", "@DEFAULT_SINK@", mute_value]),
        ];

        for (program, args) in commands {
            match Command::new(program).args(args).status() {
                Ok(status) if status.success() => {
                    info!(
                        "[FN_POWER] Audio {} (Linux, {})",
                        if muted { "muted" } else { "unmuted" },
                        program
                    );
                    return true;
                }
                Ok(status) => warn!(
                    "[FN_POWER] {} failed to {} audio, exit status: {}",
                    program,
                    if muted { "mute" } else { "unmute" },
                    status
                ),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    info!("[FN_POWER] {} is unavailable, trying fallback", program)
                }
                Err(e) => warn!(
                    "[FN_POWER] Failed to run {} while trying to {} audio: {}",
                    program,
                    if muted { "mute" } else { "unmute" },
                    e
                ),
            }
        }

        log::error!(
            "[FN_POWER] Failed to {} audio: no supported Linux audio control succeeded",
            if muted { "mute" } else { "unmute" }
        );
        false
    }
}

// ============================================================================
// 宿主机特权动作清单（与下方注册入口共享同一常量来源）
// ============================================================================

/// 宿主机级特权 FN 内置自定义动作名称（Web 端严禁注入、调用或篡改）。
pub const PRIVILEGED_FN_ACTIONS: &[&str] = &[
    FN_LAUNCH_ACTION,
    FN_WEBHOOK_ACTION,
    FN_KILLPROC_ACTION,
    FN_POWER_ACTION,
];

/// 绑定到宿主机级特权 FN 动作的默认任务入口 / 节点名称。
pub const PRIVILEGED_FN_ENTRIES: &[&str] = &[
    "FN_LAUNCH",
    "FN_WEBHOOK",
    "FN_KILLPROC",
    "FN_POWER",
];

// ============================================================================
// 注册入口
// ============================================================================

/// 为资源注册所有 FN 内置 custom actions
/// 在资源创建后调用此函数
pub fn register_all_fncore_actions(
    resource: &Resource,
    stop: impl Fn(i64) -> bool + Send + Sync + 'static,
) -> Result<(), String> {
    let mut failed_count = 0;

    // 定义一个局部宏打印日志并统计失败
    macro_rules! reg_action {
        ($name:expr, $fn_name:expr) => {
            let wrapper = move |ctx: &maa_framework::context::Context,
                                args: &maa_framework::custom::ActionArgs|
                  -> bool {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| $fn_name(ctx, args)))
                    .unwrap_or_else(|_| {
                        log::error!("[FN] Custom action {} panicked", $name);
                        false
                    })
            };

            if let Err(e) = resource.register_custom_action($name, Box::new(FnAction::new(wrapper)))
            {
                warn!("[FN] Failed to register {}: {:?}", $name, e);
                failed_count += 1;
            } else {
                info!("[FN] Custom action {} registered successfully", $name);
            }
        };
    }

    reg_action!(FN_SLEEP_ACTION, fncore_sleep_action_fn);
    reg_action!(FN_WAITUNTIL_ACTION, fncore_waituntil_action_fn);
    reg_action!(FN_LAUNCH_ACTION, fncore_launch_action_fn);
    reg_action!(FN_WEBHOOK_ACTION, fncore_webhook_action_fn);
    reg_action!(FN_NOTIFY_ACTION, fncore_notify_action_fn);
    reg_action!(FN_POWER_ACTION, fncore_power_action_fn);


    let killproc_wrapper = move |ctx: &maa_framework::context::Context,
                                 args: &maa_framework::custom::ActionArgs|
          -> bool {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            fncore_killproc_action_impl(ctx, args, &stop)
        }))
        .unwrap_or_else(|e| {
            let msg = if let Some(s) = e.downcast_ref::<&str>() {
                s.to_string()
            } else if let Some(s) = e.downcast_ref::<String>() {
                s.clone()
            } else {
                "Unknown panic payload".to_string()
            };
            log::error!(
                "[FN] Custom action {} panicked: {}",
                FN_KILLPROC_ACTION,
                msg
            );
            false
        })
    };

    if let Err(e) = resource.register_custom_action(
        FN_KILLPROC_ACTION,
        Box::new(FnAction::new(killproc_wrapper)),
    ) {
        warn!("[FN] Failed to register {}: {:?}", FN_KILLPROC_ACTION, e);
        failed_count += 1;
    } else {
        info!(
            "[FN] Custom action {} registered successfully",
            FN_KILLPROC_ACTION
        );
    }

    if failed_count > 0 {
        warn!(
            "[FN] Failed to register {} custom actions, continuing anyway",
            failed_count
        );
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::compute_wait_until_duration;
    use chrono::{DateTime, Duration, FixedOffset, LocalResult, NaiveDate, NaiveDateTime, TimeZone};

    fn naive(date: (i32, u32, u32), time: (u32, u32, u32)) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(date.0, date.1, date.2)
            .unwrap()
            .and_hms_opt(time.0, time.1, time.2)
            .unwrap()
    }

    fn fixed_dt(
        offset_hours: i32,
        date: (i32, u32, u32),
        time: (u32, u32, u32),
    ) -> DateTime<FixedOffset> {
        let offset = FixedOffset::east_opt(offset_hours * 3600).unwrap();
        offset
            .from_local_datetime(&naive(date, time))
            .single()
            .unwrap()
    }

    /// 模拟 2026 年美国东部时区（EST = UTC-5，EDT = UTC-4）：
    /// - 2026-03-08 02:00 -> 03:00 春季拨快（[02:00, 03:00) 不存在）
    /// - 2026-11-01 02:00 -> 01:00 秋季拨慢（[01:00, 02:00) 重复两次：先 EDT 后 EST）
    fn resolve_us_eastern_2026(local: NaiveDateTime) -> LocalResult<DateTime<FixedOffset>> {
        let est = FixedOffset::east_opt(-5 * 3600).unwrap();
        let edt = FixedOffset::east_opt(-4 * 3600).unwrap();
        let spring_start = naive((2026, 3, 8), (2, 0, 0));
        let spring_end = naive((2026, 3, 8), (3, 0, 0));
        let fall_start = naive((2026, 11, 1), (1, 0, 0));
        let fall_end = naive((2026, 11, 1), (2, 0, 0));

        if local < spring_start {
            est.from_local_datetime(&local)
        } else if local < spring_end {
            LocalResult::None
        } else if local < fall_start {
            edt.from_local_datetime(&local)
        } else if local < fall_end {
            let earliest = edt.from_local_datetime(&local).single().unwrap();
            let latest = est.from_local_datetime(&local).single().unwrap();
            LocalResult::Ambiguous(earliest, latest)
        } else {
            est.from_local_datetime(&local)
        }
    }

    #[test]
    fn waituntil_normal_day_same_day_and_next_day() {
        let utc8 = FixedOffset::east_opt(8 * 3600).unwrap();
        let resolve = |local: NaiveDateTime| utc8.from_local_datetime(&local);

        // 当日尚未到达的目标时间
        let now = fixed_dt(8, (2026, 6, 15), (10, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 14, 30, resolve),
            Some(Duration::minutes(4 * 60 + 30))
        );

        // 当日已过目标时间，顺延至次日同一挂钟时间
        let now = fixed_dt(8, (2026, 6, 15), (15, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 8, 0, resolve),
            Some(Duration::hours(17))
        );

        // 恰好等于目标时刻，视为已过并顺延至次日
        let now = fixed_dt(8, (2026, 6, 15), (8, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 8, 0, resolve),
            Some(Duration::hours(24))
        );
    }

    #[test]
    fn waituntil_spring_forward_night_uses_tomorrow_wall_clock() {
        // 2026-03-07 22:00 EST -> 2026-03-08 08:00 EDT（23 小时日，实际仅间隔 9 小时而非 10 小时）
        let now = fixed_dt(-5, (2026, 3, 7), (22, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 8, 0, resolve_us_eastern_2026),
            Some(Duration::hours(9))
        );
    }

    #[test]
    fn waituntil_fall_back_night_uses_tomorrow_wall_clock() {
        // 2026-10-31 22:00 EDT -> 2026-11-01 08:00 EST（25 小时日，实际间隔 11 小时而非 10 小时）
        let now = fixed_dt(-4, (2026, 10, 31), (22, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 8, 0, resolve_us_eastern_2026),
            Some(Duration::hours(11))
        );
    }

    #[test]
    fn waituntil_fall_back_ambiguous_target() {
        // 第一次 01:30（EDT）之前 -> 命中 earliest（01:30 EDT）
        let before_first = fixed_dt(-4, (2026, 11, 1), (0, 30, 0));
        assert_eq!(
            compute_wait_until_duration(before_first, 1, 30, resolve_us_eastern_2026),
            Some(Duration::hours(1))
        );

        // 介于第一次与第二次 01:30 之间（仍在 EDT） -> 命中 latest（01:30 EST）
        let between_edt = fixed_dt(-4, (2026, 11, 1), (1, 45, 0));
        assert_eq!(
            compute_wait_until_duration(between_edt, 1, 30, resolve_us_eastern_2026),
            Some(Duration::minutes(45))
        );

        // 介于第一次与第二次 01:30 之间（已切至 EST） -> 命中 latest（01:30 EST）
        let between_est = fixed_dt(-5, (2026, 11, 1), (1, 15, 0));
        assert_eq!(
            compute_wait_until_duration(between_est, 1, 30, resolve_us_eastern_2026),
            Some(Duration::minutes(15))
        );

        // 两次 01:30 均已过去 -> 顺延至次日 01:30 EST，不报错
        let after_both = fixed_dt(-5, (2026, 11, 1), (15, 0, 0));
        assert_eq!(
            compute_wait_until_duration(after_both, 1, 30, resolve_us_eastern_2026),
            Some(Duration::minutes(10 * 60 + 30))
        );
    }

    #[test]
    fn waituntil_spring_forward_gap_target() {
        // 跳变前（01:00 EST）等待被跳过的 02:30 -> 顺延至跳变后的首个有效时刻 03:00 EDT（1 小时）
        let before_gap = fixed_dt(-5, (2026, 3, 8), (1, 0, 0));
        assert_eq!(
            compute_wait_until_duration(before_gap, 2, 30, resolve_us_eastern_2026),
            Some(Duration::hours(1))
        );

        // 跳变后（15:00 EDT）等待 02:30 -> 当日挂钟已过，顺延至次日 02:30 EDT（11 小时 30 分）
        let after_gap = fixed_dt(-4, (2026, 3, 8), (15, 0, 0));
        assert_eq!(
            compute_wait_until_duration(after_gap, 2, 30, resolve_us_eastern_2026),
            Some(Duration::minutes(11 * 60 + 30))
        );

        // 前一晚（22:00 EST）等待次日被跳过的 02:30 -> 次日跳变后首个有效时刻 03:00 EDT（4 小时）
        let prev_night = fixed_dt(-5, (2026, 3, 7), (22, 0, 0));
        assert_eq!(
            compute_wait_until_duration(prev_night, 2, 30, resolve_us_eastern_2026),
            Some(Duration::hours(4))
        );
    }

    #[test]
    fn waituntil_rejects_invalid_target_time() {
        let now = fixed_dt(-5, (2026, 3, 7), (12, 0, 0));
        assert_eq!(
            compute_wait_until_duration(now, 24, 0, resolve_us_eastern_2026),
            None
        );
        assert_eq!(
            compute_wait_until_duration(now, 12, 60, resolve_us_eastern_2026),
            None
        );
    }
}
