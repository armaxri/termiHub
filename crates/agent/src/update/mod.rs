//! Optional agent-side GitHub self-update (#1355, Approach 1 of the remote-agent
//! update strategy).
//!
//! When enabled via `allow_self_update` (off by default), the agent runs a
//! background 24-hour timer that polls GitHub `releases/latest`, compares the
//! published version against its own `CARGO_PKG_VERSION`, and — when a newer
//! release exists — notifies connected desktops via an
//! [`agent.update_available`](crate::protocol::methods::AGENT_UPDATE_AVAILABLE)
//! notification. When no sessions are active it also downloads and
//! SHA-256-verifies the new binary and stages it for a later apply.
//!
//! The whole feature is gated behind `allow_self_update`: with the flag off the
//! background task is never spawned, so there is zero outbound network activity.
//! Every failure path (no internet, GitHub error, bad checksum) logs a warning
//! and skips the cycle — the agent never crashes because of a self-update check.
//!
//! # Auto-apply on idle (#1401)
//!
//! Once a verified binary is staged, this timer hands it to the shared
//! deferred-apply mechanism (#1352) via
//! [`SessionManager::request_deferred_update`]. Because staging only happens
//! when the agent is already idle, the update is applied immediately
//! (exec-replace via the daemon survive-restart model) — but strictly gated on
//! the connection's [`UpdateStrategy`]: `immediate`/`deferred` auto-apply on
//! idle, whereas `coordinated` stages only and waits for an explicit
//! coordinated apply. Active sessions are never interrupted: if a session
//! opened between the idle check and the apply, `request_deferred_update`
//! re-checks and defers to the last-disconnect hook. A failed apply keeps the
//! pending update so a later cycle can retry.
//!
//! # Test-only hook (#1546)
//!
//! [`TestPendingUpdate`] lets a system test arm a live agent with a
//! `pending_update` and have it announce that update whenever a client attaches,
//! making the desktop banner's deferred (busy) path reachable without the 24h
//! timer or a real GitHub release. Env-gated and inert in production — see
//! [`test_hook`] for the gate, the safety argument, and how it stays clear of
//! the #1551 startup prune.
//!
//! **The hook is compiled OUT of release builds.** It
//! exists only when `debug_assertions` is on (every `cargo test` / dev build) or
//! the `test-hooks` cargo feature is explicitly enabled — the same shape as the
//! #1579 `startup_test_delay` gate in `io/tcp.rs`. A default
//! `cargo build --release` contains neither the hook nor the env lookup that arms
//! it, so the self-update path cannot be redirected at an arbitrary binary via an
//! environment variable on a shipped agent. The transport loops reach the hook
//! only through [`TestUpdateHook`], whose release build is an inert no-op that
//! never touches the environment.

mod apply;
mod build_version;
/// The `.sha256` sidecar gate, shared with the desktop in core (#4365).
use termihub_core::agent_update_checksum as checksum;
mod coordinate;
mod download;
mod github;
#[cfg(unix)]
mod rollback;
mod signature;
mod staged;
use signature::SignaturePolicy;
#[cfg(any(feature = "test-hooks", debug_assertions))]
mod test_hook;
use termihub_core::util::version;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use crate::io::transport::NotificationSender;
use crate::protocol::messages::JsonRpcNotification;
use crate::protocol::methods::{UpdateAvailableNotification, AGENT_UPDATE_AVAILABLE};
use crate::session::manager::SessionManager;
use crate::state::persistence::AgentState;

/// Marks an apply error whose new binary failed its start probe (#7702).
///
/// Attached as context by the swap, so the session manager can tell "this
/// release does not start here" (remember its digest, do not retry it) from a
/// failure worth retrying at the next idle (#1401).
#[derive(Debug, Clone, Copy, thiserror::Error)]
#[error("the updated agent did not start")]
pub struct UpdateDidNotStart;

pub use apply::{
    confine_to_staging, prune_applied_pending_update, should_apply_deferred_update,
    StagingConfinementError, SystemUpdateApplier, UpdateApplier,
};
#[cfg(unix)]
pub use rollback::{cleanup_stale_update_backup, guard_update_boot};

/// Non-Unix: no in-place binary swap, so no backup to clean up.
#[cfg(not(unix))]
pub fn cleanup_stale_update_backup(_exe: &std::path::Path) {}

/// Non-Unix: no in-place binary swap, so no update boot to roll back.
#[cfg(not(unix))]
pub fn guard_update_boot() -> anyhow::Result<()> {
    Ok(())
}
pub use build_version::{check_pin_matches_desktop, VersionPolicyError};
#[cfg(test)]
pub use build_version::{VersionPolicy, MARKER_PREFIX as BUILD_VERSION_MARKER_PREFIX};
pub use coordinate::{coordinate_update, CoordinationOutcome, ACK_TIMEOUT};
pub use github::{current_asset_suffix, DEFAULT_REPO};
pub use signature::UpdateSignatureError;
pub use staged::discard_applied_upload;
#[cfg(any(feature = "test-hooks", debug_assertions))]
pub use test_hook::TestPendingUpdate;

