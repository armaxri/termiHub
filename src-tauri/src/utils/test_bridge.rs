//! Test-mode wiring for the cross-platform WebSocket test bridge (issue #801).
//!
//! When the app is launched with `TERMIHUB_TEST_BRIDGE_PORT` set to a valid TCP
//! port, this module builds a Tauri plugin that injects two globals into the
//! webview *before* any page script runs. The in-app bridge reads them
//! (`src/testbridge/testMode.ts`) to enable test mode and connect its WebSocket
//! client out to the runner's server on that port.
//!
//! A plugin-level `js_init_script` is used rather than a `WebviewWindowBuilder`
//! init script because the main window is created from `tauri.conf.json`; the
//! plugin's script applies to that config-created webview and runs before the
//! HTML document is parsed.
//!
//! The plugin is only registered when the env var is present, so production
//! builds inject nothing and the bridge stays inert.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::utils::config::Csp;
use tauri::Runtime;

/// Env var holding the runner's WebSocket port the app should connect out to.
pub const TEST_BRIDGE_PORT_ENV: &str = "TERMIHUB_TEST_BRIDGE_PORT";

/// Byte marker that is present in an app binary only when it was built with the
/// `test-bridge` feature. It is logged when the bridge activates (see
/// `boot::builder`), which keeps the string in the binary's read-only data.
///
/// The Python harness scans the built binary for it before launching
/// (`termihub_harness.orchestrator.require_test_bridge_build`, #3664). A binary
/// built without the bridge boots normally but never dials the bridge, so every
/// suite used to time out after 30s with "no app connected to the bridge". The
/// scan turns that into an immediate, explicit error. Keep the value in sync
/// with `TEST_BRIDGE_BUILD_MARKER` in `tests/system/termihub_harness/orchestrator.py`
/// (a harness unit test checks the two match).
pub const TEST_BRIDGE_BUILD_MARKER: &str = "termihub-test-bridge-build-marker:v1";

/// Env var to opt out of pinning the test window always-on-top under the test
/// bridge (#2504). When set to a truthy value (`1`/`true`, any case), the
/// anti-occlusion pin (#957) is skipped so an operator can background the
/// window during a guided-manual grade (read the checklist, use a second
/// terminal). Unset → behaviour is unchanged (the window is still pinned).
pub const TEST_NO_ALWAYS_ON_TOP_ENV: &str = "TERMIHUB_TEST_NO_ALWAYS_ON_TOP";

/// Env var naming the `known_hosts` file the app reads instead of
/// `~/.ssh/known_hosts` under the test bridge (#4339). The system-test harness
/// sets it to a per-run file it seeds with its throwaway sshd's host key, so a
/// test run never reads or edits the user's real trust file.
pub const TEST_KNOWN_HOSTS_FILE_ENV: &str = "TERMIHUB_TEST_KNOWN_HOSTS_FILE";

/// Point the SSH known_hosts check at [`TEST_KNOWN_HOSTS_FILE_ENV`] when it is
/// set. Called only in test-bridge mode; a production build never compiles it.
pub fn install_known_hosts_override() {
    if let Some(path) = known_hosts_override_from(std::env::var_os(TEST_KNOWN_HOSTS_FILE_ENV)) {
        let shown = path.display().to_string();
        if termihub_core::backends::ssh::host_key::set_known_hosts_file_override(path) {
            tracing::info!("Test known_hosts file: {shown} (#4339)");
        }
    }
}

/// Pure core of [`install_known_hosts_override`]: an empty value is unset.
fn known_hosts_override_from(raw: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    raw.filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
}

/// Env var listing (`;`-separated) the variables every local shell keeps from
/// the app's own environment under the test bridge (#5055). On Windows,
/// `portable-pty` replaces registry-defined variables such as `PSModulePath`
/// with the registry's values; the system-test harness names `PSModulePath`
/// here so its PSReadLine shim reaches each test app's PowerShells.
pub const TEST_SHELL_ENV_KEEP_ENV: &str = "TERMIHUB_TEST_SHELL_ENV_KEEP";

/// Hand local shells the variables named in [`TEST_SHELL_ENV_KEEP_ENV`], with
/// the values the app was launched with. Called only in test-bridge mode; a
/// production build never compiles it.
pub fn install_shell_env_keep() {
    let vars = shell_env_keep_from(
        std::env::var(TEST_SHELL_ENV_KEEP_ENV).ok().as_deref(),
        |name| std::env::var(name).ok(),
    );
    if vars.is_empty() {
        return;
    }
    let names: Vec<&str> = vars.iter().map(|(name, _)| name.as_str()).collect();
    let shown = names.join(", ");
    if termihub_core::backends::local_shell::set_shell_env_override(vars) {
        tracing::info!("Local shells keep the app's {shown} (#5055)");
    }
}

