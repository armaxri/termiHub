//! Shared test utilities for termiHub core integration tests.
//!
//! Provides Docker container availability checks, SSH configuration builders,
//! and output accumulation helpers. All integration tests in this directory
//! depend on Docker containers from `tests/docker/docker-compose.yml`.

// Each integration test is compiled as its own crate, so not every test file
// uses every function from this shared module. Suppress dead_code warnings.
#![allow(
    dead_code,
    reason = "shared test-support module: each test binary uses a different subset"
)]

use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;

// The fixture resolver and skip-or-fail gate shared by every crate's
// integration tests (#4338). Other crates reach it as
// `termihub_core::test_fixtures` (the `fixture-test-support` feature); this
// crate's integration tests include the same file, so there is one copy of the
// logic.
#[path = "../../src/test_fixtures.rs"]
pub mod fixture_env;
// Test images routed past Docker Hub's anonymous pull limit, and retried
// pulls (#7210).
#[path = "../../src/test_images.rs"]
pub mod test_images;

// SSH-only imports: the SSH helpers below need the `ssh` feature (and its
// optional `russh` dependency). Gating them keeps this shared module compilable
// for feature-scoped integration binaries — e.g. `--features ftp` alone, which
// the FTP browser test relies on.
#[cfg(feature = "ssh")]
use russh::ChannelMsg;
#[cfg(feature = "ssh")]
use termihub_core::backends::ssh::handler::SshSession;

/// Check if a TCP port is reachable on the given host.
///
/// Returns `true` if a TCP connection can be established within 2 seconds.
pub fn is_port_reachable(host: &str, port: u16) -> bool {
    let addr = format!("{host}:{port}");
    if let Ok(addr) = addr.parse() {
        TcpStream::connect_timeout(&addr, Duration::from_secs(2)).is_ok()
    } else {
        false
    }
}

/// Name of the env var that turns a missing fixture from a *silent skip* into a
/// *hard failure* (TBE-006). Set it (`=1`) in a CI lane that brings the Docker
/// fixtures up, so an absent/broken fixture reds the lane instead of the
/// integration test skipping to a false green.
pub const REQUIRE_DOCKER_ENV: &str = fixture_env::REQUIRE_DOCKER_ENV;

/// Interpret a raw `TERMIHUB_REQUIRE_DOCKER` value as a boolean (see
/// [`fixture_env::parse_flag`]).
pub fn parse_required(val: Option<&str>) -> bool {
    fixture_env::parse_flag(val)
}

/// Whether the current process requires Docker fixtures to be present (reads
/// [`REQUIRE_DOCKER_ENV`]).
pub fn docker_required() -> bool {
    fixture_env::flag_set(REQUIRE_DOCKER_ENV)
}

/// Resolve whether a fixture-gated test body should run: a thin wrapper over
/// [`fixture_env::require_reported`] (#4544) that words the messages for a
/// fixture reached on `port`.
///
/// Returns `true` when the fixture is reachable (run the body). Returns `false`
/// after printing a visible `SKIPPED:` line when the fixture is absent and not
/// required (local / per-PR runs). **Panics** when the fixture is absent but
/// required (`TERMIHUB_REQUIRE_DOCKER` set) — so a lane that expects Docker
/// reds loudly instead of skipping to a false green (TBE-006).
///
/// `what` names the fixture for the message (e.g. `"Docker container"`); `hint`
/// is a short "how to start it" suffix.
pub fn require_fixture(reachable: bool, required: bool, what: &str, port: u16, hint: &str) -> bool {
    fixture_env::require_reported(
        reachable,
        required,
        format_args!("{what} not reachable on port {port} ({hint})"),
        format_args!(
            "fixture unavailable: {what} not reachable on port {port} \
             but {REQUIRE_DOCKER_ENV} is set — a missing/broken fixture is a hard \
             failure here, not a skip ({hint})"
        ),
    )
}

