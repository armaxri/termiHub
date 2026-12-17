//! File browsing of agent-hosted sessions (#3242).
//!
//! A current agent (`sessionFiles`) browses an SSH, Docker, FTP or WSL session
//! inside that session's own remote host, container, server or distribution,
//! keyed by the remote session id. On an older agent the file browser says
//! "update the agent" — every operation fails with the `agent_outdated` code —
//! without a request the agent would only reject.

use super::*;

/// Mock agent whose `connection.types` reply marks `type_id` browsable and
/// whose `initialize` capabilities carry `session_files`.
fn mock_agent(type_id: &str, session_files: bool) -> Arc<FakeAgent> {
    let mut mock = proxy_agent_for(type_id);
    mock.capabilities_mut().session_files = session_files;
    Arc::new(mock)
}

/// A fake agent hosting a `type_id` session with a file browser.
fn proxy_agent_for(type_id: &str) -> FakeAgent {
    proxy_agent(json!({
        "types": [{
            "typeId": type_id,
            "displayName": type_id,
            "icon": "terminal",
            "schema": {"groups": []},
            "capabilities": {
                "monitoring": false,
                "fileBrowser": true,
                "resize": true,
                "persistent": true
            }
        }]
    }))
}

async fn connected_proxy(mock: &Arc<FakeAgent>, session_type: &str) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": session_type, "config": {"host": "server"} }))
        .await
        .expect("connect should succeed");
    proxy
}

fn file_requests(mock: &FakeAgent) -> Vec<(String, serde_json::Value)> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m.starts_with("connection.files."))
        .cloned()
        .collect()
}

/// Every file operation of an agent-hosted session goes to the agent under the
/// remote session id, so the agent browses inside that session — never on the
/// agent host.
#[tokio::test]
async fn agent_hosted_sessions_browse_under_their_remote_session_id() {
    for session_type in ["ssh", "docker", "ftp", "wsl"] {
        let mock = mock_agent(session_type, true);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let browser = proxy
            .file_browser()
            .expect("an agent-hosted browsable session has a file browser");

        // The mock answers every request with the same canned value, so only
        // the routing is asserted here, not the parsed replies.
        let _ = browser.list_dir("/srv").await;
        let _ = browser.stat("/srv/a.txt").await;
        let _ = browser.read_file("/srv/a.txt").await;
        let _ = browser.write_file("/srv/b.txt", b"hello").await;
        let _ = browser.mkdir("/srv/new").await;
        let _ = browser.rename("/srv/b.txt", "/srv/c.txt").await;
        let _ = browser.delete("/srv/c.txt").await;

        let sent = file_requests(&mock);
        let methods: Vec<&str> = sent.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(
            methods,
            [
                "connection.files.list",
                "connection.files.stat",
                "connection.files.read",
                "connection.files.write",
                "connection.files.mkdir",
                "connection.files.rename",
                "connection.files.delete",
            ],
            "{session_type}"
        );
        for (method, params) in &sent {
            let id = params
                .get("connection_id")
                .or_else(|| params.get("connectionId"))
                .unwrap_or(&serde_json::Value::Null);
            assert_eq!(id, "mock-session-1", "{session_type}: {method} {params}");
        }

        proxy.disconnect().await.ok();
    }
}

/// Old-agent fallback: every operation fails with the `agent_outdated` code —
/// which the file browser shows as "update the agent" — and nothing reaches
/// an agent that would only answer "not supported".
#[tokio::test]
async fn an_outdated_agent_fails_file_operations_as_agent_outdated_without_a_request() {
    for session_type in ["ssh", "docker", "ftp", "wsl"] {
        let mock = mock_agent(session_type, false);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let browser = proxy
            .file_browser()
            .expect("the capability stays visible so the file browser can explain");

        let err = browser
            .list_dir("/")
            .await
            .expect_err("an outdated agent must not browse the session");
        let terminal = TerminalError::RemoteError(err.to_string());
        assert_eq!(
            terminal.code(),
            crate::utils::errors::IpcErrorCode::AgentOutdated,
            "{session_type}: {terminal}"
        );
        assert!(
            terminal.to_string().contains("update the agent"),
            "{session_type}: {terminal}"
        );
        assert!(browser.read_file("/a").await.is_err());
        assert!(browser.write_file("/a", b"x").await.is_err());
        assert!(file_requests(&mock).is_empty(), "{session_type}");

        proxy.disconnect().await.ok();
    }
}

