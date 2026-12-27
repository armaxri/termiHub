//! Process list + kill routing for agent-hosted sessions (#3210).
//!
//! A current agent (`sessionProcesses`) serves SSH/Docker/WSL sessions scoped
//! to the remote session id; an older one makes the process table say "update
//! the agent" without sending a request it would reject.

use super::*;
use termihub_core::monitoring::{ProcessListQuery, ProcessSortKey};

/// Mock agent whose `connection.types` reply marks `type_id` monitorable and
/// whose `initialize` capabilities carry `session_processes`.
fn mock_agent(type_id: &str, session_processes: bool) -> Arc<FakeAgent> {
    let mut mock = proxy_agent(json!({
        "types": [{
            "typeId": type_id,
            "displayName": type_id,
            "icon": "terminal",
            "schema": {"groups": []},
            "capabilities": {
                "monitoring": true,
                "fileBrowser": false,
                "resize": true,
                "persistent": true
            }
        }]
    }));
    mock.capabilities_mut().session_processes = session_processes;
    Arc::new(mock)
}

async fn connected_proxy(mock: &Arc<FakeAgent>, session_type: &str) -> RemoteProxy {
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": session_type, "config": {"host": "server"} }))
        .await
        .expect("connect should succeed");
    proxy
}

fn process_requests(mock: &FakeAgent) -> Vec<(String, serde_json::Value)> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m.starts_with("connection.processes."))
        .cloned()
        .collect()
}

#[tokio::test]
async fn agent_hosted_sessions_route_list_and_kill_to_their_remote_session() {
    for session_type in ["ssh", "docker", "wsl"] {
        let mock = mock_agent(session_type, true);
        let mut proxy = connected_proxy(&mock, session_type).await;
        let manager = proxy
            .process_manager()
            .expect("an agent-hosted monitorable session has processes");

        // The mock answers every request with the same canned reply, so the
        // outcome is irrelevant here — only what was asked of the agent.
        let _ = manager.list_processes(&ProcessListQuery::default()).await;
        let _ = manager.kill_process(77, KillSignal::Int).await;

        let sent = process_requests(&mock);
        assert_eq!(sent.len(), 2, "{session_type}: {sent:?}");
        assert_eq!(sent[0].0, "connection.processes.list");
        assert_eq!(sent[0].1["connection_id"], "mock-session-1");
        assert!(
            sent[0].1.get("sort_by").is_none(),
            "default query = old request"
        );
        assert_eq!(sent[1].0, "connection.processes.kill");
        assert_eq!(sent[1].1["connection_id"], "mock-session-1");
        assert_eq!(sent[1].1["pid"], 77);
        assert_eq!(sent[1].1["signal"], "int");

        proxy.disconnect().await.ok();
    }
}

/// Old-agent fallback: the panel still opens and reports that the agent must
/// be updated; nothing is sent to an agent that would only reject it.
#[tokio::test]
async fn an_outdated_agent_reports_update_required_without_a_request() {
    let mock = mock_agent("ssh", false);
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let manager = proxy
        .process_manager()
        .expect("the capability stays visible so the panel can explain");

    assert_eq!(
        manager.list_processes(&ProcessListQuery::default()).await,
        Err(ProcessError::AgentOutdated)
    );
    assert_eq!(
        manager.kill_process(5, KillSignal::Term).await,
        Err(ProcessError::AgentOutdated)
    );
    assert!(process_requests(&mock).is_empty());

    proxy.disconnect().await.ok();
}

/// A local agent session was supported before #3210 and keeps working on an
/// older agent: it targets the agent host itself (`connection_id: null`).
#[tokio::test]
async fn a_local_session_on_an_older_agent_still_targets_the_agent_host() {
    let mock = mock_agent("local", false);
    let mut proxy = connected_proxy(&mock, "local").await;
    let manager = proxy
        .process_manager()
        .expect("local sessions have processes");

    let _ = manager.list_processes(&ProcessListQuery::default()).await;
    let sent = process_requests(&mock);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(sent[0].1["connection_id"].is_null(), "{sent:?}");

    proxy.disconnect().await.ok();
}

