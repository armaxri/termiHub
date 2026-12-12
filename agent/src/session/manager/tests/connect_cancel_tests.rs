//! Cancelling a `connection.create` in flight (#7397): whether it waits for a
//! one-time code, waits to start, or finished just as the cancel came, the
//! create ends `Cancelled` and leaves nothing behind — no daemon, no session,
//! no reserved slot, no open prompt on the desktop.

use std::sync::atomic::AtomicUsize;

use super::*;
use crate::ki_prompt::relay::DaemonRelayPrompter;
use crate::protocol::methods::{SSH_KEYBOARD_INTERACTIVE_CLOSED, SSH_KEYBOARD_INTERACTIVE_PROMPT};
use crate::session::connect_cancel;
use crate::session::types::SessionBackend;
use termihub_core::backends::ssh::keyboard_interactive::{
    KbdInteractivePrompt, KbdInteractiveRequest, KeyboardInteractivePrompter,
};

const BOUND: Duration = Duration::from_secs(10);

/// What the stand-in daemon did.
#[derive(Default)]
struct Record {
    launched: AtomicUsize,
    /// The launcher stopped its daemon because the create was cancelled.
    stopped: AtomicUsize,
}

/// Stands in for a session daemon whose SSH server asks a one-time code that
/// is never answered: it relays the round and waits — until the create's
/// cancel signal fires, when it stops "its daemon" as the real launcher does.
struct WaitingLauncher {
    record: Arc<Record>,
}

#[async_trait::async_trait]
impl DaemonLauncher for WaitingLauncher {
    async fn launch(
        &self,
        _session_id: &str,
        _type_id: &str,
        _settings: &serde_json::Value,
        _notification_tx: NotificationSender,
        _buffer_size_bytes: usize,
        extras: LaunchExtras,
    ) -> Result<SessionBackend, anyhow::Error> {
        self.record.launched.fetch_add(1, Ordering::SeqCst);
        let ki = extras
            .ki_prompt
            .expect("a prompt-capable desktop is attached");
        let request = KbdInteractiveRequest {
            host: "bastion".into(),
            port: 22,
            username: "alice".into(),
            name: String::new(),
            instructions: String::new(),
            prompts: vec![KbdInteractivePrompt {
                prompt: "Verification code: ".into(),
                echo: false,
            }],
            round: 1,
            via: None,
        };
        let prompter = DaemonRelayPrompter::new(ki.endpoint.clone());
        tokio::select! {
            _ = prompter.prompt(&request) => Err(anyhow::anyhow!("the code was answered")),
            () = extras.cancel.cancelled() => {
                self.record.stopped.fetch_add(1, Ordering::SeqCst);
                Err(anyhow::Error::new(ConnectCancelled))
            }
        }
    }
}

/// Stands in for a daemon whose connect completes just as the cancel comes.
struct FinishingLauncher {
    cancel: CancellationToken,
}

#[async_trait::async_trait]
impl DaemonLauncher for FinishingLauncher {
    async fn launch(
        &self,
        _session_id: &str,
        _type_id: &str,
        _settings: &serde_json::Value,
        _notification_tx: NotificationSender,
        _buffer_size_bytes: usize,
        _extras: LaunchExtras,
    ) -> Result<SessionBackend, anyhow::Error> {
        self.cancel.cancel();
        Ok(SessionBackend::Stub {
            alive: Arc::new(AtomicBool::new(true)),
        })
    }
}

fn ssh() -> serde_json::Value {
    serde_json::json!({"host": "bastion", "username": "alice", "authMethod": "password"})
}

/// The next notification with `method`, skipping others.
async fn next_named(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<crate::protocol::messages::JsonRpcNotification>,
    method: &str,
) -> crate::protocol::messages::JsonRpcNotification {
    tokio::time::timeout(BOUND, async {
        loop {
            let n = rx.recv().await.expect("hub channel open");
            if n.method == method {
                return n;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {method} in time"))
}

#[tokio::test]
async fn cancelling_a_create_waiting_for_its_code_tears_it_down() {
    let hub = KiPromptHub::new();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    hub.attach_client(tx);
    let record = Arc::new(Record::default());
    let mgr = Arc::new(
        SessionManager::with_launcher(
            test_notification_tx(),
            test_registry(),
            Arc::new(WaitingLauncher {
                record: record.clone(),
            }),
        )
        .with_ki_prompt_hub(hub.clone()),
    );

    let cancel = CancellationToken::new();
    let create = tokio::spawn({
        let mgr = mgr.clone();
        let cancel = cancel.clone();
        async move { connect_cancel::scope(cancel, mgr.create("ssh", "t".into(), ssh(), None)).await }
    });
    let prompt = next_named(&mut rx, SSH_KEYBOARD_INTERACTIVE_PROMPT).await;
    assert_eq!(hub.pending_count(), 1);

    cancel.cancel();
    let result = tokio::time::timeout(BOUND, create)
        .await
        .expect("the create ends at once")
        .expect("create task");
    assert!(
        matches!(result, Err(SessionCreateError::Cancelled)),
        "{result:?}"
    );

    // The desktop is told to close the dialog of the round it was shown.
    let closed = next_named(&mut rx, SSH_KEYBOARD_INTERACTIVE_CLOSED).await;
    assert_eq!(closed.params["requestId"], prompt.params["requestId"]);
    assert_eq!(hub.pending_count(), 0);
    // The daemon was stopped, and nothing of the create remains.
    assert_eq!(record.stopped.load(Ordering::SeqCst), 1);
    assert_eq!(mgr.pending_creates_len_for_test().await, 0);
    assert!(mgr.list().await.is_empty());
}

#[tokio::test]
async fn a_create_cancelled_before_it_starts_never_launches() {
    let record = Arc::new(Record::default());
    let mgr = SessionManager::with_launcher(
        test_notification_tx(),
        test_registry(),
        Arc::new(WaitingLauncher {
            record: record.clone(),
        }),
    );
    let cancel = CancellationToken::new();
    cancel.cancel();
    let result = connect_cancel::scope(cancel, mgr.create("ssh", "t".into(), ssh(), None)).await;
    assert!(
        matches!(result, Err(SessionCreateError::Cancelled)),
        "{result:?}"
    );
    assert_eq!(record.launched.load(Ordering::SeqCst), 0);
    assert_eq!(mgr.pending_creates_len_for_test().await, 0);
}

#[tokio::test]
async fn a_connect_that_finishes_as_the_cancel_comes_is_closed_again() {
    let cancel = CancellationToken::new();
    let mgr = SessionManager::with_launcher(
        test_notification_tx(),
        test_registry(),
        Arc::new(FinishingLauncher {
            cancel: cancel.clone(),
        }),
    );
    let result = connect_cancel::scope(cancel, mgr.create("ssh", "t".into(), ssh(), None)).await;
    assert!(
        matches!(result, Err(SessionCreateError::Cancelled)),
        "{result:?}"
    );
    assert!(mgr.list().await.is_empty(), "no session is left registered");
    assert_eq!(mgr.pending_creates_len_for_test().await, 0);
}

#[test]
fn a_cancelled_bring_up_is_a_cancelled_create() {
    let err = SessionCreateError::from_backend(anyhow::Error::new(ConnectCancelled));
    assert!(matches!(err, SessionCreateError::Cancelled));
    assert_eq!(err.to_string(), "Connect cancelled");
}
