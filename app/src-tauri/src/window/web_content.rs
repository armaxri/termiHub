//! Notice, log and recover a window whose web content process died
//! (#4861, #6373).
//!
//! Every app window renders its page in a separate web content process: a
//! WebKit WebContent process on macOS, a WebKitGTK web process on Linux and a
//! WebView2 (Chromium) renderer on Windows. That process can end while the app
//! keeps running: it crashed, or the system reclaimed it under memory pressure.
//! The window then shows a blank or dead page, its page runs no more code, and
//! nothing else in the app notices.
//!
//! This module hooks the engine's own event on every platform:
//!
//! * **macOS**: WKNavigationDelegate's `webViewWebContentProcessDidTerminate:`,
//!   which Tauri exposes as `Builder::on_web_content_process_terminate`
//!   ([`on_web_content_process_terminate`]).
//! * **Linux**: WebKitGTK's `web-process-terminated` signal, connected on
//!   every webview as it is created ([`plugin`]).
//! * **Windows**: WebView2's `ProcessFailed` event, registered on every
//!   webview's `ICoreWebView2` as it is created ([`plugin`]).
//!
//! Each event writes one error-level line that starts with
//! [`RENDERER_GONE_MARKER`] (see [`marker_line`]), e.g.
//! `renderer-process-gone kind=webkitgtk-web-process-crashed window=main`.
//! The system-test crash guard counts that line as a crash of the attempt
//! (`tests/system/termihub_harness/crash_evidence.py`), so keep it stable.
//! A deliberate termination (WebKitGTK's `TerminatedByApi`) is logged without
//! the marker.
//!
//! Where the page can come back, the webview is reloaded: the page boots again
//! and rebuilds its state from the backend, which still owns every session.
//! WebView2 recovers its own GPU / utility processes, and a dead WebView2
//! browser process cannot be reloaded, so those are only logged.

use tauri::{Runtime, Webview};

/// The stable first word of the log line written when a window's web content
/// process is gone. The system-test crash guard matches it; do not change it.
pub const RENDERER_GONE_MARKER: &str = "renderer-process-gone";

/// A web content process failure, classified for logging and recovery.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RendererGone {
    /// Stable, engine-prefixed name of what failed (the marker's `kind=`).
    pub kind: &'static str,
    /// Whether reloading the webview brings the page back.
    pub reload: bool,
}

/// macOS: WebKit only says that the WebContent process ended, not why.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const WKWEBVIEW_TERMINATED: RendererGone = RendererGone {
    kind: "wkwebview-web-content-terminated",
    reload: true,
};

/// Why WebKitGTK says its web process ended, independent of the binding's
/// enum so it can be classified (and tested) on every platform.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebKitGtkTermination {
    /// The web process crashed.
    Crashed,
    /// WebKit ended the web process for exceeding its memory limit.
    ExceededMemoryLimit,
    /// The app ended it on purpose (`webkit_web_view_terminate_web_process`).
    TerminatedByApi,
    /// A reason this binding does not know.
    Unknown,
}

/// Classify a WebKitGTK `web-process-terminated` reason. `None` for a
/// deliberate termination, which is not a failure and gets no marker.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn webkitgtk_terminated(reason: WebKitGtkTermination) -> Option<RendererGone> {
    let kind = match reason {
        WebKitGtkTermination::Crashed => "webkitgtk-web-process-crashed",
        WebKitGtkTermination::ExceededMemoryLimit => "webkitgtk-web-process-exceeded-memory-limit",
        WebKitGtkTermination::TerminatedByApi => return None,
        WebKitGtkTermination::Unknown => "webkitgtk-web-process-terminated",
    };
    Some(RendererGone { kind, reload: true })
}

/// Classify a WebView2 `COREWEBVIEW2_PROCESS_FAILED_KIND` value.
///
/// Every kind is a failure. Only the page's own renderer is reloaded: an
/// iframe renderer is not the page, an unresponsive renderer may still come
/// back, WebView2 restarts GPU / utility / helper processes itself, and a dead
/// browser process takes the whole WebView2 with it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn webview2_process_failed(kind: i32) -> RendererGone {
    let (kind, reload) = match kind {
        0 => ("webview2-browser-process-exited", false),
        1 => ("webview2-render-process-exited", true),
        2 => ("webview2-render-process-unresponsive", false),
        3 => ("webview2-frame-render-process-exited", false),
        4 => ("webview2-utility-process-exited", false),
        5 => ("webview2-sandbox-helper-process-exited", false),
        6 => ("webview2-gpu-process-exited", false),
        7 => ("webview2-ppapi-plugin-process-exited", false),
        8 => ("webview2-ppapi-broker-process-exited", false),
        _ => ("webview2-unknown-process-exited", false),
    };
    RendererGone { kind, reload }
}