/// Pure core of [`install_shell_env_keep`]: the `;`-separated names, trimmed,
/// each paired with its value; empty and unset names are dropped.
fn shell_env_keep_from(
    raw: Option<&str>,
    lookup: impl Fn(&str) -> Option<String>,
) -> Vec<(String, String)> {
    raw.unwrap_or_default()
        .split(';')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .filter_map(|name| lookup(name).map(|value| (name.to_string(), value)))
        .collect()
}

/// Env var naming a loopback HTTP server the update and plugin-index clients
/// fetch from instead of the internet under the test bridge (#5388). The
/// system-test harness points it at a `local_http.py` fixture, so a test that
/// grades those features stays hermetic. `assert-no-test-bridge.sh` also fails
/// a binary that carries this name: a release build must not read it.
pub const TEST_HTTP_BASE_ENV: &str = "TERMIHUB_TEST_HTTP_BASE";

/// The loopback base [`rebase_url`] maps internet URLs onto, set at most once.
static TEST_HTTP_BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Read [`TEST_HTTP_BASE_ENV`] once at boot. Called only in test-bridge mode; a
/// production build never compiles it. A value that is not a loopback
/// `http(s)://` URL is ignored with a warning, so the seam can never send a
/// request anywhere but this machine.
pub fn install_http_base_override() {
    let Ok(raw) = std::env::var(TEST_HTTP_BASE_ENV) else {
        return;
    };
    match http_base_from(&raw) {
        Some(base) => {
            if TEST_HTTP_BASE.set(base.clone()).is_ok() {
                tracing::info!(
                    "Test HTTP base: update and plugin-index fetches go to {base} (#5388)"
                );
            }
        }
        None => tracing::warn!("{TEST_HTTP_BASE_ENV}={raw:?} ignored: not a loopback http(s) URL"),
    }
}

/// Pure core of [`install_http_base_override`]: the trimmed base without a
/// trailing `/`, or `None` unless it is an `http(s)` URL on a loopback host.
fn http_base_from(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?;
    let loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    loopback.then(|| trimmed.to_string())
}

/// `url` rebased onto the test HTTP base, or `None` when no base is set.
///
/// `https://api.github.com/repos/x?y` becomes `<base>/api.github.com/repos/x?y`:
/// the original host is the first path segment, so one fixture server can
/// serve every origin the app knows.
pub fn rebase_url(url: &str) -> Option<String> {
    rebase_onto(url, TEST_HTTP_BASE.get()?)
}

/// Pure core of [`rebase_url`] with the base passed in.
fn rebase_onto(url: &str, base: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    let query = parsed.query().map(|q| format!("?{q}")).unwrap_or_default();
    Some(format!("{base}/{host}{}{query}", parsed.path()))
}

/// Whether an env-var value reads as truthy (`1`/`true`, any case).
fn flag_is_truthy(raw: &str) -> bool {
    matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true")
}

/// JavaScript that forces the page to always look foregrounded/visible, so the
/// frontend agent-reconnect engine (and anything else gated on
/// `document.hidden` / `document.visibilityState`) never suspends when the test
/// window is unfocused or occluded (#2480).
///
/// This is the frontend belt-and-suspenders layer alongside the native
/// anti-throttle (App Nap assertion + occlusion-detection disable, see
/// `utils::macos_unthrottle`): even if WebKit still believes the page is hidden,
/// the Page Visibility API reports "visible" and `visibilitychange` events are
/// swallowed, so nothing re-hides the page. Injected only under the test bridge.
const VISIBILITY_OVERRIDE_JS: &str = "(function(){try{\
var visible=function(){return false;};var state=function(){return 'visible';};\
Object.defineProperty(document,'hidden',{configurable:true,get:visible});\
Object.defineProperty(document,'visibilityState',{configurable:true,get:state});\
Object.defineProperty(document,'webkitHidden',{configurable:true,get:visible});\
Object.defineProperty(document,'webkitVisibilityState',{configurable:true,get:state});\
var swallow=function(e){e.stopImmediatePropagation();};\
document.addEventListener('visibilitychange',swallow,true);\
document.addEventListener('webkitvisibilitychange',swallow,true);\
}catch(e){}})();";

