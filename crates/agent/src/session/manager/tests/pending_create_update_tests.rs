//! A session that is still being created keeps the agent busy for a deferred
//! update (#7961): "Apply Now" waits for it like for any live session, and a
//! create that fails leaves the agent idle so the waiting update applies.

use super::*;
use crate::state::persistence::PendingUpdate;
use crate::update::UpdateApplier;
use std::sync::Mutex as StdMutex;

type AppliedLog = Arc<StdMutex<Vec<PendingUpdate>>>;

/// Records every apply instead of swapping the binary.
struct RecordingApplier {
    applied: AppliedLog,
}

impl UpdateApplier for RecordingApplier {
    fn apply(&self, pending: &PendingUpdate) -> anyhow::Result<()> {
        self.applied
            .lock()
            .expect("applied lock")
            .push(pending.clone());
        Ok(())
    }
}

/// A daemon launch that signals on entry, then waits until released and
/// either comes up or fails.
struct HeldLauncher {
    entered_tx: tokio::sync::mpsc::UnboundedSender<()>,
    release: Arc<tokio::sync::Notify>,
    fails: bool,
}

#[async_trait::async_trait]
impl DaemonLauncher for HeldLauncher {
    async fn launch(
        &self,
        _session_id: &str,
        _type_id: &str,
        _settings: &serde_json::Value,
        _notification_tx: NotificationSender,
        _buffer_size_bytes: usize,
        _extras: LaunchExtras,
    ) -> Result<SessionBackend, anyhow::Error> {
        let _ = self.entered_tx.send(());
        self.release.notified().await;
        if self.fails {
            anyhow::bail!("simulated connect failure");
        }
        Ok(SessionBackend::Stub {
            alive: Arc::new(AtomicBool::new(true)),
        })
    }
}

struct Fixture {
    mgr: Arc<SessionManager>,
    applied: AppliedLog,
    release: Arc<tokio::sync::Notify>,
    entered_rx: tokio::sync::mpsc::UnboundedReceiver<()>,
    _tmp: tempfile::TempDir,
}

fn fixture(fails: bool) -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let applied: AppliedLog = Arc::new(StdMutex::new(Vec::new()));
    let release = Arc::new(tokio::sync::Notify::new());
    let (entered_tx, entered_rx) = tokio::sync::mpsc::unbounded_channel();
    let mgr = Arc::new(SessionManager::with_test_deps(
        test_notification_tx(),
        test_registry(),
        Arc::new(HeldLauncher {
            entered_tx,
            release: release.clone(),
            fails,
        }),
        tmp.path().join("state.json"),
        Arc::new(RecordingApplier {
            applied: applied.clone(),
        }),
    ));
    Fixture {
        mgr,
        applied,
        release,
        entered_rx,
        _tmp: tmp,
    }
}

fn staged_pending() -> PendingUpdate {
    PendingUpdate {
        version: "9.9.9".to_string(),
        binary_path: "/tmp/new-agent".to_string(),
        staged_at: "2026-12-17T00:00:00Z".to_string(),
        expected_sha256: None,
        signature: None,
        pinned_version: None,
        held: false,
    }
}

fn ssh_settings() -> serde_json::Value {
    json!({
        "host": "example.com",
        "username": "user",
        "authMethod": "password",
    })
}

/// Start a create that stays in flight until `release` fires.
async fn start_held_create(
    f: &mut Fixture,
) -> tokio::task::JoinHandle<Result<SessionSnapshot, SessionCreateError>> {
    let mgr = f.mgr.clone();
    let task = tokio::spawn(async move {
        mgr.create("ssh", "applier".into(), ssh_settings(), None)
            .await
    });
    f.entered_rx
        .recv()
        .await
        .expect("the create never reached its connect");
    task
}

#[tokio::test]
async fn apply_now_waits_for_a_session_still_being_created() {
    let mut f = fixture(false);
    f.mgr.seed_pending_update_for_test(staged_pending()).await;
    let create = start_held_create(&mut f).await;

    let outcome = f
        .mgr
        .request_deferred_update(None, None, None, None, None)
        .await
        .expect("the staged update is requested");

    assert!(
        matches!(
            outcome,
            DeferredUpdateOutcome::Deferred { active_sessions: 1 }
        ),
        "a create in flight counts as a busy session, got {outcome:?}"
    );
    assert!(
        f.applied.lock().unwrap().is_empty(),
        "the update must not apply under a session that is being created"
    );

    // The create finishes: the session is live, the update still waits.
    f.release.notify_one();
    let snapshot = create.await.unwrap().expect("create succeeds");
    assert!(f.applied.lock().unwrap().is_empty());

    // Its close is the last disconnect: now the update applies, once.
    f.mgr.close(&snapshot.id).await;
    assert_eq!(f.applied.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_failed_create_lets_the_waiting_update_apply() {
    let mut f = fixture(true);
    f.mgr.seed_pending_update_for_test(staged_pending()).await;
    let create = start_held_create(&mut f).await;

    let outcome = f
        .mgr
        .request_deferred_update(None, None, None, None, None)
        .await
        .expect("the staged update is requested");
    assert!(matches!(
        outcome,
        DeferredUpdateOutcome::Deferred { active_sessions: 1 }
    ));

    f.release.notify_one();
    assert!(create.await.unwrap().is_err(), "the create fails");

    assert_eq!(
        f.applied.lock().unwrap().len(),
        1,
        "with no session left the waiting update applies"
    );
}

#[tokio::test]
async fn a_failed_create_does_not_apply_a_held_update() {
    let mut f = fixture(true);
    f.mgr.seed_pending_update_for_test(staged_pending()).await;
    let create = start_held_create(&mut f).await;
    assert!(f.mgr.cancel_deferred_update().await);

    f.release.notify_one();
    assert!(create.await.unwrap().is_err());

    assert!(
        f.applied.lock().unwrap().is_empty(),
        "an update the user put on hold stays staged"
    );
}
