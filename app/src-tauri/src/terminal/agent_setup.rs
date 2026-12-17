/// Remote agent setup: upload and install the agent binary on a remote host.
///
/// Orchestrates the setup flow:
/// 1. Create a visible SSH terminal session for the user to observe.
/// 2. Open a separate blocking SSH connection for SFTP upload.
/// 3. Resolve the binary (GitHub download or local file).
/// 4. Upload a self-contained POSIX setup script and execute it in the terminal.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};

use crate::session::manager::SessionManager;
use crate::terminal::agent_binary;
use crate::terminal::agent_cancel::bail_if_cancelled;
use crate::terminal::agent_install;
use crate::terminal::agent_setup_binary::{self, BinaryTrust, SetupBinary};
use crate::terminal::agent_setup_outcome::{
    recover_and_check_host, sha256_hex, windows_setup_outcome, SessionEndWatch, SetupOutcome,
    ShellEnd, CHECK_TIMEOUT, SHELL_END_CEILING,
};
use crate::terminal::agent_setup_posix::generate_setup_script;
use crate::terminal::agent_setup_progress::{
    connect_failure_kind, download_failure_kind, transfer_failure_kind, SetupPlan, UploadThrottle,
    UPLOAD_PROGRESS_INTERVAL,
};
use crate::terminal::agent_setup_source_policy::{self, BuildChannel};
use crate::terminal::agent_setup_target;
use crate::terminal::agent_setup_windows::{
    windows_echo_input, windows_setup_input, windows_setup_script, WINDOWS_ENTER,
    WINDOWS_SETUP_SCRIPT_NAME,
};
use crate::terminal::backend::RemoteAgentConfig;
use crate::utils::errors::TerminalError;
use crate::utils::remote_exec::{
    detect_remote_info, remove_via_sftp, run_remote_command, upload_bytes_via_sftp,
    upload_bytes_via_sftp_with_progress,
};
use crate::utils::ssh_auth::connect_and_authenticate;
use termihub_core::backends::ssh::handler::SshSession;
use termihub_core::util::shell_quote::posix_quote;

/// Default install path for the agent binary on the remote host.
///
/// Uses `~/.local/bin` so setup works without privilege escalation on any
/// system (matching VS Code / JetBrains conventions).
const DEFAULT_REMOTE_PATH: &str = "~/.local/bin/termihub-agent";

/// File name of the setup (or error) script inside the private upload dir.
const SETUP_SCRIPT_NAME: &str = "setup.sh";

/// Delay (ms) before typing into a Windows host's login shell, to let it
/// initialize. A POSIX setup types into a plain `sh` instead
/// ([`POSIX_SETUP_SHELL`]), which needs no wait.
const SHELL_INIT_DELAY_MS: u64 = 2000;

/// What a POSIX setup tab runs in place of the user's interactive login shell
/// (#7451). Setup types its commands into this `sh`: an interactive login
/// shell may first ask something that reads typed input as its answer (the
/// oh-my-zsh update question took the first character of the setup's first
/// line, and a line starting with `y` would have started an update). The
/// login shell runs it non-interactively (`$SHELL -c`), which skips its
/// interactive startup files, and `sh` reads none of its own.
const POSIX_SETUP_SHELL: &str = "exec sh";

/// Source for the agent binary during setup.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum AgentBinarySource {
    /// Download from GitHub (dev-latest for dev builds, v{version} for releases).
    GithubDownload,
    /// Download a branch-specific build from GitHub (tag: agent-branch-{sanitized}).
    BranchBuild { branch: String },
    /// Use a pre-built binary from a local file path.
    LocalFile { path: String },
}

/// Configuration for agent setup provided by the frontend.
///
/// The setup installs no service (#7662): an `installService` field sent by an
/// older frontend is not a field here, and serde ignores it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentSetupConfig {
    /// How to obtain the agent binary.
    pub binary_source: AgentBinarySource,
    /// Remote OS string from `uname -s` (e.g. `"Linux"`, `"Darwin"`).
    /// Detected before the dialog opens; used together with `remote_arch` to
    /// select the correct binary artifact.
    #[serde(default = "default_linux_os")]
    pub remote_os: String,
    /// Remote architecture string from `uname -m` (e.g. `"aarch64"`).
    /// Detected before the dialog opens; used to select the correct binary.
    pub remote_arch: String,
    /// Remote install path (defaults to ~/.local/bin/termihub-agent).
    #[cfg_attr(test, ts(optional))]
    pub remote_path: Option<String>,
    /// The host's `uname -s` as detection reported it (#6659). `remote_os` is
    /// the platform of the build the user selected, which may differ.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub detected_os: Option<String>,
    /// The host's `uname -m` as detection reported it (#6659). Setup refuses a
    /// binary built for another architecture unless `allow_arch_mismatch`.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub detected_arch: Option<String>,
    /// The user explicitly chose to install a build for another platform than
    /// the detected one (#6659). Off unless the user ticked the override.
    #[serde(default)]
    pub allow_arch_mismatch: bool,
}

fn default_linux_os() -> String {
    "Linux".to_string()
}

/// Information about the remote host's architecture, returned before the setup dialog opens.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct RemoteArchInfo {
    /// Raw `uname -m` output (e.g. `"aarch64"`).
    pub arch: String,
    /// Raw `uname -s` output (e.g. `"Linux"`).
    pub os: String,
    /// Artifact suffix used in binary filenames (e.g. `"linux-arm64"`), or `None` if unsupported.
    pub arch_suffix: Option<String>,
    /// Base download URL without the arch suffix (e.g. `"https://.../dev-latest/termihub-agent-"`).
    /// Append an arch suffix to build the full URL — plus `.exe` for a `windows-*`
    /// suffix, whose release assets are published as `termihub-agent-windows-<arch>.exe`.
    pub download_base_url: String,
    /// Pre-computed GitHub download URL for the detected arch, or `None` if arch is unsupported.
    pub download_url: Option<String>,
    /// The git branch this desktop app was built from, if it is a feature-branch build.
    /// `None` for main/develop/release builds. Used to pre-fill the branch build option in the UI.
    pub build_branch: Option<String>,
    /// Whether this build offers branch builds of the agent (#7672). `false` in a
    /// release build: branch builds are unsigned, and setup refuses them there.
    pub branch_builds_allowed: bool,
    /// The branch whose dev build "Download from GitHub" installs (`develop` or
    /// `main`), or `None` in a release build, which downloads the released agent
    /// (#7879). The dialog names the channel instead of "the released agent".
    pub dev_channel: Option<String>,
}

/// Detect the remote host's architecture via a temporary SSH connection.
///
/// Called before the setup dialog opens so the dialog can show the detected
/// architecture and pre-select the correct download URL.
pub fn detect_agent_arch_info(config: &RemoteAgentConfig) -> Result<RemoteArchInfo, TerminalError> {
    // Expand `${env:…}` / `~` in host / username / key path like the agent
    // connect path does (#3661); the password stays verbatim.
    let ssh_config = config.clone().expand().to_ssh_config();
    let session = connect_and_authenticate(&ssh_config)?;
    let (os, arch) = detect_remote_info(&session)?;
    let arch_suffix = agent_binary::artifact_name_for_os_arch(&os, &arch).map(str::to_string);
    let version = env!("CARGO_PKG_VERSION");
    let download_base_url = agent_binary::compute_download_base_url(version);
    // Windows assets carry `.exe`, so resolve through the shared asset-name
    // scheme rather than `<base><suffix>` (#4302).
    let download_url = arch_suffix
        .as_deref()
        .map(|s| agent_binary::compute_download_url(version, s));
    // Expose the build branch only for feature branches of a dev build so the UI
    // can offer a pre-filled branch-build option; a release build offers none
    // (#7672).
    let channel = BuildChannel::current();
    let build_branch = agent_setup_source_policy::offered_build_branch(
        option_env!("TERMIHUB_BUILD_BRANCH"),
        channel,
    );
    Ok(RemoteArchInfo {
        arch,
        os,
        arch_suffix,
        download_base_url,
        download_url,
        build_branch,
        branch_builds_allowed: channel.allows_branch_builds(),
        dev_channel: agent_binary::current_dev_channel(version).map(str::to_string),
    })
}

