//! A hosted local shell's directory fallback (#6757): the agent reports it in
//! its `connection.create` result, the proxy reports it as the session's
//! [`ConnectionType::directory_fallback`] until it disconnects, and an older
//! agent that omits it reports nothing.

use super::*;

fn created(fallback: Option<serde_json::Value>) -> serde_json::Value {
    let mut reply = json!({
        "session_id": "mock-session-1",
        "title": "Local",
        "type": "local",
        "status": "running",
        "attached": false,
    });
    if let Some(fallback) = fallback {
        reply["directory_fallback"] = fallback;
    }
    reply
}

async fn connect(mock: FakeAgent) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), Arc::new(mock));
    proxy
        .connect(json!({ "type": "local", "config": {"startingDirectory": "/srv/gone"} }))
        .await
        .expect("connect should succeed");
    proxy
}

#[tokio::test]
async fn the_agents_fallback_reaches_the_session_until_disconnect() {
    let mock = proxy_agent(json!(null)).on(
        "create_session_owned",
        Step::Reply(created(Some(
            json!({ "missing": "/srv/gone", "startedIn": "/home/u" }),
        ))),
    );
    let mut proxy = connect(mock).await;
    assert_eq!(
        proxy.directory_fallback(),
        Some(DirectoryFallback {
            missing: "/srv/gone".to_string(),
            started_in: Some("/home/u".to_string()),
        })
    );
    proxy.disconnect().await.ok();
    assert_eq!(proxy.directory_fallback(), None);
}

#[tokio::test]
async fn an_older_agent_reports_nothing() {
    let mock = proxy_agent(json!(null)).on("create_session_owned", Step::Reply(created(None)));
    let mut proxy = connect(mock).await;
    assert_eq!(proxy.directory_fallback(), None);
    proxy.disconnect().await.ok();
}
