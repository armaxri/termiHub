//! A Tauri custom URI-scheme protocol that serves files out of installed
//! plugins' directories from an **app-controlled origin** — the substrate for
//! moving frontend-plugin execution off `blob:` (#2251, part of #2136).
//!
//! # Why this exists
//!
//! Frontend plugin JS runs inside a least-privilege Web Worker (#2136). The worker
//! executes each plugin by `importScripts`-ing it from this origin, so plugin code
//! loads from a URL whose origin already satisfies `script-src` — no `blob:`
//! allowance is needed there any more (#2266). This protocol provides that origin:
//! `plugin://localhost/<id>/<relative-path>` (macOS/iOS/Linux) /
//! `http://plugin.localhost/<id>/<relative-path>` (Windows/Android) reads
//! `<app-data>/plugins/<id>/<relative-path>` and returns its bytes.
//!
//! # Two serving modes
//!
//! - **Raw** (`/<id>/<relative>`) returns the file bytes unchanged — for assets a
//!   plugin references directly (themes, images, worklets).
//! - **Wrapped** (`/load/<id>/<relative>`) returns a JS entry point already wrapped
//!   in the per-plugin IIFE that binds `self.__termihubMakePluginApi("<id>")`
//!   (#2020). This wrapping used to live in the worker (`wrapPluginSource` in TS),
//!   but building the wrapped string there required a `blob:` URL; moving it
//!   server-side is what lets `blob:` leave `script-src` (#2266). The wrap is a
//!   pure prepend/append around the untouched body — exactly what the TS wrapper
//!   did — so the plugin's own source is never rewritten, only enveloped.
//!
//! `load` is a **reserved leading segment**: a raw request whose plugin id is
//! literally `load` is not reachable, which is acceptable because the raw mode has
//! no consumer that could name a plugin `load` and request it un-wrapped.
//!
//! # Path safety
//!
//! Every read is delegated to [`PluginManager::read_file`], which re-validates the
//! plugin id against the manifest slug rule and refuses any `..`/absolute
//! traversal in the relative path (`crates/core/src/plugin/manager.rs`). This module adds
//! percent-decoding and request-shape validation on top, and fails **closed**: any
//! malformed request or read error becomes an empty `403`/`404`, never a partial
//! or misattributed body.

use std::borrow::Cow;

use percent_encoding::percent_decode_str;
use tauri::http::{header::CONTENT_TYPE, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext};
use termihub_core::plugin::{PluginManager, PluginManagerError};

/// The custom URI scheme this protocol registers. The webview origin it produces
/// differs per platform (see the module docs), which the CSP follow-up must
/// account for when it adds the origin to `script-src`.
pub const PLUGIN_URI_SCHEME: &str = "plugin";

/// The reserved leading path segment that selects the wrapped serving mode.
const WRAP_SEGMENT: &str = "load";

/// A parsed protocol request: which plugin file to read, and whether to wrap it in
/// the per-plugin loader IIFE (#2020/#2266).
struct PluginRequest {
    id: String,
    relative: String,
    /// `true` for a `/load/<id>/<relative>` request — serve the wrapped entry point.
    wrap: bool,
}

