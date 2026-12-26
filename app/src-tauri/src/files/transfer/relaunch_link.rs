//! Transfers that follow their session's reconnect (#9131).
//!
//! A transfer whose link drops mid-copy used to spend its three automatic
//! retries in about three seconds and fail, whatever its session did: the
//! session's own reconnect takes longer, so the transfer was already dead when
//! the session came back, and nothing resumed it.
//!
//! Now a session transfer (SFTP or FTP, [`RelaunchPlan::Session`]) whose last
//! attempt failed for a lost connection, while its session is gone and its tab
//! can still bring it back (reconnecting, or dropped with Reconnect offered),
//! is **parked** instead of failed:
//!
//! - its row is paused with the reason "Waiting for the connection to come
//!   back", keeping the `connection_lost` cause, and its persisted record and
//!   resume offset are kept ([`park_if_waiting`]);
//! - it goes on the `relaunch_auto` wait list for that tab
//!   ([`WaitFor::SessionLink`](super::relaunch_auto));
//! - a link watch reads the tab's session lifecycle, the one the terminal's
//!   reconnect strip and the file browser's lost-link line read, until it
//!   settles ([`link_verdict`]):
//!   - the tab's session is back (an automatic reconnect or the user's
//!     Reconnect): the record is pointed at the new session and resumed from
//!     its checkpoint through the normal relaunch;
//!   - the session is given up (its reconnect loop gave up, the user
//!     disconnected, the session is lost or the tab closed): the row fails
//!     with "The connection was lost and the session did not come back".
//!
//! A transfer the user resumes, pauses or cancels leaves the list, and the
//! watch then leaves it alone.

use std::time::Duration;

use tauri::{AppHandle, Manager};
use termihub_core::backends::ssh::unattended::run_unattended;
use tracing::debug;

use super::persist::PersistedTransfer;
use super::persist_manager::TransferPersistenceManager;
use super::registry::TransferRegistry;
use super::relaunch::{plan_from_record, RelaunchPlan};
use super::relaunch_auto::CredentialWaits;
use super::{TransferPhase, TransferProgress, TransferSide, TransferStateTag};
use crate::session::manager::SessionManager;
use crate::session_projection::store::{
    EndReason, SessionLifecycle, SessionLifecycleStore, SessionStatus,
};

/// The typed cause of a lost connection, as the wire carries it.
pub(crate) const CONNECTION_LOST: &str = "connection_lost";

/// The paused row's reason while its session is down. The frontend words it
/// with the host ("Waiting for build.example.com to reconnect").
pub(crate) const LINK_WAIT_REASON: &str = "Waiting for the connection to come back";

/// The failed row's reason once its session is given up.
pub(crate) const LINK_GAVE_UP_REASON: &str =
    "The connection was lost and the session did not come back";

/// How often the link watch reads the tab's lifecycle.
const LINK_POLL: Duration = Duration::from_millis(500);

/// What the tab's session lifecycle says about a transfer waiting for the
/// dropped session `dropped`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LinkVerdict {
    /// The session is still down and may come back: keep waiting.
    Wait,
    /// The tab's session is back as this backend session.
    Back(String),
    /// The session is given up: it will not come back by itself.
    GaveUp,
}

/// Read the tab's lifecycle for a transfer whose session `dropped` dropped.
///
/// - No record: the tab was closed — given up.
/// - `Connected` on a new backend session: back. On the dropped session
///   itself the drop has not reached the lifecycle yet: wait.
/// - `Connecting` / `Reconnecting`: wait.
/// - `Disconnected` after a drop (`Unexpected` / `Error`): the tab offers
///   Reconnect — wait. After the user's disconnect or a clean exit: given up.
/// - `Failed` (the reconnect loop gave up), `AuthFailed`, `SessionLost`,
///   `Evicted`: given up.
pub(crate) fn link_verdict(lifecycle: Option<&SessionLifecycle>, dropped: &str) -> LinkVerdict {
    let Some(lifecycle) = lifecycle else {
        return LinkVerdict::GaveUp;
    };
    match lifecycle.status {
        SessionStatus::Connected => match lifecycle.backend_session_id.as_deref() {
            Some(id) if id != dropped => LinkVerdict::Back(id.to_string()),
            _ => LinkVerdict::Wait,
        },
        SessionStatus::Connecting | SessionStatus::Reconnecting => LinkVerdict::Wait,
        SessionStatus::Disconnected => match lifecycle.end_reason {
            Some(EndReason::User | EndReason::Normal) => LinkVerdict::GaveUp,
            _ => LinkVerdict::Wait,
        },
        _ => LinkVerdict::GaveUp,
    }
}