/// Progress event emitted during agent setup.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentSetupProgress {
    pub agent_id: String,
    pub step: String,
    pub message: String,
    /// The setup's terminal session, on a step that must only reach that run's
    /// tab (a Windows run's `sent` and its outcome, #5992).
    pub session_id: Option<String>,
    /// 1-based position of `step` among the steps this run takes (#6647).
    /// Absent on an outcome (`error`, `sent`, `done`, …).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub step_index: Option<u32>,
    /// How many steps this run takes, with [`Self::step_index`] (#6647).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub step_total: Option<u32>,
    /// Bytes of the agent binary sent so far, on an `upload` step (#6647).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub bytes_sent: Option<u64>,
    /// The binary's size, with [`Self::bytes_sent`] (#6647).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "number"))]
    pub bytes_total: Option<u64>,
    /// What kind of failure an `error` step is, so the dialog can name it and
    /// say what to try (#6647). `message` keeps the raw text for Details.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub failure_kind: Option<AgentSetupFailureKind>,
}

/// The plain kind of an agent setup failure (#6647). Chosen from the error's
/// code or the step that failed, never from localized text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum AgentSetupFailureKind {
    /// The host could not be reached (refused, unresolvable, timed out).
    Unreachable,
    /// The host rejected the password, key or code.
    SignInRejected,
    /// The account may not write where the agent is uploaded or installed.
    NoWriteAccess,
    /// The host's disk (or the account's quota) is full.
    DiskFull,
    /// No agent build exists for the host's platform, or the chosen binary
    /// is built for another one.
    UnsupportedArchitecture,
    /// The agent binary could not be downloaded: the server could not be
    /// reached or the transfer broke off.
    DownloadFailed,
    /// The download server has no agent build for this version, channel and
    /// processor (HTTP 404/410): the connection works, the file is not
    /// published (#7881).
    NotPublished,
    /// The install path is one the setup refuses.
    InvalidInstallPath,
    /// Anything else; the raw message says what happened.
    Other,
}

/// Result returned to the frontend after initiating setup.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentSetupResult {
    pub session_id: String,
}

/// Start the remote agent setup flow.
///
/// Creates a visible SSH terminal and spawns a background thread that
/// uploads the agent binary via SFTP and injects setup commands.
pub fn setup_remote_agent<F>(
    agent_id: &str,
    agent_config: &RemoteAgentConfig,
    setup_config: &AgentSetupConfig,
    app_handle: &AppHandle,
    session_manager: &SessionManager,
    cancel: Option<CancellationToken>,
    on_complete: F,
) -> Result<AgentSetupResult, TerminalError>
where
    F: FnOnce() + Send + 'static,
{
    // A release build installs no branch build, whatever the dialog sent (#7672).
    agent_setup_source_policy::check_binary_source_allowed(
        &setup_config.binary_source,
        BuildChannel::current(),
    )
    .map_err(TerminalError::InvalidParams)?;
    // Validate local file exists upfront (before spawning the terminal session)
    if let AgentBinarySource::LocalFile { path } = &setup_config.binary_source {
        if !std::path::Path::new(path).is_file() {
            return Err(TerminalError::SpawnFailed(format!(
                "Agent binary not found: {}",
                path
            )));
        }
    }
    // Refuse a binary that cannot run on the detected host (#6659) before
    // anything touches it.
    agent_setup_target::check_setup_target(setup_config).map_err(TerminalError::InvalidParams)?;

    // Create the visible SSH terminal session via the new SessionManager.
    // We're in a spawn_blocking context, so use block_on for the async call.
    let ssh_config = agent_config.to_ssh_config();
    let settings = serde_json::to_value(setup_tab_config(&ssh_config, setup_config))
        .map_err(|e| TerminalError::SpawnFailed(format!("Failed to serialize SSH config: {e}")))?;

    let handle = tokio::runtime::Handle::current();
    let session_id = handle.block_on(session_manager.create_connection(
        "ssh",
        settings,
        None,
        None,
        false,
        false,
        app_handle.clone(),
    ))?;

    info!(
        "Agent setup: created SSH terminal session {} for agent {}",
        session_id, agent_id
    );

    // Clone values for the background thread
    let agent_id_owned = agent_id.to_string();
    let session_id_clone = session_id.clone();
    let ssh_config_clone = ssh_config;
    let setup_config_clone = setup_config.clone();
    let app_handle_clone = app_handle.clone();
    let sm = session_manager.clone();

    // Capture the tokio runtime handle for async calls from the background thread.
    let rt_handle = handle.clone();

    // Spawn the background phase to do SFTP upload + command injection.
    spawn_setup_background(move || {
        run_setup_background(
            &agent_id_owned,
            &session_id_clone,
            &ssh_config_clone,
            &setup_config_clone,
            &app_handle_clone,
            &sm,
            &rt_handle,
            cancel.as_ref(),
        );
        // Clear the cancellation registry entry now the run is done (success,
        // failure, or cancel), so the map does not accumulate stale tokens.
        on_complete();
    });

    Ok(AgentSetupResult { session_id })
}

/// The SSH config of the visible setup tab: on a POSIX host it runs
/// [`POSIX_SETUP_SHELL`] in place of the login shell (#7451). A Windows host
/// keeps its login shell, whose PowerShell / cmd.exe syntax the Windows install
/// is typed in.
fn setup_tab_config(
    ssh_config: &crate::terminal::backend::SshConfig,
    setup_config: &AgentSetupConfig,
) -> crate::terminal::backend::SshConfig {
    let mut config = ssh_config.clone();
    if !agent_binary::is_windows_os(&setup_config.remote_os) {
        config.remote_command = Some(POSIX_SETUP_SHELL.to_string());
    }
    config
}

/// Spawn the background setup phase on a thread that carries a Tokio runtime
/// context.
///
/// The background phase calls SSH/SFTP helpers (`connect_and_authenticate`,
/// `upload_bytes_via_sftp_with_progress`) that run async russh code via `block_in_place` plus
/// `Handle::current().block_on(..)` internally. Both require a Tokio runtime
/// context on the calling thread. A raw `std::thread` carries none, so invoking
/// the helpers there aborts the whole process — the same crash fixed for the
/// sync commands in #828. `tauri::async_runtime::spawn_blocking` runs on the
/// Tokio blocking pool, which does carry a runtime context. See #837.
fn spawn_setup_background<F>(task: F)
where
    F: FnOnce() + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task);
}

