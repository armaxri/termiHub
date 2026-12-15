//! The command behind every external link the app opens (#7347).

use crate::utils::errors::TerminalError;
use crate::utils::open_external::{open_with_host_env, validate_external_url};

/// Open `url` in the desktop's browser or mail program.
///
/// Only `http:`, `https:` and `mailto:` links are accepted. From an AppImage
/// the launcher gets the host's environment, not the image's; every other
/// install opens the link through the opener plugin as before. See
/// [`crate::utils::open_external`].
///
/// The webview has no `opener:allow-open-url` capability any more: this
/// command is its only way to open a link.
#[tauri::command]
pub async fn open_external_url<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    url: String,
) -> Result<(), TerminalError> {
    use tauri_plugin_opener::OpenerExt;

    let url = validate_external_url(&url)?;
    let host = termihub_core::util::host_env::HostEnv::current();
    let opened = if host.is_unchanged() {
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|e| e.to_string())
    } else {
        open_with_host_env(&url, host).map_err(|e| e.to_string())
    };
    // The link itself is not logged: it may carry a token or a mail address.
    opened.map_err(|e| TerminalError::EditorError(format!("could not open the link: {e}")))
}
