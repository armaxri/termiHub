//! Lifecycle tests of the agent's service registry.

use super::*;
use termihub_core::embedded_servers::build_service_registry;
use termihub_core::embedded_servers::service::SERVICE_ID_HTTP;

fn registry() -> AgentServiceRegistry {
    AgentServiceRegistry::new(build_service_registry())
}

/// A config for the embedded HTTP server. Tests pass port `0` so the OS
/// assigns a free ephemeral port at bind time; the server keeps the socket it
/// binds, so there is no fixed-port collision on a busy CI runner (#2223).
fn http_config(port: u16) -> Value {
    serde_json::json!({
        "id": "srv-http",
        "name": "Agent HTTP",
        "serverType": "http",
        "rootDirectory": ".",
        "bindHost": "127.0.0.1",
        "port": port,
        "readOnly": true,
        "directoryListing": true,
    })
}

#[tokio::test]
async fn start_hosts_http_server_and_reports_running() {
    let reg = registry();
    let snap = reg
        .start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("http server starts on the agent");
    // The core service only emits `Running` after its listener thread has
    // confirmed a real socket bind (GAP G3, #1145), so a `Running` snapshot
    // proves the agent is hosting a live, bound server without the test
    // needing to know the ephemeral port.
    assert_eq!(snap.status, ServiceStatus::Running);
    assert_eq!(reg.active_count().await, 1);

    assert!(reg.stop("inst-1").await);
    assert_eq!(reg.active_count().await, 0);
}

#[tokio::test]
async fn status_reports_running_then_none_after_stop() {
    let reg = registry();
    reg.start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("start");

    let status = reg.status("inst-1").await.expect("running instance");
    assert_eq!(status.status, ServiceStatus::Running);

    assert!(reg.stop("inst-1").await);
    assert!(reg.status("inst-1").await.is_none());
}

/// #3910: a desktop that restarts re-sends `service.start` for an instance
/// the (shared) registry still hosts. The same start again is idempotent: no
/// error, and the running instance is kept rather than torn down.
#[tokio::test]
async fn restarting_a_hosted_instance_with_the_same_config_is_idempotent() {
    let reg = registry();
    reg.start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("first start");
    let bound = reg.local_addr("inst-1").await.expect("bound");

    let again = reg
        .start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("re-sending the same start must not error");
    assert_eq!(again.status, ServiceStatus::Running);
    assert_eq!(reg.active_count().await, 1);
    assert_eq!(
        reg.local_addr("inst-1").await,
        Some(bound),
        "the same instance keeps running, it is not replaced"
    );
    reg.stop("inst-1").await;
}

/// #3910: a start for a hosted instance id with a changed config replaces
/// the instance (the desktop's config is authoritative), without an error.
#[tokio::test]
async fn restarting_a_hosted_instance_with_a_changed_config_replaces_it() {
    let reg = registry();
    reg.start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("first start");
    let mut changed = http_config(0);
    changed["readOnly"] = serde_json::json!(false);
    let snap = reg
        .start("inst-1", SERVICE_ID_HTTP, changed)
        .await
        .expect("a changed start replaces the instance");
    assert_eq!(snap.status, ServiceStatus::Running);
    assert_eq!(reg.active_count().await, 1);
    reg.stop("inst-1").await;
}

/// #3910: with one registry shared by a listener's connections, "attached"
/// means at least one client. One client leaving must not idle a monitor
/// another client still watches.
#[tokio::test]
async fn attach_is_counted_so_one_client_leaving_does_not_idle_another() {
    let reg = monitor_registry();
    reg.attach_client().await;
    reg.start("mon-1", "http_monitor", monitor_config())
        .await
        .expect("monitor hosts on the agent");
    reg.attach_client().await;

    reg.detach_client().await;
    assert_eq!(
        reg.is_observed("mon-1").await,
        Some(true),
        "a second client is still attached"
    );

    reg.detach_client().await;
    assert_eq!(
        reg.is_observed("mon-1").await,
        Some(false),
        "the last client left"
    );

    // More detaches than attaches never underflow the count.
    reg.detach_client().await;
    reg.attach_client().await;
    assert_eq!(reg.is_observed("mon-1").await, Some(true));
    reg.stop("mon-1").await;
}

