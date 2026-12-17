//! The deploy / stage / update prologues against the in-process host (#5208).
//!
//! A deploy, [`stage_agent_binary`] and [`update_agent`] open their own
//! SSH session, detect the remote system and resolve the binary through the
//! Tauri `AppHandle` before the install half that [`super::host_tests`] covers.
//! These tests run that prologue for real: the fake host listens on a loopback
//! TCP port, the production `connect_and_authenticate` dials it, and a local
//! file stands in for the `AppHandle`-bound binary resolution (the
//! `*_with` variants take the resolver, or the deploy preparation, as an
//! argument).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use super::fake_host::{self, fake_binary, HostState, DEFAULT_INSTALLED};
use super::host_tests::{
    installed, on_blocking, resolved_binary, BAD_SIGNATURE, BINARY_SIZE, VERSION,
};
use super::*;

/// A password-auth agent config for the fake host on `port`.
pub(super) fn config(port: u16) -> RemoteAgentConfig {
    RemoteAgentConfig {
        host: "127.0.0.1".to_string(),
        port,
        username: "deploy".to_string(),
        auth_method: "password".to_string(),
        password: Some("pw".to_string()),
        ..Default::default()
    }
}

/// What the resolver was asked for: `(version, arch_suffix)`.
pub(super) type Requests = Arc<Mutex<Vec<(String, String)>>>;

/// A resolver that hands out `binary` and records each request.
pub(super) fn local_resolver(
    binary: PathBuf,
    requests: Requests,
) -> impl FnOnce(&str, &str, &dyn Fn(u64, u64)) -> anyhow::Result<PathBuf> {
    move |version, arch_suffix, progress| {
        requests
            .lock()
            .expect("requests")
            .push((version.to_string(), arch_suffix.to_string()));
        progress(0, 0);
        progress(1, 2);
        Ok(binary)
    }
}

/// A resolver the test expects never to be reached.
fn unreachable_resolver(
    requests: Requests,
) -> impl FnOnce(&str, &str, &dyn Fn(u64, u64)) -> anyhow::Result<PathBuf> {
    local_resolver(PathBuf::from("/nonexistent/termihub-agent"), requests)
}

/// The fake host reports `os` from `uname -s` (and `arch` from `uname -m`).
pub(super) fn report(state: &Arc<Mutex<HostState>>, os: &str, arch: &str) {
    let mut st = state.lock().expect("host");
    st.faults.uname_s = Some(os.to_string());
    st.faults.uname_m = Some(arch.to_string());
}

/// A minimal little-endian ELF header for machine `e_machine`.
fn elf_binary(dir: &tempfile::TempDir, e_machine: u16) -> PathBuf {
    let mut header = vec![0u8; 64];
    header[0..4].copy_from_slice(b"\x7fELF");
    header[4] = 2; // 64-bit
    header[5] = 1; // little endian
    header[18..20].copy_from_slice(&e_machine.to_le_bytes());
    let path = dir.path().join("termihub-agent-linux-x64");
    std::fs::write(&path, header).expect("write ELF");
    path
}

pub(super) async fn deploy(
    port: u16,
    cancel: Option<CancellationToken>,
    resolve: impl FnOnce(&str, &str, &dyn Fn(u64, u64)) -> anyhow::Result<PathBuf> + Send + 'static,
) -> Result<AgentDeployResult, TerminalError> {
    on_blocking(move || {
        deploy_agent_with(
            "agent-1",
            &config(port),
            &AgentDeployConfig { remote_path: None },
            cancel.as_ref(),
            resolve,
        )
    })
    .await
}

async fn stage(
    port: u16,
    resolve: impl FnOnce(&str, &str, &dyn Fn(u64, u64)) -> anyhow::Result<PathBuf> + Send + 'static,
) -> Result<StagedBinary, TerminalError> {
    on_blocking(move || {
        stage_agent_binary_with(
            "agent-1",
            &config(port),
            &AgentDeployConfig { remote_path: None },
            None,
            resolve,
        )
    })
    .await
}

