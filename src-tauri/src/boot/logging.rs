//! Logging / tracing initialization (ARCH-002 / TAURI-009, Slice B).
//!
//! The subscriber-assembly block that used to live inline at the top of
//! [`crate::run`], extracted verbatim into [`init_tracing`]. This is a pure
//! statement move: the ring buffer, the durable file sink, the reloadable
//! per-layer filter, and the subscriber layer-attachment order are all
//! byte-identical to the former inline code.
//!
//! **Layer-attachment order is load-bearing and must not change.** The file
//! layer is attached first so the reloadable per-layer filter's `S` type is
//! `Registry` (see [`crate::utils::file_log::FileLogReloadHandle`]) — which is
//! what lets the reload handle be stored as Tauri managed state — then the
//! global `default_env_filter`, then the `fmt` layer, then the capture layer.

use std::sync::{Arc, Mutex};

use tauri::AppHandle;
use termihub_core::session::serial_trace::{self, SERIAL_TRACE_TARGET};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer};

use crate::connection::settings::{SettingsStorage, SettingsUnion};
use crate::utils::file_log::{self, FileLogReloadHandle};
use crate::utils::log_capture::{
    create_log_buffer, default_env_filter, LogCaptureLayer, SharedLogBuffer,
};

/// The pieces the assembled tracing subscriber hands back to [`crate::run`]:
/// the values it must thread into the Tauri builder's managed state, the
/// capture layer's app-handle slot, and the durable file-log status used for
/// the startup log lines.
pub(crate) struct TracingInit {
    /// The in-memory ring buffer backing the LogViewer; managed as state.
    pub(crate) log_buffer: SharedLogBuffer,
    /// The reloadable file-log filter handle (`None` if the log file could not
    /// be opened this run); managed via [`file_log::FileLogReload`].
    pub(crate) file_reload_handle: Option<FileLogReloadHandle>,
    /// The `AppHandle` slot the capture layer emits through; filled by
    /// [`super::init_platform_and_capture`] once the app exists.
    pub(crate) app_handle_slot: Arc<Mutex<Option<AppHandle>>>,
    /// Whether the durable application log file opened; drives the startup
    /// `info!`/`warn!` lines emitted right after `.init()`.
    pub(crate) file_log_status: std::io::Result<()>,
}

/// The global filter every sink sits under: [`default_env_filter`], plus the
/// serial first-bytes trace target at `debug` when the file sink's startup
/// override (`TERMIHUB_FILE_LOG`) asks for it by name.
///
/// The global filter caps the per-layer file filter: without this a
/// `TERMIHUB_FILE_LOG=info,serial_trace=debug` run kept the default's `info`
/// for that target, the trace never switched on and the file got no record
/// (#7440). Only a by-name request widens it, so a blanket `debug` still does
/// not switch the trace on.
pub(crate) fn global_env_filter(file_override: Option<&str>) -> EnvFilter {
    let filter = default_env_filter();
    if !file_override.is_some_and(serial_trace::directive_requests_trace) {
        return filter;
    }
    match format!("{SERIAL_TRACE_TARGET}=debug").parse() {
        Ok(directive) => filter.add_directive(directive),
        Err(_) => filter,
    }
}

/// Build and install the global tracing subscriber, returning the values
/// [`crate::run`] threads into the builder.
///
/// This is a verbatim move of the former inline block: it constructs the ring
/// buffer + capture layer, reads the persisted file-log verbosity, opens the
/// durable log file (best-effort), and initializes the subscriber with the
/// exact layer-attachment order documented on this module. It does **not**
/// emit the startup log lines or install the panic hook — those stay in
/// `run()` so they still run, in order, after `.init()` returns — except one
/// line naming the file filter, logged right after `.init()` (#7440).
pub(crate) fn init_tracing() -> TracingInit {
    let log_buffer = create_log_buffer();
    let capture_layer = LogCaptureLayer::new(log_buffer.clone());
    let app_handle_slot = capture_layer.app_handle_slot();

    // Durable application log (#1570). A bundled desktop app has nowhere for the
    // `fmt` layer's stdout to go and the ring buffer dies with the process, so
    // without this sink the app leaves no evidence of what it was doing. Kept
    // best-effort: an unwritable log directory must never stop the app booting,
    // so the failure is recorded and startup continues.
    // File-log verbosity persisted from the in-app control (OBS-009), read
    // best-effort before the Tauri app (and its path resolver) exist — the
    // standalone resolver detects portable mode itself. `TERMIHUB_FILE_LOG` still
    // wins at startup (handled inside `file_env_filter_with`); an absent or
    // unreadable settings file simply leaves the level at the INFO default.
    // Read-only `peek` (#4017): recovering here would back up and reset a corrupt
    // settings.json before boot's own load, swallowing the recovery warning.
    let persisted_file_log_level: Option<&str> = SettingsStorage::new_standalone()
        .ok()
        .and_then(|s| s.peek())
        .and_then(|settings| settings.file_log_level)
        .map(|level| level.as_str());

    let mut file_filter_directive = None;
    let (file_layer, file_reload_handle, file_log_status) = match file_log::open_default_log() {
        Ok(writer) => {
            // Reloadable per-layer filter so the Settings control can change
            // the file verbosity live, without a restart (OBS-009).
            let file_filter = file_log::file_env_filter_with(persisted_file_log_level);
            file_filter_directive = Some(file_filter.to_string());
            let (filter, handle) = tracing_subscriber::reload::Layer::new(file_filter);
            let layer = tracing_subscriber::fmt::layer()
                // No terminal on the other end of a file: escape codes would
                // just make it unreadable.
                .with_ansi(false)
                .with_writer(writer)
                .with_filter(filter);
            (Some(layer), Some(handle), Ok(()))
        }
        Err(e) => (None, None, Err(e)),
    };

    tracing_subscriber::registry()
        // The file layer is attached first so its reloadable per-layer filter's
        // `S` type is `Registry` (see `file_log::FileLogReloadHandle`) — which is
        // what lets the handle be stored as Tauri state. Attachment order does
        // not change the global `default_env_filter` envelope, which still caps
        // every sink, so this is behavior-preserving.
        .with(file_layer)
        .with(global_env_filter(
            file_log::file_log_env_directive().as_deref(),
        ))
        .with(tracing_subscriber::fmt::layer())
        .with(capture_layer)
        .init();

    // What the file keeps, so a diagnostic run can see its override arrived.
    if let Some(directive) = file_filter_directive {
        tracing::info!(filter = %directive, "application log file filter");
    }

    TracingInit {
        log_buffer,
        file_reload_handle,
        app_handle_slot,
        file_log_status,
    }
}

#[cfg(test)]
#[path = "logging_tests.rs"]
mod tests;
