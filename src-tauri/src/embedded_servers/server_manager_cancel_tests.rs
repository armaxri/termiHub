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

use termihub_core::protocol::methods::SERVICE_START;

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
    let agent = Arc::new(
        FakeAgent::default().on(SERVICE_START, Step::error(|| TerminalError::Cancelled)),
    );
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
