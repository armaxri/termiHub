//! A hosted telnet session's failed auto-login (#8761): the agent's
//! `connection.autoLoginFailure` for the proxy's remote session drives
//! [`ConnectionType::auto_login_watch`], so the session manager emits the same
//! `auto-login-failure` event for an agent tab as for a direct one. An agent
//! that never sends it leaves the watch at `None`.

use super::*;
use crate::terminal::agent_manager::auto_login::route_auto_login_failure_notification;
use termihub_core::connection::AutoLoginFailureReason;

fn notify_auto_login(mock: &FakeAgent, remote_sid: &str) {
    assert!(route_auto_login_failure_notification(
        &mut mock.files_only_routes.lock().unwrap().auto_login,
        "agent-1",
        termihub_core::protocol::methods::CONNECTION_AUTO_LOGIN_FAILURE,
        &json!({
            "session_id": remote_sid,
            "failure": { "reason": "rejected", "timeoutSecs": 10 },
        }),
    ));
}

async fn connected(mock: &Arc<FakeAgent>) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": "telnet", "config": {} }))
        .await
        .expect("connect should succeed");
    proxy
}

#[tokio::test]
async fn auto_login_notification_drives_the_auto_login_watch() {
    let mock = Arc::new(proxy_agent(serde_json::Value::Null));
    let proxy = connected(&mock).await;
    let mut watch = proxy
        .auto_login_watch()
        .expect("an agent session reports auto-login");
    assert!(
        watch.borrow().is_none(),
        "no report until the agent sends one"
    );

    // A report for another session leaves this one alone.
    notify_auto_login(&mock, "someone-else");
    assert!(watch.borrow().is_none());

    notify_auto_login(&mock, "mock-session-1");
    let failure = tokio::time::timeout(Duration::from_secs(1), watch.wait_for(Option::is_some))
        .await
        .expect("the watch fires promptly")
        .expect("the sender is alive")
        .clone()
        .expect("a report");
    assert_eq!(failure.reason, AutoLoginFailureReason::Rejected);
    assert_eq!(failure.timeout_secs, 10);
}

#[tokio::test]
async fn a_report_before_the_route_is_not_lost() {
    let mock = Arc::new(proxy_agent(serde_json::Value::Null));
    notify_auto_login(&mock, "mock-session-1");
    let proxy = connected(&mock).await;
    assert!(proxy.auto_login_watch().unwrap().borrow().is_some());
}

#[test]
fn a_reattached_proxy_hears_the_report_again() {
    let mock = Arc::new(proxy_agent(serde_json::Value::Null));
    let (proxy, _outcome) =
        RemoteProxy::reconnect_existing("agent-1".into(), "remote-7".into(), mock.clone())
            .expect("re-attach succeeds");
    let watch = proxy.auto_login_watch().unwrap();
    assert!(watch.borrow().is_none());
    notify_auto_login(&mock, "remote-7");
    assert!(watch.borrow().is_some());
}

#[tokio::test]
async fn disconnect_drops_the_auto_login_route() {
    let mock = Arc::new(proxy_agent(serde_json::Value::Null));
    let mut proxy = connected(&mock).await;
    let watch = proxy.auto_login_watch().unwrap();
    proxy.disconnect().await.unwrap();
    notify_auto_login(&mock, "mock-session-1");
    assert!(watch.borrow().is_none(), "a closed session's route is gone");
}

/// An older desktop treats the notification as unknown: nothing but its own
/// router consumes it, and the files-only router leaves it alone.
#[test]
fn the_files_only_router_ignores_the_report() {
    use crate::terminal::agent_manager::files_only::route_files_only_notification;
    let mock = proxy_agent(serde_json::Value::Null);
    assert!(!route_files_only_notification(
        &mut mock.files_only_routes.lock().unwrap(),
        "agent-1",
        termihub_core::protocol::methods::CONNECTION_AUTO_LOGIN_FAILURE,
        &json!({ "session_id": "s-1", "failure": { "reason": "rejected", "timeoutSecs": 10 } }),
    ));
}