#[tokio::test]
async fn start_on_a_busy_port_is_rejected() {
    // Hold a real listener so its port is deterministically occupied, then a
    // start against that exact port must fail the pre-flight bind check and
    // report `StartFailed` — a race-free regression for the bind-failure path
    // (unlike an ephemeral port that just happens to be free).
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind probe");
    let busy = listener.local_addr().unwrap().port();

    let reg = registry();
    let err = reg
        .start("inst-1", SERVICE_ID_HTTP, http_config(busy))
        .await;
    assert!(matches!(err, Err(ServiceError::StartFailed(_))));
    assert_eq!(reg.active_count().await, 0);
    drop(listener);
}

#[tokio::test]
async fn unknown_service_id_is_rejected() {
    let reg = registry();
    let err = reg
        .start("inst-1", "not_a_server", serde_json::json!({}))
        .await;
    assert!(matches!(err, Err(ServiceError::Unknown(_))));
}

#[tokio::test]
async fn stop_unknown_instance_returns_false() {
    let reg = registry();
    assert!(!reg.stop("ghost").await);
}

/// A registry that can also host the HTTP monitor, for the in-place
/// pause/resume path (#2607).
fn monitor_registry() -> AgentServiceRegistry {
    let mut factories = build_service_registry();
    termihub_core::monitoring::http_monitor::register_http_monitor(&mut factories);
    AgentServiceRegistry::new(factories)
}

/// A monitor config pointing at an unreachable loopback port: it hosts fine
/// (the loop's checks just fail), which is all the lifecycle test needs.
fn monitor_config() -> Value {
    serde_json::json!({
        "id": "mon-1",
        "url": "http://127.0.0.1:1/",
        "intervalMs": 1_000,
        "method": "GET",
        "expectedStatus": 200,
        "timeoutMs": 500,
    })
}

#[tokio::test]
async fn pause_keeps_the_instance_hosted_then_resume() {
    // In-place pause (#2607): unlike `stop`, the instance stays in the running
    // map — it is not torn down and re-listed — so `status` still reports it
    // hosted and `resume` brings it back without a fresh `start`.
    let reg = monitor_registry();
    reg.start("mon-1", "http_monitor", monitor_config())
        .await
        .expect("monitor hosts on the agent");
    assert_eq!(reg.active_count().await, 1);

    assert!(reg.pause("mon-1").await.expect("pause"));
    assert_eq!(
        reg.active_count().await,
        1,
        "pause must keep the instance hosted, not tear it down"
    );
    assert!(
        reg.status("mon-1").await.is_some(),
        "a paused instance is still hosted"
    );

    assert!(reg.resume("mon-1").await.expect("resume"));
    assert_eq!(reg.active_count().await, 1);

    reg.stop("mon-1").await;
}

/// A hosted service that keeps no access log (the HTTP monitor) reads as
/// `None` and is not "cleared" (#3453) — only the embedded servers log.
#[tokio::test]
async fn activity_is_none_for_a_service_without_an_access_log() {
    let reg = monitor_registry();
    reg.start("mon-1", "http_monitor", monitor_config())
        .await
        .expect("monitor hosts on the agent");
    assert!(reg.activity("mon-1", None).await.is_none());
    assert!(!reg.clear_activity("mon-1").await);
    assert!(reg.activity("ghost", None).await.is_none());
    reg.stop("mon-1").await;
}

/// A mock HTTP target for the monitor that counts the checks it receives.
async fn counting_target() -> wiremock::MockServer {
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::any())
        .respond_with(wiremock::ResponseTemplate::new(200))
        .mount(&server)
        .await;
    server
}

/// Checks the monitor has made against `server` so far.
async fn check_count(server: &wiremock::MockServer) -> usize {
    server.received_requests().await.map_or(0, |r| r.len())
}