/// Skip *or hard-fail* the current test based on a Docker container's port.
///
/// Runtime check instead of `#[ignore]` (mirrors the agent crate's convention).
/// When the container is not reachable this normally prints a visible
/// `SKIPPED:` line and returns early — but under `TERMIHUB_REQUIRE_DOCKER=1`
/// (set by the Docker-backed integration lane) it panics instead, so an
/// absent/broken fixture reds CI rather than skipping to a false green
/// (TBE-006). See [`require_fixture`].
// Not every test binary that includes this shared module uses the macro, so
// allow it to go unused there without tripping `-D warnings`.
#[allow(unused_macros)]
macro_rules! require_docker {
    ($port:expr) => {
        // Trust the local Docker fixtures' SSH host keys before a test touches
        // them. Under the strict default host-key policy (#1969) an unrecorded
        // fixture key is refused with "Unknown server key", which made the SSH
        // integration tests fail non-deterministically (#2032). Registering a
        // test-only verifier that trusts the loopback fixtures makes every SSH
        // handshake deterministic. This is a no-op when the `ssh` feature is off.
        common::trust_fixture_host_keys();
        let __require_docker_port = $port;
        if !common::require_fixture(
            common::is_port_reachable("127.0.0.1", __require_docker_port),
            common::docker_required(),
            "Docker container",
            __require_docker_port,
            "start with: cd tests/docker && docker compose up -d",
        ) {
            return;
        }
    };
}
#[allow(unused_imports)]
pub(crate) use require_docker;

/// Name of the env var that marks a **native** loopback sshd fixture as present
/// AND required (CI-020, TIN-007). `scripts/internal/native-sshd-fixture.{sh,ps1}`
/// exports it (`=1`) together with the `TERMIHUB_NATIVE_SSHD_*` connection
/// details below, on the runners that have no Linux Docker (macOS, Windows) as
/// well as Linux. It is the native-sshd twin of [`REQUIRE_DOCKER_ENV`]: set, an
/// unreachable fixture hard-fails the test; unset (a local / per-PR run), the
/// native suites skip with a visible `SKIPPED:` line.
pub const NATIVE_SSHD_ENV: &str = "TERMIHUB_NATIVE_SSHD";

/// Connection details of the native sshd fixture, read from the
/// `TERMIHUB_NATIVE_SSHD_*` env the fixture script exports.
#[derive(Debug, Clone)]
pub struct NativeSshd {
    /// Loopback port the fixture sshd listens on.
    pub port: u16,
    /// Login user (the current user on macOS/Linux, a dedicated local test
    /// user on Windows).
    pub user: String,
    /// Unencrypted ed25519 client private key authorized for `user`.
    pub key_path: String,
    /// The scratch `HOME` every SSH session gets (`TERMIHUB_NATIVE_SSHD_HOME`,
    /// from `native-sshd-fixture.sh up --scratch-home` on macOS/Linux), or
    /// `None` when the fixture has none. A test that writes files below the
    /// login user's home uses it, so nothing lands in the real home (#5296).
    pub scratch_home: Option<String>,
    /// This test's hold on the fixture user, kept as long as any clone of the
    /// fixture lives (see [`NativeSshd::leased`]).
    pub lease: Option<FixtureUserLease>,
}

/// Every native-sshd test logs in as the one fixture user, and libtest runs
/// the tests of a binary in parallel. A test that counts what the user's own
/// startup files ran (a cmd.exe AutoRun, a PowerShell profile; #5289) would
/// count every other test's login shell and exec channel too, since those run
/// the same files: on the parallel native-sshd lane a hooked session read 8
/// and 9 AutoRun runs where the serial Windows SSH Host lane read 1. Such a
/// test takes the user exclusively; every other test shares it.
static FIXTURE_USER: std::sync::LazyLock<std::sync::Arc<tokio::sync::RwLock<()>>> =
    std::sync::LazyLock::new(Default::default);

/// A test's hold on the native-sshd fixture user: shared, or exclusive for a
/// test that changes or counts the user's startup files (see [`FIXTURE_USER`]).
#[derive(Clone)]
pub struct FixtureUserLease(std::sync::Arc<LeaseGuard>);