/// Startup seam for the #1546 env-gated deferred-update **test hook**.
///
/// Wraps [`TestPendingUpdate`] so the transport loops (`io/stdio.rs`,
/// `io/tcp.rs`) read identically whether or not the hook is compiled in. When the
/// hook is present (`debug_assertions`, or the `test-hooks` feature) this holds
/// the armed [`TestPendingUpdate`] — or `None` when the env gate is unset — and
/// forwards `seed` / `notify_attached` to it. In a default `--release` build the
/// hook is compiled out entirely: this collapses to the
/// zero-sized no-op below, which never reads the environment.
#[cfg(any(feature = "test-hooks", debug_assertions))]
#[derive(Default)]
pub struct TestUpdateHook(Option<TestPendingUpdate>);

#[cfg(any(feature = "test-hooks", debug_assertions))]
impl TestUpdateHook {
    /// Arm the hook from the environment, mirroring [`TestPendingUpdate::from_env`]
    /// — `None` (a fully inert hook) unless `TERMIHUB_AGENT_TEST_PENDING_UPDATE`
    /// is set to a truthy value.
    pub fn from_env() -> Self {
        let current_exe = std::env::current_exe().ok();
        Self(TestPendingUpdate::from_env().filter(|hook| {
            // #4083: after a real swap this process runs the staged bytes, so
            // re-staging the same update would only re-apply it on every idle.
            let applied = hook.already_applied(current_exe.as_deref());
            if applied {
                tracing::info!(
                    "TEST HOOK: the staged update {} is already the running binary — \
                     standing down",
                    hook.binary_path
                );
            }
            !applied
        }))
    }

    /// Stage the armed pending update into the agent's state. A no-op when the
    /// gate was unset.
    pub async fn seed(&self, session_manager: &SessionManager) {
        if let Some(hook) = self.0.as_ref() {
            hook.seed(session_manager).await;
        }
    }

    /// Announce the armed staged update to a client that just attached. A no-op
    /// when the gate was unset.
    pub fn notify_attached(&self, notification_tx: &NotificationSender, current_version: &str) {
        if let Some(hook) = self.0.as_ref() {
            hook.notify_attached(notification_tx, current_version);
        }
    }
}

/// Release build of [`TestUpdateHook`]: the #1546 test hook is compiled out,
/// so this is a zero-sized, do-nothing stand-in that never consults
/// the environment. Keeping the same surface lets the transport loops stay
/// identical across builds without any `.unwrap()`/`.expect()`.
#[cfg(not(any(feature = "test-hooks", debug_assertions)))]
#[derive(Default)]
pub struct TestUpdateHook;

#[cfg(not(any(feature = "test-hooks", debug_assertions)))]
impl TestUpdateHook {
    /// Production build: the test hook does not exist, so this never reads the
    /// environment and always yields an inert hook (equivalent to the gate being
    /// unset).
    pub fn from_env() -> Self {
        Self
    }

    /// Inert in release — the hook was compiled out.
    pub async fn seed(&self, _session_manager: &SessionManager) {}

    /// Inert in release — the hook was compiled out.
    pub fn notify_attached(&self, _notification_tx: &NotificationSender, _current_version: &str) {}
}

/// Default interval between self-update checks (24 hours).
pub const DEFAULT_CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// Timeout for a single GitHub API / download request.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// How a staged agent self-update is applied once the agent goes idle (#1401).
///
/// Mirrors the desktop-side `RemoteAgentConfig.update_strategy` (#1354). The
/// agent receives its configured value via the `--update-strategy` CLI flag and
/// uses it purely to gate whether a *self-downloaded* update may auto-apply when
/// the last session disconnects. It does not affect desktop-driven redeploys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum UpdateStrategy {
    /// Apply as soon as the agent is idle (the default).
    #[default]
    Immediate,
    /// Broadcast to connected hosts and wait for an explicit coordinated apply.
    /// A staged self-update is recorded but never auto-applied on idle.
    Coordinated,
    /// Apply when the last session disconnects.
    Deferred,
}

impl UpdateStrategy {
    /// Parse the value passed on the `--update-strategy` CLI flag. Unknown or
    /// missing values fall back to [`UpdateStrategy::Immediate`].
    pub fn from_cli(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "coordinated" => Self::Coordinated,
            "deferred" => Self::Deferred,
            _ => Self::Immediate,
        }
    }

    /// Whether a staged self-update may be auto-applied once the agent is idle.
    ///
    /// `immediate` and `deferred` both converge to "apply when no sessions are
    /// active"; `coordinated` waits for an explicit coordinated apply and
    /// must never auto-apply.
    pub fn auto_applies_when_idle(self) -> bool {
        matches!(self, Self::Immediate | Self::Deferred)
    }
}

