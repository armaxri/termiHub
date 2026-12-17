//! Clearing the "unverified agent" mark (#7776) after every update that
//! installs a signature-verified agent (#7810).
//!
//! Three update paths replace the agent:
//!
//! - **A desktop update that installs right away** (`Deployed { success: true }`
//!   or `Coordinated { applied: true }`) clears the mark when a trusted key
//!   verified the bytes it pushed. A dev build may push an unsigned dev agent;
//!   that keeps the mark.
//! - **A coordinated update the agent defers** until its sessions close
//!   (`Coordinated { applied: false }`) clears it later: the desktop remembers
//!   the version the verified push installs and clears the mark when the agent
//!   next connects running that version.
//! - **The agent's own self-update** verifies the release signature itself
//!   (`crates/agent/src/update/download.rs`) before it reports the update as
//!   staged. The desktop remembers the staged version the same way and clears
//!   the mark when the agent connects running it.
//!
//! The remembered versions live in memory: after a desktop restart a deferred
//! update that applies later keeps the mark until a verified setup or update.
//! That errs toward showing the badge, never toward hiding it.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use serde_json::Value;
use tauri::{AppHandle, Runtime};
use termihub_core::protocol::methods::UpdateAvailableNotification;
use tracing::debug;

use crate::terminal::agent_deploy::AgentDeployResult;

/// What a desktop update means for the agent's unverified-agent mark.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UpdateTrust {
    /// A verified agent replaced the old one: clear the mark now.
    Clear,
    /// The agent staged a verified update it applies later: clear the mark
    /// once it connects running this version.
    ClearOnceRunning(String),
    /// Nothing verified was installed: keep the mark as it is.
    Keep,
}

/// Decide what a finished desktop update means for the mark: `version` is the
/// version the update installs (this desktop's), `signature_verified` whether a
/// trusted key verified the pushed bytes.
pub(crate) fn update_trust(
    result: &AgentDeployResult,
    signature_verified: bool,
    version: &str,
) -> UpdateTrust {
    if !signature_verified {
        return UpdateTrust::Keep;
    }
    match result {
        AgentDeployResult::Deployed { success: true, .. }
        | AgentDeployResult::Coordinated { applied: true, .. } => UpdateTrust::Clear,
        AgentDeployResult::Coordinated { applied: false, .. } => {
            UpdateTrust::ClearOnceRunning(version.to_string())
        }
        _ => UpdateTrust::Keep,
    }
}

/// Whether a desktop update replaced the running agent binary: a deploy whose
/// binary runs, or a coordinated push the agent applied.
pub(crate) fn update_replaced_agent(result: &AgentDeployResult) -> bool {
    matches!(
        result,
        AgentDeployResult::Deployed { success: true, .. }
            | AgentDeployResult::Coordinated { applied: true, .. }
    )
}

/// The version the agent's self-update staged after verifying it, from an
/// `agent.update_available` notice; `None` when it only found a newer
/// version, or the notice is malformed.
pub(crate) fn staged_self_update_version(params: &Value) -> Option<String> {
    let notice: UpdateAvailableNotification = serde_json::from_value(params.clone()).ok()?;
    notice.staged.then_some(notice.available_version)
}

/// A version string as both sides report it: trimmed, without a leading `v`
/// (a release tag) and without trailing annotations (`0.1.0 (branch: main)`).
fn normalized_version(version: &str) -> &str {
    let token = version.split_whitespace().next().unwrap_or("");
    token.strip_prefix('v').unwrap_or(token)
}

/// Verified updates waiting to apply, per agent: the version the agent runs
/// once it applied one.
#[derive(Debug, Default)]
pub(crate) struct PendingVerifiedUpdates {
    by_agent: Mutex<HashMap<String, String>>,
}

impl PendingVerifiedUpdates {
    /// Remember that `agent_id` will run the verified `version` once it applies
    /// the update it staged. Replaces an earlier pending version.
    pub(crate) fn expect(&self, agent_id: &str, version: &str) {
        self.lock().insert(
            agent_id.to_string(),
            normalized_version(version).to_string(),
        );
    }

    /// Forget the pending update of `agent_id`: another install replaced or
    /// will replace the agent.
    pub(crate) fn forget(&self, agent_id: &str) {
        self.lock().remove(agent_id);
    }

    /// Whether `agent_id`, now running `running_version`, applied the verified
    /// update it staged. A match is consumed; another version keeps waiting
    /// (the agent may not have applied it yet).
    pub(crate) fn take_if_applied(&self, agent_id: &str, running_version: &str) -> bool {
        let mut pending = self.lock();
        let applied = pending
            .get(agent_id)
            .is_some_and(|v| v == normalized_version(running_version));
        if applied {
            pending.remove(agent_id);
        }
        applied
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.by_agent.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The desktop's pending verified updates.
static PENDING: LazyLock<PendingVerifiedUpdates> = LazyLock::new(PendingVerifiedUpdates::default);

/// Apply a finished desktop update to the agent's mark. Any update that
/// replaced the agent supersedes a pending one.
pub(crate) fn after_desktop_update<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    result: &AgentDeployResult,
    signature_verified: bool,
) {
    if update_replaced_agent(result) {
        PENDING.forget(agent_id);
    }
    match update_trust(result, signature_verified, env!("CARGO_PKG_VERSION")) {
        UpdateTrust::Clear => {
            crate::commands::connection::record_agent_install_trust(app, agent_id, false);
        }
        UpdateTrust::ClearOnceRunning(version) => {
            debug!(
                agent_id,
                version, "Verified update staged; clearing the mark once it runs"
            );
            PENDING.expect(agent_id, &version);
        }
        UpdateTrust::Keep => {}
    }
}

/// An agent setup installed a new binary: a pending update no longer says
/// anything about what the agent runs.
pub(crate) fn after_install(agent_id: &str) {
    PENDING.forget(agent_id);
}

/// Record an `agent.update_available` notice: a staged self-update was
/// verified by the agent, so the mark clears once the agent runs it.
pub(crate) fn note_update_available(agent_id: &str, params: &Value) {
    if let Some(version) = staged_self_update_version(params) {
        debug!(agent_id, version, "Agent staged a verified self-update");
        PENDING.expect(agent_id, &version);
    }
}

/// The agent connected running `agent_version`: clear the mark when that is
/// the verified update it staged.
pub(crate) fn on_agent_connected<R: Runtime>(
    app: &AppHandle<R>,
    agent_id: &str,
    agent_version: &str,
) {
    if PENDING.take_if_applied(agent_id, agent_version) {
        crate::commands::connection::record_agent_install_trust(app, agent_id, false);
    }
}

#[cfg(test)]
#[path = "agent_update_trust_tests.rs"]
mod tests;