/// The guard behind a [`FixtureUserLease`]; only held, never read.
enum LeaseGuard {
    Shared(tokio::sync::OwnedRwLockReadGuard<()>),
    Exclusive(tokio::sync::OwnedRwLockWriteGuard<()>),
}

impl std::fmt::Debug for FixtureUserLease {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let kind = match *self.0 {
            LeaseGuard::Shared(_) => "shared",
            LeaseGuard::Exclusive(_) => "exclusive",
        };
        write!(f, "FixtureUserLease({kind})")
    }
}

impl NativeSshd {
    /// Read the fixture from the environment. `None` when the port is unset or
    /// unparsable (the fixture was never stood up).
    pub fn from_env() -> Option<Self> {
        let port = std::env::var("TERMIHUB_NATIVE_SSHD_PORT")
            .ok()?
            .trim()
            .parse()
            .ok()?;
        Some(Self {
            port,
            user: std::env::var("TERMIHUB_NATIVE_SSHD_USER").unwrap_or_default(),
            key_path: std::env::var("TERMIHUB_NATIVE_SSHD_KEY").unwrap_or_default(),
            scratch_home: std::env::var("TERMIHUB_NATIVE_SSHD_HOME")
                .ok()
                .filter(|h| !h.trim().is_empty()),
            lease: None,
        })
    }

    /// This fixture with a hold on its user (see [`FIXTURE_USER`]): shared,
    /// or with `exclusive` the only one, once every shared hold is dropped.
    /// The hold lasts while any clone of the returned fixture lives.
    pub async fn leased(mut self, exclusive: bool) -> Self {
        let user = FIXTURE_USER.clone();
        let guard = if exclusive {
            LeaseGuard::Exclusive(user.write_owned().await)
        } else {
            LeaseGuard::Shared(user.read_owned().await)
        };
        self.lease = Some(FixtureUserLease(std::sync::Arc::new(guard)));
        self
    }

    /// `SshConfig` authenticating with the fixture's own client key.
    pub fn key_config(&self) -> termihub_core::config::SshConfig {
        self.config_with_key(&self.key_path, None)
    }

    /// `SshConfig` for this fixture's user with an arbitrary key file (e.g. one
    /// of the `tests/fixtures/ssh-keys` keys, all of which the fixture
    /// authorizes) and optional passphrase.
    pub fn config_with_key(
        &self,
        key_path: &str,
        passphrase: Option<&str>,
    ) -> termihub_core::config::SshConfig {
        termihub_core::config::SshConfig {
            host: "127.0.0.1".to_string(),
            port: self.port,
            username: self.user.clone(),
            auth_method: "key".to_string(),
            key_path: Some(key_path.to_string()),
            password: passphrase.map(str::to_string),
            ..Default::default()
        }
    }

    /// Settings JSON (the `ConnectionType::connect` shape) for key auth.
    pub fn key_settings(&self) -> serde_json::Value {
        serde_json::json!({
            "host": "127.0.0.1",
            "port": self.port,
            "username": self.user,
            "authMethod": "key",
            "keyPath": self.key_path,
        })
    }
}

/// Resolve the native sshd fixture for a test, or `None` to skip.
///
/// Runs when the fixture env is present and its port is reachable. Skips with a
/// visible `SKIPPED:` line when [`NATIVE_SSHD_ENV`] is unset and no fixture is
/// reachable. **Panics** when [`NATIVE_SSHD_ENV`] is set but the fixture is
/// missing or unreachable, so a native-sshd lane cannot go falsely green.
pub fn require_native_sshd_fixture() -> Option<NativeSshd> {
    let required = parse_required(std::env::var(NATIVE_SSHD_ENV).ok().as_deref());
    let fixture = NativeSshd::from_env();
    let port = fixture.as_ref().map_or(0, |f| f.port);
    let reachable = fixture
        .as_ref()
        .is_some_and(|f| f.port != 0 && is_port_reachable("127.0.0.1", f.port));
    fixture_env::require_reported(
        reachable,
        required,
        format_args!(
            "native sshd fixture not reachable (port {port}; start with: \
             eval \"$(scripts/internal/native-sshd-fixture.sh up --scratch-home)\")"
        ),
        format_args!(
            "fixture unavailable: native sshd not reachable on port {port} but \
             {NATIVE_SSHD_ENV} is set -- a missing/broken fixture is a hard failure here, \
             not a skip (TERMIHUB_NATIVE_SSHD_PORT/_USER/_KEY come from \
             scripts/internal/native-sshd-fixture.sh up)"
        ),
    )
    .then_some(fixture)
    .flatten()
}