/// Name a WebView2 `COREWEBVIEW2_PROCESS_FAILED_REASON` value.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn webview2_reason(reason: i32) -> &'static str {
    match reason {
        0 => "unexpected",
        1 => "unresponsive",
        2 => "terminated",
        3 => "crashed",
        4 => "launch-failed",
        5 => "out-of-memory",
        6 => "profile-deleted",
        _ => "unknown",
    }
}

/// The log line for a gone web content process:
/// `renderer-process-gone kind=<kind> window=<label>[ <key>=<value>…]`.
///
/// Whitespace in a value becomes `_` so every field stays one token.
pub fn marker_line(gone: RendererGone, window: &str, extra: &[(&str, String)]) -> String {
    let mut line = format!(
        "{RENDERER_GONE_MARKER} kind={} window={}",
        gone.kind,
        token(window)
    );
    for (key, value) in extra {
        line.push(' ');
        line.push_str(key);
        line.push('=');
        line.push_str(&token(value));
    }
    line
}

fn token(value: &str) -> String {
    if value.is_empty() {
        return "-".to_owned();
    }
    value
        .chars()
        .map(|c| if c.is_whitespace() { '_' } else { c })
        .collect()
}

/// Write the marker line at error level.
fn report(gone: RendererGone, window: &str, extra: &[(&str, String)]) {
    let line = marker_line(gone, window, extra);
    tracing::error!(target: "renderer-watch", "{line}");
}

/// Handler for `tauri::Builder::on_web_content_process_terminate` (macOS):
/// log the marker and reload `webview` so the window shows its page again.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn on_web_content_process_terminate<R: Runtime>(webview: &Webview<R>) {
    let window = webview.label();
    report(WKWEBVIEW_TERMINATED, window, &[]);
    if let Err(err) = webview.reload() {
        tracing::error!(
            window,
            error = %err,
            "Could not reload the window after its web content process terminated"
        );
    }
}

/// The plugin that watches every webview's web content process as it is
/// created (Linux: WebKitGTK; Windows: WebView2). macOS uses
/// [`on_web_content_process_terminate`] instead.
#[cfg(any(target_os = "linux", windows))]
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("termihub-renderer-watch")
        .on_webview_ready(|webview| attach(&webview))
        .build()
}

#[cfg(target_os = "linux")]
fn attach<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let result = webview.with_webview(move |platform_webview| {
        use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

        let webview = platform_webview.inner();
        webview.connect_web_process_terminated(move |webview, reason| {
            let reason = match reason {
                WebProcessTerminationReason::Crashed => WebKitGtkTermination::Crashed,
                WebProcessTerminationReason::ExceededMemoryLimit => {
                    WebKitGtkTermination::ExceededMemoryLimit
                }
                WebProcessTerminationReason::TerminatedByApi => {
                    WebKitGtkTermination::TerminatedByApi
                }
                _ => WebKitGtkTermination::Unknown,
            };
            let Some(gone) = webkitgtk_terminated(reason) else {
                tracing::info!(
                    target: "renderer-watch",
                    window = label.as_str(),
                    "web process terminated on request"
                );
                return;
            };
            report(gone, &label, &[]);
            if gone.reload {
                WebViewExt::reload(webview);
            }
        });
    });
    if let Err(e) = result {
        tracing::warn!(
            target: "renderer-watch",
            "could not watch the web process of a webview: {e}"
        );
    }
}

#[cfg(windows)]
fn attach<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let result = webview.with_webview(move |platform_webview| {
        if let Err(e) = win32::watch(&platform_webview.controller(), label) {
            tracing::warn!(
                target: "renderer-watch",
                "could not watch the WebView2 processes of a webview: {e}"
            );
        }
    });
    if let Err(e) = result {
        tracing::warn!(
            target: "renderer-watch",
            "could not reach the WebView2 of a webview: {e}"
        );
    }
}

#[cfg(windows)]
mod win32 {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2ProcessFailedEventArgs2,
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;

    use super::{report, webview2_process_failed, webview2_reason};

