//! `connection.create` reports a local shell's directory fallback (#6757):
//! a missing starting directory starts the shell in home, and the result says
//! so, so the desktop can offer to edit the connection. Runs against the mock
//! session manager, so no shell is spawned.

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