fn listed_process(pid: u32, name: &str, cpu: f64, mem: f64) -> serde_json::Value {
    json!({
        "pid": pid, "name": name, "user": "u",
        "cpuPercent": cpu, "memoryPercent": mem, "memoryKb": null
    })
}

/// Answers `connection.processes.list` with `reply`, everything else as
/// [`mock_agent`] does.
fn agent_replying_to_list(session_type: &str, reply: serde_json::Value) -> Arc<FakeAgent> {
    let mut mock = Arc::try_unwrap(mock_agent(session_type, true))
        .unwrap_or_else(|_| unreachable!("fresh mock"));
    mock.responder = Some(Box::new(move |method, _params| {
        (method == "connection.processes.list").then(|| Ok(reply.clone()))
    }));
    Arc::new(mock)
}

/// The sort key and filter go to the agent, and a current agent's ranking is
/// reported as sent (#9208).
#[tokio::test]
async fn a_memory_query_is_sent_to_the_agent() {
    let mock = agent_replying_to_list(
        "ssh",
        json!({ "processes": [listed_process(9, "java", 0.0, 60.0)], "ranked_by": "memory" }),
    );
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let manager = proxy.process_manager().expect("processes");

    let listing = manager
        .list_processes(&ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: Some(" java ".into()),
        })
        .await
        .expect("list");
    assert_eq!(listing.ranked_by, ProcessSortKey::Memory);
    assert_eq!(listing.processes.len(), 1);
    assert!(!listing.cpu_is_average, "absent = current CPU");

    let sent = process_requests(&mock);
    assert_eq!(sent[0].1["sort_by"], "memory");
    assert_eq!(sent[0].1["filter"], "java");

    proxy.disconnect().await.ok();
}

/// An agent older than 0.66.0 ignores the query and answers its CPU top-N:
/// the desktop filters that list itself and reports the CPU ranking, so the
/// panel never calls it a memory top-N (#9208).
#[tokio::test]
async fn a_filtered_request_works_on_an_old_agent() {
    let mock = agent_replying_to_list(
        "ssh",
        json!({ "processes": [
            listed_process(1, "node", 30.0, 1.0),
            listed_process(2, "postgres", 20.0, 5.0),
            listed_process(3, "node-worker", 10.0, 9.0),
        ] }),
    );
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let manager = proxy.process_manager().expect("processes");

    let listing = manager
        .list_processes(&ProcessListQuery {
            sort_by: ProcessSortKey::Memory,
            filter: Some("NODE".into()),
        })
        .await
        .expect("list");
    assert_eq!(listing.ranked_by, ProcessSortKey::Cpu);
    assert!(
        !listing.query_applied,
        "the panel says the agent is too old"
    );
    let pids: Vec<u32> = listing.processes.iter().map(|p| p.pid).collect();
    assert_eq!(pids, vec![3, 1], "filtered here, ordered by memory");

    proxy.disconnect().await.ok();
}

/// An agent whose remote host could not sample current CPU says so, and the
/// listing carries the mark to the panel (#9339).
#[tokio::test]
async fn an_agent_reporting_cpu_averages_marks_the_listing() {
    let mock = agent_replying_to_list(
        "ssh",
        json!({
            "processes": [listed_process(9, "java", 3.0, 60.0)],
            "ranked_by": "cpu",
            "cpu_is_average": true,
        }),
    );
    let mut proxy = connected_proxy(&mock, "ssh").await;
    let manager = proxy.process_manager().expect("processes");

    let listing = manager
        .list_processes(&ProcessListQuery::default())
        .await
        .expect("list");
    assert!(listing.cpu_is_average);

    proxy.disconnect().await.ok();
}
