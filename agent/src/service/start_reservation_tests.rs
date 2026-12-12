//! A slow `service.start` must not hold up calls for other services (#7429).
//!
//! The registry reserves the instance as starting, releases its lock, and runs
//! the start outside it. A `stop` on the starting instance cancels the start.

use std::time::Duration;

use serde_json::json;
use termihub_core::embedded_servers::service::SERVICE_ID_HTTP;
use termihub_core::service::{ServiceError, ServiceStatus};

use super::test_support::{gated_registry, GATED_SERVICE_ID};

/// How long a call that must not wait on the slow start may take.
const PROMPT: Duration = Duration::from_secs(5);

fn http_config() -> serde_json::Value {
    json!({
        "id": "srv-http",
        "name": "Agent HTTP",
        "serverType": "http",
        "rootDirectory": ".",
        "bindHost": "127.0.0.1",
        "port": 0,
        "readOnly": true,
        "directoryListing": true,
    })
}

/// Run `fut` and fail the test if it does not finish within [`PROMPT`].
async fn promptly<T>(what: &str, fut: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(PROMPT, fut)
        .await
        .unwrap_or_else(|_| panic!("{what} waited on another service's slow start"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slow_start_does_not_delay_calls_for_other_services() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;

    let started = promptly("start", reg.start("srv-1", SERVICE_ID_HTTP, http_config()))
        .await
        .expect("another service starts while one is slow");
    assert_eq!(started.status, ServiceStatus::Running);
    let status = promptly("status", reg.status("srv-1")).await;
    assert_eq!(status.expect("hosted").status, ServiceStatus::Running);
    assert!(promptly("stop", reg.stop("srv-1")).await);
    assert_eq!(reg.available_services().len(), 4);

    probe.release();
    let snap = slow.await.expect("join").expect("the slow start finishes");
    assert_eq!(snap.status, ServiceStatus::Running);
    assert_eq!(reg.active_count().await, 1);
    reg.stop("slow-1").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_reports_starting_while_the_start_is_in_flight() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;

    let snap = promptly("status", reg.status("slow-1"))
        .await
        .expect("a starting instance is hosted");
    assert_eq!(snap.status, ServiceStatus::Starting);

    probe.release();
    slow.await.expect("join").expect("start");
    let snap = reg.status("slow-1").await.expect("running");
    assert_eq!(snap.status, ServiceStatus::Running);
    reg.stop("slow-1").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_during_start_cancels_the_start_cleanly() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;

    assert!(
        promptly("stop", reg.stop("slow-1")).await,
        "stopping a starting instance reports it stopped"
    );
    // By the time `stop` returns, the half-started service is torn down.
    assert_eq!(probe.stops(), 1, "the cancelled start is cleaned up");
    let outcome = promptly("start", slow).await.expect("join");
    assert!(
        matches!(outcome, Err(ServiceError::Cancelled(_))),
        "the cancelled start reports it was cancelled"
    );
    assert!(reg.status("slow-1").await.is_none());
    assert_eq!(reg.active_count().await, 0);

    // Releasing the gate later must not resurrect the cancelled instance.
    probe.release();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(reg.active_count().await, 0);

    // The id can be started again afterwards.
    let snap = reg
        .start("slow-1", GATED_SERVICE_ID, json!({}))
        .await
        .expect("restart after a cancelled start");
    assert_eq!(snap.status, ServiceStatus::Running);
    reg.stop("slow-1").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repeated_identical_start_joins_the_one_in_flight() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let spawn_start = |reg: std::sync::Arc<super::AgentServiceRegistry>| {
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    let first = spawn_start(reg.clone());
    probe.wait_entered().await;
    let second = spawn_start(reg.clone());
    tokio::time::sleep(Duration::from_millis(100)).await;

    probe.release();
    let a = first.await.expect("join").expect("first start");
    let b = second.await.expect("join").expect("second start");
    assert_eq!(a.status, ServiceStatus::Running);
    assert_eq!(b.status, ServiceStatus::Running);
    assert_eq!(
        probe.starts(),
        1,
        "the re-sent start reuses the one in flight"
    );
    assert_eq!(reg.active_count().await, 1);
    reg.stop("slow-1").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_start_replaces_the_one_in_flight() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let first = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({"v": 1})).await })
    };
    probe.wait_entered().await;
    let second = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({"v": 2})).await })
    };

    let outcome = promptly("replaced start", first).await.expect("join");
    assert!(matches!(outcome, Err(ServiceError::Cancelled(_))));
    probe.release();
    let snap = second.await.expect("join").expect("the new start wins");
    assert_eq!(snap.status, ServiceStatus::Running);
    assert_eq!(probe.stops(), 1, "the replaced start is torn down");
    assert_eq!(reg.active_count().await, 1);
    reg.stop("slow-1").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_all_cancels_a_start_in_flight() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;

    promptly("stop_all", reg.stop_all()).await;
    assert_eq!(probe.stops(), 1);
    assert!(promptly("start", slow).await.expect("join").is_err());
    assert_eq!(reg.active_count().await, 0);
}

/// The RPC future can be dropped (the desktop goes away). The start then still
/// finishes on its own and the instance does not stay stuck as starting.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dropped_caller_does_not_leave_the_instance_stuck_starting() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;
    slow.abort();
    let _ = slow.await;

    probe.release();
    let mut status = None;
    for _ in 0..50 {
        status = reg.status("slow-1").await.map(|s| s.status);
        if status == Some(ServiceStatus::Running) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(status, Some(ServiceStatus::Running));
    assert!(reg.stop("slow-1").await);
}

/// The transport loop cancels a start as soon as it reads a stop that its lane
/// makes wait for that start. The start fails, and the stop that runs after it
/// still reports the instance stopped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_start_lets_the_following_stop_report_stopped() {
    let (reg, probe) = gated_registry();
    let reg = std::sync::Arc::new(reg);
    let slow = {
        let reg = reg.clone();
        tokio::spawn(async move { reg.start("slow-1", GATED_SERVICE_ID, json!({})).await })
    };
    probe.wait_entered().await;

    assert!(promptly("cancel_start", reg.cancel_start("slow-1")).await);
    assert!(promptly("start", slow).await.expect("join").is_err());
    assert_eq!(probe.stops(), 1, "the cancelled start is torn down");
    assert!(reg.stop("slow-1").await, "the stop that follows reports it");
    assert!(!reg.stop("slow-1").await, "only once");
    assert!(!reg.cancel_start("slow-1").await, "nothing is starting");
}