/// Configuration for the self-update background task.
///
/// Field-level overrides (`api_url`, `asset_suffix`, `staging_dir`) exist so
/// the check cycle can be unit tested against a mock HTTP server and a
/// temporary staging dir. All persisted `update` state (last-check time, staged
/// pending update) is owned by the [`SessionManager`] so the self-update timer
/// and the #1352 deferred-apply path share a single source of truth. Production
/// callers build defaults via [`UpdateConfig::from_env`].
#[derive(Debug, Clone)]
pub struct UpdateConfig {
    /// Master gate — when `false` the background task is never spawned.
    pub allow_self_update: bool,
    /// Delay before the *first* check runs. Zero in production (the first check
    /// fires immediately on spawn); the live-agent integration test
    /// (`crates/agent/tests/self_update_integration.rs`) uses a non-zero value so it can
    /// establish a session before the poll fires. See [`UpdateConfig::from_env`].
    pub initial_delay: Duration,
    /// Interval between checks.
    pub check_interval: Duration,
    /// GitHub `releases/latest` API URL.
    pub api_url: String,
    /// The agent's own version (`CARGO_PKG_VERSION`).
    pub current_version: String,
    /// Published asset suffix for this platform (e.g. `"linux-x64"`), or `None`
    /// on a platform with no published agent binary.
    pub asset_suffix: Option<String>,
    /// Directory a verified update binary is staged into.
    pub staging_dir: PathBuf,
    /// `User-Agent` header sent to the GitHub API (GitHub requires one).
    pub user_agent: String,
    /// Configured update strategy — gates whether a staged self-update
    /// auto-applies on idle (#1401).
    pub update_strategy: UpdateStrategy,
    /// Which signing keys a downloaded binary must be signed by.
    /// Always [`signature::agent_policy`] in production; tests substitute a
    /// strict policy trusting a test key.
    pub signature_policy: SignaturePolicy,
}

impl UpdateConfig {
    /// Build the production configuration for the current agent process.
    ///
    /// Three optional environment variables let an integration test point a
    /// **live** agent at a mock GitHub server without any real network or a
    /// host-arch-specific asset; all three are unset in production, where the
    /// defaults below reproduce the shipping behaviour exactly:
    ///
    /// - `TERMIHUB_AGENT_UPDATE_API_URL` — override the `releases/latest` URL.
    /// - `TERMIHUB_AGENT_UPDATE_ASSET_SUFFIX` — force the published asset suffix
    ///   (e.g. `linux-x64`) regardless of the host architecture, so the mock can
    ///   advertise a downloadable asset the running test binary matches.
    /// - `TERMIHUB_AGENT_UPDATE_INITIAL_DELAY_MS` — delay the first poll so the
    ///   test can open a session first (see [`UpdateConfig::initial_delay`]).
    ///
    /// See `crates/agent/tests/self_update_integration.rs`.
    pub fn from_env(
        allow_self_update: bool,
        update_strategy: UpdateStrategy,
        current_version: &str,
    ) -> Self {
        let api_url = std::env::var("TERMIHUB_AGENT_UPDATE_API_URL")
            .unwrap_or_else(|_| github::releases_latest_url(DEFAULT_REPO));
        let asset_suffix = std::env::var("TERMIHUB_AGENT_UPDATE_ASSET_SUFFIX")
            .ok()
            .or_else(|| current_asset_suffix().map(str::to_string));
        let initial_delay = std::env::var("TERMIHUB_AGENT_UPDATE_INITIAL_DELAY_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or(Duration::ZERO);
        Self {
            allow_self_update,
            initial_delay,
            check_interval: DEFAULT_CHECK_INTERVAL,
            api_url,
            current_version: current_version.to_string(),
            asset_suffix,
            staging_dir: AgentState::config_dir().join("updates"),
            user_agent: format!("termihub-agent/{current_version}"),
            update_strategy,
            signature_policy: signature::agent_policy(),
        }
    }

    /// Path a staged binary for `arch_suffix` would be written to.
    fn staged_binary_path(&self, arch_suffix: &str) -> PathBuf {
        self.staging_dir
            .join(termihub_core::agent_release_asset::agent_release_asset_name(arch_suffix))
    }
}

/// Spawn the background self-update task when enabled.
///
/// A no-op when `allow_self_update` is `false` — nothing is spawned and there is
/// no outbound network activity. Otherwise a Tokio task runs the check
/// immediately and then every [`UpdateConfig::check_interval`] until `shutdown`
/// is triggered.
pub fn spawn_self_update_task(
    config: UpdateConfig,
    session_manager: Arc<SessionManager>,
    notification_tx: NotificationSender,
    shutdown: CancellationToken,
) {
    if !config.allow_self_update {
        debug!("Agent self-update disabled (allow_self_update = false)");
        return;
    }

    info!(
        "Agent self-update enabled — checking GitHub for a newer agent every {}h",
        config.check_interval.as_secs() / 3600
    );

    tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .user_agent(config.user_agent.clone())
            .timeout(HTTP_TIMEOUT)
            .build()
        {
            Ok(client) => client,
            Err(e) => {
                warn!("Could not build HTTP client for self-update; disabling: {e}");
                return;
            }
        };

        // First tick fires after `initial_delay` (zero in production → immediate),
        // then every `check_interval`. The delay lets the integration test open a
        // session before the poll runs, so the never-interrupt guarantee can be
        // exercised deterministically.
        let start = tokio::time::Instant::now() + config.initial_delay;
        let mut interval = tokio::time::interval_at(start, config.check_interval);
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => {
                    debug!("Shutdown signal received, stopping self-update task");
                    break;
                }
                _ = interval.tick() => {
                    if let Err(e) = run_check_once(&config, &client, &session_manager, &notification_tx).await {
                        // run_check_once already logs its own warnings; this is a
                        // defensive backstop so an unexpected error never leaks.
                        warn!("Self-update check failed: {e}");
                    }
                }
            }
        }
    });
}