/// JavaScript that opts the in-app bridge into WebSocket test mode.
///
/// Mirrors the keys read by `src/testbridge/testMode.ts`
/// (`TEST_BRIDGE_GLOBAL_KEY` and `TEST_BRIDGE_PORT_GLOBAL_KEY`). Assigns to
/// `window` explicitly since the script runs in its own function scope. The
/// page-visibility override that keeps the reconnect engine awake (#2480) is
/// appended.
fn test_bridge_init_script(port: u16) -> String {
    format!(
        "window.__TERMIHUB_TEST_BRIDGE__ = true; window.__TERMIHUB_TEST_BRIDGE_PORT__ = {port};{VISIBILITY_OVERRIDE_JS}"
    )
}

/// Parse the bridge port from the env var, rejecting absent/blank/invalid/zero.
fn parse_port(raw: Option<String>) -> Option<u16> {
    raw?.trim().parse::<u16>().ok().filter(|&port| port != 0)
}

/// Build the test-bridge plugin when `TERMIHUB_TEST_BRIDGE_PORT` names a valid
/// port, or `None` in normal use so the caller registers nothing.
pub fn test_bridge_plugin<R: Runtime>() -> Option<TauriPlugin<R>> {
    let port = parse_port(std::env::var(TEST_BRIDGE_PORT_ENV).ok())?;
    let builder =
        Builder::new("termihub-test-bridge").js_init_script(test_bridge_init_script(port));
    let builder = match webview_scale_override() {
        Some(scale) => with_webview_scale(builder, scale),
        None => builder,
    };
    Some(builder.build())
}

/// Env var forcing the test instance's webview device scale (#6380), e.g.
/// `1.5` to grade the terminal at 150 % display scaling on a runner whose
/// display is 100 %. **Test-only:** read only in test-bridge mode, in a binary
/// built with the `test-bridge` feature.
///
/// Windows only. `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--force-device-scale-factor=1.5`
/// does not work for this: WebView2 takes the page's device scale from the
/// controller's `RasterizationScale`, which it keeps in step with the monitor
/// DPI, so the Chromium switch left `devicePixelRatio` at 1 on the hosted
/// runner (nightly 47353353809). Setting `RasterizationScale` directly, with
/// monitor-scale tracking off, is the WebView2 API for exactly this. Linux
/// grades scale with `GDK_SCALE`; on macOS the variable is ignored (logged).
pub const TEST_WEBVIEW_SCALE_ENV: &str = "TERMIHUB_TEST_WEBVIEW_SCALE";

/// The forced webview scale from [`TEST_WEBVIEW_SCALE_ENV`], if one is set.
pub fn webview_scale_override() -> Option<f64> {
    webview_scale_from(std::env::var(TEST_WEBVIEW_SCALE_ENV).ok().as_deref())
}

/// Pure core of [`webview_scale_override`]: a finite scale in `0.25..=8`, or
/// `None` for unset/blank. A malformed value is logged and ignored, and the
/// harness' `TERMIHUB_EXPECT_DEVICE_PIXEL_RATIO` check then fails the grade
/// loudly, so a typo can never pass at the wrong scale.
fn webview_scale_from(raw: Option<&str>) -> Option<f64> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    match raw.parse::<f64>() {
        Ok(scale) if scale.is_finite() && (0.25..=8.0).contains(&scale) => Some(scale),
        _ => {
            tracing::warn!("{TEST_WEBVIEW_SCALE_ENV}={raw:?} is not a scale in 0.25..=8; ignored");
            None
        }
    }
}

/// Apply `scale` to every webview as it is created (#6380).
#[cfg(windows)]
fn with_webview_scale<R: Runtime>(builder: Builder<R, ()>, scale: f64) -> Builder<R, ()> {
    builder.on_webview_ready(move |webview| {
        let label = webview.label().to_owned();
        let result =
            webview.with_webview(move |platform_webview| {
                match force_rasterization_scale(&platform_webview.controller(), scale) {
                    Ok(()) => tracing::info!(
                        window = label.as_str(),
                        "Test webview rasterization scale forced to {scale} (#6380)"
                    ),
                    Err(e) => tracing::warn!(
                        window = label.as_str(),
                        "could not force the test webview scale to {scale}: {e}"
                    ),
                }
            });
        if let Err(e) = result {
            tracing::warn!("could not reach the WebView2 to force its scale: {e}");
        }
    })
}

/// Stop WebView2 tracking the monitor DPI and pin its rasterization scale,
/// which is what the page reports as `devicePixelRatio`.
#[cfg(windows)]
fn force_rasterization_scale(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    scale: f64,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller3;
    use windows_core::Interface;

    let controller = controller.cast::<ICoreWebView2Controller3>()?;
    // SAFETY: COM calls on a live controller, on the webview's thread
    // (`with_webview` runs there).
    unsafe {
        controller.SetShouldDetectMonitorScaleChanges(false)?;
        controller.SetRasterizationScale(scale)?;
    }
    Ok(())
}