pub(super) fn requested(requests: &Requests) -> Vec<(String, String)> {
    requests.lock().expect("requests").clone()
}

fn linux_x64() -> String {
    crate::terminal::agent_binary::artifact_name_for_os_arch("Linux", "x86_64")
        .expect("linux x64 is a release artifact")
        .to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deploy_connects_detects_resolves_and_installs() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary("0.9.0", BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let (port, state) = fake_host::listen(&[]).await;
    let requests = Requests::default();

    let result = deploy(port, None, local_resolver(binary, requests.clone()))
        .await
        .expect("deploy");

    assert!(
        matches!(result, AgentDeployResult::Deployed { success: true, .. }),
        "{result:?}"
    );
    assert_eq!(
        requested(&requests),
        vec![(VERSION.to_string(), linux_x64())],
        "the binary is resolved for this desktop's version and the detected host"
    );
    assert_eq!(installed(&state), Some(bytes));
    let st = state.lock().expect("host");
    assert_eq!(
        &st.commands[..2],
        ["uname -s", "uname -m"],
        "{:?}",
        st.commands
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deploy_cancelled_before_connecting_touches_nothing() {
    let (port, state) = fake_host::listen(&[]).await;
    let requests = Requests::default();
    let cancel = CancellationToken::new();
    cancel.cancel();

    let err = deploy(port, Some(cancel), unreachable_resolver(requests.clone()))
        .await
        .expect_err("a cancelled deploy must not run");

    assert!(matches!(err, TerminalError::Cancelled), "{err:?}");
    assert!(requested(&requests).is_empty());
    assert!(state.lock().expect("host").commands.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deploy_to_an_unsupported_platform_fails_before_resolving() {
    let (port, state) = fake_host::listen(&[]).await;
    report(&state, "Plan9", "mips");
    let requests = Requests::default();

    let err = deploy(port, None, unreachable_resolver(requests.clone()))
        .await
        .expect_err("no release artifact exists for this host");

    assert!(
        err.to_string().contains("Unsupported remote platform"),
        "{err}"
    );
    assert!(requested(&requests).is_empty(), "nothing to resolve");
    assert!(
        state.lock().expect("host").files.is_empty(),
        "nothing uploaded"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deploy_reports_a_failed_resolution_and_uploads_nothing() {
    let (port, state) = fake_host::listen(&[]).await;

    let err = deploy(port, None, |_, _, _| anyhow::bail!("offline"))
        .await
        .expect_err("an unresolvable binary fails the deploy");

    assert!(
        err.to_string()
            .contains("Failed to resolve binary: offline"),
        "{err}"
    );
    assert!(
        state.lock().expect("host").files.is_empty(),
        "nothing uploaded"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deploy_refuses_a_binary_built_for_another_architecture() {
    let dir = tempfile::tempdir().expect("tempdir");
    let aarch64 = elf_binary(&dir, 0xB7);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let requests = Requests::default();

    let err = deploy(port, None, local_resolver(aarch64, requests))
        .await
        .expect_err("an aarch64 binary must not reach an x86_64 host");

    assert!(err.to_string().contains("Architecture mismatch"), "{err}");
    assert_eq!(installed(&state), Some(old), "the running agent is kept");
    assert!(state.lock().expect("host").staged_files().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn staging_runs_the_prologue_then_uploads_without_installing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary("0.9.0", BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let requests = Requests::default();

    let staged = stage(port, local_resolver(binary, requests.clone()))
        .await
        .expect("stage");

    assert_eq!(staged.remote_os, "Linux");
    assert!(!staged.is_windows);
    assert_eq!(
        requested(&requests),
        vec![(VERSION.to_string(), linux_x64())]
    );
    let upload_path = staged.upload_path.expect("a Unix stage has a path");
    assert_eq!(
        state.lock().expect("host").files.get(&upload_path),
        Some(&bytes)
    );
    assert_eq!(installed(&state), Some(old), "staging never installs");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn staging_on_a_windows_host_uploads_nothing() {
    let (port, state) = fake_host::listen(&[]).await;
    report(&state, "MINGW64_NT-10.0-19045", "x86_64");
    let requests = Requests::default();

    let staged = stage(port, unreachable_resolver(requests.clone()))
        .await
        .expect("a Windows host falls back to an immediate deploy");

    assert_eq!(
        staged,
        StagedBinary {
            remote_os: "MINGW64_NT-10.0-19045".to_string(),
            is_windows: true,
            upload_path: None,
            expected_sha256: String::new(),
            signature: None,
            signature_verified: false,
        }
    );
    assert!(requested(&requests).is_empty(), "nothing is resolved");
    assert!(
        state.lock().expect("host").files.is_empty(),
        "nothing uploaded"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn staging_to_an_unsupported_platform_fails_before_resolving() {
    let (port, state) = fake_host::listen(&[]).await;
    report(&state, "Plan9", "mips");
    let requests = Requests::default();

    let err = stage(port, unreachable_resolver(requests.clone()))
        .await
        .expect_err("no release artifact exists for this host");

    assert!(
        err.to_string().contains("Unsupported remote platform"),
        "{err}"
    );
    assert!(requested(&requests).is_empty());
}

/// The version the update helpers expect the host to report afterwards: the
/// version [`fake_binary`] writes into the new binaries below.
const NEW_VERSION: &str = "0.9.0";

/// What the host looked like when the shutdown closure ran.
#[derive(Debug, Clone, Default)]
struct AtShutdown {
    /// Whether the shutdown closure ran at all.
    called: bool,
    /// Resolver requests made before the shutdown.
    resolved: usize,
    /// Upload-dir files present at the shutdown.
    staged: usize,
    /// Commands the host had run by then.
    commands: Vec<String>,
    /// The installed binary at the shutdown.
    installed: Option<Vec<u8>>,
}

/// Run [`update_agent_with`] against the fake host on `port`, resolving
/// through `resolve`, and record what the host looked like at the shutdown.
// Each input is one knob a test turns; a struct would only rename them.
#[allow(clippy::too_many_arguments)]
async fn update_with(
    port: u16,
    state: Arc<Mutex<HostState>>,
    force: bool,
    other_hosts: Vec<ConnectedHost>,
    shutdown: Result<u32, TerminalError>,
    cancel: Option<CancellationToken>,
    resolve: impl FnOnce(&str, &str, &dyn Fn(u64, u64)) -> anyhow::Result<PathBuf> + Send + 'static,
    requests: Requests,
) -> (Result<AgentDeployResult, TerminalError>, bool, AtShutdown) {
    let listed = Arc::new(Mutex::new(false));
    let at_shutdown = Arc::new(Mutex::new(AtShutdown::default()));
    let (l, s) = (listed.clone(), at_shutdown.clone());
    let result = on_blocking(move || {
        let config = config(port);
        let deploy_config = AgentDeployConfig { remote_path: None };
        update_agent_with(
            "agent-1",
            force,
            NEW_VERSION,
            move || {
                *l.lock().expect("listed") = true;
                Ok(other_hosts)
            },
            move || {
                let host = state.lock().expect("host");
                *s.lock().expect("at shutdown") = AtShutdown {
                    called: true,
                    resolved: requests.lock().expect("requests").len(),
                    staged: host.staged_files().len(),
                    commands: host.commands.clone(),
                    installed: host.files.get(DEFAULT_INSTALLED).cloned(),
                };
                shutdown
            },
            || prepare_deploy_with("agent-1", &config, &deploy_config, cancel.as_ref(), resolve),
        )
    })
    .await;
    let listed = *listed.lock().expect("listed");
    let at_shutdown = at_shutdown.lock().expect("at shutdown").clone();
    (result, listed, at_shutdown)
}

/// [`update_with`] resolving the local `binary`.
async fn update(
    port: u16,
    state: Arc<Mutex<HostState>>,
    force: bool,
    other_hosts: Vec<ConnectedHost>,
    shutdown: Result<u32, TerminalError>,
    binary: PathBuf,
) -> (Result<AgentDeployResult, TerminalError>, bool, bool) {
    let requests = Requests::default();
    let (result, listed, at_shutdown) = update_with(
        port,
        state,
        force,
        other_hosts,
        shutdown,
        None,
        local_resolver(binary, requests.clone()),
        requests,
    )
    .await;
    (result, listed, at_shutdown.called)
}

fn other_host() -> ConnectedHost {
    ConnectedHost {
        client_id: "other".to_string(),
        client: "termihub-desktop".to_string(),
        client_version: "0.1.0".to_string(),
        connected_since: "2026-01-01T00:00:00Z".to_string(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_with_other_hosts_connected_is_refused_before_the_shutdown() {
    let dir = tempfile::tempdir().expect("tempdir");
    let binary = resolved_binary(&dir, &fake_binary("0.9.0", 4096), None);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;

    let (result, listed, shut_down) = update(
        port,
        state.clone(),
        false,
        vec![other_host()],
        Ok(0),
        binary,
    )
    .await;

    assert!(
        matches!(
            result,
            Ok(AgentDeployResult::OtherHostsConnected { ref hosts }) if hosts.len() == 1
        ),
        "{result:?}"
    );
    assert!(listed, "the guard asks the agent who is connected");
    assert!(!shut_down, "a refused update never shuts the agent down");
    assert_eq!(installed(&state), Some(old));
    assert!(state.lock().expect("host").commands.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_shuts_the_agent_down_then_deploys() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary("0.9.0", BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, fake_binary("0.8.0", 1024))]).await;

    let (result, listed, shut_down) =
        update(port, state.clone(), false, vec![], Ok(2), binary).await;

    assert!(
        matches!(
            result,
            Ok(AgentDeployResult::Deployed { success: true, .. })
        ),
        "{result:?}"
    );
    assert!(listed && shut_down);
    assert_eq!(installed(&state), Some(bytes));
}

/// Run [`update_agent_reporting_verdict`] for the local unsigned `binary`
/// against a fresh fake host, forcing the prepared verdict to `force_verdict`
/// when given (no test can sign with an embedded key).
async fn update_reporting_verdict(
    binary: PathBuf,
    force_verdict: Option<SignatureVerdict>,
) -> AgentUpdateOutcome {
    let (port, _state) =
        fake_host::listen(&[(DEFAULT_INSTALLED, fake_binary("0.8.0", 1024))]).await;
    on_blocking(move || {
        let config = config(port);
        let deploy_config = AgentDeployConfig { remote_path: None };
        let resolve = local_resolver(binary, Requests::default());
        update_agent_reporting_verdict(
            "agent-1",
            true,
            NEW_VERSION,
            || Ok(Vec::new()),
            || Ok(0),
            || {
                let mut prepared =
                    prepare_deploy_with("agent-1", &config, &deploy_config, None, resolve)?;
                if let Some(verdict) = force_verdict {
                    prepared.verdict = verdict;
                }
                Ok(prepared)
            },
        )
    })
    .await
    .expect("update")
}

/// The update reports the verdict over the bytes it installed (#7810): an
/// unsigned dev binary is not verified; a verified one is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_reports_whether_a_trusted_key_verified_the_binary() {
    let dir = tempfile::tempdir().expect("tempdir");
    let binary = resolved_binary(&dir, &fake_binary(NEW_VERSION, BINARY_SIZE), None);

    let unsigned = update_reporting_verdict(binary.clone(), None).await;
    assert!(
        matches!(
            unsigned.result,
            AgentDeployResult::Deployed { success: true, .. }
        ),
        "{:?}",
        unsigned.result
    );
    assert!(!unsigned.signature_verified, "an unsigned dev binary");

    let verified = update_reporting_verdict(binary, Some(SignatureVerdict::Verified)).await;
    assert!(
        matches!(
            verified.result,
            AgentDeployResult::Deployed { success: true, .. }
        ),
        "{:?}",
        verified.result
    );
    assert!(verified.signature_verified);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forced_update_skips_the_guard_and_survives_a_failed_shutdown() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary("0.9.0", BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, fake_binary("0.8.0", 1024))]).await;

    let (result, listed, shut_down) = update(
        port,
        state.clone(),
        true,
        vec![other_host()],
        Err(TerminalError::RemoteError(
            "agent already stopped".to_string(),
        )),
        binary,
    )
    .await;

    assert!(
        matches!(
            result,
            Ok(AgentDeployResult::Deployed { success: true, .. })
        ),
        "{result:?}"
    );
    assert!(!listed, "force bypasses the connected-host guard");
    assert!(shut_down, "the shutdown is still attempted");
    assert_eq!(installed(&state), Some(bytes));
}

// ── Verify before stopping the running agent (#7668) ────────────────────

/// The running agent was never stopped and its binary is untouched.
fn assert_agent_left_running(at_shutdown: &AtShutdown, state: &Arc<Mutex<HostState>>, old: &[u8]) {
    assert!(
        !at_shutdown.called,
        "a failed update must never stop the running agent"
    );
    assert_eq!(
        installed(state).as_deref(),
        Some(old),
        "the old agent is kept"
    );
    assert!(
        state.lock().expect("host").staged_files().is_empty(),
        "nothing is uploaded"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_whose_download_fails_never_stops_the_agent() {
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;

    let (result, _, at_shutdown) = update_with(
        port,
        state.clone(),
        false,
        vec![],
        Ok(0),
        None,
        |_, _, _| anyhow::bail!("offline"),
        Requests::default(),
    )
    .await;

    let err = result.expect_err("an unresolvable binary fails the update");
    assert!(
        err.to_string().contains("Failed to resolve binary"),
        "{err}"
    );
    assert_agent_left_running(&at_shutdown, &state, &old);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_with_a_refused_signature_never_stops_the_agent() {
    let dir = tempfile::tempdir().expect("tempdir");
    let binary = resolved_binary(&dir, &fake_binary(NEW_VERSION, 4096), Some(BAD_SIGNATURE));
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let requests = Requests::default();

    let (result, _, at_shutdown) = update_with(
        port,
        state.clone(),
        false,
        vec![],
        Ok(0),
        None,
        local_resolver(binary, requests.clone()),
        requests,
    )
    .await;

    let err = result.expect_err("a binary whose signature does not verify is refused");
    assert!(
        err.to_string().to_lowercase().contains("signature"),
        "{err}"
    );
    assert_agent_left_running(&at_shutdown, &state, &old);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_for_an_unsupported_architecture_never_stops_the_agent() {
    let dir = tempfile::tempdir().expect("tempdir");
    let aarch64 = elf_binary(&dir, 0xB7);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let requests = Requests::default();

    let (result, _, at_shutdown) = update_with(
        port,
        state.clone(),
        false,
        vec![],
        Ok(0),
        None,
        local_resolver(aarch64, requests.clone()),
        requests,
    )
    .await;

    let err = result.expect_err("an aarch64 binary must not reach an x86_64 host");
    assert!(err.to_string().contains("Architecture mismatch"), "{err}");
    assert_agent_left_running(&at_shutdown, &state, &old);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_cancelled_during_the_download_never_stops_the_agent() {
    let dir = tempfile::tempdir().expect("tempdir");
    let binary = resolved_binary(&dir, &fake_binary(NEW_VERSION, 4096), None);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let cancel = CancellationToken::new();
    let fire = cancel.clone();

    let (result, _, at_shutdown) = update_with(
        port,
        state.clone(),
        false,
        vec![],
        Ok(0),
        Some(cancel),
        move |_, _, _| {
            // The user presses Cancel as the download finishes.
            fire.cancel();
            Ok(binary)
        },
        Requests::default(),
    )
    .await;

    let err = result.expect_err("a cancelled update does not proceed");
    assert!(matches!(err, TerminalError::Cancelled), "{err:?}");
    assert_agent_left_running(&at_shutdown, &state, &old);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_verifies_then_stops_the_agent_then_swaps() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary(NEW_VERSION, BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let old = fake_binary("0.8.0", 1024);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, old.clone())]).await;
    let requests = Requests::default();

    let (result, _, at_shutdown) = update_with(
        port,
        state.clone(),
        false,
        vec![],
        Ok(1),
        None,
        local_resolver(binary, requests.clone()),
        requests,
    )
    .await;

    assert!(
        matches!(
            result,
            Ok(AgentDeployResult::Deployed { success: true, .. })
        ),
        "{result:?}"
    );
    // Verify: the binary was resolved (and its bytes verified) before the stop.
    assert!(at_shutdown.called, "the running agent is stopped");
    assert_eq!(at_shutdown.resolved, 1, "resolved before the stop");
    assert_eq!(
        at_shutdown.commands,
        ["uname -s", "uname -m"],
        "only the detection ran before the stop"
    );
    // Stop: nothing on the host changed yet.
    assert_eq!(at_shutdown.staged, 0, "nothing uploaded before the stop");
    assert_eq!(
        at_shutdown.installed,
        Some(old),
        "the old agent ran until the stop"
    );
    // Swap: the new binary is installed after the stop.
    assert_eq!(installed(&state), Some(bytes));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_that_leaves_another_version_installed_is_a_failure() {
    let dir = tempfile::tempdir().expect("tempdir");
    // The release resolved for this desktop reports another version.
    let bytes = fake_binary("0.8.5", BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let (port, state) = fake_host::listen(&[(DEFAULT_INSTALLED, fake_binary("0.8.0", 1024))]).await;

    let (result, _, _) = update(port, state, false, vec![], Ok(0), binary).await;

    assert_eq!(
        result.expect("the install itself finished"),
        AgentDeployResult::VersionMismatch {
            expected_version: NEW_VERSION.to_string(),
            installed_version: "0.8.5".to_string(),
            installed_path: Some(DEFAULT_REMOTE_PATH.to_string()),
            legacy_service_command: None,
        }
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn installed_version_annotations_are_not_a_mismatch() {
    let dir = tempfile::tempdir().expect("tempdir");
    let bytes = fake_binary(&format!("{NEW_VERSION} (branch: main)"), BINARY_SIZE);
    let binary = resolved_binary(&dir, &bytes, None);
    let (port, state) = fake_host::listen(&[]).await;

    let (result, _, _) = update(port, state, true, vec![], Ok(0), binary).await;

    assert!(
        matches!(
            result,
            Ok(AgentDeployResult::Deployed { success: true, .. })
        ),
        "{result:?}"
    );
}

async fn probe(port: u16) -> Result<AgentProbeResult, TerminalError> {
    on_blocking(move || probe_remote_agent(&config(port), VERSION)).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn probe_reports_the_installed_agent_version() {
    let installed_version = VERSION;
    let (port, _state) =
        fake_host::listen(&[(DEFAULT_INSTALLED, fake_binary(installed_version, 1024))]).await;

    let probe = probe(port).await.expect("probe");

    assert!(probe.found, "{probe:?}");
    assert_eq!(probe.version.as_deref(), Some(installed_version));
    assert!(probe.compatible, "{probe:?}");
    assert_eq!(
        (probe.remote_os.as_str(), probe.remote_arch.as_str()),
        ("Linux", "x86_64")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn probe_of_a_host_without_the_agent_reports_not_found() {
    let (port, _state) = fake_host::listen(&[]).await;

    let probe = probe(port).await.expect("probe");

    assert!(!probe.found && !probe.compatible, "{probe:?}");
    assert_eq!(probe.version, None);
}
