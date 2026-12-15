//! A whole-file read the test holds open (#7663) — test-harness scaffolding.
//!
//! The session-less lanes suite (`tests/session_less_lanes_integration.rs`)
//! needs a real `connection.files.read` that stays in flight until the test
//! lets it finish, a stand-in for a large file read over a slow link. It used
//! a FIFO, but a whole-file read now refuses anything that is not a regular
//! file (#7663), so the agent holds the read itself instead.
//!
//! With [`TEST_READ_GATE_ENV`] set to a path, a whole-file read of exactly
//! that path waits, without holding a thread, until `<path>.release` exists,
//! then reads the file as usual. Every other read is untouched.
//!
//! Compiled only into debug builds and `test-hooks` builds, like the other
//! agent test hooks; a default `cargo build --release` agent contains neither
//! this code nor the variable name (`scripts/internal/assert-no-agent-test-hooks.sh`).

use std::path::{Path, PathBuf};
use std::time::Duration;

/// Set to the path whose whole-file reads wait for `<path>.release`.
pub const TEST_READ_GATE_ENV: &str = "TERMIHUB_AGENT_TEST_READ_GATE";

/// How often a held read looks for the release file.
const POLL: Duration = Duration::from_millis(20);

/// Wait while `path` is the gated path and its release file is missing.
pub async fn hold(path: &str) {
    let Some(gated) = std::env::var_os(TEST_READ_GATE_ENV) else {
        return;
    };
    if gated.is_empty() || Path::new(&gated) != Path::new(path) {
        return;
    }
    let mut release = gated;
    release.push(".release");
    let release = PathBuf::from(release);
    while !release.exists() {
        tokio::time::sleep(POLL).await;
    }
}