    /// Register a `ProcessFailed` handler on the controller's webview for the
    /// life of the webview (the registration token is not kept).
    pub(super) fn watch(
        controller: &ICoreWebView2Controller,
        label: String,
    ) -> windows_core::Result<()> {
        // SAFETY: COM calls on a live controller, on the webview's thread
        // (`with_webview` runs there).
        let core = unsafe { controller.CoreWebView2()? };
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: `args` is the live event-args object WebView2 passed in.
            unsafe { args.ProcessFailedKind(&mut kind)? };
            let gone = webview2_process_failed(kind.0);
            let mut extra = Vec::new();
            if let Ok(args2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                // SAFETY: as above; the out-params are plain integers.
                if unsafe { args2.Reason(&mut reason) }.is_ok() {
                    extra.push(("reason", webview2_reason(reason.0).to_owned()));
                }
                let mut code = 0i32;
                // SAFETY: as above.
                if unsafe { args2.ExitCode(&mut code) }.is_ok() {
                    extra.push(("exit_code", code.to_string()));
                }
            }
            report(gone, &label, &extra);
            if gone.reload {
                if let Some(sender) = sender {
                    // SAFETY: `sender` is the live webview that raised the event.
                    if let Err(e) = unsafe { sender.Reload() } {
                        tracing::error!(
                            target: "renderer-watch",
                            window = label.as_str(),
                            "could not reload the webview after its renderer failed: {e}"
                        );
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: registering an event handler on a live webview.
        unsafe { core.add_ProcessFailed(&handler, &mut token) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marker_line_has_the_stable_prefix_kind_and_window() {
        let line = marker_line(WKWEBVIEW_TERMINATED, "main", &[]);
        assert_eq!(
            line,
            "renderer-process-gone kind=wkwebview-web-content-terminated window=main"
        );
    }

    #[test]
    fn marker_line_appends_extra_fields_as_single_tokens() {
        let gone = webview2_process_failed(1);
        let extra = [
            ("reason", "crashed".to_owned()),
            ("exit_code", "-1073741819".to_owned()),
            ("note", "two words".to_owned()),
        ];
        assert_eq!(
            marker_line(gone, "window 2", &extra),
            "renderer-process-gone kind=webview2-render-process-exited window=window_2 \
             reason=crashed exit_code=-1073741819 note=two_words"
        );
    }

    #[test]
    fn marker_line_never_leaves_an_empty_field() {
        let line = marker_line(WKWEBVIEW_TERMINATED, "", &[("reason", String::new())]);
        assert!(line.ends_with("window=- reason=-"), "{line}");
    }

    #[test]
    fn webkitgtk_crash_and_memory_limit_are_failures_that_reload() {
        for (reason, kind) in [
            (
                WebKitGtkTermination::Crashed,
                "webkitgtk-web-process-crashed",
            ),
            (
                WebKitGtkTermination::ExceededMemoryLimit,
                "webkitgtk-web-process-exceeded-memory-limit",
            ),
            (
                WebKitGtkTermination::Unknown,
                "webkitgtk-web-process-terminated",
            ),
        ] {
            assert_eq!(
                webkitgtk_terminated(reason),
                Some(RendererGone { kind, reload: true })
            );
        }
    }

    #[test]
    fn webkitgtk_termination_on_request_is_not_a_failure() {
        assert_eq!(
            webkitgtk_terminated(WebKitGtkTermination::TerminatedByApi),
            None
        );
    }

    #[test]
    fn webview2_reloads_only_the_pages_own_renderer() {
        for kind in 0..=10 {
            let gone = webview2_process_failed(kind);
            assert_eq!(gone.reload, kind == 1, "kind {kind} -> {gone:?}");
            assert!(gone.kind.starts_with("webview2-"), "{gone:?}");
        }
        assert_eq!(
            webview2_process_failed(0).kind,
            "webview2-browser-process-exited"
        );
        assert_eq!(
            webview2_process_failed(2).kind,
            "webview2-render-process-unresponsive"
        );
        assert_eq!(
            webview2_process_failed(6).kind,
            "webview2-gpu-process-exited"
        );
        assert_eq!(
            webview2_process_failed(42).kind,
            "webview2-unknown-process-exited"
        );
    }

    #[test]
    fn webview2_reasons_have_stable_names() {
        assert_eq!(webview2_reason(3), "crashed");
        assert_eq!(webview2_reason(5), "out-of-memory");
        assert_eq!(webview2_reason(0), "unexpected");
        assert_eq!(webview2_reason(99), "unknown");
    }

    #[test]
    fn every_kind_is_a_single_token() {
        let kinds = (0..=9)
            .map(webview2_process_failed)
            .chain([WKWEBVIEW_TERMINATED])
            .chain(
                [
                    WebKitGtkTermination::Crashed,
                    WebKitGtkTermination::ExceededMemoryLimit,
                    WebKitGtkTermination::Unknown,
                ]
                .into_iter()
                .filter_map(webkitgtk_terminated),
            );
        for gone in kinds {
            assert!(
                !gone.kind.is_empty() && !gone.kind.contains(char::is_whitespace),
                "{gone:?}"
            );
        }
    }
}