/// Skip *or hard-fail* the current test on the native sshd fixture and bind it.
///
/// `let sshd = require_native_sshd!();` — the native-sshd counterpart of
/// [`require_docker!`] (see [`require_native_sshd_fixture`]). Also registers
/// the trust-all loopback host-key verifier, since the fixture's host key is
/// freshly generated per run. The fixture holds a shared lease on its user
/// ([`NativeSshd::leased`]); `require_native_sshd!(exclusive)` waits for the
/// user to itself instead, for a test that counts the user's startup files.
/// Only usable in an `async` test.
#[allow(unused_macros)]
macro_rules! require_native_sshd {
    () => {{
        common::trust_fixture_host_keys();
        match common::require_native_sshd_fixture() {
            Some(fixture) => fixture.leased(false).await,
            None => return,
        }
    }};
    (exclusive) => {{
        common::trust_fixture_host_keys();
        match common::require_native_sshd_fixture() {
            Some(fixture) => fixture.leased(true).await,
            None => return,
        }
    }};
}
#[allow(unused_imports)]
pub(crate) use require_native_sshd;

/// Register a process-wide host-key verifier that trusts the local Docker
/// fixture containers, so the SSH integration tests connect deterministically
/// under the strict default host-key policy (#1969, #2032).
///
/// The integration suite runs headless — there is no interactive host-key
/// prompt — so with no verifier registered the strict default (added in #1969)
/// trusts **only** a key already recorded in the runner's `~/.ssh/known_hosts`
/// and refuses everything else. CI runners never have the freshly-generated
/// fixture keys recorded, so the SSH handshake fails with "Unknown server key".
/// `monitoring.rs` sorts first among the SSH-handshake integration binaries and
/// `cargo test` is fail-fast at the binary level, so the whole SSH suite went
/// red there while only the four `mon_*` tests were ever seen (#2032).
///
/// These tests connect only to local Docker fixtures on the loopback interface,
/// where there is no man-in-the-middle to guard against, so a test-only verifier
/// that trusts every fixture key is safe and deterministic. Registration is
/// set-once and idempotent (first call wins), so calling it from every
/// `require_docker!` site is harmless.
#[cfg(feature = "ssh")]
pub fn trust_fixture_host_keys() {
    use std::sync::Arc;
    use termihub_core::backends::ssh::host_key::{
        set_host_key_verifier, HostKeyInfo, HostKeyVerifier,
    };

    struct TrustLocalFixtures;

    #[async_trait::async_trait]
    impl HostKeyVerifier for TrustLocalFixtures {
        async fn verify(&self, _info: &HostKeyInfo) -> bool {
            true
        }
    }

    // First registration wins; any later call is a harmless no-op.
    let _ = set_host_key_verifier(Arc::new(TrustLocalFixtures));
}

/// No-op when the `ssh` feature is disabled (e.g. the FTP-only test build), so
/// `require_docker!` still compiles for feature-scoped integration binaries.
#[cfg(not(feature = "ssh"))]
pub fn trust_fixture_host_keys() {}

/// Path to the `tests/fixtures/ssh-keys/` directory.
pub fn ssh_keys_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("core crate should be in workspace root")
        .join("tests")
        .join("fixtures")
        .join("ssh-keys")
}