/// Run a single self-update check cycle.
///
/// Resilient by design: unreachable network, GitHub errors, unparsable
/// versions, unsupported platforms and checksum failures all log a warning and
/// return `Ok(())` so the caller's timer simply retries next cycle. The last
/// poll time is always persisted, even when the poll itself failed.
async fn run_check_once(
    config: &UpdateConfig,
    client: &reqwest::Client,
    session_manager: &Arc<SessionManager>,
    notification_tx: &NotificationSender,
) -> anyhow::Result<()> {
    // Record the attempt up-front so `last_check_time` reflects reality even if
    // the network call below fails. Routed through the SessionManager so the
    // agent's persisted `update` state has a single owner shared with the #1352
    // deferred-apply path (a direct write here would be clobbered by the next
    // session-close persist).
    session_manager
        .record_update_check_time(now_rfc3339())
        .await;

    let release = match github::fetch_latest_release(client, &config.api_url).await {
        Ok(Some(release)) => release,
        Ok(None) => {
            // `releases/latest` 404s while only prereleases exist (#7233):
            // nothing to update to yet, which is expected, not an error.
            info!("Self-update: no stable release published yet, nothing to update to");
            return Ok(());
        }
        Err(e) => {
            // Offline / firewalled / GitHub down — the whole point is to skip
            // cleanly and try again next cycle.
            warn!("Self-update: could not reach GitHub, skipping this cycle: {e:#}");
            return Ok(());
        }
    };

    let newer = match version::is_newer(&release.tag_name, &config.current_version) {
        Ok(newer) => newer,
        Err(e) => {
            warn!("Self-update: could not compare versions, skipping: {e:#}");
            return Ok(());
        }
    };
    if !newer {
        info!(
            "Self-update: agent is up to date (running {}, latest {})",
            config.current_version, release.tag_name
        );
        return Ok(());
    }

    let available_version = version::parse_version(&release.tag_name)
        .map(|v| v.to_string())
        .unwrap_or_else(|_| release.tag_name.clone());
    info!(
        "Self-update: newer agent {} available (running {})",
        available_version, config.current_version
    );

    // Resolve the download for this platform, if one is published.
    let asset_urls = config
        .asset_suffix
        .as_deref()
        .and_then(|suffix| release.asset_urls_for(suffix));

    // A release whose binary did not start here is neither announced nor
    // staged again (#7702).
    if is_rolled_back_release(client, session_manager, asset_urls.as_ref()).await {
        warn!(
            "Self-update: not offering agent {available_version}: this release did not start \
             on this host and was rolled back"
        );
        return Ok(());
    }

    // When idle and we have a downloadable asset, stage a verified binary.
    let active_sessions = session_manager.active_count().await;
    // The staged binary path together with the SHA-256 digest and signature the
    // download path verified it against — threaded to the apply path so the
    // staged bytes are re-verified before the swap.
    let mut staged_binary: Option<(String, download::VerifiedDownload)> = None;
    if active_sessions == 0 {
        if let (Some(suffix), Some(urls)) = (config.asset_suffix.as_deref(), asset_urls.as_ref()) {
            let dest = config.staged_binary_path(suffix);
            match download::download_and_verify(client, urls, &dest, &config.signature_policy).await
            {
                Ok(verified)
                    if session_manager
                        .is_rolled_back_update(&verified.sha256)
                        .await =>
                {
                    download::discard(&dest).await;
                    warn!(
                        "Self-update: not offering agent {available_version}: this release did \
                         not start on this host and was rolled back"
                    );
                    return Ok(());
                }
                Ok(verified) => {
                    staged_binary = Some((dest.to_string_lossy().into_owned(), verified));
                    info!(
                        "Self-update: staged verified agent {} at {}",
                        available_version,
                        dest.display()
                    );
                }
                Err(e) => {
                    warn!("Self-update: download/verify failed, skipping: {e:#}");
                }
            }
        } else {
            warn!(
                "Self-update: no published agent binary for this platform ({:?}); \
                 notifying only",
                config.asset_suffix
            );
        }
    } else {
        debug!(
            "Self-update: {active_sessions} active session(s) — notifying connected hosts \
             instead of self-applying"
        );
    }

    // Notify BEFORE applying: a successful Unix apply re-execs the process and
    // never returns, so connected desktops must be told about the update
    // lifecycle first.
    notify_update_available(
        notification_tx,
        &config.current_version,
        &available_version,
        asset_urls.map(|u| u.binary_url),
        staged_binary.is_some(),
    );

    // Hand a freshly staged binary to the shared #1352 deferred-apply mechanism
    // (#1401). `allow_self_update` is already implied — this task is never
    // spawned when it is off. The update strategy decides whether to auto-apply
    // on idle now, or merely record the staged update for a later coordinated
    // apply. Because we are idle, an eligible strategy applies immediately via
    // exec-replace; if a session raced in, `request_deferred_update` re-checks
    // and defers to the last-disconnect hook so active sessions are never cut.
    if let Some((binary_path, verified)) = staged_binary {
        if config.update_strategy.auto_applies_when_idle() {
            match session_manager
                .request_deferred_update(
                    Some(binary_path),
                    Some(available_version.clone()),
                    Some(verified.sha256),
                    verified.signature,
                    // Self-update only ever stages a newer release: no pin.
                    None,
                )
                .await
            {
                Ok(outcome) => info!(
                    "Self-update: staged agent {} handed to deferred-apply ({outcome:?})",
                    available_version
                ),
                // The pending update is retained on failure (see
                // `SessionManager::apply_pending_update`) so a later idle cycle
                // can retry.
                Err(e) => warn!(
                    "Self-update: applying staged agent {} failed, keeping it staged for \
                     retry: {e}",
                    available_version
                ),
            }
        } else {
            session_manager
                .stage_pending_update(
                    binary_path,
                    available_version.clone(),
                    Some(verified.sha256),
                    verified.signature,
                )
                .await;
            info!(
                "Self-update: staged agent {} recorded; awaiting coordinated apply \
                 (update_strategy = coordinated)",
                available_version
            );
        }
    }

    Ok(())
}

