//! Timestamped startup phases of the main window (#6427).
//!
//! On a cold Windows runner the first launch sat for 30 s with nothing in the
//! log after the builder's last line: the main window and its webview are
//! built inside `tauri::Builder::build`, before `setup()` runs, and on Windows
//! that is where WebView2 starts its browser process (environment) and creates
//! the controller. Nothing said which of those steps — or the page load after
//! them — was the slow one.
//!
//! Each phase below writes one info line, once per process, that starts with
//! [`BOOT_PHASE_MARKER`] and carries the milliseconds since [`mark_start`]:
//!
//! ```text
//! boot-phase main-window-create +3ms: building the main window and its webview (webview 131.0)
//! boot-phase setup +5210ms: main window and webview created; setup() starts
//! boot-phase page-load-started +5480ms: the main window started loading the frontend
//! boot-phase page-load-finished +6120ms: the main window finished loading the frontend
//! ```
//!
//! The gap between two lines names the slow layer; the last line of a stalled
//! launch names the step it is stuck in. The system-test harness reads these
//! lines (`tests/system/termihub_harness/boot_phases.py`), so keep the format
//! stable.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use tauri::webview::PageLoadEvent;
use tauri::Runtime;

/// The stable first word of every phase line. The harness matches it.
pub(crate) const BOOT_PHASE_MARKER: &str = "boot-phase";

/// A startup phase of the main window, in the order a launch reaches them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BootPhase {
    /// `tauri::Builder::build` is about to create the main window and its
    /// webview (WebView2: environment, then controller).
    MainWindowCreate,
    /// The main window and its webview exist; `setup()` starts.
    Setup,
    /// `setup()` returned; the event loop starts next.
    SetupDone,
    /// The main window started navigating to the frontend.
    PageLoadStarted,
    /// The main window finished loading the frontend.
    PageLoadFinished,
}

impl BootPhase {
    /// Every phase, in launch order.
    #[cfg(test)]
    pub(crate) const ALL: [BootPhase; 5] = [
        BootPhase::MainWindowCreate,
        BootPhase::Setup,
        BootPhase::SetupDone,
        BootPhase::PageLoadStarted,
        BootPhase::PageLoadFinished,
    ];

    /// The stable name written after the marker.
    pub(crate) fn name(self) -> &'static str {
        match self {
            BootPhase::MainWindowCreate => "main-window-create",
            BootPhase::Setup => "setup",
            BootPhase::SetupDone => "setup-done",
            BootPhase::PageLoadStarted => "page-load-started",
            BootPhase::PageLoadFinished => "page-load-finished",
        }
    }

    /// What reaching the phase means, for a reader of the log.
    fn meaning(self) -> &'static str {
        match self {
            BootPhase::MainWindowCreate => "building the main window and its webview",
            BootPhase::Setup => "main window and webview created; setup() starts",
            BootPhase::SetupDone => "setup() finished; the event loop starts",
            BootPhase::PageLoadStarted => "the main window started loading the frontend",
            BootPhase::PageLoadFinished => "the main window finished loading the frontend",
        }
    }

    fn bit(self) -> u8 {
        match self {
            BootPhase::MainWindowCreate => 1,
            BootPhase::Setup => 1 << 1,
            BootPhase::SetupDone => 1 << 2,
            BootPhase::PageLoadStarted => 1 << 3,
            BootPhase::PageLoadFinished => 1 << 4,
        }
    }

    /// The phase a main-window page-load event marks.
    pub(crate) fn from_page_load(event: PageLoadEvent) -> BootPhase {
        match event {
            PageLoadEvent::Started => BootPhase::PageLoadStarted,
            PageLoadEvent::Finished => BootPhase::PageLoadFinished,
        }
    }
}

/// Which phases were already logged; each is logged once per process (a
/// reload of the page must not look like a second launch).
#[derive(Debug, Default)]
pub(crate) struct PhaseLog {
    seen: AtomicU8,
}

impl PhaseLog {
    /// An empty log (no phase seen yet).
    pub(crate) const fn new() -> Self {
        Self {
            seen: AtomicU8::new(0),
        }
    }

    /// True the first time `phase` is reached, false every later time.
    pub(crate) fn first_time(&self, phase: BootPhase) -> bool {
        self.seen.fetch_or(phase.bit(), Ordering::Relaxed) & phase.bit() == 0
    }
}

/// The log line for `phase`, reached `elapsed_ms` after the process started.
/// `detail` is appended in parentheses when present.
pub(crate) fn phase_line(phase: BootPhase, elapsed_ms: u128, detail: Option<&str>) -> String {
    let mut line = format!(
        "{BOOT_PHASE_MARKER} {} +{elapsed_ms}ms: {}",
        phase.name(),
        phase.meaning()
    );
    if let Some(detail) = detail {
        line.push_str(" (");
        line.push_str(detail);
        line.push(')');
    }
    line
}

static START: OnceLock<Instant> = OnceLock::new();
static LOGGED: PhaseLog = PhaseLog::new();

/// Start the clock the phases are measured from. Call it first thing in
/// [`crate::run`]; later calls keep the first instant.
pub(crate) fn mark_start() {
    START.get_or_init(Instant::now);
}

fn elapsed_ms() -> u128 {
    START.get_or_init(Instant::now).elapsed().as_millis()
}

/// Log `phase` the first time this process reaches it.
pub(crate) fn record(phase: BootPhase) {
    record_with(phase, None);
}

/// Log `phase` with an extra `detail` the first time this process reaches it.
pub(crate) fn record_with(phase: BootPhase, detail: Option<&str>) {
    if LOGGED.first_time(phase) {
        tracing::info!(target: "boot-phase", "{}", phase_line(phase, elapsed_ms(), detail));
    }
}

/// Log [`BootPhase::MainWindowCreate`] with the webview engine's version, so a
/// slow cold start can be matched to the WebView2 runtime that was installed.
pub(crate) fn record_main_window_create() {
    let detail = match tauri::webview_version() {
        Ok(version) => format!("webview {version}"),
        Err(e) => format!("webview version unknown: {e}"),
    };
    record_with(BootPhase::MainWindowCreate, Some(&detail));
}

/// The plugin that logs the main window's first page-load start and finish.
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("termihub-boot-phases")
        .on_page_load(|webview, payload| {
            if webview.label() == crate::window::MAIN_WINDOW_LABEL {
                record(BootPhase::from_page_load(payload.event()));
            }
        })
        .build()
}

#[cfg(test)]
#[path = "startup_phases_tests.rs"]
mod tests;