/// Background thread: resolve binary, upload it + script, execute script.
///
/// `cancel` is checked before each network step (#1242); firing it aborts
/// the setup before the next step and rolls back a partial upload so no lingering
/// background transfer or half-written binary remains.
// One extra param over the clippy limit: the cancellation token is threaded
// alongside the existing (already-at-limit) setup context. Bundling these into a
// struct would obscure the linear step sequence, so the token is passed directly.
#[allow(clippy::too_many_arguments)]
fn run_setup_background(
    agent_id: &str,
    session_id: &str,
    ssh_config: &crate::terminal::backend::SshConfig,
    setup_config: &AgentSetupConfig,
    app_handle: &AppHandle,
    session_manager: &SessionManager,
    rt_handle: &tokio::runtime::Handle,
    cancel: Option<&CancellationToken>,
) {
    let is_windows = agent_binary::is_windows_os(&setup_config.remote_os);
    let plan = SetupPlan::for_config(setup_config);
    if is_windows {
        std::thread::sleep(std::time::Duration::from_millis(SHELL_INIT_DELAY_MS));
    }

    if bail_if_cancelled(cancel).is_err() {
        report_setup_cancelled(
            is_windows,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }

    inject_commands(
        session_manager,
        session_id,
        &format!(
            "echo 'Preparing termiHub agent setup, please wait...'{}",
            if is_windows { WINDOWS_ENTER } else { "\n" }
        ),
        rt_handle,
    );

    emit_step(
        app_handle,
        agent_id,
        plan,
        "connect",
        "Opening the SFTP connection…",
    );

    let sftp_session = match connect_and_authenticate(ssh_config) {
        Ok(s) => s,
        Err(e) => {
            error!("Agent setup: SFTP connection failed: {}", e);
            emit_failure(
                app_handle,
                agent_id,
                connect_failure_kind(&e),
                &format!("SFTP connection failed: {}", e),
            );
            if is_windows {
                inject_windows_error(
                    session_manager,
                    session_id,
                    "SFTP connection failed",
                    rt_handle,
                );
            } else {
                inject_error_inline(
                    session_manager,
                    session_id,
                    "SFTP connection failed",
                    rt_handle,
                );
            }
            return;
        }
    };

    if bail_if_cancelled(cancel).is_err() {
        report_setup_cancelled(
            is_windows,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }

    // Resolve the binary and read it once: the bytes checked are the bytes
    // uploaded (#7776).
    let binary = match resolve_binary(
        setup_config,
        app_handle,
        agent_id,
        &sftp_session,
        session_manager,
        session_id,
        rt_handle,
    ) {
        Some(binary) => binary,
        None => return,
    };

    // Windows hosts use a different upload location and an install command
    // injected directly into the terminal (no POSIX `sh` setup script). POSIX
    // hosts upload into a fresh private dir, never a shared `/tmp` name
    // (#4287).
    let upload_dir = if is_windows {
        None
    } else {
        match agent_install::prepare_posix_upload_dir(&sftp_session) {
            Ok(dir) => Some(dir),
            Err(e) => {
                error!("Agent setup: {e}");
                emit_failure(
                    app_handle,
                    agent_id,
                    transfer_failure_kind(&e),
                    &e.to_string(),
                );
                inject_error_inline(session_manager, session_id, &e.to_string(), rt_handle);
                return;
            }
        }
    };
    let upload_path = match upload_dir.as_deref() {
        Some(dir) => agent_install::posix_upload_path(dir),
        None => agent_install::WINDOWS_UPLOAD_NAME.to_string(),
    };
    let upload_path = upload_path.as_str();

    // Upload binary via SFTP
    if bail_if_cancelled(cancel).is_err() {
        report_setup_cancelled(
            is_windows,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }
    // The token is raced against every chunk, so a Cancel mid-upload stops the
    // transfer promptly instead of waiting for it to finish (#4060). Each chunk
    // reports its bytes; the throttle keeps the dialog's bar to a few updates
    // a second (#6647).
    let mut throttle = UploadThrottle::new(UPLOAD_PROGRESS_INTERVAL);
    let mut on_chunk = |sent: u64, total: u64| {
        if throttle.should_emit(std::time::Instant::now(), sent, total) {
            emit_upload_progress(app_handle, agent_id, plan, sent, total);
        }
    };
    match upload_bytes_via_sftp_with_progress(
        &sftp_session,
        &binary.bytes,
        upload_path,
        cancel,
        &mut on_chunk,
    ) {
        Ok(bytes) => {
            info!("Agent setup: uploaded {} bytes", bytes);
        }
        Err(TerminalError::Cancelled) => {
            rollback_uploaded_binary(&sftp_session, upload_path);
            report_setup_cancelled(
                is_windows,
                agent_id,
                session_id,
                app_handle,
                session_manager,
                rt_handle,
            );
            return;
        }
        Err(e) => {
            error!("Agent setup: upload failed: {}", e);
            emit_failure(
                app_handle,
                agent_id,
                transfer_failure_kind(&e),
                &format!("Upload failed: {}", e),
            );
            inject_setup_error(
                is_windows,
                &sftp_session,
                session_manager,
                session_id,
                &format!("Upload failed: {}", e),
                rt_handle,
            );
            return;
        }
    }

    // A cancel that landed during the upload must not leave the temp binary
    // behind or inject any install commands — roll it back and stop (#1242).
    if bail_if_cancelled(cancel).is_err() {
        rollback_uploaded_binary(&sftp_session, upload_path);
        report_setup_cancelled(
            is_windows,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }

    let Some(upload_dir) = upload_dir else {
        run_windows_install(
            agent_id,
            session_id,
            plan,
            &sftp_session,
            &binary,
            app_handle,
            session_manager,
            rt_handle,
            cancel,
        );
        return;
    };

    // POSIX: generate and upload the setup script, then run it.
    let remote_path = setup_config
        .remote_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .unwrap_or(DEFAULT_REMOTE_PATH);
    // The path goes into the script and, once stored, the connect's exec
    // command: refuse one a shell would mangle before anything runs (#5532).
    if let Err(e) = agent_install::validate_posix_agent_path(remote_path) {
        error!("Agent setup: {e}");
        rollback_uploaded_binary(&sftp_session, upload_path);
        emit_failure(
            app_handle,
            agent_id,
            AgentSetupFailureKind::InvalidInstallPath,
            &e.to_string(),
        );
        inject_error_script(
            &sftp_session,
            session_manager,
            session_id,
            &e.to_string(),
            rt_handle,
        );
        return;
    }
    let script = generate_setup_script(remote_path, upload_path);

    if bail_if_cancelled(cancel).is_err() {
        rollback_uploaded_binary(&sftp_session, upload_path);
        report_setup_cancelled(
            is_windows,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }

    emit_step(
        app_handle,
        agent_id,
        plan,
        "script",
        "Uploading the setup script…",
    );
    let script_path = format!("{upload_dir}/{SETUP_SCRIPT_NAME}");
    match upload_bytes_via_sftp(&sftp_session, script.as_bytes(), &script_path) {
        Ok(bytes) => {
            info!("Agent setup: uploaded setup script ({} bytes)", bytes);
        }
        Err(e) => {
            error!("Agent setup: script upload failed: {}", e);
            emit_failure(
                app_handle,
                agent_id,
                transfer_failure_kind(&e),
                &format!("Script upload failed: {}", e),
            );
            inject_error_script(
                &sftp_session,
                session_manager,
                session_id,
                &format!("Script upload failed: {}", e),
                rt_handle,
            );
            return;
        }
    }

    emit_step(
        app_handle,
        agent_id,
        plan,
        "install",
        "Running the setup script…",
    );
    let exec_command = setup_exec_command(&upload_dir);
    let watch = SessionEndWatch::start(app_handle, session_id);
    inject_commands(session_manager, session_id, &exec_command, rt_handle);

    // Started, not installed: the row keeps "Installing…" until the end below.
    emit_progress(
        app_handle,
        agent_id,
        POSIX_SETUP_STARTED_STEP,
        "Setup script started in terminal",
    );
    info!("Agent setup: script started for agent {}", agent_id);

    let end = watch.wait(SHELL_END_CEILING, || {
        session_is_open(session_manager, session_id, rt_handle)
    });
    let (step, message) = finish_posix_setup(app_handle, agent_id, remote_path, binary.trust, end);
    if step == "done" {
        record_legacy_service_after_setup(app_handle, agent_id, &sftp_session);
    }
    info!("Agent setup: POSIX shell end {end:?}: {step}");
    emit_progress(app_handle, agent_id, step, &message);
}

/// After a POSIX setup installed the agent, check whether its removal of the
/// root service an earlier setup installed worked (#7858), and record what it
/// found for the agent row, which keeps a warning strip while the service is
/// there. A check that cannot run keeps what the row shows.
fn record_legacy_service_after_setup<R: Runtime>(
    app_handle: &AppHandle<R>,
    agent_id: &str,
    session: &SshSession,
) {
    let probe = crate::terminal::agent_setup_posix::legacy_service_probe_command();
    let found = run_remote_command(session, &probe)
        .map(|out| crate::terminal::agent_setup_posix::parse_legacy_service_probe(&out));
    match found {
        Ok(Some(present)) => crate::commands::connection::record_agent_legacy_service(
            app_handle,
            agent_id,
            present.then(|| crate::terminal::agent_deploy::LEGACY_SERVICE_ROOT_COMMAND.to_string()),
        ),
        Ok(None) => warn!("Agent setup: the legacy service check printed no answer"),
        Err(e) => warn!("Agent setup: could not check for the legacy service: {e}"),
    }
}

/// The step a POSIX setup reports once its script was started in the tab: not
/// an install yet, so the agent row keeps "Installing…" and offers no Connect.
const POSIX_SETUP_STARTED_STEP: &str = "sent";

/// End a POSIX setup whose shell ended as `end`: the step to report, and its
/// message. The next connect must run the binary this setup installs, so the
/// chosen path is stored as the agent path first (#5532) and only then is the
/// setup "done", which offers Connect (live product run, #5518). Not after a
/// failure: the stored path names the agent that was working (#5999), and the
/// setup "ended", which drops the row's "Installing…".
fn finish_posix_setup<R: Runtime>(
    app_handle: &AppHandle<R>,
    agent_id: &str,
    remote_path: &str,
    trust: BinaryTrust,
    end: ShellEnd,
) -> (&'static str, String) {
    if installs_agent(end) {
        crate::commands::connection::record_setup_agent_path(app_handle, agent_id, remote_path);
        record_install_trust(app_handle, agent_id, trust);
        return ("done", "Agent installed".to_string());
    }
    let message = match end {
        ShellEnd::Exited(code) => format!("The setup script exited with code {code}."),
        _ => "The setup ended before the script finished.".to_string(),
    };
    ("ended", message)
}

/// Whether the setup's terminal session still exists.
fn session_is_open(
    session_manager: &SessionManager,
    session_id: &str,
    rt_handle: &tokio::runtime::Handle,
) -> bool {
    rt_handle
        .block_on(session_manager.list_sessions())
        .iter()
        .any(|s| s.id == session_id)
}

/// Whether a POSIX setup whose shell ended as `end` may have installed the
/// agent: its exit code says so (0), or it may still do so. An end without a code is a lost link or a
/// closed tab, which hang up on the script: it then puts the previous agent back
/// (#5999), and the stored path names that one.
fn installs_agent(end: ShellEnd) -> bool {
    match end {
        ShellEnd::Exited(code) => code == 0,
        ShellEnd::StillOpen => true,
        // A POSIX shell always sends its code; without one, as a hang-up.
        ShellEnd::ExitedWithoutStatus | ShellEnd::NoStatus => false,
    }
}

/// Emit a `cancelled` progress event and show the cancellation in the visible
/// terminal so the user gets feedback that the setup was aborted (#1242).
fn report_setup_cancelled(
    is_windows: bool,
    agent_id: &str,
    session_id: &str,
    app_handle: &AppHandle,
    session_manager: &SessionManager,
    rt_handle: &tokio::runtime::Handle,
) {
    info!("Agent setup: cancelled for agent {agent_id}");
    emit_progress(app_handle, agent_id, "cancelled", "Setup cancelled");
    let line = if is_windows {
        windows_echo_input("Agent setup cancelled.")
    } else {
        "printf '%s\\n' 'Agent setup cancelled.'\n".to_string()
    };
    inject_commands(session_manager, session_id, &line, rt_handle);
}

/// Best-effort removal of a partially uploaded binary after a cancel (#1242).
///
/// The binary is uploaded to a temp path (a private upload dir on POSIX, the
/// upload name on Windows) before the install step moves it into place, so
/// removing it fully rolls back the SFTP upload. Failures are logged only — the
/// setup already aborted and a lingering temp file is harmless.
fn rollback_uploaded_binary(sftp_session: &SshSession, upload_path: &str) {
    match remove_via_sftp(sftp_session, upload_path) {
        Ok(_) => info!("Agent setup: rolled back partial upload at {upload_path}"),
        Err(e) => {
            error!("Agent setup: failed to roll back partial upload at {upload_path}: {e}")
        }
    }
}

/// Install the uploaded agent on a Windows host: upload the setup script and
/// run it in the visible terminal ([`windows_setup_input`]). The script keeps
/// the previous agent until the new one is proven (#5996) and ends the tab's
/// shell. Its exit code does not say how the install went on Windows, so the
/// host itself is checked then ([`windows_setup_outcome`], #5992), after putting
/// the previous agent back if the script did not get to it. No systemd service
/// is installed (Phase 1 uses on-demand `--stdio` launch).
// The setup context plus the cancellation token, like `run_setup_background`.
#[allow(clippy::too_many_arguments)]
fn run_windows_install(
    agent_id: &str,
    session_id: &str,
    plan: SetupPlan,
    sftp_session: &SshSession,
    binary: &SetupBinary,
    app_handle: &AppHandle,
    session_manager: &SessionManager,
    rt_handle: &tokio::runtime::Handle,
    cancel: Option<&CancellationToken>,
) {
    // Fail closed when no PowerShell or cmd.exe syntax works (#5449): typing
    // a guessed syntax into the terminal would leave the upload behind.
    let shell = match agent_install::detect_windows_deploy_shell(sftp_session) {
        Ok(shell) => shell,
        Err(e) => {
            error!("Agent setup: {e}");
            rollback_uploaded_binary(sftp_session, agent_install::WINDOWS_UPLOAD_NAME);
            emit_failure(
                app_handle,
                agent_id,
                AgentSetupFailureKind::Other,
                &e.to_string(),
            );
            // A fixed text: the error quotes remote output, which must never
            // be typed into the terminal.
            inject_setup_error(
                true,
                sftp_session,
                session_manager,
                session_id,
                "termiHub could not run PowerShell on this host to install the agent",
                rt_handle,
            );
            return;
        }
    };
    info!("Agent setup: installing on Windows via {shell:?}");

    emit_step(
        app_handle,
        agent_id,
        plan,
        "install",
        "Installing the agent…",
    );
    if let Err(e) = upload_bytes_via_sftp(
        sftp_session,
        windows_setup_script().as_bytes(),
        WINDOWS_SETUP_SCRIPT_NAME,
    ) {
        error!("Agent setup: script upload failed: {e}");
        rollback_uploaded_binary(sftp_session, agent_install::WINDOWS_UPLOAD_NAME);
        let message = format!("Script upload failed: {e}");
        emit_failure(app_handle, agent_id, transfer_failure_kind(&e), &message);
        inject_windows_error(session_manager, session_id, &message, rt_handle);
        return;
    }
    // The last moment a cancel leaves the host exactly as it was.
    if bail_if_cancelled(cancel).is_err() {
        rollback_uploaded_binary(sftp_session, WINDOWS_SETUP_SCRIPT_NAME);
        rollback_uploaded_binary(sftp_session, agent_install::WINDOWS_UPLOAD_NAME);
        report_setup_cancelled(
            true,
            agent_id,
            session_id,
            app_handle,
            session_manager,
            rt_handle,
        );
        return;
    }
    // Watch before typing: the line ends the tab's shell.
    let watch = SessionEndWatch::start(app_handle, session_id);
    for line in windows_setup_input(shell) {
        inject_commands(session_manager, session_id, &line, rt_handle);
    }

    // From here on nothing can be cancelled: the command is typed.
    emit_session_progress(
        app_handle,
        agent_id,
        session_id,
        "sent",
        "Install commands sent, waiting for the result…",
    );
    info!("Agent setup: Windows install commands sent for agent {agent_id}");

    let end = watch.wait(SHELL_END_CEILING, || {
        session_is_open(session_manager, session_id, rt_handle)
    });
    // The host is checked against the bytes that were uploaded, not a re-read.
    let check = recover_and_check_host(sftp_session, &sha256_hex(&binary.bytes), CHECK_TIMEOUT);
    let outcome = windows_setup_outcome(end, &check);
    info!("Agent setup: Windows shell end {end:?}, host check {check:?}: {outcome:?}");
    // The install lands at the managed Windows location, not the POSIX default
    // the next connect would run: store it as the agent path (#5522). A failed
    // setup keeps the stored path: it names the agent that was working.
    if !matches!(outcome, SetupOutcome::Failed(_)) {
        record_setup_install_path(
            app_handle,
            agent_id,
            agent_install::resolve_windows_install_path(sftp_session, shell),
        );
        record_install_trust(app_handle, agent_id, binary.trust);
    }
    let (step, message) = outcome.progress();
    emit_session_progress(app_handle, agent_id, session_id, step, message);
}

/// Store the launch path a Windows setup resolved as the agent's `agentPath`
/// (#5522), through the same persisted, folded path as `save_remote_agent`.
///
/// It records the one location that install writes to. An unresolvable path (the encoded-PowerShell profile path is unusable)
/// keeps the stored path and is logged.
fn record_setup_install_path<R: Runtime>(
    app_handle: &AppHandle<R>,
    agent_id: &str,
    resolved: Result<String, TerminalError>,
) {
    match resolved {
        Ok(path) => {
            crate::commands::connection::record_installed_agent_path(app_handle, agent_id, &path)
        }
        Err(e) => warn!("Agent setup: could not resolve the install path for {agent_id}: {e}"),
    }
}

/// Mark the agent row as running an unverified agent, or clear the mark,
/// after a setup installed bytes of `trust` (#7776).
fn record_install_trust<R: Runtime>(app_handle: &AppHandle<R>, agent_id: &str, trust: BinaryTrust) {
    // The setup replaced the agent; a staged update no longer applies (#7810).
    crate::terminal::agent_update_trust::after_install(agent_id);
    crate::commands::connection::record_agent_install_trust(
        app_handle,
        agent_id,
        trust == BinaryTrust::Unverified,
    );
}

/// Inject a setup error into the terminal using the OS-appropriate mechanism.
///
/// POSIX hosts get the styled `sh` error script; Windows hosts get a plain
/// `echo` (the `sh`/`printf` fallbacks are not available there).
fn inject_setup_error(
    is_windows: bool,
    sftp_session: &SshSession,
    session_manager: &SessionManager,
    session_id: &str,
    message: &str,
    rt_handle: &tokio::runtime::Handle,
) {
    if is_windows {
        inject_windows_error(session_manager, session_id, message, rt_handle);
    } else {
        inject_error_script(
            sftp_session,
            session_manager,
            session_id,
            message,
            rt_handle,
        );
    }
}

/// Show a setup error in a Windows tab: one plain `echo`, never POSIX text and
/// never a character of `message` a shell could act on.
fn inject_windows_error(
    session_manager: &SessionManager,
    session_id: &str,
    message: &str,
    rt_handle: &tokio::runtime::Handle,
) {
    inject_commands(
        session_manager,
        session_id,
        &windows_echo_input(&format!("Agent setup failed: {message}")),
        rt_handle,
    );
}

/// Resolve the agent binary and read it once into memory, checked under the
/// build's signature policy (#7776): the bytes returned are the bytes the
/// setup uploads, so a file swapped after resolution is never installed.
///
/// Returns `None` after reporting a failure (progress event + terminal error).
fn resolve_binary(
    setup_config: &AgentSetupConfig,
    app_handle: &AppHandle,
    agent_id: &str,
    sftp_session: &SshSession,
    session_manager: &SessionManager,
    session_id: &str,
    rt_handle: &tokio::runtime::Handle,
) -> Option<SetupBinary> {
    let path = resolve_binary_path(
        setup_config,
        app_handle,
        agent_id,
        sftp_session,
        session_manager,
        session_id,
        rt_handle,
    )?;
    let policy = agent_binary::deploy_signature_policy(env!("CARGO_PKG_VERSION"));
    let read = match &setup_config.binary_source {
        AgentBinarySource::LocalFile { .. } => {
            agent_setup_binary::read_local_binary(&path, &policy)
        }
        _ => agent_setup_binary::read_resolved_binary(&path, &policy),
    };
    match read {
        Ok(binary) => {
            if binary.trust == BinaryTrust::Unverified {
                // Its architecture was checked against the host before the
                // setup started (`agent_setup_target`, #6659). No termiHub key
                // verified it: the user confirmed that in the dialog (#7672).
                warn!(
                    "Agent setup: installing an unverified binary: {}",
                    path.display()
                );
            }
            Some(binary)
        }
        Err(msg) => {
            error!("Agent setup: {msg}");
            emit_failure(app_handle, agent_id, AgentSetupFailureKind::Other, &msg);
            inject_setup_error(
                agent_binary::is_windows_os(&setup_config.remote_os),
                sftp_session,
                session_manager,
                session_id,
                &msg,
                rt_handle,
            );
            None
        }
    }
}

/// Resolve the agent binary to a local path, downloading as needed.
///
/// Returns `Some(path)` on success. On error, emits progress events and injects
/// an error into the terminal, then returns `None`.
fn resolve_binary_path(
    setup_config: &AgentSetupConfig,
    app_handle: &AppHandle,
    agent_id: &str,
    sftp_session: &SshSession,
    session_manager: &SessionManager,
    session_id: &str,
    rt_handle: &tokio::runtime::Handle,
) -> Option<std::path::PathBuf> {
    let is_windows = agent_binary::is_windows_os(&setup_config.remote_os);
    let plan = SetupPlan::for_config(setup_config);
    match &setup_config.binary_source {
        AgentBinarySource::GithubDownload => {
            let version = env!("CARGO_PKG_VERSION");
            let arch_suffix = match agent_binary::artifact_name_for_os_arch(
                &setup_config.remote_os,
                &setup_config.remote_arch,
            ) {
                Some(s) => s,
                None => {
                    let msg = format!(
                        "Unsupported remote platform: {} {}",
                        setup_config.remote_os, setup_config.remote_arch
                    );
                    error!("Agent setup: {}", msg);
                    emit_failure(
                        app_handle,
                        agent_id,
                        AgentSetupFailureKind::UnsupportedArchitecture,
                        &msg,
                    );
                    inject_setup_error(
                        is_windows,
                        sftp_session,
                        session_manager,
                        session_id,
                        &msg,
                        rt_handle,
                    );
                    return None;
                }
            };

            emit_step(
                app_handle,
                agent_id,
                plan,
                "download",
                "Downloading the agent from GitHub…",
            );

            match agent_binary::resolve_agent_binary(app_handle, version, arch_suffix, |_, _| {}) {
                Ok(path) => {
                    info!("Agent setup: resolved binary at {}", path.display());
                    emit_step(
                        app_handle,
                        agent_id,
                        plan,
                        "download",
                        &format!("Binary ready ({})", arch_suffix),
                    );
                    Some(path)
                }
                Err(e) => {
                    let msg = format!("Failed to obtain agent binary: {}", e);
                    error!("Agent setup: {}", msg);
                    emit_failure(app_handle, agent_id, download_failure_kind(&e), &msg);
                    inject_setup_error(
                        is_windows,
                        sftp_session,
                        session_manager,
                        session_id,
                        &msg,
                        rt_handle,
                    );
                    None
                }
            }
        }
        AgentBinarySource::BranchBuild { branch } => {
            let arch_suffix = match agent_binary::artifact_name_for_os_arch(
                &setup_config.remote_os,
                &setup_config.remote_arch,
            ) {
                Some(s) => s,
                None => {
                    let msg = format!(
                        "Unsupported remote platform: {} {}",
                        setup_config.remote_os, setup_config.remote_arch
                    );
                    error!("Agent setup: {}", msg);
                    emit_failure(
                        app_handle,
                        agent_id,
                        AgentSetupFailureKind::UnsupportedArchitecture,
                        &msg,
                    );
                    inject_setup_error(
                        is_windows,
                        sftp_session,
                        session_manager,
                        session_id,
                        &msg,
                        rt_handle,
                    );
                    return None;
                }
            };

            emit_step(
                app_handle,
                agent_id,
                plan,
                "download",
                &format!("Downloading branch build ({branch}) from GitHub…"),
            );

            match agent_binary::resolve_branch_build_binary(branch, arch_suffix, |_, _| {}) {
                Ok(path) => {
                    info!("Agent setup: resolved branch binary at {}", path.display());
                    emit_step(
                        app_handle,
                        agent_id,
                        plan,
                        "download",
                        &format!("Branch binary ready ({arch_suffix})"),
                    );
                    Some(path)
                }
                Err(e) => {
                    let msg = format!("Failed to obtain branch build binary: {}", e);
                    error!("Agent setup: {}", msg);
                    emit_failure(app_handle, agent_id, download_failure_kind(&e), &msg);
                    inject_setup_error(
                        is_windows,
                        sftp_session,
                        session_manager,
                        session_id,
                        &msg,
                        rt_handle,
                    );
                    None
                }
            }
        }
        AgentBinarySource::LocalFile { path } => Some(std::path::PathBuf::from(path)),
    }
}

/// Inject commands into the visible terminal session via the SessionManager.
///
/// Uses the raw (non-normalizing) input path: these are internal setup commands
/// targeting a known Unix shell and must be sent byte-exact, independent of the
/// session's configured line ending.
fn inject_commands(
    session_manager: &SessionManager,
    session_id: &str,
    commands: &str,
    rt_handle: &tokio::runtime::Handle,
) {
    if let Err(e) =
        rt_handle.block_on(session_manager.send_input_raw(session_id, commands.as_bytes()))
    {
        error!("Agent setup: failed to inject commands: {}", e);
    }
}

/// Upload a small error script via SFTP and execute it in the terminal.
///
/// This avoids the shell echoing raw `printf` commands.  The user only
/// sees the `sh …/setup.sh` invocation (same pattern as the normal setup
/// flow) followed by the styled error output. The script goes into a fresh
/// private upload dir, never a shared `/tmp` name (#4287).
fn inject_error_script(
    sftp_session: &SshSession,
    session_manager: &SessionManager,
    session_id: &str,
    message: &str,
    rt_handle: &tokio::runtime::Handle,
) {
    let script = generate_error_script(message);
    let staged = agent_install::prepare_posix_upload_dir(sftp_session).and_then(|dir| {
        let path = format!("{dir}/{SETUP_SCRIPT_NAME}");
        upload_bytes_via_sftp(sftp_session, script.as_bytes(), &path)?;
        Ok(dir)
    });
    match staged {
        Ok(dir) => {
            inject_commands(
                session_manager,
                session_id,
                &setup_exec_command(&dir),
                rt_handle,
            );
        }
        Err(e) => {
            // Fallback: inject commands directly if upload fails
            error!("Agent setup: error script upload failed: {}", e);
            inject_error_inline(session_manager, session_id, message, rt_handle);
        }
    }
}

/// The terminal command that runs the setup script staged in `upload_dir`.
///
/// The script removes itself and its private upload dir on exit (`finish`
/// trap), so the visible command is one short line instead of a chain of
/// `rm -f`/`rmdir` the user has to read past (#5822). `upload_dir` was
/// validated by [`agent_install::parse_prepared_upload_dir`], so
/// single-quoting it is safe.
///
/// The script replaces the tab's shell (`exec`), so the session ends when the
/// setup does and its exit code says how it went: 0 installed, non-zero
/// failed. The setup tab reads that exit to show its finished state (#5865)
/// instead of staying open as a plain shell.
fn setup_exec_command(upload_dir: &str) -> String {
    format!("exec sh '{upload_dir}/{SETUP_SCRIPT_NAME}'\n")
}

/// The plain failure lines shared by the error script and its inline
/// fallback: `[error] <reason>`, a blank line, then the one summary line
/// `Agent setup failed: <reason>` (#5822). Returned as a single-quoted
/// `printf '%s\n'` argument list, safe to paste into a POSIX shell.
fn failure_printf(message: &str) -> String {
    // A NUL cannot travel in a shell word; a line break would split the line.
    let one_line = message.replace(['\r', '\n', '\0'], " ");
    let quote = |text: String| posix_quote(&text).unwrap_or_else(|_| "''".to_string());
    let error = quote(format!("[error] {one_line}"));
    let summary = quote(format!("Agent setup failed: {one_line}"));
    format!("printf '%s\\n' {error} '' {summary}\n")
}

/// Inject the plain failure lines directly into the terminal (fallback).
///
/// Used only when SFTP is unavailable (e.g. connection failed).
fn inject_error_inline(
    session_manager: &SessionManager,
    session_id: &str,
    message: &str,
    rt_handle: &tokio::runtime::Handle,
) {
    inject_commands(
        session_manager,
        session_id,
        &failure_printf(message),
        rt_handle,
    );
}

/// Generate a small POSIX error script matching the setup script's `fail()`
/// output. Like the setup script it removes itself and its upload dir on exit,
/// and it exits 1: it ends the tab's shell like the setup script does
/// ([`setup_exec_command`]), so its exit code must say the setup failed.
fn generate_error_script(message: &str) -> String {
    format!(
        "#!/bin/sh\n\
         trap 'rm -f \"$0\"; rmdir \"${{0%/*}}\" 2>/dev/null || true' EXIT\n\
         {}\
         exit 1\n",
        failure_printf(message)
    )
}

/// The bare event for `step`, with none of the optional details.
fn progress_event(agent_id: &str, step: &str, message: &str) -> AgentSetupProgress {
    AgentSetupProgress {
        agent_id: agent_id.to_string(),
        step: step.to_string(),
        message: message.to_string(),
        session_id: None,
        step_index: None,
        step_total: None,
        bytes_sent: None,
        bytes_total: None,
        failure_kind: None,
    }
}

/// The event for an in-flight `step`, numbered within `plan` (#6647).
fn step_event(agent_id: &str, plan: SetupPlan, step: &str, message: &str) -> AgentSetupProgress {
    let position = plan.position(step);
    AgentSetupProgress {
        step_index: position.map(|(index, _)| index),
        step_total: position.map(|(_, total)| total),
        ..progress_event(agent_id, step, message)
    }
}

/// The `upload` step's event with `sent` of `total` bytes (#6647).
fn upload_event(agent_id: &str, plan: SetupPlan, sent: u64, total: u64) -> AgentSetupProgress {
    AgentSetupProgress {
        bytes_sent: Some(sent),
        bytes_total: Some(total),
        ..step_event(agent_id, plan, "upload", "Uploading the agent…")
    }
}

/// The `error` event for a failure of `kind` (#6647).
fn failure_event(agent_id: &str, kind: AgentSetupFailureKind, message: &str) -> AgentSetupProgress {
    AgentSetupProgress {
        failure_kind: Some(kind),
        ..progress_event(agent_id, "error", message)
    }
}

/// Emit a setup progress event to the frontend.
fn emit_progress(app_handle: &AppHandle, agent_id: &str, step: &str, message: &str) {
    emit_event(app_handle, progress_event(agent_id, step, message));
}

/// Emit an in-flight `step`, with its place in `plan`.
fn emit_step(app_handle: &AppHandle, agent_id: &str, plan: SetupPlan, step: &str, message: &str) {
    emit_event(app_handle, step_event(agent_id, plan, step, message));
}

/// Emit how far the binary upload got.
fn emit_upload_progress(
    app_handle: &AppHandle,
    agent_id: &str,
    plan: SetupPlan,
    sent: u64,
    total: u64,
) {
    emit_event(app_handle, upload_event(agent_id, plan, sent, total));
}

/// Emit a setup failure of `kind`; `message` is the raw text.
fn emit_failure(
    app_handle: &AppHandle,
    agent_id: &str,
    kind: AgentSetupFailureKind,
    message: &str,
) {
    emit_event(app_handle, failure_event(agent_id, kind, message));
}

/// [`emit_progress`] for the run of `session_id` only.
fn emit_session_progress(
    app_handle: &AppHandle,
    agent_id: &str,
    session_id: &str,
    step: &str,
    message: &str,
) {
    let event = AgentSetupProgress {
        session_id: Some(session_id.to_string()),
        ..progress_event(agent_id, step, message)
    };
    emit_event(app_handle, event);
}

fn emit_event(app_handle: &AppHandle, event: AgentSetupProgress) {
    if let Err(e) = app_handle.emit("agent-setup-progress", &event) {
        error!("Agent setup: failed to emit progress: {}", e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Regression guard for #837.
    ///
    /// The agent-setup background phase calls SSH/SFTP helpers that use
    /// `tokio::task::block_in_place` + `Handle::current()` internally, which
    /// require a Tokio runtime context on the calling thread. The original code
    /// spawned this phase on a raw `std::thread` (no runtime context), which
    /// aborts the process. This locks in that `spawn_setup_background` runs its
    /// task on a thread that *does* carry a runtime context.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn setup_background_runs_with_runtime_context() {
        let (tx, rx) = std::sync::mpsc::channel();
        spawn_setup_background(move || {
            let _ = tx.send(tokio::runtime::Handle::try_current().is_ok());
        });
        let has_runtime_context = rx.recv().expect("background task should run");
        assert!(
            has_runtime_context,
            "agent-setup background phase must run on a thread with a Tokio \
             runtime context, else the SSH/SFTP block_in_place helpers abort \
             the process (#837)"
        );
    }

    fn setup_config_for(remote_os: &str) -> AgentSetupConfig {
        AgentSetupConfig {
            binary_source: AgentBinarySource::GithubDownload,
            remote_os: remote_os.to_string(),
            remote_arch: "aarch64".to_string(),
            remote_path: None,
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        }
    }

    /// A POSIX setup tab runs a plain `sh`, not the login shell whose startup
    /// question ate the first typed character (#7451); the SFTP config the
    /// setup also connects with is left alone.
    #[test]
    fn a_posix_setup_tab_runs_sh_in_place_of_the_login_shell() {
        let ssh = crate::terminal::backend::SshConfig::default();
        let tab = setup_tab_config(&ssh, &setup_config_for("Linux"));
        assert_eq!(tab.remote_command.as_deref(), Some("exec sh"));
        let settings = serde_json::to_value(&tab).expect("serialize");
        assert_eq!(settings["remoteCommand"], "exec sh");
        assert!(ssh.remote_command.is_none());
        let mac = setup_tab_config(&ssh, &setup_config_for("Darwin"));
        assert_eq!(mac.remote_command.as_deref(), Some("exec sh"));
    }

    /// A Windows setup is typed in PowerShell / cmd.exe syntax, into the
    /// login shell.
    #[test]
    fn a_windows_setup_tab_keeps_the_login_shell() {
        let ssh = crate::terminal::backend::SshConfig::default();
        let tab = setup_tab_config(&ssh, &setup_config_for("Windows"));
        assert!(tab.remote_command.is_none());
        let settings = serde_json::to_value(&tab).expect("serialize");
        assert!(settings.get("remoteCommand").is_none());
    }

    const TEST_UPLOAD_DIR: &str = "/home/me/.config/termihub-agent/updates/upload.Ab12Cd";
    const TEST_BINARY_SRC: &str =
        "/home/me/.config/termihub-agent/updates/upload.Ab12Cd/termihub-agent";

    #[test]
    fn setup_script_installs_from_the_private_upload_dir() {
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.contains(&format!("BINARY_SRC=\"{TEST_BINARY_SRC}\"")));
        assert!(
            !script.contains("/tmp/termihub-agent"),
            "no world-shared /tmp path may remain"
        );
    }

    #[test]
    fn setup_runs_its_script_from_the_private_dir_with_one_short_command() {
        let cmd = setup_exec_command(TEST_UPLOAD_DIR);
        assert_eq!(cmd, format!("exec sh '{TEST_UPLOAD_DIR}/setup.sh'\n"));
        assert!(!cmd.contains("/tmp"));
        // The cleanup moved into the script's exit trap (#5822).
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.contains("trap finish EXIT"));
        assert!(script.contains(r#"rmdir "${0%/*}""#));
    }

    #[test]
    fn generate_setup_script_basic() {
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.starts_with("#!/bin/sh\n"));
        assert!(script.contains("set -e"));
        assert!(script.contains("INSTALL_PATH=\"/usr/local/bin/termihub-agent\""));
        assert!(script.contains("--version"));
        assert!(script.contains("=== termiHub Agent Setup ==="));
        assert!(script
            .contains("Agent $VERSION_LABEL installed at $SHOWN_PATH. You can close this tab."));
        assert!(script.contains("Agent setup failed: ${REASON"));
    }

    #[test]
    fn the_setup_script_never_installs_a_service() {
        // #7662: the "Install as service" option ran the agent as root from a
        // path the login user can write. The setup no longer writes or starts
        // any unit; it only removes the one earlier setups left.
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        for banned in [
            "systemctl enable",
            "systemctl restart",
            "systemctl start",
            "ExecStart=",
            "--listen",
            "WantedBy=",
            "INSTALL_SERVICE",
        ] {
            assert!(
                !script.contains(banned),
                "the setup script contains {banned}"
            );
        }
        assert!(script.contains("remove_legacy_service"));
    }

    #[test]
    fn generate_setup_script_custom_path() {
        let script = generate_setup_script("/opt/termihub/agent", TEST_BINARY_SRC);
        assert!(script.contains("INSTALL_PATH=\"/opt/termihub/agent\""));
        assert!(script.contains("$SUDO mv"));
        assert!(script.contains("$SUDO chmod +x"));
    }

    #[test]
    fn generate_setup_script_sudo_detection() {
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.contains("id -u"));
        assert!(script.contains("command -v sudo"));
        assert!(script.contains("SUDO=\"sudo\""));
        assert!(script.contains("$SUDO mv"));
        assert!(script.contains("$SUDO chmod"));
    }

    #[test]
    fn generate_setup_script_tilde_expansion() {
        let script = generate_setup_script("~/.local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.contains("INSTALL_PATH=\"~/.local/bin/termihub-agent\""));
        assert!(script.contains("$HOME/${INSTALL_PATH#\\~/}"));
    }

    #[test]
    fn generate_setup_script_walks_up_to_existing_ancestor() {
        let script = generate_setup_script("~/.local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(script.contains("CHECK_DIR=$(dirname \"$CHECK_DIR\")"));
        assert!(script.contains("while"));
        assert!(!script.contains("PARENT_DIR=$(dirname \"$TARGET_DIR\")"));
    }

    #[test]
    fn generate_setup_script_no_bashisms() {
        let script = generate_setup_script("/usr/local/bin/termihub-agent", TEST_BINARY_SRC);
        assert!(!script.contains("[["));
        assert!(!script.contains("local "));
        assert!(!script.contains("declare "));
        assert!(!script.contains("#!/bin/bash"));
    }

    #[test]
    fn agent_binary_source_github_serde() {
        let src = AgentBinarySource::GithubDownload;
        let json = serde_json::to_string(&src).unwrap();
        assert!(json.contains("\"type\":\"githubDownload\""), "got: {json}");
        let back: AgentBinarySource = serde_json::from_str(&json).unwrap();
        assert!(matches!(back, AgentBinarySource::GithubDownload));
    }

    #[test]
    fn agent_binary_source_local_file_serde() {
        let src = AgentBinarySource::LocalFile {
            path: "/tmp/agent".to_string(),
        };
        let json = serde_json::to_string(&src).unwrap();
        assert!(json.contains("\"type\":\"localFile\""), "got: {json}");
        assert!(json.contains("/tmp/agent"));
        let back: AgentBinarySource = serde_json::from_str(&json).unwrap();
        match back {
            AgentBinarySource::LocalFile { path } => assert_eq!(path, "/tmp/agent"),
            _ => panic!("expected LocalFile"),
        }
    }

    #[test]
    fn agent_setup_config_github_serde_round_trip() {
        let config = AgentSetupConfig {
            binary_source: AgentBinarySource::GithubDownload,
            remote_os: "Linux".to_string(),
            remote_arch: "aarch64".to_string(),
            remote_path: Some("/opt/agent".to_string()),
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        };
        let json = serde_json::to_string(&config).unwrap();
        let back: AgentSetupConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.remote_os, "Linux");
        assert_eq!(back.remote_arch, "aarch64");
        assert_eq!(back.remote_path, Some("/opt/agent".to_string()));
        assert!(matches!(
            back.binary_source,
            AgentBinarySource::GithubDownload
        ));
    }

    #[test]
    fn agent_setup_config_macos_serde_round_trip() {
        let config = AgentSetupConfig {
            binary_source: AgentBinarySource::GithubDownload,
            remote_os: "Darwin".to_string(),
            remote_arch: "arm64".to_string(),
            remote_path: None,
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        };
        let json = serde_json::to_string(&config).unwrap();
        let back: AgentSetupConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.remote_os, "Darwin");
        assert_eq!(back.remote_arch, "arm64");
    }

    #[test]
    fn agent_setup_config_defaults_remote_os_to_linux() {
        // Old payloads without remoteOs should deserialize with Linux default.
        let json = r#"{"binarySource":{"type":"githubDownload"},"remoteArch":"aarch64","installService":false}"#;
        let back: AgentSetupConfig = serde_json::from_str(json).unwrap();
        assert_eq!(back.remote_os, "Linux");
        assert_eq!(back.remote_arch, "aarch64");
    }

    #[test]
    fn a_saved_install_service_choice_is_read_and_ignored() {
        // #7662: payloads and saved choices from before the option was removed
        // still carry `installService`; they load, and nothing keeps it.
        for value in ["true", "false"] {
            let json = format!(
                r#"{{"binarySource":{{"type":"githubDownload"}},"remoteOs":"Linux","remoteArch":"x86_64","installService":{value}}}"#
            );
            let back: AgentSetupConfig = serde_json::from_str(&json).unwrap();
            assert_eq!(back.remote_os, "Linux");
            let again = serde_json::to_string(&back).unwrap();
            assert!(!again.contains("installService"), "{again}");
        }
    }

    #[test]
    fn agent_setup_config_reads_the_detected_platform_and_override() {
        // Older payloads carry neither: no detected platform, no override.
        let json = r#"{"binarySource":{"type":"githubDownload"},"remoteArch":"x86_64","installService":false}"#;
        let back: AgentSetupConfig = serde_json::from_str(json).unwrap();
        assert!(back.detected_arch.is_none());
        assert!(!back.allow_arch_mismatch);
        let json = r#"{"binarySource":{"type":"githubDownload"},"remoteOs":"Linux","remoteArch":"x86_64","installService":false,"detectedOs":"Linux","detectedArch":"riscv64","allowArchMismatch":true}"#;
        let back: AgentSetupConfig = serde_json::from_str(json).unwrap();
        assert_eq!(back.detected_os.as_deref(), Some("Linux"));
        assert_eq!(back.detected_arch.as_deref(), Some("riscv64"));
        assert!(back.allow_arch_mismatch);
    }

    #[test]
    fn agent_setup_config_local_file_serde_round_trip() {
        let config = AgentSetupConfig {
            binary_source: AgentBinarySource::LocalFile {
                path: "/home/user/termihub-agent".to_string(),
            },
            remote_os: "Linux".to_string(),
            remote_arch: "x86_64".to_string(),
            remote_path: None,
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        };
        let json = serde_json::to_string(&config).unwrap();
        let back: AgentSetupConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.remote_arch, "x86_64");
        assert!(back.remote_path.is_none());
        match back.binary_source {
            AgentBinarySource::LocalFile { path } => {
                assert_eq!(path, "/home/user/termihub-agent")
            }
            _ => panic!("expected LocalFile"),
        }
    }

    #[test]
    fn remote_arch_info_serde() {
        let base =
            "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";
        let info = RemoteArchInfo {
            arch: "aarch64".to_string(),
            os: "Linux".to_string(),
            arch_suffix: Some("linux-arm64".to_string()),
            download_base_url: base.to_string(),
            download_url: Some(format!("{base}linux-arm64")),
            build_branch: None,
            branch_builds_allowed: false,
            dev_channel: None,
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("archSuffix"));
        assert!(json.contains("downloadUrl"));
        assert!(json.contains("downloadBaseUrl"));
        assert!(json.contains("linux-arm64"));
        let back: RemoteArchInfo = serde_json::from_str(&json).unwrap();
        assert_eq!(back.arch, "aarch64");
        assert_eq!(back.arch_suffix, Some("linux-arm64".to_string()));
        assert!(back.download_base_url.ends_with("termihub-agent-"));
    }

    #[test]
    fn remote_arch_info_unsupported_arch_serde() {
        let info = RemoteArchInfo {
            arch: "mips".to_string(),
            os: "Linux".to_string(),
            arch_suffix: None,
            download_base_url:
                "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-"
                    .to_string(),
            download_url: None,
            build_branch: None,
            branch_builds_allowed: false,
            dev_channel: None,
        };
        let json = serde_json::to_string(&info).unwrap();
        let back: RemoteArchInfo = serde_json::from_str(&json).unwrap();
        assert_eq!(back.arch, "mips");
        assert!(back.arch_suffix.is_none());
        assert!(back.download_url.is_none());
        assert!(!back.download_base_url.is_empty());
        assert!(back.build_branch.is_none());
    }

    #[test]
    fn remote_arch_info_with_build_branch_serde() {
        let base =
            "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";
        let info = RemoteArchInfo {
            arch: "x86_64".to_string(),
            os: "Linux".to_string(),
            arch_suffix: Some("linux-x64".to_string()),
            download_base_url: base.to_string(),
            download_url: Some(format!("{base}linux-x64")),
            build_branch: Some("feature/666-my-branch".to_string()),
            branch_builds_allowed: true,
            dev_channel: Some("main".to_string()),
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("buildBranch"));
        assert!(json.contains("feature/666-my-branch"));
        assert!(json.contains("\"devChannel\":\"main\""), "got: {json}");
        let back: RemoteArchInfo = serde_json::from_str(&json).unwrap();
        assert_eq!(back.build_branch.as_deref(), Some("feature/666-my-branch"));
        assert_eq!(back.dev_channel.as_deref(), Some("main"));
    }

    #[test]
    fn agent_binary_source_branch_build_serde() {
        let src = AgentBinarySource::BranchBuild {
            branch: "feature/666-my-branch".to_string(),
        };
        let json = serde_json::to_string(&src).unwrap();
        assert!(json.contains("\"type\":\"branchBuild\""), "got: {json}");
        assert!(json.contains("feature/666-my-branch"));
        let back: AgentBinarySource = serde_json::from_str(&json).unwrap();
        match back {
            AgentBinarySource::BranchBuild { branch } => {
                assert_eq!(branch, "feature/666-my-branch")
            }
            _ => panic!("expected BranchBuild"),
        }
    }

    #[test]
    fn agent_setup_result_serde() {
        let result = AgentSetupResult {
            session_id: "sess-123".to_string(),
        };
        let json = serde_json::to_string(&result).unwrap();
        assert!(json.contains("sessionId"));
        assert!(json.contains("sess-123"));
    }

    fn linux_download_plan() -> SetupPlan {
        SetupPlan::for_config(&AgentSetupConfig {
            binary_source: AgentBinarySource::GithubDownload,
            remote_os: "Linux".to_string(),
            remote_arch: "x86_64".to_string(),
            remote_path: None,
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        })
    }

    #[test]
    fn a_step_event_carries_its_place_and_no_upload_bytes() {
        let event = step_event("a-1", linux_download_plan(), "connect", "Connecting");
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["stepIndex"], 1);
        assert_eq!(json["stepTotal"], 5);
        assert!(json.get("bytesSent").is_none());
        assert!(json.get("failureKind").is_none());
    }

    #[test]
    fn an_upload_event_carries_bytes_sent_and_total() {
        let event = upload_event("a-1", linux_download_plan(), 1_048_576, 8_388_608);
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["step"], "upload");
        assert_eq!(json["stepIndex"], 3);
        assert_eq!(json["bytesSent"], 1_048_576);
        assert_eq!(json["bytesTotal"], 8_388_608);
    }

    #[test]
    fn a_failure_event_names_its_kind_and_keeps_the_raw_text() {
        let event = failure_event(
            "a-1",
            AgentSetupFailureKind::NoWriteAccess,
            "Upload failed: Permission denied",
        );
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["step"], "error");
        assert_eq!(json["failureKind"], "noWriteAccess");
        assert_eq!(json["message"], "Upload failed: Permission denied");
        assert!(json.get("stepIndex").is_none());
    }
}

#[cfg(test)]
#[path = "agent_setup_install_path_tests.rs"]
mod install_path_tests;

#[cfg(test)]
#[path = "agent_setup_output_tests.rs"]
mod output_tests;