/// Build SSH settings JSON for password authentication.
pub fn ssh_password_settings(port: u16) -> serde_json::Value {
    serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "username": "testuser",
        "authMethod": "password",
        "password": "testpass"
    })
}

/// Build SSH settings JSON for key-based authentication (no passphrase).
pub fn ssh_key_settings(port: u16, key_name: &str) -> serde_json::Value {
    let key_path = ssh_keys_dir().join(key_name);
    serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "username": "testuser",
        "authMethod": "key",
        "keyPath": key_path.to_str().unwrap()
    })
}

/// Build SSH settings JSON for key-based authentication with passphrase.
///
/// All passphrase-protected test keys use `testpass123`.
pub fn ssh_key_passphrase_settings(port: u16, key_name: &str) -> serde_json::Value {
    let key_path = ssh_keys_dir().join(key_name);
    serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "username": "testuser",
        "authMethod": "key",
        "keyPath": key_path.to_str().unwrap(),
        "password": "testpass123"
    })
}

/// Build an `SshConfig` for password authentication.
///
/// Useful for tests that call `connect_and_authenticate` directly.
pub fn ssh_password_config(port: u16) -> termihub_core::config::SshConfig {
    termihub_core::config::SshConfig {
        host: "127.0.0.1".to_string(),
        port,
        username: "testuser".to_string(),
        auth_method: "password".to_string(),
        password: Some("testpass".to_string()),
        ..Default::default()
    }
}

/// Build an `SshConfig` for key-based authentication (no passphrase).
pub fn ssh_key_config(port: u16, key_name: &str) -> termihub_core::config::SshConfig {
    let key_path = ssh_keys_dir().join(key_name);
    termihub_core::config::SshConfig {
        host: "127.0.0.1".to_string(),
        port,
        username: "testuser".to_string(),
        auth_method: "key".to_string(),
        key_path: Some(key_path.to_str().unwrap().to_string()),
        ..Default::default()
    }
}

/// Build an `SshConfig` for key-based authentication with passphrase.
pub fn ssh_key_passphrase_config(port: u16, key_name: &str) -> termihub_core::config::SshConfig {
    let key_path = ssh_keys_dir().join(key_name);
    termihub_core::config::SshConfig {
        host: "127.0.0.1".to_string(),
        port,
        username: "testuser".to_string(),
        auth_method: "key".to_string(),
        key_path: Some(key_path.to_str().unwrap().to_string()),
        password: Some("testpass123".to_string()),
        ..Default::default()
    }
}

/// Execute a command on an authenticated SSH session and return the output.
#[cfg(feature = "ssh")]
pub async fn ssh_exec(session: &SshSession, command: &str) -> Result<String, String> {
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open channel: {e}"))?;

    channel
        .exec(false, command)
        .await
        .map_err(|e| format!("Failed to exec: {e}"))?;

    let mut output = String::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { ref data }) => {
                if let Ok(s) = std::str::from_utf8(data) {
                    output.push_str(s);
                }
            }
            Some(ChannelMsg::ExitStatus { .. }) => {}
            Some(ChannelMsg::Eof) | None => break,
            _ => {}
        }
    }
    Ok(output)
}

/// Name of the network-fault container for the active checkout.
///
/// The container is namespaced by the Compose project, so a `docker exec` must
/// target this checkout's instance — `<project>-network-fault` — not a
/// hardcoded name shared across checkouts. See [`fixture_container`].
fn network_fault_container() -> String {
    fixture_container("network-fault")
}

/// Guard that resets network faults on the network-fault container when dropped.
/// Ensures fault state is always cleaned up, even on panic.
pub struct FaultGuard;

impl FaultGuard {
    pub fn new() -> Self {
        // Reset any leftover faults from previous runs.
        let _ = docker_cli(&["exec", &network_fault_container(), "reset-faults"]);
        FaultGuard
    }
}

