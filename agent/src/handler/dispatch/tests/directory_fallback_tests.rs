//! `connection.create` reports a local shell's directory fallback (#6757):
//! a missing starting directory starts the shell in home, and the result says
//! so, so the desktop can offer to edit the connection. Runs against the mock
//! session manager, so no shell is spawned. A WSL session on a Windows agent
//! reports its fallback the same way (#7008).

use super::*;

async fn create_local(handler: &AgentHandler, config: serde_json::Value) -> serde_json::Value {
    init_handler(handler).await;
    let r = dispatch(
        handler,
        "connection.create",
        json!({"type": "local", "config": config}),
        2,
    )
    .await;
    r["result"].clone()
}

#[tokio::test]
async fn a_missing_starting_directory_is_reported() {
    let handler = make_mock_handler();
    let gone = tempfile::tempdir().unwrap().path().join("build");
    let result = create_local(
        &handler,
        json!({"startingDirectory": gone.to_string_lossy()}),
    )
    .await;
    assert!(result["session_id"].is_string(), "{result}");
    assert_eq!(
        result["directory_fallback"]["missing"],
        gone.display().to_string()
    );
}

#[tokio::test]
async fn an_existing_or_unset_starting_directory_reports_nothing() {
    let dir = tempfile::tempdir().unwrap();
    for config in [
        json!({"startingDirectory": dir.path().to_string_lossy()}),
        json!({}),
    ] {
        let handler = make_mock_handler();
        let result = create_local(&handler, config).await;
        assert!(result["session_id"].is_string(), "{result}");
        assert!(result.get("directory_fallback").is_none(), "{result}");
    }
}

/// #7008: local and WSL shells report a fallback; other types are not checked.
#[test]
fn the_fallback_is_checked_for_local_and_wsl_shells_only() {
    assert_eq!(
        DirectoryFallbackCheck::for_type("local"),
        Some(DirectoryFallbackCheck::LocalShell)
    );
    assert_eq!(
        DirectoryFallbackCheck::for_type("wsl"),
        Some(DirectoryFallbackCheck::Wsl)
    );
    for other in ["ssh", "serial", "telnet", "docker", ""] {
        assert_eq!(DirectoryFallbackCheck::for_type(other), None, "{other}");
    }
}

/// #7008: WSL runs only on Windows, so another host never reports one.
#[cfg(not(windows))]
#[tokio::test]
async fn a_wsl_check_off_windows_reports_nothing() {
    let settings = json!({"distribution": "Ubuntu", "startingDirectory": "/srv/gone"});
    assert_eq!(DirectoryFallbackCheck::Wsl.run(&settings).await, None);
}

/// #7008: an agent-hosted WSL session whose Windows-side starting directory
/// is missing reports the fallback, like a local shell. A Windows path is
/// checked without `wsl.exe`, so this runs on any Windows host.
#[cfg(windows)]
#[tokio::test]
async fn a_missing_wsl_starting_directory_is_reported() {
    let handler = make_mock_handler();
    init_handler(&handler).await;
    let gone = tempfile::tempdir().unwrap().path().join("build");
    let r = dispatch(
        &handler,
        "connection.create",
        json!({"type": "wsl", "config": {
            "distribution": "Ubuntu",
            "startingDirectory": gone.to_string_lossy(),
        }}),
        2,
    )
    .await;
    let result = r["result"].clone();
    assert!(result["session_id"].is_string(), "{r}");
    assert_eq!(
        result["directory_fallback"]["missing"],
        gone.display().to_string()
    );
    assert_eq!(result["directory_fallback"]["startedIn"], "~");
}