/// Split a request path into the plugin id, the relative path within that plugin's
/// directory, and whether the wrapped (`/load/...`) mode was requested.
///
/// Returns `None` when there is no id segment or no relative path (a bare
/// `plugin://localhost/` or `plugin://localhost/<id>` has nothing to serve). Both
/// pieces are percent-decoded; a byte sequence that is not valid UTF-8 after
/// decoding is rejected. Traversal is *not* checked here — that is
/// [`PluginManager::read_file`]'s job, so there is a single source of truth for
/// containment.
fn parse_request_path(path: &str) -> Option<PluginRequest> {
    let trimmed = path.trim_start_matches('/');
    // A leading `load/` segment selects the wrapped mode; the remainder is the
    // usual `<id>/<relative>`.
    let (rest, wrap) = match trimmed.strip_prefix(WRAP_SEGMENT) {
        Some(after) => match after.strip_prefix('/') {
            Some(inner) => (inner, true),
            // `/load` with no trailing slash is a raw request for a plugin whose id
            // happens to be `load` — but that id is unreachable by design, and a
            // bare `/load` has no relative path anyway, so it falls through to the
            // raw split below, which rejects it.
            None => (trimmed, false),
        },
        None => (trimmed, false),
    };
    let (id_enc, rest_enc) = rest.split_once('/')?;
    if id_enc.is_empty() || rest_enc.is_empty() {
        return None;
    }
    let id = percent_decode_str(id_enc).decode_utf8().ok()?.into_owned();
    let relative = percent_decode_str(rest_enc)
        .decode_utf8()
        .ok()?
        .into_owned();
    if id.is_empty() || relative.is_empty() {
        return None;
    }
    Some(PluginRequest { id, relative, wrap })
}

/// Wrap a plugin entry point's bytes in the per-plugin loader IIFE (#2020) so the
/// worker runs it against its **own** `termihub` API instance bound to `id`. This
/// is the server-side move of the former `wrapPluginSource` TS helper (#2266): the
/// body is placed unchanged inside the function, with a prefix/suffix around it, so
/// every register call it makes — sync or from a later timer/promise/event
/// callback — is attributed to this plugin regardless of load timing.
///
/// The output must stay byte-for-byte compatible with the TS wrapper the worker
/// used to build, so the id is JSON-encoded exactly as `JSON.stringify` would, and
/// the bridge lookup falls back to the shared global `termihub` when the bridge is
/// somehow absent.
fn wrap_plugin_source(id: &str, body: &[u8]) -> Vec<u8> {
    // `id` is a validated slug (`[a-z0-9-]`), so this never escapes; using
    // `serde_json` keeps it identical to the TS `JSON.stringify(pluginId)`.
    let id_json = serde_json::to_string(id).unwrap_or_else(|_| format!("\"{id}\""));
    let prefix = b"(function (termihub) {\n";
    let suffix = format!(
        "\n}})((self.__termihubMakePluginApi ? self.__termihubMakePluginApi({id_json}) : self.termihub));"
    );
    let mut out = Vec::with_capacity(prefix.len() + body.len() + suffix.len());
    out.extend_from_slice(prefix);
    out.extend_from_slice(body);
    out.extend_from_slice(suffix.as_bytes());
    out
}

/// Best-effort `Content-Type` for a served asset, by file extension. Plugin
/// entry points are JavaScript; themes are JSON. Anything else is served as
/// opaque bytes so the caller must know what it asked for.
fn content_type_for(relative: &str) -> &'static str {
    let ext = std::path::Path::new(relative)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        // `text/javascript` is the WHATWG-recommended type and the one
        // `importScripts`/module loading accept across WKWebView, WebView2 and
        // webkit2gtk.
        Some("js" | "mjs" | "cjs") => "text/javascript",
        Some("json") => "application/json",
        Some("css") => "text/css",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Map a plugin file read into an HTTP status for the failure case. A missing