impl Drop for FaultGuard {
    fn drop(&mut self) {
        let _ = docker_cli(&["exec", &network_fault_container(), "reset-faults"]);
    }
}

/// Apply a network fault to the network-fault container.
pub fn apply_fault(args: &[&str]) -> Result<(), String> {
    let container = network_fault_container();
    let mut command = vec!["exec", container.as_str()];
    command.extend_from_slice(args);
    docker_cli(&command).map_err(|e| format!("Fault injection failed: {e}"))?;
    Ok(())
}

// --- Docker container ports (per-checkout offset aware) ---
//
// Each port is `base + offset`. An explicit per-service `TERMIHUB_TEST_*_PORT`
// wins; otherwise the offset comes from `TERMIHUB_TEST_PORT_OFFSET`, else this
// checkout's `dev.local.json` (`test_port_offset`), else `0` — the same
// precedence as `scripts/internal/dev-local-env.sh` and the Python harness, so
// a plain `cargo test` in any checkout targets that checkout's containers. In a
// parallel `dev*/termiHub` tree without `dev.local.json` the resolver panics
// rather than silently using checkout 0's ports (#4338, MOCK2-001). See
// `docs/testing/parallel-isolation.md` → "Parallel test isolation".

/// Resolve a container host port (see [`fixture_env::fixture_port`]).
fn resolve_port(env_var: &str, base: u16) -> u16 {
    fixture_env::fixture_port(env_var, base)
}

/// ssh-password container (password auth, OpenSSH latest).
pub fn port_ssh_password() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_PASSWORD_PORT", 2201)
}
/// ssh-legacy container (OpenSSH 7.x compatibility).
pub fn port_ssh_legacy() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_LEGACY_PORT", 2202)
}
/// ssh-keys container (key auth only, all key types).
pub fn port_ssh_keys() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_KEYS_PORT", 2203)
}
/// ssh-mfa container (password/key + keyboard-interactive OTP, #3384).
pub fn port_ssh_mfa() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_MFA_PORT", 2216)
}
/// ssh-jumphost-bastion container (ProxyJump entry point).
pub fn port_ssh_bastion() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_BASTION_PORT", 2204)
}
/// ssh-restricted container (rbash limited shell).
pub fn port_ssh_restricted() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_RESTRICTED_PORT", 2205)
}
/// ssh-banner container (pre-auth banner + MOTD).
pub fn port_ssh_banner() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_BANNER_PORT", 2206)
}
/// ssh-tunnel-target container (internal HTTP + echo services).
pub fn port_ssh_tunnel() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_TUNNEL_PORT", 2207)
}
/// ssh-x11 container (X11 forwarding).
pub fn port_ssh_x11() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_X11_PORT", 2208)
}
/// network-fault-proxy container (tc/netem fault injection).
pub fn port_network_fault() -> u16 {
    resolve_port("TERMIHUB_TEST_NETWORK_FAULT_PORT", 2209)
}
/// sftp-stress container (pre-populated SFTP test data).
pub fn port_sftp_stress() -> u16 {
    resolve_port("TERMIHUB_TEST_SFTP_STRESS_PORT", 2210)
}
/// ssh-sftp-only container (`ForceCommand internal-sftp` — no exec channel).
pub fn port_ssh_sftp_only() -> u16 {
    resolve_port("TERMIHUB_TEST_SSH_SFTP_ONLY_PORT", 2215)
}
/// telnet-server container.
pub fn port_telnet() -> u16 {
    resolve_port("TERMIHUB_TEST_TELNET_PORT", 2301)
}
/// vnc-server container (x11vnc + Xvfb, static test pattern, VncAuth).
pub fn port_vnc() -> u16 {
    resolve_port("TERMIHUB_TEST_VNC_PORT", 2501)
}
/// vnc-vencrypt-server container (TigerVNC Xvnc, static test pattern, VeNCrypt
/// X509Vnc over TLS).
pub fn port_vnc_vencrypt() -> u16 {
    resolve_port("TERMIHUB_TEST_VNC_VENCRYPT_PORT", 2502)
}
/// vnc-vencrypt-plain-server container (the same TigerVNC image, VeNCrypt
/// X509Plain: TLS then `testuser`/`testpass` checked through PAM).
pub fn port_vnc_vencrypt_plain() -> u16 {
    resolve_port("TERMIHUB_TEST_VNC_VENCRYPT_PLAIN_PORT", 2503)
}
/// vnc-jpeg-server container (TigerVNC Xvnc, VncAuth, a gradient sent as Tight
/// JPEG plus a looping server-side CopyRect over it, #4821).
pub fn port_vnc_jpeg() -> u16 {
    resolve_port("TERMIHUB_TEST_VNC_JPEG_PORT", 2504)
}
/// rdp-server container (xrdp + xorgxrdp, TLS, `testuser`/`testpass`).
pub fn port_rdp() -> u16 {
    resolve_port("TERMIHUB_TEST_RDP_PORT", 2601)
}
/// rdp-server container's FreeRDP shadow server (NLA/CredSSP, same user).
pub fn port_rdp_nla() -> u16 {
    resolve_port("TERMIHUB_TEST_RDP_NLA_PORT", 2602)
}
/// rdp-server container's second xrdp listener, which advertises no fast-path
/// input so the client sends slow-path input (#5138).
pub fn port_rdp_slow_path() -> u16 {
    resolve_port("TERMIHUB_TEST_RDP_SLOWPATH_PORT", 2603)
}
/// ftp-server container control port (plain FTP + explicit FTPS on :21).
pub fn port_ftp() -> u16 {
    resolve_port("TERMIHUB_TEST_FTP_PORT", 2401)
}
/// ftp-server container implicit-FTPS port (TLS from the first byte on :990).
pub fn port_ftps_implicit() -> u16 {
    resolve_port("TERMIHUB_TEST_FTPS_IMPLICIT_PORT", 2402)
}

