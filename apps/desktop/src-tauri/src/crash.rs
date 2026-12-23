//! What is left of a crash: a panic writes a small file, and the web app takes
//! it on the next start and reports it with its own telemetry
//! (apps/frontend/helm/src/lib/native.ts). Sending it from the dying process
//! would need an HTTP client that still works then.
//!
//! Panics only: a fault inside the OS webview, or a kill, leaves no file.

use std::backtrace::Backtrace;
use std::fs;
use std::panic;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::State;

const FILE: &str = "last-crash.json";
/// A backtrace is a few KB; anything longer is not worth the upload.
const MAX_STACK: usize = 16 * 1024;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct CrashReport {
    #[serde(rename = "type")]
    kind: String,
    stack: String,
    /// Milliseconds since the epoch.
    at: u64,
}

pub struct CrashFile(PathBuf);

impl CrashFile {
    pub fn in_dir(dir: &Path) -> Self {
        Self(dir.join(FILE))
    }

    fn write(&self, report: &CrashReport) -> std::io::Result<()> {
        if let Some(dir) = self.0.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(&self.0, serde_json::to_vec(report)?)
    }

    /// The report, once: the file is gone afterwards, readable or not.
    fn take(&self) -> Option<CrashReport> {
        let bytes = fs::read(&self.0).ok()?;
        let _ = fs::remove_file(&self.0);
        serde_json::from_slice(&bytes).ok()
    }
}

/// Keeps every panic from now on, after the default hook printed it. The
/// panic message is left out, since it can hold user data; where it happened
/// is not.
pub fn install(dir: &Path) {
    let file = CrashFile::in_dir(dir);
    let default = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        default(info);
        let place = info.location().map(ToString::to_string).unwrap_or_default();
        let mut stack = format!("at {place}\n{}", Backtrace::force_capture());
        if let Some((end, _)) = stack.char_indices().nth(MAX_STACK) {
            stack.truncate(end);
        }
        let _ = file.write(&CrashReport {
            kind: "panic".to_owned(),
            stack,
            at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as u64),
        });
    }));
}

#[tauri::command]
pub fn take_crash_report(file: State<'_, CrashFile>) -> Option<CrashReport> {
    file.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_is_kept_for_the_next_start_and_taken_once() {
        let dir = std::env::temp_dir().join(format!("tropis-crash-{}", std::process::id()));
        install(&dir);

        let _ = std::thread::spawn(|| panic!("alice@example.com is not valid")).join();
        let _ = panic::take_hook();

        let file = CrashFile::in_dir(&dir);
        let report = file.take().expect("a report");
        assert_eq!(report.kind, "panic");
        assert!(report.stack.contains("crash.rs"), "{}", report.stack);
        assert!(!report.stack.contains("alice@example.com"));
        assert!(report.at > 0);
        assert_eq!(file.take(), None);
        let _ = fs::remove_dir_all(dir);
    }
}