/// Poll `cond` every 50 ms for up to `within`, returning whether it held.
async fn eventually<F, Fut>(within: std::time::Duration, mut cond: F) -> bool
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + within;
    while tokio::time::Instant::now() < deadline {
        if cond().await {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    cond().await
}

/// The `timestampMs` of the check `service.status` currently reports.
async fn reported_timestamp(reg: &AgentServiceRegistry, id: &str) -> Option<u64> {
    let snap = reg.status(id).await?;
    snap.state?.get("timestampMs")?.as_u64()
}

/// #3896: while no desktop is attached the agent-hosted monitor makes no
/// checks, `service.status` still reports the last result, and on re-attach
/// it checks again within one interval.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn monitor_idles_while_no_client_is_attached_and_resumes_on_attach() {
    use std::time::Duration;

    let target = counting_target().await;
    let reg = monitor_registry();
    reg.start(
        "mon-1",
        "http_monitor",
        serde_json::json!({
            "id": "mon-1",
            "url": format!("{}/health", target.uri()),
            "intervalMs": 1_000,
            "method": "GET",
            "expectedStatus": 200,
            "timeoutMs": 500,
            "allowPrivateNetwork": true,
        }),
    )
    .await
    .expect("monitor hosts on the agent");

    // Attached (the default): it checks, and the result reaches the status.
    assert!(
        eventually(Duration::from_secs(3), || async {
            reported_timestamp(&reg, "mon-1").await.is_some()
        })
        .await,
        "an attached monitor checks and reports its result"
    );

    reg.detach_client().await;
    // Let a check that was already in flight at detach land.
    tokio::time::sleep(Duration::from_millis(600)).await;
    let idle_from = check_count(&target).await;
    let last = reported_timestamp(&reg, "mon-1").await;
    assert!(last.is_some(), "the last result survives the detach");

    tokio::time::sleep(Duration::from_millis(2_500)).await;
    assert_eq!(
        check_count(&target).await,
        idle_from,
        "no checks while no desktop is attached"
    );
    assert_eq!(
        reported_timestamp(&reg, "mon-1").await,
        last,
        "status keeps reporting the last cached result while detached"
    );
    assert_eq!(
        reg.status("mon-1").await.expect("still hosted").status,
        ServiceStatus::Running,
        "an idle monitor stays hosted"
    );

    reg.attach_client().await;
    assert!(
        eventually(Duration::from_millis(1_800), || async {
            check_count(&target).await > idle_from && reported_timestamp(&reg, "mon-1").await > last
        })
        .await,
        "re-attach resumes checking within one interval, with a fresh result"
    );

    reg.stop("mon-1").await;
}

/// #3896: the attach gate only idles services that idle when unobserved (the
/// HTTP monitor). An embedded server keeps serving and streaming its state.
#[tokio::test]
async fn detach_leaves_embedded_servers_running() {
    let reg = registry();
    reg.start("inst-1", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("start");
    reg.detach_client().await;
    let snap = reg.status("inst-1").await.expect("still hosted");
    assert_eq!(snap.status, ServiceStatus::Running);
    assert!(reg.local_addr("inst-1").await.is_some(), "still listening");
    reg.attach_client().await;
    reg.stop("inst-1").await;
}

/// Attach/detach are idempotent and survive stopping an idle monitor.
#[tokio::test]
async fn repeated_attach_detach_and_stop_while_detached() {
    let reg = monitor_registry();
    reg.start("mon-1", "http_monitor", monitor_config())
        .await
        .expect("monitor hosts on the agent");
    reg.detach_client().await;
    reg.detach_client().await;
    reg.attach_client().await;
    reg.attach_client().await;
    reg.detach_client().await;
    assert!(
        reg.stop("mon-1").await,
        "an idle monitor can still be stopped"
    );
    assert_eq!(reg.active_count().await, 0);
    reg.attach_client().await;
}

#[tokio::test]
async fn pause_and_resume_unknown_instance_return_false() {
    let reg = monitor_registry();
    assert!(!reg
        .pause("ghost")
        .await
        .expect("pause unknown is not an error"));
    assert!(!reg
        .resume("ghost")
        .await
        .expect("resume unknown is not an error"));
}

#[tokio::test]
async fn stop_all_tears_down_every_instance() {
    let reg = registry();
    reg.start("a", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("start a");
    reg.start("b", SERVICE_ID_HTTP, http_config(0))
        .await
        .expect("start b");
    assert_eq!(reg.active_count().await, 2);
    reg.stop_all().await;
    assert_eq!(reg.active_count().await, 0);
}

#[test]
fn available_services_lists_the_three_server_types() {
    let reg = registry();
    assert_eq!(reg.available_services().len(), 3);
}