/// plugin/file is `404`; a traversal or invalid id is `403`; anything else
/// (I/O, store corruption) is `500`. No error body is returned — the webview
/// never needs the detail, and leaking paths would be an information disclosure.
fn status_for_error(err: &PluginManagerError) -> StatusCode {
    match err {
        PluginManagerError::NotFound(_) => StatusCode::NOT_FOUND,
        PluginManagerError::PathTraversal(_) | PluginManagerError::UnsafePath(_) => {
            StatusCode::FORBIDDEN
        }
        PluginManagerError::Io(e) if e.kind() == std::io::ErrorKind::NotFound => {
            StatusCode::NOT_FOUND
        }
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// Build a fixed-status empty response — the fail-closed path for every rejected
/// or failed request.
fn empty(status: StatusCode) -> Response<Cow<'static, [u8]>> {
    // Construct directly rather than via `Response::builder().body(..)?`: the
    // builder is fallible (invalid status/header) but we only ever set the status
    // to a constant and no headers, so building it by hand is infallible and keeps
    // this fail-closed path panic-free (no `.expect()` per the no-`.unwrap()` policy).
    let mut response = Response::new(Cow::Borrowed(&[][..]));
    *response.status_mut() = status;
    response
}

/// Serve one request for the plugin scheme: resolve `<id>/<relative>` from the
/// URI path and return the file bytes from `<app-data>/plugins/<id>/`, or an
/// empty error response. This is the testable core of the protocol, independent
/// of Tauri's request/response plumbing.
pub fn serve(manager: &PluginManager, uri_path: &str) -> Response<Cow<'static, [u8]>> {
    let Some(req) = parse_request_path(uri_path) else {
        return empty(StatusCode::BAD_REQUEST);
    };

    match manager.read_file(&req.id, &req.relative) {
        Ok(bytes) => {
            let body = if req.wrap {
                wrap_plugin_source(&req.id, &bytes)
            } else {
                bytes
            };
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, content_type_for(&req.relative))
                .body(Cow::Owned(body))
                .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
        }
        Err(err) => empty(status_for_error(&err)),
    }
}

