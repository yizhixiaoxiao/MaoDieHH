//! 注入宿主内的中性日志器：仅写入 `{data_dir}/debug/fncore.log`，不向宿主 stderr 输出。

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

static LOGGER: OnceLock<CoreLogger> = OnceLock::new();

struct CoreLogger {
    level: log::LevelFilter,
    file: Option<Mutex<File>>,
}

impl CoreLogger {
    fn new(log_path: &Path, level: log::LevelFilter) -> Self {
        let file = open_log_file(log_path)
            .map(Mutex::new)
            .map_err(|err| {
                eprintln!(
                    "fncore: warning: failed to open log file {}: {err}",
                    log_path.display()
                );
            })
            .ok();
        Self { level, file }
    }
}

impl log::Log for CoreLogger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        metadata.level() <= self.level
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let timestamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let line = format!(
            "[{timestamp}][{}][{}] {}\n",
            record.level(),
            record.target(),
            record.args()
        );
        if let Some(file) = &self.file {
            let mut guard = file.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = guard.write_all(line.as_bytes());
        }
    }

    fn flush(&self) {
        if let Some(file) = &self.file {
            let mut guard = file.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = guard.flush();
        }
    }
}

fn open_log_file(log_path: &Path) -> std::io::Result<File> {
    if let Some(parent) = log_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    OpenOptions::new().create(true).append(true).open(log_path)
}

pub fn init(log_path: &Path, level: log::LevelFilter) -> Result<(), String> {
    if LOGGER.get().is_some() {
        return Ok(());
    }
    let logger = CoreLogger::new(log_path, level);
    if LOGGER.set(logger).is_err() {
        return Ok(());
    }
    if let Some(installed) = LOGGER.get() {
        log::set_logger(installed)
            .map(|()| log::set_max_level(level))
            .map_err(|err| format!("install core logger: {err}"))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use log::Log;

    #[test]
    fn core_logger_writes_only_to_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("debug").join("fncore.log");
        let logger = CoreLogger::new(&path, log::LevelFilter::Info);
        logger.log(
            &log::Record::builder()
                .args(format_args!("MaaFramework loaded"))
                .level(log::Level::Info)
                .target("fncore")
                .build(),
        );
        logger.flush();
        let content = fs::read_to_string(&path).unwrap();
        assert!(content.contains("[INFO][fncore] MaaFramework loaded"));
    }
}
