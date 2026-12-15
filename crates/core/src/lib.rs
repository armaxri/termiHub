// Enforce the "no `.unwrap()`/`.expect()`/`panic!` in production Rust"
// policy (see `.claude/CLAUDE.md` → Rust). Denied for non-test builds; test code
// (`#[cfg(test)]` modules and `tests/` crates) is exempt via `not(test)`.
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

pub mod agent_release_asset;
pub mod agent_update_checksum;
#[cfg(feature = "agent-update-signing")]
pub mod agent_update_signature;
#[cfg(any(
    feature = "local-shell",
    feature = "serial",
    feature = "telnet",
    feature = "ssh",
    feature = "docker",
    all(feature = "wsl", windows),
    feature = "ftp",
    feature = "mock-remote-desktop",
    feature = "vnc",
    feature = "rdp-sidecar"
))]
pub mod backends;
pub mod buffer;
pub mod config;
pub mod connection;
pub mod diagnostics;
#[cfg(any(feature = "agent-update-signing", feature = "plugin"))]
pub mod ed25519_detached;
#[cfg(any(feature = "agent-update-signing", feature = "plugin"))]
pub mod ed25519_pem;
#[cfg(feature = "embedded-servers")]
pub mod embedded_servers;
pub mod errors;
pub mod files;
pub mod ipc;
pub mod layout;
pub mod monitoring;
// The RDP sidecar dials its own TCP socket and shares the keepalive policy
// (#7302), without the SSH stack.
#[cfg(any(feature = "telnet", feature = "ssh", feature = "rdp-sidecar"))]
pub mod net;
pub mod network;
pub mod output;
#[cfg(feature = "plugin")]
pub mod plugin;
pub mod protocol;
pub mod reconnect_backoff;
pub mod restore_mode;
pub mod service;
pub mod session;
// Fixture addressing + skip-or-fail gate for the integration tests (#4338).
// Exposed to other crates' tests behind `fixture-test-support`, which only
// `[dev-dependencies]` enable; `crates/core/tests/common` includes the file directly.
#[cfg(any(test, feature = "fixture-test-support"))]
pub mod test_fixtures;
#[cfg(test)]
mod test_fixtures_tests;
// Test images routed past Docker Hub's anonymous pull limit + retried pulls
// (#7210). Same exposure as `test_fixtures`; `crates/core/tests/support` includes it.
#[cfg(any(test, feature = "fixture-test-support"))]
pub mod test_images;
#[cfg(test)]
mod test_images_tests;
pub mod tool;
#[cfg(feature = "ssh")]
pub mod tunnel;
pub mod util;