/// A local agent session was browsable before #3242 and keeps working on an
/// older agent.
#[tokio::test]
async fn a_local_session_on_an_older_agent_still_browses() {
    let mock = mock_agent("local", false);
    let mut proxy = connected_proxy(&mock, "local").await;
    let browser = proxy.file_browser().expect("local sessions browse");

    let _ = browser.list_dir("/home").await;
    let sent = file_requests(&mock);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, "connection.files.list");
    assert_eq!(sent[0].1["connection_id"], "mock-session-1");

    proxy.disconnect().await.ok();
}

/// Chmod / chown / symlink are offered for an agent-hosted session exactly
/// when its hosted backend performs them (#4353): SSH (SFTP) and local do;
/// Docker, FTP and WSL answer `NotSupported` on the agent, so they do not.
/// The mock agent predates `hostFileAttributeOps` (#4601), so this is also
/// the older-agent fallback for a local session.
#[tokio::test]
async fn attribute_ops_follow_the_hosted_session_type() {
    use termihub_core::files::FileAttributeOps;
    for (session_type, expected) in [
        ("ssh", FileAttributeOps::ALL),
        ("local", FileAttributeOps::ALL),
        ("docker", FileAttributeOps::NONE),
        ("ftp", FileAttributeOps::NONE),
        ("wsl", FileAttributeOps::NONE),
    ] {
        let mock = mock_agent(session_type, true);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let browser = proxy.file_browser().expect("file browser");
        assert_eq!(browser.attribute_ops(), expected, "{session_type}");
        proxy.disconnect().await.ok();
    }
}

/// A local session's filesystem is the agent host's own (#4601): a Windows
/// agent host reports no chmod / chown / symlink, so none is offered instead
/// of failing on use. Only the local session follows the host report — an SSH
/// session's SFTP server is not the agent host.
#[tokio::test]
async fn a_local_session_on_a_windows_agent_host_offers_no_attribute_ops() {
    use termihub_core::files::FileAttributeOps;
    for (session_type, expected) in [
        ("local", FileAttributeOps::NONE),
        ("ssh", FileAttributeOps::ALL),
    ] {
        let mut mock = proxy_agent(json!({
            "types": [{
                "typeId": session_type,
                "displayName": session_type,
                "icon": "terminal",
                "schema": {"groups": []},
                "capabilities": {
                    "monitoring": false,
                    "fileBrowser": true,
                    "resize": true,
                    "persistent": true
                }
            }]
        }));
        mock.capabilities_mut().session_files = true;
        mock.capabilities_mut().host_file_attribute_ops = Some(FileAttributeOps::NONE);
        let mock = Arc::new(mock);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let browser = proxy.file_browser().expect("file browser");
        assert_eq!(browser.attribute_ops(), expected, "{session_type}");
        proxy.disconnect().await.ok();
    }
}

