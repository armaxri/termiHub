//! The real desktop logging init writes the serial first-bytes trace to the
//! application log when `TERMIHUB_FILE_LOG` asks for it (#7440).
//!
//! Each case runs [`init_tracing`] in a child process (this test binary,
//! re-run for [`real_init_child`] alone), so the subscriber is the process's
//! global default and tracing's callsite interest is decided by it alone, as
//! in the app.

use super::*;

/// Env var that turns [`real_init_child`] from a no-op into the child half of
/// the tests below.
const CHILD_ENV: &str = "TERMIHUB_TEST_7440_DESKTOP_INIT";

/// Child process: install the desktop's real global subscriber, then trace one
/// serial session at a desktop hop.
#[test]
#[ignore = "helper: real_init_logs_the_serial_trace_when_asked_for"]
fn real_init_child() {
    use termihub_core::session::serial_trace::{self, TracePoint};
    if std::env::var_os(CHILD_ENV).is_none() {
        return;
    }
    let _init = init_tracing();
    serial_trace::sessions().begin("dev-7440-session");
    serial_trace::sessions().record("dev-7440-session", TracePoint::DesktopInput, b"hello1\r");
    tracing::info!("child done");
}

/// Run [`real_init_child`] with `file_log` as `TERMIHUB_FILE_LOG`; the text of
/// the application log it wrote.
fn log_of_real_init(file_log: Option<&str>) -> String {
    let dir = tempfile::tempdir().unwrap();
    let logs = dir.path().join("logs");
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "--ignored",
            "--exact",
            "boot::logging::tests::real_init_child",
            "--nocapture",
        ])
        .env(CHILD_ENV, "1")
        .env("HOME", dir.path())
        .env("XDG_CONFIG_HOME", dir.path())
        .env("TERMIHUB_CONFIG_DIR", dir.path().join("config"))
        .env(file_log::LOG_DIR_ENV, &logs)
        .env_remove("RUST_LOG")
        .env_remove("TERMIHUB_FILE_LOG")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(directive) = file_log {
        child.env("TERMIHUB_FILE_LOG", directive);
    }
    let status = child.status().unwrap();
    assert!(status.success(), "child failed: {status}");
    let text = std::fs::read_to_string(logs.join("termihub.log")).unwrap_or_default();
    assert!(
        text.contains("child done"),
        "the application log in {logs:?} lost the last record:\n{text}"
    );
    text
}

/// `TERMIHUB_FILE_LOG=info,serial_trace=debug` puts the trace in the file,
/// and the file names the filter it keeps. The Pi run logged nothing: the
/// global filter kept `serial_trace` at the default's `info`.
#[test]
fn real_init_logs_the_serial_trace_when_asked_for() {
    let text = log_of_real_init(Some("info,serial_trace=debug"));
    assert!(
        text.lines().any(|l| l.contains("serial_trace")
            && l.contains("point=\"desktop.input\"")
            && l.contains("bytes=hello1\\r")),
        "no desktop.input trace in:\n{text}"
    );
    assert!(
        text.lines()
            .any(|l| l.contains("application log file filter") && l.contains("serial_trace=debug")),
        "the log does not name its filter:\n{text}"
    );
}

/// Without a by-name request, a blanket `debug` included, there is no trace.
#[test]
fn real_init_logs_no_serial_trace_unless_asked_for_by_name() {
    for file_log in [None, Some("debug")] {
        let text = log_of_real_init(file_log);
        assert!(
            !text.contains("serial_trace"),
            "traced with {file_log:?}:\n{text}"
        );
    }
}

#[test]
fn the_global_filter_widens_only_for_a_by_name_request() {
    let names = |file_override| global_env_filter(file_override).to_string();
    assert!(names(Some("info,serial_trace=debug")).contains("serial_trace=debug"));
    assert!(!names(Some("debug")).contains("serial_trace"));
    assert!(!names(None).contains("serial_trace"));
}