/// The URI-scheme protocol handler registered on the Tauri builder. Extracts the
/// request path and the managed [`PluginManager`], then delegates to [`serve`].
/// If the manager is not (yet) managed the request fails closed with `503`.
pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path().to_owned();
    match ctx.app_handle().try_state::<PluginManager>() {
        Some(manager) => serve(&manager, &path),
        None => empty(StatusCode::SERVICE_UNAVAILABLE),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;
    use termihub_core::plugin::PluginManager;

    /// Build a `PluginManager` over a temp plugins root containing one installed
    /// plugin `demo` with a manifest and a `frontend/index.js` entry point.
    fn manager_with_demo_plugin() -> (TempDir, PluginManager) {
        let tmp = TempDir::new().expect("temp dir");
        let root = tmp.path().join("plugins");
        let dir = root.join("demo");
        fs::create_dir_all(dir.join("frontend")).expect("create plugin dir");
        // A minimal valid manifest so the plugin directory is recognised.
        fs::write(
            dir.join("manifest.json"),
            r#"{
                "id": "demo",
                "name": "Demo",
                "version": "1.0.0",
                "apiVersion": "1.0",
                "description": "test",
                "author": "test"
            }"#,
        )
        .expect("write manifest");
        fs::write(
            dir.join("frontend/index.js"),
            b"self.termihub = self.termihub;",
        )
        .expect("write entry");
        (tmp, PluginManager::new(root))
    }

    fn body_bytes<'a>(resp: &'a Response<Cow<'static, [u8]>>) -> &'a [u8] {
        resp.body().as_ref()
    }

    /// Assert a parse yields the expected id, relative path and wrap flag.
    fn assert_parse(path: &str, id: &str, relative: &str, wrap: bool) {
        let req = parse_request_path(path).expect("request should parse");
        assert_eq!(req.id, id);
        assert_eq!(req.relative, relative);
        assert_eq!(req.wrap, wrap);
    }

    #[test]
    fn parse_splits_id_and_relative() {
        assert_parse(
            "/demo/frontend/index.js",
            "demo",
            "frontend/index.js",
            false,
        );
    }

    #[test]
    fn parse_load_prefix_selects_wrapped_mode() {
        assert_parse(
            "/load/demo/frontend/index.js",
            "demo",
            "frontend/index.js",
            true,
        );
    }

    #[test]
    fn parse_percent_decodes_segments() {
        // A space encoded in the path decodes back to the real filename.
        assert_parse(
            "/demo/frontend/my%20file.js",
            "demo",
            "frontend/my file.js",
            false,
        );
    }

    #[test]
    fn parse_rejects_missing_relative_or_id() {
        assert!(parse_request_path("/").is_none());
        assert!(parse_request_path("/demo").is_none());
        assert!(parse_request_path("/demo/").is_none());
        assert!(parse_request_path("//index.js").is_none());
        // `/load` and `/load/<id>` (no relative) have nothing to serve.
        assert!(parse_request_path("/load").is_none());
        assert!(parse_request_path("/load/demo").is_none());
        assert!(parse_request_path("/load/demo/").is_none());
    }

    #[test]
    fn content_type_maps_known_extensions() {
        assert_eq!(content_type_for("frontend/index.js"), "text/javascript");
        assert_eq!(content_type_for("theme.JSON"), "application/json");
        assert_eq!(content_type_for("data.bin"), "application/octet-stream");
        assert_eq!(content_type_for("noext"), "application/octet-stream");
    }

    #[test]
    fn serve_returns_entry_bytes_with_js_content_type() {
        let (_tmp, manager) = manager_with_demo_plugin();
        let resp = serve(&manager, "/demo/frontend/index.js");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get(CONTENT_TYPE).unwrap(), "text/javascript");
        assert_eq!(body_bytes(&resp), b"self.termihub = self.termihub;");
    }

    #[test]
    fn serve_wrapped_mode_envelopes_the_entry_point() {
        let (_tmp, manager) = manager_with_demo_plugin();
        let resp = serve(&manager, "/load/demo/frontend/index.js");
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get(CONTENT_TYPE).unwrap(), "text/javascript");
        // Byte-for-byte identical to the former TS `wrapPluginSource("demo", body)`.
        let expected = b"(function (termihub) {\nself.termihub = self.termihub;\n})((self.__termihubMakePluginApi ? self.__termihubMakePluginApi(\"demo\") : self.termihub));";
        assert_eq!(body_bytes(&resp), expected);
    }

    #[test]
    fn wrap_plugin_source_matches_ts_wrapper_shape() {
        // Mirrors `wrapPluginSource` in `app/src/plugins/sandbox/protocol.ts` before the
        // logic moved here: `(function (termihub) {\n<body>\n})(<api>);`.
        let out = wrap_plugin_source("my-plugin", b"registerX();");
        let expected = "(function (termihub) {\nregisterX();\n})((self.__termihubMakePluginApi ? self.__termihubMakePluginApi(\"my-plugin\") : self.termihub));";
        assert_eq!(String::from_utf8(out).unwrap(), expected);
    }

    #[test]
    fn serve_rejects_traversal_with_forbidden() {
        let (_tmp, manager) = manager_with_demo_plugin();
        // A decoded `..` escape is refused by `read_file` and surfaced as 403.
        let resp = serve(&manager, "/demo/..%2f..%2fsecret.txt");
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert!(body_bytes(&resp).is_empty());
    }

    #[test]
    fn serve_rejects_traversing_id_with_forbidden() {
        let (_tmp, manager) = manager_with_demo_plugin();
        let resp = serve(&manager, "/..%2f..%2fetc/passwd");
        // A `..` plugin id is not a valid slug → PathTraversal → 403.
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn serve_missing_file_is_not_found() {
        let (_tmp, manager) = manager_with_demo_plugin();
        let resp = serve(&manager, "/demo/frontend/does-not-exist.js");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn serve_unknown_plugin_is_not_found() {
        let (_tmp, manager) = manager_with_demo_plugin();
        let resp = serve(&manager, "/ghost/frontend/index.js");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn serve_malformed_request_is_bad_request() {
        let (_tmp, manager) = manager_with_demo_plugin();
        assert_eq!(serve(&manager, "/demo").status(), StatusCode::BAD_REQUEST);
        assert_eq!(serve(&manager, "/").status(), StatusCode::BAD_REQUEST);
    }
}