/// Whether `progress` is a transfer's final failure for a lost connection.
fn is_final_connection_loss(progress: &TransferProgress) -> bool {
    progress.state == TransferStateTag::Failed && progress.code == Some(CONNECTION_LOST)
}

/// The tab to wait on when `progress` should park rather than fail, else
/// `None`.
///
/// It parks when it is the final failure of a lost connection, the record
/// relaunches through its session (SFTP / FTP) and still names the failed
/// session, the session is no longer live (`session_live` is `false`), its
/// tab `tab` is known, and the tab's lifecycle does not say it is given up.
pub(crate) fn park_tab(
    progress: &TransferProgress,
    record: Option<&PersistedTransfer>,
    tab: Option<&str>,
    session_live: bool,
    lifecycle: Option<&SessionLifecycle>,
) -> Option<String> {
    if !is_final_connection_loss(progress) || session_live {
        return None;
    }
    let record = record?;
    if record.session_id != progress.session_id
        || !matches!(plan_from_record(record), RelaunchPlan::Session { .. })
    {
        return None;
    }
    let tab = tab?;
    match link_verdict(lifecycle, &progress.session_id) {
        LinkVerdict::GaveUp => None,
        LinkVerdict::Wait | LinkVerdict::Back(_) => Some(tab.to_string()),
    }
}

/// The parked row of `progress`: paused with [`LINK_WAIT_REASON`], keeping
/// its progress, attempt count and typed cause.
pub(crate) fn parked_progress(progress: &TransferProgress) -> TransferProgress {
    TransferProgress {
        phase: TransferPhase::Transferring,
        state: TransferStateTag::Paused,
        message: Some(LINK_WAIT_REASON.to_string()),
        speed: 0,
        eta_secs: None,
        ..progress.clone()
    }
}

/// The failed row of a parked transfer whose session was given up: its
/// persisted progress, [`LINK_GAVE_UP_REASON`] and the `connection_lost`
/// cause on the far end, so the row words it like any lost connection.
pub(crate) fn gave_up_progress(record: &PersistedTransfer) -> TransferProgress {
    TransferProgress {
        code: Some(CONNECTION_LOST),
        side: Some(TransferSide::Remote),
        ..super::relaunch::failed_progress(record, LINK_GAVE_UP_REASON.to_string())
    }
}

/// What the link watch does next for a waiting transfer.
#[derive(Debug)]
pub(crate) enum LinkStep {
    /// Keep waiting.
    Keep,
    /// The transfer left the list (resumed, paused or cancelled by the user):
    /// stop watching it.
    Gone,
    /// Resume it: its record now names the tab's new session.
    Resume,
    /// Fail it with this row.
    Fail(Box<TransferProgress>),
}

/// Settle one reading of the link watch for `transfer_id`: take it off the
/// list on a final verdict, pointing its record at the new session when the
/// session is back.
pub(crate) fn settle_link_wait(
    waits: &CredentialWaits,
    persist: &TransferPersistenceManager,
    transfer_id: &str,
    verdict: LinkVerdict,
) -> LinkStep {
    if waits.link_wait(transfer_id).is_none() {
        return LinkStep::Gone;
    }
    match verdict {
        LinkVerdict::Wait => LinkStep::Keep,
        LinkVerdict::Back(session_id) => {
            if !waits.take_link_wait(transfer_id) {
                return LinkStep::Gone;
            }
            persist.rebind_session(transfer_id, &session_id);
            LinkStep::Resume
        }
        LinkVerdict::GaveUp => {
            if !waits.take_link_wait(transfer_id) {
                return LinkStep::Gone;
            }
            match persist.get_record(transfer_id) {
                Some(record) => LinkStep::Fail(Box::new(gave_up_progress(&record))),
                None => LinkStep::Gone,
            }
        }
    }
}

