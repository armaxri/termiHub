//! A start on an agent that a stop cancelled reads as stopped, never as a
//! failed start (#7429).
//!
//! From protocol 0.61.0 an agent cancels a `service.start` in flight when a
//! `service.stop` of the instance arrives, and answers the start
//! `REQUEST_CANCELLED`, which the agent client reads as
//! [`TerminalError::Cancelled`]. The stop may come from this desktop (pressed
//! while the start was under way) or from another client of a shared
//! `--listen` agent.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;
use termihub_core::protocol::methods::{SERVICE_START, SERVICE_STOP};

use super::host_tests::{on_agent, run, server, write};
use crate::embedded_servers::config::ServerStatus;
use crate::test_support::agent_rpc::{FakeAgent, Gate, Step};
use crate::utils::errors::TerminalError;

fn asked_to_start(agent: &FakeAgent) -> bool {
    agent.requests().iter().any(|(m, _)| m == SERVICE_START)
}

/// Stop pressed while the agent starts the server; the agent then answers the
/// start cancelled. The row reads stopped, with no error.
#[test]
fn a_start_stopped_meanwhile_that_the_agent_cancels_reads_as_stopped() {
    let (dir, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let gate = Gate::new();
    let agent = Arc::new(FakeAgent::default().on(
        SERVICE_START,
        Step::Hang(
            gate.clone(),
            Box::new(Step::error(|| TerminalError::Cancelled)),
        ),
    ));
    write(
        dir.path(),
        vec![server("web", root.path(), Some(on_agent("edge")))],
    );
    let h = run(dir.path(), &agent, &[("edge", "Edge box")]);
    std::thread::scope(|scope| {
        let _release = gate.open_on_drop();
        let start = scope.spawn(|| h.manager.start_server("web"));
        let deadline = Instant::now() + Duration::from_secs(10);
        while !asked_to_start(&agent) {
            assert!(Instant::now() < deadline, "never asked");
            std::thread::sleep(Duration::from_millis(5));
        }
        h.manager.stop_server("web").expect("stop");
        gate.open();
        start.join().unwrap().expect("stopped, not failed");
    });
    let state = h.state("web");
    assert_eq!(state.status, ServerStatus::Stopped);
    assert_eq!(state.error, None, "no start error after the stop");
}

/// Another client of the agent stopped the server while this desktop started
/// it: the agent answers the start cancelled. Nothing runs, and the row reads
/// stopped rather than "could not start it".
#[test]
fn a_start_the_agent_cancelled_reads_as_stopped() {
    let (dir, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let agent =
        Arc::new(FakeAgent::default().on(SERVICE_START, Step::error(|| TerminalError::Cancelled)));
    write(
        dir.path(),
        vec![server("web", root.path(), Some(on_agent("edge")))],
    );
    let h = run(dir.path(), &agent, &[("edge", "Edge box")]);
    h.manager
        .start_server("web")
        .expect("a cancelled start is not a failure");
    let state = h.state("web");
    assert_eq!(state.status, ServerStatus::Stopped);
    assert_eq!(state.error, None);
    assert_eq!(state.cause, None);
}

// ─── Stop acts at once on a start in flight (#7432) ──────────────────────────

/// How long a start may take to end once the stop is sent.
const PROMPT: Duration = Duration::from_secs(5);

/// An agent whose start of the server is held until a `service.stop` of it
/// arrives, then answered with `then` (as an agent from protocol 0.61.0
/// does: `Cancelled`; or a start that ran just before the stop: success).
fn held_until_stopped(then: Step) -> (Arc<FakeAgent>, Gate) {
    let gate = Gate::new();
    let mut agent =
        FakeAgent::default().on(SERVICE_START, Step::Hang(gate.clone(), Box::new(then)));
    let opens = gate.clone();
    agent.responder = Some(Box::new(move |method, _| {
        (method == SERVICE_STOP).then(|| {
            opens.open();
            Ok(json!({"stopped": true}))
        })
    }));
    (Arc::new(agent), gate)
}

fn stops_sent(agent: &FakeAgent) -> usize {
    agent
        .requests()
        .iter()
        .filter(|(m, _)| m == SERVICE_STOP)
        .count()
}

/// Start the server while the agent holds the start, press Stop, and return
/// once the start ended: within [`PROMPT`], or the test fails.
fn stop_during_held_start(h: &super::host_tests::Harness, agent: &FakeAgent, gate: &Gate) {
    let manager = &h.manager;
    std::thread::scope(|scope| {
        let _release = gate.open_on_drop();
        let start = scope.spawn(|| manager.start_server("web"));
        let deadline = Instant::now() + Duration::from_secs(10);
        while !asked_to_start(agent) {
            assert!(Instant::now() < deadline, "never asked");
            std::thread::sleep(Duration::from_millis(5));
        }
        let pressed = Instant::now();
        manager.stop_server("web").expect("stop");
        assert!(stops_sent(agent) >= 1, "the stop went out during the start");
        while !start.is_finished() {
            assert!(pressed.elapsed() < PROMPT, "the start never ended");
            std::thread::sleep(Duration::from_millis(5));
        }
        start.join().unwrap().expect("stopped, not failed");
    });
}

/// Stop on a server the agent is still starting sends `service.stop` at once;
/// the agent cancels the start and the row reads stopped, with no reason.
#[test]
fn stop_during_a_held_start_reads_stopped_at_once() {
    let (dir, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (agent, gate) = held_until_stopped(Step::error(|| TerminalError::Cancelled));
    write(
        dir.path(),
        vec![server("web", root.path(), Some(on_agent("edge")))],
    );
    let h = run(dir.path(), &agent, &[("edge", "Edge box")]);
    stop_during_held_start(&h, &agent, &gate);
    let state = h.state("web");
    assert_eq!(state.status, ServerStatus::Stopped);
    assert_eq!(state.error, None, "no start error after the stop");
    assert_eq!(state.cause, None);
    assert_eq!(stops_sent(&agent), 1);
}

/// The start ran on the agent just before the stop reached it: the desktop
/// stops it there once more, and it ends stopped.
#[test]
fn a_stop_racing_a_start_that_ran_ends_stopped() {
    let (dir, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (agent, gate) = held_until_stopped(Step::Ok);
    write(
        dir.path(),
        vec![server("web", root.path(), Some(on_agent("edge")))],
    );
    let h = run(dir.path(), &agent, &[("edge", "Edge box")]);
    stop_during_held_start(&h, &agent, &gate);
    let state = h.state("web");
    assert_eq!(state.status, ServerStatus::Stopped);
    assert_eq!(state.error, None);
    assert_eq!(stops_sent(&agent), 2, "stopped again after the start ran");
}

/// Without overlap, a start runs and a later stop stops it there.
#[test]
fn a_start_then_a_stop_still_work() {
    let (dir, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let agent = Arc::new(FakeAgent::default().on(
        SERVICE_START,
        Step::Reply(json!({"status": {"state": "running"}})),
    ));
    write(
        dir.path(),
        vec![server("web", root.path(), Some(on_agent("edge")))],
    );
    let h = run(dir.path(), &agent, &[("edge", "Edge box")]);
    h.manager.start_server("web").expect("started");
    assert_eq!(h.state("web").status, ServerStatus::Running);
    assert_eq!(stops_sent(&agent), 0);
    h.manager.stop_server("web").expect("stopped");
    assert_eq!(h.state("web").status, ServerStatus::Stopped);
    assert_eq!(stops_sent(&agent), 1);
}
