//! A release whose binary did not start is remembered by digest (#7702): the
//! deferred apply skips it, a start failure records it, and an explicit
//! user-triggered update of the same bytes still installs.

use super::*;
use crate::state::persistence::PendingUpdate;
use crate::update::{UpdateApplier, UpdateDidNotStart};
use std::sync::Mutex as StdMutex;

type AppliedLog = Arc<StdMutex<Vec<PendingUpdate>>>;

/// Digest of the release that failed to start in these tests.
fn bad_digest() -> String {
    "a".repeat(64)
}

/// How a [`ScriptedApplier`] apply ends.
#[derive(Clone, Copy)]
enum Outcome {
    Installs,
    DoesNotStart,
    OtherFailure,
}

/// Records every apply and ends it as scripted.
struct ScriptedApplier {
    applied: AppliedLog,
    outcome: Outcome,
}

impl UpdateApplier for ScriptedApplier {
    fn apply(&self, pending: &PendingUpdate) -> anyhow::Result<()> {
        self.applied
            .lock()
            .expect("applied lock")
            .push(pending.clone());
        match self.outcome {
            Outcome::Installs => Ok(()),
            Outcome::DoesNotStart => {
                Err(anyhow::anyhow!("--version exited with 1").context(UpdateDidNotStart))
            }
            Outcome::OtherFailure => anyhow::bail!("disk full"),
        }
    }
}

fn manager(outcome: Outcome) -> (SessionManager, AppliedLog, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let applied: AppliedLog = Arc::new(StdMutex::new(Vec::new()));
    let mgr = SessionManager::with_test_deps(
        test_notification_tx(),
        test_registry(),
        Arc::new(SystemDaemonLauncher),
        tmp.path().join("state.json"),
        Arc::new(ScriptedApplier {
            applied: applied.clone(),
            outcome,
        }),
    );
    (mgr, applied, tmp)
}

/// A real file in the trusted staging dir, so path confinement passes.
fn staged_binary(tmp: &tempfile::TempDir) -> String {
    let staging = tmp.path().join("updates");
    std::fs::create_dir_all(&staging).unwrap();
    let bin = staging.join("staged-agent");
    std::fs::write(&bin, b"BIN").unwrap();
    bin.to_string_lossy().into_owned()
}

async fn mark_rolled_back(mgr: &SessionManager, digest: &str) {
    let digest = digest.to_string();
    mgr.persist_state_delta(move |s| {
        s.update
            .record_rolled_back(&digest, "0.3.0", "2026-12-15T00:00:00Z".to_string());
    })
    .await;
}

fn on_disk(tmp: &tempfile::TempDir) -> AgentState {
    AgentState::load_from(&tmp.path().join("state.json"))
}

#[tokio::test]
async fn an_update_that_does_not_start_is_remembered_and_dropped() {
    let (mgr, applied, tmp) = manager(Outcome::DoesNotStart);
    let bin = staged_binary(&tmp);

    let result = mgr
        .request_deferred_update(
            Some(bin),
            Some("0.3.0".to_string()),
            Some(bad_digest()),
            None,
            None,
        )
        .await;

    assert!(result.is_err(), "the failed start is reported");
    assert_eq!(applied.lock().unwrap().len(), 1);
    let state = on_disk(&tmp);
    assert!(
        state.update.is_rolled_back(&bad_digest()),
        "the digest that failed to start is remembered"
    );
    assert!(
        state.update.pending_update.is_none(),
        "the failed update is not retried at the next idle"
    );
}

#[tokio::test]
async fn an_ordinary_apply_failure_is_not_remembered() {
    // A plain failure (not a start failure) keeps the #1401 retry behaviour.
    let (mgr, _applied, tmp) = manager(Outcome::OtherFailure);
    let bin = staged_binary(&tmp);

    let _ = mgr
        .request_deferred_update(Some(bin), None, Some(bad_digest()), None, None)
        .await;

    let state = on_disk(&tmp);
    assert!(!state.update.is_rolled_back(&bad_digest()));
    assert!(state.update.pending_update.is_some());
}

#[tokio::test]
async fn a_rolled_back_update_is_not_applied_on_last_disconnect() {
    let (mgr, applied, _tmp) = manager(Outcome::Installs);
    mgr.create_stub_session("stub", "A".to_string(), serde_json::json!({}))
        .await
        .unwrap();
    mgr.seed_pending_update_for_test(PendingUpdate {
        version: "0.3.0".to_string(),
        binary_path: "/tmp/new-agent".to_string(),
        staged_at: "2026-12-15T00:00:00Z".to_string(),
        expected_sha256: Some(bad_digest().to_uppercase()),
        signature: None,
        pinned_version: None,
        held: false,
    })
    .await;
    mark_rolled_back(&mgr, &bad_digest()).await;
    let ids: Vec<String> = mgr.list().await.into_iter().map(|s| s.id).collect();

    mgr.close(&ids[0]).await;

    assert!(
        applied.lock().unwrap().is_empty(),
        "a release that was rolled back is not applied again on idle"
    );
    assert!(mgr.pending_update_for_test().await.is_none());
}

#[tokio::test]
async fn an_explicit_update_still_installs_a_rolled_back_release() {
    let (mgr, applied, tmp) = manager(Outcome::Installs);
    mark_rolled_back(&mgr, &bad_digest()).await;
    let bin = staged_binary(&tmp);

    let outcome = mgr
        .request_deferred_update(
            Some(bin),
            Some("0.3.0".to_string()),
            Some(bad_digest()),
            None,
            None,
        )
        .await
        .expect("the user asked for this update");

    assert!(matches!(outcome, DeferredUpdateOutcome::Applying));
    assert_eq!(applied.lock().unwrap().len(), 1, "the update installs");
    assert!(
        !on_disk(&tmp).update.is_rolled_back(&bad_digest()),
        "the user's explicit update clears the record"
    );
}