/// Whether the release behind `urls` was rolled back on this host (#7702),
/// judged by the digest its `.sha256` sidecar publishes. The sidecar is only
/// fetched when some release was rolled back; a fetch failure counts as "not
/// rolled back", and the download path re-checks the verified digest.
async fn is_rolled_back_release(
    client: &reqwest::Client,
    session_manager: &SessionManager,
    urls: Option<&github::AssetUrls>,
) -> bool {
    if !session_manager.has_rolled_back_updates().await {
        return false;
    }
    let Some(checksum_url) = urls.and_then(|u| u.checksum_url.as_deref()) else {
        return false;
    };
    match download::fetch_published_sha256(client, checksum_url).await {
        Ok(digest) => session_manager.is_rolled_back_update(&digest).await,
        Err(e) => {
            debug!("Self-update: could not read the published digest: {e:#}");
            false
        }
    }
}

/// Emit an `agent.update_available` notification to connected desktops.
///
/// Best-effort: a closed channel (no client currently attached) is logged at
/// debug and ignored — the persisted state and the next cycle cover that case.
fn notify_update_available(
    notification_tx: &NotificationSender,
    current_version: &str,
    available_version: &str,
    download_url: Option<String>,
    staged: bool,
) {
    let payload = UpdateAvailableNotification {
        current_version: current_version.to_string(),
        available_version: available_version.to_string(),
        download_url,
        staged,
    };
    let params = match serde_json::to_value(&payload) {
        Ok(params) => params,
        Err(e) => {
            warn!("Self-update: failed to serialize update notification: {e}");
            return;
        }
    };
    let notification = JsonRpcNotification::new(AGENT_UPDATE_AVAILABLE, params);
    if let Err(e) = notification_tx.send(notification) {
        debug!("Self-update: no client attached to receive update notification ({e})");
    }
}