/// Non-Windows: the variable has no effect; say so rather than silently ignore.
#[cfg(not(windows))]
fn with_webview_scale<R: Runtime>(builder: Builder<R, ()>, scale: f64) -> Builder<R, ()> {
    tracing::warn!(
        "{TEST_WEBVIEW_SCALE_ENV}={scale} is only honoured on Windows (use GDK_SCALE on Linux); ignored"
    );
    builder
}

/// Whether the app was launched in WebSocket test-bridge mode
/// (`TERMIHUB_TEST_BRIDGE_PORT` names a valid port).
///
/// Used to apply harness-only window behaviour — e.g. keeping the window
/// always-on-top so macOS never fully occludes the webview and throttles its
/// rendering (see #957). Production launches return `false`.
pub fn is_test_bridge_enabled() -> bool {
    test_bridge_enabled_from(std::env::var(TEST_BRIDGE_PORT_ENV).ok())
}

/// Pure core of [`is_test_bridge_enabled`] over the raw env value, so tests can
/// exercise it without mutating the process-global environment (#3419).
fn test_bridge_enabled_from(raw: Option<String>) -> bool {
    parse_port(raw).is_some()
}

/// Extra `connect-src` sources injected into the CSP under test-bridge mode so
/// the in-app WebSocket client (`ws://127.0.0.1:<port>`, `src/testbridge/wsClient.ts`)
/// can reach the runner's bridge server. The built app bundle runs from the
/// secure origin `tauri://localhost`, whose production CSP only allows
/// `connect-src 'self'` plus the platform's IPC origin (`ipc:` on macOS/Linux,
/// `http://ipc.localhost` on Windows, #3628) — so WebKit rejects the raw
/// `ws://` socket with `SecurityError` and the automated full-app system-test
/// lane never connects (#2480). Merged in *only* when test-bridge mode is
/// active; the production/release CSP is untouched.
///
/// This runtime widening is the **only** difference between the test build's
/// CSP and production: there is no `--config` overlay (#3628), because a JSON
/// merge patch would replace the whole `connect-src` array and so could not keep
/// each platform's own IPC origin. `src/security/cspConfig.test.ts` reads this
/// constant to model the test-build policy.
pub const TEST_BRIDGE_CSP_CONNECT_SRC: &str = "ws://127.0.0.1:* ws://localhost:*";

/// Return `csp` with the test-bridge WebSocket sources
/// ([`TEST_BRIDGE_CSP_CONNECT_SRC`]) merged into its `connect-src` directive.
///
/// Pure string transform so it can be unit-tested in isolation. The `connect-src`
/// directive is widened in place (order preserved); if the policy has no
/// `connect-src` directive, one is appended as `connect-src 'self' <sources>`.
/// Sources already present are not duplicated. Directives are trimmed and
/// re-joined with `"; "`.
///
/// This is only ever applied when the app is launched with
/// `TERMIHUB_TEST_BRIDGE_PORT` set (see [`relax_csp_if_test_bridge`]); with the
/// env var unset the CSP is never passed through here, so production output is
/// byte-identical to `tauri.conf.json`.
pub fn relax_csp_policy(csp: &str) -> String {
    let mut directives: Vec<String> = csp
        .split(';')
        .map(|directive| directive.trim().to_string())
        .filter(|directive| !directive.is_empty())
        .collect();

    if let Some(connect_src) = directives
        .iter_mut()
        .find(|directive| directive.split_whitespace().next() == Some("connect-src"))
    {
        for source in TEST_BRIDGE_CSP_CONNECT_SRC.split_whitespace() {
            if !connect_src.split_whitespace().any(|token| token == source) {
                connect_src.push(' ');
                connect_src.push_str(source);
            }
        }
    } else {
        directives.push(format!("connect-src 'self' {TEST_BRIDGE_CSP_CONNECT_SRC}"));
    }

    directives.join("; ")
}

/// Widen `csp` in place for the test bridge **only when test-bridge mode is
/// active** (`TERMIHUB_TEST_BRIDGE_PORT` names a valid port). This is the single
/// gate that keeps the relaxation test-only: when the env var is unset this is a
/// no-op and the CSP is left exactly as declared in `tauri.conf.json`, so no
/// production or release bundle can ever ship the relaxed policy.
///
/// A `None` CSP (no policy configured) is left as-is — Tauri's default applies
/// and there is nothing to widen.
pub fn relax_csp_if_test_bridge(csp: &mut Option<Csp>) {
    relax_csp_when(is_test_bridge_enabled(), csp);
}