/// Name of a Compose fixture container for the active checkout:
/// `<project>-<service>`, with the project resolved from the same source as
/// the ports (`TERMIHUB_TEST_PROJECT`, else `dev.local.json`'s
/// `compose_project`, else `termihub`), so a `docker` command targets this
/// checkout's instance, never another's.
pub fn fixture_container(service: &str) -> String {
    fixture_env::fixture_container(service)
}

/// Longest one `docker` command may take. `docker exec` waits for what it runs,
/// and an X client waits forever for a selection nobody hands over (#6030).
const DOCKER_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

/// Run `docker <args>` and return its stdout, or the failure as an error.
pub fn docker_cli(args: &[&str]) -> Result<String, String> {
    let mut command = std::process::Command::new("docker");
    command.args(args);
    let output = output_within(&mut command, DOCKER_LIMIT)?;
    if !output.status.success() {
        return Err(format!(
            "docker {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Run `command` to its end; one that takes longer than `limit` is killed and
/// is an error that names it.
pub fn output_within(
    command: &mut std::process::Command,
    limit: std::time::Duration,
) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::Stdio;

    let name = format!("{command:?}");
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to run {name}: {e}"))?;
    // Read on threads: a full pipe would stop the child. They end with the
    // pipes, which a process the killed child left behind may hold open, so
    // they are never waited for after the limit.
    fn read_all(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            let _ = tx.send(bytes);
        });
        rx
    }
    let (stdout, stderr) = (read_all(child.stdout.take()), read_all(child.stderr.take()));
    let deadline = std::time::Instant::now() + limit;
    let left = || deadline.saturating_duration_since(std::time::Instant::now());
    let too_long = || format!("{name} did not end within {limit:?}");
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if left().is_zero() => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(too_long());
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(10)),
            Err(e) => return Err(format!("failed to wait for {name}: {e}")),
        }
    };
    Ok(std::process::Output {
        status,
        stdout: stdout.recv_timeout(left()).map_err(|_| too_long())?,
        stderr: stderr.recv_timeout(left()).map_err(|_| too_long())?,
    })
}