/// Current UTC time as an RFC 3339 string.
fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::messages::JsonRpcNotification;
    use crate::session::manager::{SessionManager, SystemDaemonLauncher};
    use crate::state::persistence::PendingUpdate;
    use crate::update::signature::test_support::{sign_digest, test_signing_key};
    use std::sync::Mutex as StdMutex;
    use tokio::sync::mpsc;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const SHA256_OF_ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    /// [`UpdateApplier`] that records apply calls (returning success) instead of
    /// swapping the binary + re-execing, so the auto-apply path can be tested
    /// without replacing the test process.
    struct RecordingApplier {
        applied: Arc<StdMutex<Vec<PendingUpdate>>>,
    }

    impl UpdateApplier for RecordingApplier {
        fn apply(&self, pending: &PendingUpdate) -> anyhow::Result<()> {
            self.applied
                .lock()
                .expect("recording lock")
                .push(pending.clone());
            Ok(())
        }
    }

    /// [`UpdateApplier`] that always fails, to exercise the retain-on-failure
    /// path (the pending update must survive so a later cycle can retry).
    struct FailingApplier {
        attempts: Arc<StdMutex<Vec<PendingUpdate>>>,
    }

    impl UpdateApplier for FailingApplier {
        fn apply(&self, pending: &PendingUpdate) -> anyhow::Result<()> {
            self.attempts
                .lock()
                .expect("attempts lock")
                .push(pending.clone());
            anyhow::bail!("simulated apply failure")
        }
    }

    fn test_config(
        api_url: String,
        staging_dir: PathBuf,
        update_strategy: UpdateStrategy,
    ) -> UpdateConfig {
        UpdateConfig {
            allow_self_update: true,
            initial_delay: Duration::ZERO,
            check_interval: DEFAULT_CHECK_INTERVAL,
            api_url,
            current_version: "0.2.1".to_string(),
            asset_suffix: Some("linux-x64".to_string()),
            staging_dir,
            user_agent: "termihub-agent/test".to_string(),
            update_strategy,
            signature_policy: SignaturePolicy::for_build_version("0.2.1"),
        }
    }

    /// Seed of the test release key [`signing_config`] trusts.
    const TEST_KEY_SEED: u8 = 11;

    /// A config whose download policy is the strict, release-build rule
    /// trusting the test release key.
    fn signing_config(api_url: String, staging_dir: PathBuf) -> UpdateConfig {
        UpdateConfig {
            signature_policy: SignaturePolicy::strict(vec![
                test_signing_key(TEST_KEY_SEED).verifying_key()
            ]),
            ..test_config(api_url, staging_dir, UpdateStrategy::Deferred)
        }
    }

    /// [`UpdateApplier`] that records applies and enforces the same strict
    /// test-key policy as [`signing_config`] at staging time.
    struct StrictRecordingApplier {
        applied: Arc<StdMutex<Vec<PendingUpdate>>>,
    }

    impl UpdateApplier for StrictRecordingApplier {
        fn apply(&self, pending: &PendingUpdate) -> anyhow::Result<()> {
            self.applied
                .lock()
                .expect("recording lock")
                .push(pending.clone());
            Ok(())
        }

        fn check_signature(
            &self,
            digest_hex: &str,
            signature: Option<&str>,
        ) -> Result<(), UpdateSignatureError> {
            SignaturePolicy::strict(vec![test_signing_key(TEST_KEY_SEED).verifying_key()])
                .verify(digest_hex, signature)
                .map(|_| ())
        }
    }

    /// Build a session manager over an isolated `state.json` and injected
    /// [`UpdateApplier`], so the self-update timer's state writes and apply calls
    /// are observable without touching the real state or re-execing.
    fn test_session_manager(
        state_path: PathBuf,
        applier: Arc<dyn UpdateApplier>,
    ) -> Arc<SessionManager> {
        let (tx, _rx) = mpsc::unbounded_channel();
        let registry = Arc::new(crate::registry::build_registry());
        Arc::new(SessionManager::with_test_deps(
            tx,
            registry,
            Arc::new(SystemDaemonLauncher),
            state_path,
            applier,
        ))
    }

    fn recording_manager(
        state_path: PathBuf,
    ) -> (Arc<SessionManager>, Arc<StdMutex<Vec<PendingUpdate>>>) {
        let applied = Arc::new(StdMutex::new(Vec::new()));
        let mgr = test_session_manager(
            state_path,
            Arc::new(RecordingApplier {
                applied: applied.clone(),
            }),
        );
        (mgr, applied)
    }

    fn try_recv(
        rx: &mut mpsc::UnboundedReceiver<JsonRpcNotification>,
    ) -> Option<JsonRpcNotification> {
        rx.try_recv().ok()
    }

    /// Mount a `releases/latest` response advertising v0.3.0 with a binary +
    /// checksum asset served by the same mock server (SHA-256 of `b"abc"`).
    async fn mount_update_release(server: &MockServer) {
        mount_update_release_with(server, None).await;
    }

    /// Like [`mount_update_release`], additionally publishing `signature` as the
    /// `.sig` sidecar asset when given.
    async fn mount_update_release_with(server: &MockServer, signature: Option<String>) {
        let sig_asset = if signature.is_some() {
            format!(
                r#",{{"name":"termihub-agent-linux-x64.sig","browser_download_url":"{}/bin.sig"}}"#,
                server.uri()
            )
        } else {
            String::new()
        };
        let body = format!(
            r#"{{"tag_name":"v0.3.0","assets":[
                {{"name":"termihub-agent-linux-x64","browser_download_url":"{base}/bin"}},
                {{"name":"termihub-agent-linux-x64.sha256","browser_download_url":"{base}/bin.sha256"}}{sig_asset}
            ]}}"#,
            base = server.uri()
        );
        if let Some(sig) = signature {
            Mock::given(method("GET"))
                .and(path("/bin.sig"))
                .respond_with(ResponseTemplate::new(200).set_body_string(sig))
                .mount(server)
                .await;
        }
        Mock::given(method("GET"))
            .and(path("/releases/latest"))
            .respond_with(ResponseTemplate::new(200).set_body_string(body))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/bin"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"abc".to_vec()))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/bin.sha256"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(format!("{SHA256_OF_ABC}  termihub-agent-linux-x64\n")),
            )
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn offline_skips_cleanly_and_records_last_check() {
        // An unreachable API URL simulates no internet / firewall.
        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let config = test_config(
            "http://127.0.0.1:1/repos/x/y/releases/latest".to_string(),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(500))
            .build()
            .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();

        // Must not error despite the network being unreachable.
        run_check_once(&config, &client, &mgr, &tx).await.unwrap();

        // No notification emitted, but the attempt was recorded and nothing applied.
        assert!(try_recv(&mut rx).is_none());
        assert!(applied.lock().unwrap().is_empty());
        let state = AgentState::load_from(&state_path);
        assert!(state.update.last_check_time.is_some());
        assert!(state.update.pending_update.is_none());
    }

    #[tokio::test]
    async fn no_stable_release_404_skips_quietly_and_records_last_check() {
        // `releases/latest` 404s while only prereleases are published (#7233).
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/releases/latest"))
            .respond_with(ResponseTemplate::new(404).set_body_string(r#"{"message":"Not Found"}"#))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert!(try_recv(&mut rx).is_none(), "no release -> no notification");
        assert!(applied.lock().unwrap().is_empty());
        let state = AgentState::load_from(&state_path);
        assert!(state.update.last_check_time.is_some());
        assert!(state.update.pending_update.is_none());
    }

    #[tokio::test]
    async fn up_to_date_does_not_notify() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/releases/latest"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(r#"{"tag_name":"v0.2.1","assets":[]}"#),
            )
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        let (mgr, _applied) = recording_manager(tmp.path().join("state.json"));
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert!(try_recv(&mut rx).is_none(), "no update -> no notification");
    }

    #[tokio::test]
    async fn newer_with_active_sessions_notifies_without_staging() {
        let server = MockServer::start().await;
        let body = r#"{"tag_name":"v0.3.0","assets":[
            {"name":"termihub-agent-linux-x64","browser_download_url":"https://example.test/bin"},
            {"name":"termihub-agent-linux-x64.sha256","browser_download_url":"https://example.test/bin.sha256"}
        ]}"#;
        Mock::given(method("GET"))
            .and(path("/releases/latest"))
            .respond_with(ResponseTemplate::new(200).set_body_string(body))
            .mount(&server)
            .await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        // Two active sessions -> notify only, never download or apply.
        mgr.create_stub_session("stub", "A".to_string(), serde_json::json!({}))
            .await
            .unwrap();
        mgr.create_stub_session("stub", "B".to_string(), serde_json::json!({}))
            .await
            .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        let notif = try_recv(&mut rx).expect("update notification emitted");
        assert_eq!(notif.method, AGENT_UPDATE_AVAILABLE);
        assert_eq!(notif.params["availableVersion"], "0.3.0");
        assert_eq!(notif.params["staged"], false);
        // Nothing staged or applied with sessions active.
        assert!(applied.lock().unwrap().is_empty());
        let state = AgentState::load_from(&state_path);
        assert!(state.update.pending_update.is_none());
    }

    #[tokio::test]
    async fn newer_when_idle_stages_and_auto_applies() {
        // apply-on-idle transition: idle + eligible strategy -> the staged,
        // verified binary is applied and the pending update is cleared (#1401).
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let staging_dir = tmp.path().join("updates");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            staging_dir.clone(),
            UpdateStrategy::Deferred,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        let staged_path = staging_dir.join("termihub-agent-linux-x64");
        assert_eq!(std::fs::read(&staged_path).unwrap(), b"abc");

        // Notification emitted before the apply so desktops see the lifecycle.
        let notif = try_recv(&mut rx).expect("update notification emitted");
        assert_eq!(notif.params["availableVersion"], "0.3.0");
        assert_eq!(notif.params["staged"], true);

        // The staged binary was applied (idle) and the pending update cleared.
        {
            let log = applied.lock().unwrap();
            assert_eq!(log.len(), 1, "staged self-update applied exactly once");
            assert_eq!(log[0].version, "0.3.0");
            // The digest the download path verified is carried onto the
            // pending update handed to apply (SHA-256 of the served `b"abc"`).
            assert_eq!(log[0].expected_sha256.as_deref(), Some(SHA256_OF_ABC));
            // The staged path is confined + canonicalized before being recorded,
            // so compare against the canonical form of the staging path.
            assert_eq!(
                log[0].binary_path,
                std::fs::canonicalize(&staged_path)
                    .unwrap()
                    .to_string_lossy()
            );
        }
        assert!(
            mgr.pending_update_for_test().await.is_none(),
            "successful apply clears pending_update"
        );
    }

    #[tokio::test]
    async fn newer_when_idle_coordinated_stages_without_applying() {
        // A coordinated strategy stages + notifies but must NOT auto-apply; the
        // pending update is recorded for a later coordinated apply (#1401).
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let staging_dir = tmp.path().join("updates");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            staging_dir.clone(),
            UpdateStrategy::Coordinated,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        let notif = try_recv(&mut rx).expect("update notification emitted");
        assert_eq!(notif.params["staged"], true);
        // Never applied under a coordinated strategy...
        assert!(
            applied.lock().unwrap().is_empty(),
            "coordinated strategy must not auto-apply on idle"
        );
        // ...but the staged update is recorded for a later coordinated apply.
        let pending = mgr
            .pending_update_for_test()
            .await
            .expect("coordinated strategy records the staged update");
        assert_eq!(pending.version, "0.3.0");
        assert_eq!(
            pending.binary_path,
            staging_dir
                .join("termihub-agent-linux-x64")
                .to_string_lossy()
        );
        // The verified digest is recorded for the later coordinated apply.
        assert_eq!(pending.expected_sha256.as_deref(), Some(SHA256_OF_ABC));
    }

    #[tokio::test]
    async fn newer_when_idle_failed_apply_keeps_pending() {
        // state-clearing: a FAILED apply must KEEP the pending update so a later
        // cycle can retry (#1401).
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let staging_dir = tmp.path().join("updates");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            staging_dir.clone(),
            UpdateStrategy::Immediate,
        );
        let attempts = Arc::new(StdMutex::new(Vec::new()));
        let mgr = test_session_manager(
            state_path.clone(),
            Arc::new(FailingApplier {
                attempts: attempts.clone(),
            }),
        );
        let (tx, _rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert_eq!(attempts.lock().unwrap().len(), 1, "apply was attempted");
        let pending = mgr
            .pending_update_for_test()
            .await
            .expect("failed apply keeps pending_update for retry");
        assert_eq!(pending.version, "0.3.0");
        // Persisted too, so a later agent run still sees it.
        assert!(AgentState::load_from(&state_path)
            .update
            .pending_update
            .is_some());
    }

    /// Record `sha256` as a release that was rolled back on this host (#7702).
    fn mark_rolled_back(state_path: &std::path::Path, sha256: &str, version: &str) {
        AgentState::mutate_locked(state_path, |s| {
            s.update
                .record_rolled_back(sha256, version, "2026-12-15T00:00:00Z".to_string());
        });
    }

    #[tokio::test]
    async fn a_rolled_back_release_is_not_restaged_by_the_poll() {
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        let staging_dir = tmp.path().join("updates");
        mark_rolled_back(&state_path, SHA256_OF_ABC, "0.3.0");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            staging_dir.clone(),
            UpdateStrategy::Deferred,
        );
        let (mgr, applied) = recording_manager(state_path.clone());
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert!(
            applied.lock().unwrap().is_empty(),
            "a release that was rolled back is not applied again"
        );
        assert!(mgr.pending_update_for_test().await.is_none());
        assert!(
            !staging_dir.join("termihub-agent-linux-x64").exists(),
            "the rolled-back binary is not downloaded again"
        );
        assert!(
            try_recv(&mut rx).is_none(),
            "agent.update_available is not re-sent for a rolled-back release"
        );
    }

    #[tokio::test]
    async fn a_rolled_back_release_is_not_announced_while_busy() {
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        mark_rolled_back(&state_path, SHA256_OF_ABC, "0.3.0");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        let (mgr, _applied) = recording_manager(state_path);
        mgr.create_stub_session("stub", "A".to_string(), serde_json::json!({}))
            .await
            .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert!(try_recv(&mut rx).is_none());
    }

    #[tokio::test]
    async fn a_newer_release_is_staged_after_a_rollback() {
        // An older release (another digest) was rolled back; v0.3.0 is new.
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let state_path = tmp.path().join("state.json");
        mark_rolled_back(&state_path, &"0".repeat(64), "0.2.9");
        let config = test_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
            UpdateStrategy::Deferred,
        );
        let (mgr, applied) = recording_manager(state_path);
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        assert!(try_recv(&mut rx).is_some(), "the new release is announced");
        let log = applied.lock().unwrap();
        assert_eq!(log.len(), 1, "the new release is applied");
        assert_eq!(log[0].expected_sha256.as_deref(), Some(SHA256_OF_ABC));
    }

    #[test]
    fn spawn_is_noop_when_disabled() {
        // With the gate off, spawn returns without creating a task or client.
        // (Smoke test: it must not panic and must not require a runtime.)
        let tmp = tempfile::tempdir().unwrap();
        let mut config = test_config(
            "http://127.0.0.1:1/".to_string(),
            tmp.path().join("updates"),
            UpdateStrategy::Immediate,
        );
        config.allow_self_update = false;
        // Build the pieces spawn needs without a running check.
        let (tx, _rx) = mpsc::unbounded_channel();
        let registry = std::sync::Arc::new(crate::registry::build_registry());
        let session_manager = std::sync::Arc::new(SessionManager::new(tx.clone(), registry));
        spawn_self_update_task(config, session_manager, tx, CancellationToken::new());
    }

    // ── Signed releases (#3213) ──────────────────────────────────────────

    #[tokio::test]
    async fn signed_release_threads_the_signature_to_apply() {
        let server = MockServer::start().await;
        let sig = sign_digest(&test_signing_key(TEST_KEY_SEED), SHA256_OF_ABC);
        mount_update_release_with(&server, Some(sig.clone())).await;

        let tmp = tempfile::tempdir().unwrap();
        let config = signing_config(
            format!("{}/releases/latest", server.uri()),
            tmp.path().join("updates"),
        );
        let applied = Arc::new(StdMutex::new(Vec::new()));
        let mgr = test_session_manager(
            tmp.path().join("state.json"),
            Arc::new(StrictRecordingApplier {
                applied: applied.clone(),
            }),
        );
        let (tx, _rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        let log = applied.lock().unwrap();
        assert_eq!(log.len(), 1, "a validly signed release is applied");
        assert_eq!(log[0].signature.as_deref(), Some(sig.as_str()));
        assert_eq!(log[0].expected_sha256.as_deref(), Some(SHA256_OF_ABC));
    }

    #[tokio::test]
    async fn unsigned_release_is_never_staged_under_the_release_policy() {
        let server = MockServer::start().await;
        mount_update_release(&server).await;

        let tmp = tempfile::tempdir().unwrap();
        let staging_dir = tmp.path().join("updates");
        let config = signing_config(
            format!("{}/releases/latest", server.uri()),
            staging_dir.clone(),
        );
        let (mgr, applied) = recording_manager(tmp.path().join("state.json"));
        let (tx, mut rx) = mpsc::unbounded_channel();

        run_check_once(&config, &reqwest::Client::new(), &mgr, &tx)
            .await
            .unwrap();

        // The update is still announced, but nothing was staged or applied.
        let notif = try_recv(&mut rx).expect("update notification emitted");
        assert_eq!(notif.params["staged"], false);
        assert!(applied.lock().unwrap().is_empty());
        assert!(mgr.pending_update_for_test().await.is_none());
        assert!(!staging_dir.join("termihub-agent-linux-x64").exists());
    }
}