/// Pure core of [`relax_csp_if_test_bridge`] with the gate passed in, so tests
/// need not mutate the process-global environment (#3419).
fn relax_csp_when(enabled: bool, csp: &mut Option<Csp>) {
    if !enabled {
        return;
    }
    if let Some(policy) = csp.as_mut() {
        *policy = Csp::Policy(relax_csp_policy(&policy.to_string()));
    }
}

/// Whether the operator has opted out of pinning the test window always-on-top
/// (`TERMIHUB_TEST_NO_ALWAYS_ON_TOP` set to a truthy value). See #2504. Used only
/// in test-bridge mode; production launches never pin the window regardless.
pub fn always_on_top_opt_out() -> bool {
    always_on_top_opt_out_from(std::env::var(TEST_NO_ALWAYS_ON_TOP_ENV).ok())
}

/// Pure core of [`always_on_top_opt_out`] over the raw env value (#3419).
fn always_on_top_opt_out_from(raw: Option<String>) -> bool {
    raw.is_some_and(|raw| flag_is_truthy(&raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_scale_parses_a_sane_scale() {
        assert_eq!(webview_scale_from(Some("1.5")), Some(1.5));
        assert_eq!(webview_scale_from(Some(" 2 ")), Some(2.0));
    }

    #[test]
    fn webview_scale_ignores_unset_blank_and_malformed_values() {
        assert_eq!(webview_scale_from(None), None);
        assert_eq!(webview_scale_from(Some("  ")), None);
        assert_eq!(webview_scale_from(Some("1,5")), None);
        assert_eq!(webview_scale_from(Some("0")), None);
        assert_eq!(webview_scale_from(Some("NaN")), None);
        assert_eq!(webview_scale_from(Some("inf")), None);
        assert_eq!(webview_scale_from(Some("9")), None);
    }

    #[test]
    fn http_base_accepts_only_loopback_http_urls() {
        assert_eq!(
            http_base_from(" http://127.0.0.1:8123/ "),
            Some("http://127.0.0.1:8123".to_string())
        );
        assert_eq!(
            http_base_from("http://localhost:9/base"),
            Some("http://localhost:9/base".to_string())
        );
        assert_eq!(
            http_base_from("http://[::1]:80"),
            Some("http://[::1]:80".to_string())
        );
        assert_eq!(http_base_from(""), None);
        assert_eq!(http_base_from("127.0.0.1:8123"), None);
        assert_eq!(http_base_from("ftp://127.0.0.1/"), None);
        assert_eq!(http_base_from("http://10.0.0.1:80"), None);
        assert_eq!(http_base_from("https://api.github.com"), None);
        assert_eq!(http_base_from("http://localhost.example.com"), None);
    }

    #[test]
    fn rebase_keeps_the_host_as_the_first_path_segment() {
        let base = "http://127.0.0.1:8123";
        assert_eq!(
            rebase_onto(
                "https://api.github.com/repos/armaxri/termiHub/releases/latest",
                base
            )
            .as_deref(),
            Some("http://127.0.0.1:8123/api.github.com/repos/armaxri/termiHub/releases/latest")
        );
        assert_eq!(
            rebase_onto("https://raw.githubusercontent.com/a/b/index.json?x=1", base).as_deref(),
            Some("http://127.0.0.1:8123/raw.githubusercontent.com/a/b/index.json?x=1")
        );
        assert_eq!(rebase_onto("not a url", base), None);
    }

    #[test]
    fn known_hosts_override_reads_a_non_empty_path() {
        assert_eq!(known_hosts_override_from(None), None);
        assert_eq!(known_hosts_override_from(Some("".into())), None);
        assert_eq!(
            known_hosts_override_from(Some("/tmp/run/known_hosts".into())),
            Some(std::path::PathBuf::from("/tmp/run/known_hosts"))
        );
    }

    #[test]
    fn shell_env_keep_pairs_each_named_variable_with_its_value() {
        let lookup = |name: &str| match name {
            "PSModulePath" => Some(r"C:\shim;C:\modules".to_string()),
            "OTHER" => Some("x".to_string()),
            _ => None,
        };
        assert!(shell_env_keep_from(None, lookup).is_empty());
        assert!(shell_env_keep_from(Some(""), lookup).is_empty());
        assert_eq!(
            shell_env_keep_from(Some(" PSModulePath ;; UNSET; OTHER"), lookup),
            vec![
                (
                    "PSModulePath".to_string(),
                    r"C:\shim;C:\modules".to_string()
                ),
                ("OTHER".to_string(), "x".to_string()),
            ]
        );
    }

    #[test]
    fn init_script_sets_both_globals() {
        let script = test_bridge_init_script(48123);
        assert!(script.contains("window.__TERMIHUB_TEST_BRIDGE__ = true"));
        assert!(script.contains("window.__TERMIHUB_TEST_BRIDGE_PORT__ = 48123"));
    }

    #[test]
    fn init_script_forces_page_visible() {
        // The visibility override keeps the frontend reconnect engine awake when
        // the headless test window is unfocused/occluded (#2480).
        let script = test_bridge_init_script(48123);
        assert!(script.contains("Object.defineProperty(document,'hidden'"));
        assert!(script.contains("Object.defineProperty(document,'visibilityState'"));
        assert!(script.contains("return 'visible';"));
        // visibilitychange must be swallowed so nothing re-hides the page.
        assert!(script.contains("addEventListener('visibilitychange',swallow,true)"));
        assert!(script.contains("addEventListener('webkitvisibilitychange',swallow,true)"));
    }

    #[test]
    fn flag_truthiness_matches_common_forms() {
        assert!(flag_is_truthy("1"));
        assert!(flag_is_truthy("true"));
        assert!(flag_is_truthy(" TRUE "));
        assert!(!flag_is_truthy("0"));
        assert!(!flag_is_truthy("false"));
        assert!(!flag_is_truthy(""));
    }

    #[test]
    fn parses_a_valid_port() {
        assert_eq!(parse_port(Some("48123".to_string())), Some(48123));
        assert_eq!(parse_port(Some("  9090 ".to_string())), Some(9090));
    }

    #[test]
    fn rejects_absent_blank_zero_and_out_of_range() {
        assert_eq!(parse_port(None), None);
        assert_eq!(parse_port(Some("".to_string())), None);
        assert_eq!(parse_port(Some("0".to_string())), None);
        assert_eq!(parse_port(Some("70000".to_string())), None);
        assert_eq!(parse_port(Some("not-a-port".to_string())), None);
    }

    #[test]
    fn always_on_top_opt_out_tracks_truthy_env_var() {
        // Exercised on injected values: never mutate the process-global env,
        // which concurrently running tests read (#3419).
        assert!(
            !always_on_top_opt_out_from(None),
            "unset → do not opt out (pin stays)"
        );
        assert!(always_on_top_opt_out_from(Some("1".into())));
        assert!(always_on_top_opt_out_from(Some("true".into())));
        assert!(!always_on_top_opt_out_from(Some("0".into())));
        assert!(!always_on_top_opt_out_from(Some(String::new())));
    }

    /// The production CSP from `tauri.conf.json` (the base, macOS/Linux policy).
    /// If the config changes, this constant must change too — the drift guard
    /// below enforces it, so the relaxation tests widen the *current* production
    /// directive, not a stale one.
    const PROD_CSP: &str = "default-src 'self'; script-src 'self' plugin://localhost 'wasm-unsafe-eval'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ipc:; worker-src 'self'; child-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'none'";

    /// The production CSP on Windows: `tauri.conf.json` patched by
    /// `tauri.windows.conf.json`, which swaps the WebKit custom-scheme origins
    /// for their WebView2 forms in `script-src` (#3627) and `connect-src`
    /// (#3628). Drift-guarded like [`PROD_CSP`].
    const PROD_CSP_WINDOWS: &str = "default-src 'self'; script-src 'self' http://plugin.localhost 'wasm-unsafe-eval'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' http://ipc.localhost; worker-src 'self'; child-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'none'";

    #[test]
    fn relax_csp_adds_ws_sources_to_connect_src() {
        let relaxed = relax_csp_policy(PROD_CSP);
        // The bridge WebSocket sources are now permitted.
        assert!(relaxed.contains("ws://127.0.0.1:*"));
        assert!(relaxed.contains("ws://localhost:*"));
        // They land on connect-src, not some other directive.
        let connect_src = relaxed
            .split(';')
            .map(str::trim)
            .find(|d| d.starts_with("connect-src"))
            .expect("connect-src directive present");
        assert!(connect_src.contains("ws://127.0.0.1:*"));
        assert!(connect_src.contains("ws://localhost:*"));
        // The original sources are preserved, and no other platform's IPC
        // origin is introduced (#3628).
        assert!(connect_src.contains("'self'"));
        assert!(connect_src.contains("ipc:"));
        assert!(!connect_src.contains("http://ipc.localhost"));
        // Only connect-src is touched — other directives are unchanged.
        assert!(relaxed.contains("default-src 'self'"));
        assert!(relaxed.contains("object-src 'none'"));
        // No ws:// leaks into any non-connect-src directive.
        for directive in relaxed.split(';').map(str::trim) {
            if !directive.starts_with("connect-src") {
                assert!(
                    !directive.contains("ws://"),
                    "ws:// leaked into `{directive}`"
                );
            }
        }
    }

    #[test]
    fn relax_csp_keeps_only_the_windows_ipc_origin_on_windows() {
        // The runtime widening is the test build's only CSP change on every
        // platform (#3628): on Windows it must keep `http://ipc.localhost` and
        // must not introduce the WebKit `ipc:` form.
        let relaxed = relax_csp_policy(PROD_CSP_WINDOWS);
        let connect_src = normalize_csp(&relaxed)
            .remove("connect-src")
            .expect("connect-src directive present");
        let expected: std::collections::BTreeSet<String> = [
            "'self'",
            "http://ipc.localhost",
            "ws://127.0.0.1:*",
            "ws://localhost:*",
        ]
        .into_iter()
        .map(str::to_string)
        .collect();
        assert_eq!(connect_src, expected);
        // Every other directive is untouched.
        let mut prod = normalize_csp(PROD_CSP_WINDOWS);
        let mut widened = normalize_csp(&relaxed);
        prod.remove("connect-src");
        widened.remove("connect-src");
        assert_eq!(prod, widened);
    }

    #[test]
    fn relax_csp_is_idempotent() {
        let once = relax_csp_policy(PROD_CSP);
        let twice = relax_csp_policy(&once);
        // Re-applying does not duplicate the sources.
        assert_eq!(once.matches("ws://127.0.0.1:*").count(), 1);
        assert_eq!(twice.matches("ws://127.0.0.1:*").count(), 1);
        assert_eq!(twice.matches("ws://localhost:*").count(), 1);
    }

    #[test]
    fn relax_csp_appends_connect_src_when_absent() {
        let relaxed = relax_csp_policy("default-src 'self'; img-src 'self' data:");
        let connect_src = relaxed
            .split(';')
            .map(str::trim)
            .find(|d| d.starts_with("connect-src"))
            .expect("connect-src directive appended");
        assert!(connect_src.contains("'self'"));
        assert!(connect_src.contains("ws://127.0.0.1:*"));
        assert!(connect_src.contains("ws://localhost:*"));
    }

    #[test]
    fn relax_csp_if_test_bridge_only_widens_when_enabled() {
        // The gate is injected rather than toggled through the process-global
        // env var, which other tests (boot paths) read concurrently (#3419).

        // Disabled → CSP left byte-identical to production.
        let mut csp = Some(Csp::Policy(PROD_CSP.to_string()));
        relax_csp_when(false, &mut csp);
        assert_eq!(
            csp,
            Some(Csp::Policy(PROD_CSP.to_string())),
            "disabled bridge must leave the production CSP untouched"
        );

        // Enabled → the ws:// sources are merged in.
        let mut csp = Some(Csp::Policy(PROD_CSP.to_string()));
        relax_csp_when(true, &mut csp);
        match csp {
            Some(Csp::Policy(policy)) => {
                assert!(policy.contains("ws://127.0.0.1:*"));
                assert!(policy.contains("ws://localhost:*"));
            }
            other => panic!("expected a widened policy, got {other:?}"),
        }

        // A `None` CSP is never fabricated, even under the test bridge.
        let mut none_csp: Option<Csp> = None;
        relax_csp_when(true, &mut none_csp);
        assert_eq!(none_csp, None);
    }

    #[test]
    fn is_test_bridge_enabled_tracks_the_env_var() {
        // Exercised on injected values instead of mutating the process-global
        // env var (#3419).
        assert!(test_bridge_enabled_from(Some("48123".into())));
        assert!(!test_bridge_enabled_from(Some("0".into())));
        assert!(!test_bridge_enabled_from(None));
    }

    /// Parse a CSP policy string into a directive → source-token map that is
    /// insensitive to inter-token whitespace and to the ordering of both
    /// directives and the sources within a directive, but still distinguishes
    /// any change of host, scheme, or keyword. This is what lets the drift guard
    /// be robust against cosmetic churn while catching a real security drift.
    fn normalize_csp(
        policy: &str,
    ) -> std::collections::BTreeMap<String, std::collections::BTreeSet<String>> {
        policy
            .split(';')
            .map(str::trim)
            .filter(|directive| !directive.is_empty())
            .filter_map(|directive| {
                let mut tokens = directive.split_whitespace();
                let name = tokens.next()?.to_string();
                let sources = tokens.map(str::to_string).collect();
                Some((name, sources))
            })
            .collect()
    }

    /// RFC 7396 JSON merge patch — how Tauri layers `tauri.<platform>.conf.json`
    /// over `tauri.conf.json`.
    fn merge_patch(target: &mut serde_json::Value, patch: &serde_json::Value) {
        let Some(patch_map) = patch.as_object() else {
            *target = patch.clone();
            return;
        };
        if !target.is_object() {
            *target = serde_json::Value::Object(serde_json::Map::new());
        }
        let target_map = target.as_object_mut().expect("target is an object");
        for (key, value) in patch_map {
            if value.is_null() {
                target_map.remove(key);
            } else {
                merge_patch(
                    target_map
                        .entry(key.clone())
                        .or_insert(serde_json::Value::Null),
                    value,
                );
            }
        }
    }

    /// Read a `src-tauri/<file>` config off disk (hermetic: relative to
    /// `CARGO_MANIFEST_DIR`, no network).
    fn read_conf(file: &str) -> serde_json::Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
        let raw = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
        serde_json::from_str(&raw).unwrap_or_else(|e| panic!("{file} is not valid JSON: {e}"))
    }

    /// The shipped CSP for a platform overlay (`None` = base only), rendered
    /// through Tauri's own `Csp` type — the same path the runtime relaxation
    /// takes (`Csp::to_string`).
    fn shipped_csp(platform_overlay: Option<&str>) -> String {
        let mut conf = read_conf("tauri.conf.json");
        if let Some(overlay) = platform_overlay {
            merge_patch(&mut conf, &read_conf(overlay));
        }
        let csp: Csp = conf
            .get("app")
            .and_then(|app| app.get("security"))
            .and_then(|security| security.get("csp"))
            .cloned()
            .map(serde_json::from_value)
            .expect("config has app.security.csp")
            .expect("app.security.csp is a valid Tauri CSP");
        csp.to_string()
    }

    /// Compare a baked policy against the shipped one, surfacing `connect-src`
    /// (the highest-risk directive) first.
    fn assert_no_csp_drift(name: &str, baked_policy: &str, shipped_policy: &str, source: &str) {
        let baked = normalize_csp(baked_policy);
        let shipped = normalize_csp(shipped_policy);

        assert_eq!(
            baked.get("connect-src"),
            shipped.get("connect-src"),
            "TIN-004: `connect-src` drifted between {name} (test_bridge.rs) and {source}. \
             {name}={:?} shipped={:?}. Reconcile {name} to the shipped value.",
            baked.get("connect-src"),
            shipped.get("connect-src"),
        );

        if baked != shipped {
            let drifted: Vec<String> = baked
                .keys()
                .chain(shipped.keys())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .filter(|directive| baked.get(*directive) != shipped.get(*directive))
                .map(|directive| {
                    format!(
                        "  {directive}: {name}={:?} vs shipped={:?}",
                        baked.get(directive),
                        shipped.get(directive)
                    )
                })
                .collect();
            panic!(
                "TIN-004: production CSP drifted between {name} (test_bridge.rs) and {source}. \
                 Reconcile {name} to the shipped value. Drifted directives:\n{}",
                drifted.join("\n")
            );
        }
    }

    /// TIN-004 drift guard: `PROD_CSP` / `PROD_CSP_WINDOWS` (baked into this
    /// test module so the relaxation tests validate the *current* production
    /// policy) must stay equivalent to the CSP actually enforced by the shipped
    /// bundle on each platform. The two are hand-mirrored, so without this test
    /// the highest-risk `connect-src` directive could silently diverge.
    #[test]
    fn prod_csp_matches_tauri_conf() {
        // No macOS/Linux overlay touches the CSP (the vitest guard enforces
        // that), so the base config is their shipped policy.
        assert_no_csp_drift(
            "PROD_CSP",
            PROD_CSP,
            &shipped_csp(None),
            "tauri.conf.json (app.security.csp)",
        );
        assert_no_csp_drift(
            "PROD_CSP_WINDOWS",
            PROD_CSP_WINDOWS,
            &shipped_csp(Some("tauri.windows.conf.json")),
            "tauri.conf.json + tauri.windows.conf.json",
        );
    }

    /// The system-test build has no `--config` CSP overlay any more (#3628): the
    /// runtime widening above is its only CSP change, so a stale
    /// `tauri.test.conf.json` must not come back and clobber `connect-src`.
    #[test]
    fn no_test_build_csp_overlay() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.test.conf.json");
        assert!(
            !path.exists(),
            "tauri.test.conf.json would replace connect-src on every platform; \
             the test bridge widens the CSP at runtime instead (#3628)"
        );
    }
}