/// The host report is used as given (#4601): a Unix agent host that performs
/// only some of the three offers exactly those on a local session.
#[test]
fn hosted_attribute_ops_use_the_agent_host_report_for_local_sessions() {
    use termihub_core::files::FileAttributeOps;
    let partial = FileAttributeOps {
        permissions: true,
        owner: false,
        symlink: true,
    };
    assert_eq!(hosted_attribute_ops("local", false, Some(partial)), partial);
    // Older agent (no report): the session-type answer.
    assert_eq!(
        hosted_attribute_ops("local", false, None),
        FileAttributeOps::ALL
    );
    // Too old to browse the session: nothing, whatever the report says.
    assert_eq!(
        hosted_attribute_ops("local", true, Some(FileAttributeOps::ALL)),
        FileAttributeOps::NONE
    );
    // Non-host sessions ignore the host report.
    for session_type in ["docker", "ftp", "wsl"] {
        assert_eq!(
            hosted_attribute_ops(session_type, false, Some(FileAttributeOps::ALL)),
            FileAttributeOps::NONE,
            "{session_type}"
        );
    }
}

/// An agent too old to browse the session offers no attribute ops (#4353):
/// every request would only fail as `agent_outdated`.
#[tokio::test]
async fn an_outdated_agent_offers_no_attribute_ops() {
    let mock = mock_agent("ssh", false);
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let browser = proxy.file_browser().expect("file browser");
    assert_eq!(
        browser.attribute_ops(),
        termihub_core::files::FileAttributeOps::NONE
    );
    proxy.disconnect().await.ok();
}

/// chmod / chown / symlink of an agent-hosted SSH session reach the agent's
/// `connection.files.*` RPC under the remote session id (#4353).
#[tokio::test]
async fn attribute_ops_route_to_the_agent_rpc() {
    let mock = mock_agent("ssh", true);
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let browser = proxy.file_browser().expect("file browser");

    browser.set_permissions("/srv/a", 0o750).await.unwrap();
    browser.set_owner("/srv/a", Some(1000), None).await.unwrap();
    browser.create_symlink("/srv/a", "/srv/l").await.unwrap();

    let sent = file_requests(&mock);
    let methods: Vec<&str> = sent.iter().map(|(m, _)| m.as_str()).collect();
    assert_eq!(
        methods,
        [
            "connection.files.set_permissions",
            "connection.files.set_owner",
            "connection.files.create_symlink",
        ]
    );
    for (method, params) in &sent {
        let id = params
            .get("connection_id")
            .or_else(|| params.get("connectionId"))
            .unwrap_or(&serde_json::Value::Null);
        assert_eq!(id, "mock-session-1", "{method} {params}");
    }
    assert_eq!(sent[0].1["mode"], 0o750);
    proxy.disconnect().await.ok();
}

/// An agent-hosted SSH session keeps a name that is not valid UTF-8 by its
/// bytes only on an agent that says it decodes raw addresses for it
/// (`sshRawPaths`, #7946): an older agent would send the raw address to the
/// server as text. A local session is the agent host itself, which does.
#[tokio::test]
async fn an_ssh_session_keeps_raw_names_only_on_an_agent_that_says_so() {
    for (session_type, ssh_raw_paths, keeps) in [
        ("ssh", true, true),
        ("ssh", false, false),
        ("local", false, true),
        ("docker", true, false),
        ("ftp", true, false),
    ] {
        let mut mock = proxy_agent_for(session_type);
        mock.capabilities_mut().session_files = true;
        mock.capabilities_mut().ssh_raw_paths = ssh_raw_paths;
        let mock = Arc::new(mock);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let browser = proxy.file_browser().expect("file browser");
        assert_eq!(
            browser.keeps_raw_names(),
            keeps,
            "{session_type} sshRawPaths={ssh_raw_paths}"
        );
        proxy.disconnect().await.ok();
    }
}

/// An agent too old to browse an SSH session keeps no raw names, whatever
/// it advertises.
#[test]
fn an_outdated_agent_keeps_no_raw_names_on_an_ssh_session() {
    assert!(!hosted_keeps_raw_names("ssh", true, true));
    assert!(hosted_keeps_raw_names("ssh", false, true));
    assert!(hosted_keeps_raw_names("local", false, false));
    assert!(!hosted_keeps_raw_names("wsl", false, true));
}