/// Remember the tab of a transfer's session while it is live, so a later
/// drop still finds it ([`CredentialWaits::session_tab`]).
pub(crate) fn note_session_tab(app: &AppHandle, progress: &TransferProgress) {
    let (Some(persist), Some(manager)) = (
        app.try_state::<TransferPersistenceManager>(),
        app.try_state::<SessionManager>(),
    ) else {
        return;
    };
    if let Some(tab) = manager.tab_id_for(&progress.session_id) {
        persist
            .credential_waits()
            .note_session_tab(&progress.session_id, &tab);
    }
}

/// Park `progress` when it is a lost connection its session's reconnect can
/// still undo ([`park_tab`]): returns the paused row to report instead, puts
/// the transfer on the wait list and starts its link watch. `None` reports
/// `progress` as it is.
pub(crate) fn park_if_waiting(
    app: &AppHandle,
    progress: &TransferProgress,
) -> Option<TransferProgress> {
    if !is_final_connection_loss(progress) {
        return None;
    }
    let persist = app.try_state::<TransferPersistenceManager>()?;
    let manager = app.try_state::<SessionManager>()?;
    let store = app.try_state::<std::sync::Arc<SessionLifecycleStore>>()?;
    if app
        .try_state::<TransferRegistry>()
        .is_some_and(|registry| registry.is_queue_teardown())
    {
        return None;
    }
    let waits = persist.credential_waits();
    let session_id = &progress.session_id;
    let tab = waits.session_tab(session_id);
    let session_live = manager.tab_id_for(session_id).is_some();
    let lifecycle = tab.as_deref().and_then(|tab| store.get(tab));
    let record = persist.get_record(&progress.transfer_id);
    let tab = park_tab(
        progress,
        record.as_ref(),
        tab.as_deref(),
        session_live,
        lifecycle.as_ref(),
    )?;
    waits.wait_for_link(&progress.transfer_id, &tab, session_id);
    debug!(
        transfer_id = %progress.transfer_id,
        tab_id = %tab,
        "transfer waits for its session to reconnect"
    );
    spawn_link_watch(app.clone(), progress.transfer_id.clone());
    Some(parked_progress(progress))
}

/// Watch the tab a parked transfer waits on until its session is back
/// (resume) or given up (fail), or the transfer leaves the list.
fn spawn_link_watch(app: AppHandle, transfer_id: String) {
    // Not app-owned (#3105): it ends when the wait settles or is forgotten.
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(LINK_POLL).await;
            let (Some(persist), Some(registry), Some(manager), Some(store)) = (
                app.try_state::<TransferPersistenceManager>(),
                app.try_state::<TransferRegistry>(),
                app.try_state::<SessionManager>(),
                app.try_state::<std::sync::Arc<SessionLifecycleStore>>(),
            ) else {
                return;
            };
            // The failed executor is still settling: its handle goes first.
            if registry.get(&transfer_id).is_some() {
                continue;
            }
            let Some((tab, dropped)) = persist.credential_waits().link_wait(&transfer_id) else {
                return;
            };
            let verdict = link_verdict(store.get(&tab).as_ref(), &dropped);
            match settle_link_wait(persist.credential_waits(), &persist, &transfer_id, verdict) {
                LinkStep::Keep => continue,
                LinkStep::Gone => return,
                LinkStep::Resume => {
                    debug!(transfer_id, tab_id = %tab, "session is back; resuming transfer");
                    run_unattended(super::relaunch::resume_or_relaunch(
                        &transfer_id,
                        &registry,
                        &manager,
                        &app,
                    ))
                    .await;
                    return;
                }
                LinkStep::Fail(progress) => {
                    debug!(transfer_id, tab_id = %tab, "session given up; failing transfer");
                    crate::transfers_projection::projection::fold_transfer_progress(
                        &app, &progress,
                    );
                    return;
                }
            }
        }
    });
}

#[cfg(test)]
#[path = "relaunch_link_tests.rs"]
mod tests;
