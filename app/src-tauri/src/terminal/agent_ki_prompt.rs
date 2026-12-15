//! Desktop end of the agent keyboard-interactive prompt relay (#3375).
//!
//! When a remote agent authenticates an SSH connection itself (an agent-hosted
//! SSH session, an agent tunnel, agent monitoring) and the server asks an OTP /
//! 2FA / PAM round, the agent sends an `ssh.keyboard_interactive.prompt`
//! notification. [`AgentKiPromptRelay`] shows it with the **same** dialog as a
//! direct SSH connection — it calls the desktop's registered
//! [`KeyboardInteractivePrompter`] (which emits `ssh-keyboard-interactive-prompt`
//! and awaits the dialog) with the agent's host as the `via` label — and sends
//! the answer back as `ssh.keyboard_interactive.respond`.
//!
//! A round the agent abandons (`ssh.keyboard_interactive.closed`), or every
//! round when the agent connection drops or is torn down, is aborted: the
//! prompter's pending guard then closes the dialog.
//!
//! Each round is attributed to the **owner** (the desktop `connect_id`) of the
//! `connection.create` it belongs to (#3437, see
//! [`AgentPromptActivity::begin_owned_create`]): the create the round names by
//! its JSON-RPC id (`createId`, #7409) — creates run side by side on the agent,
//! so with two connects waiting the round shows on the tab whose connect asked
//! — or, from an agent that names none, the earliest create in flight. It is
//! shown under that owner, so
//! closing the connecting tab cancels it through
//! [`SshKeyboardInteractivePrompter::cancel_owned_by`](crate::session::ssh_keyboard_interactive::SshKeyboardInteractivePrompter::cancel_owned_by)
//! — which answers the agent with `responses: null` and the agent aborts the
//! connect.
//!
//! The desktop advertises support in `initialize`
//! (`clientCapabilities.keyboardInteractivePrompts`); an older agent never sends
//! the notification. Answers stay in [`Zeroizing`] storage up to the wire (see
//! [`AgentIoCommand::KiRespond`](super::agent_manager)).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use termihub_core::backends::ssh::keyboard_interactive::{
    KbdInteractiveAnswer, KbdInteractivePrompt, KbdInteractiveRequest, KeyboardInteractivePrompter,
};
use termihub_core::protocol::methods::{
    KbdInteractiveClosedNotification, KbdInteractivePromptNotification,
    SSH_KEYBOARD_INTERACTIVE_CLOSED, SSH_KEYBOARD_INTERACTIVE_PROMPT,
};
use tokio::task::AbortHandle;
use tokio::time::Instant;
use tracing::debug;
use zeroize::Zeroizing;

use crate::session::ssh_keyboard_interactive::with_prompt_owner;

/// The answer to send back: one response per prompt, or `None` = cancel.
pub(crate) type KiResponses = Option<Vec<Zeroizing<String>>>;

/// The JSON-RPC id a request went out with, set by the agent I/O task when it
/// writes the request; `0` until then. Lets the desktop cancel an owned
/// `connection.create` by its id (`request.cancel`, #7397).
pub(crate) type SentRequestId = Arc<AtomicU64>;

/// Where the relay sends an answer (the agent I/O task's command channel in
/// production; a recorder in tests).
pub(crate) type RespondFn = Arc<dyn Fn(String, KiResponses) + Send + Sync>;

/// Tracks agent-relayed prompts that are open on this desktop, so a request
/// waiting on the agent (a `connection.create` whose SSH connect is blocked on
/// the user's one-time code) does not time out while the user answers.
///
/// It also records which desktop connects (`connect_id` owners, #3437) have a
/// `connection.create` in flight on the agent, so a relayed round can be
/// attributed to the tab that owns it.
#[derive(Debug)]
pub(crate) struct AgentPromptActivity {
    open: AtomicUsize,
    last_change: Mutex<Instant>,
    /// In-flight owned creates, in send order.
    owned_creates: Mutex<Vec<OwnedCreate>>,
    next_create: AtomicU64,
}

impl Default for AgentPromptActivity {
    fn default() -> Self {
        Self {
            open: AtomicUsize::new(0),
            last_change: Mutex::new(Instant::now()),
            owned_creates: Mutex::new(Vec::new()),
            next_create: AtomicU64::new(0),
        }
    }
}

impl AgentPromptActivity {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn begin(self: &Arc<Self>) -> ActivityGuard {
        self.open.fetch_add(1, Ordering::SeqCst);
        self.touch();
        ActivityGuard(self.clone())
    }

    /// Record that a `connection.create` owned by the desktop connect `owner`
    /// is in flight until the returned guard drops (#3437). Must be called
    /// before the request is sent, so a round it raises finds its owner.
    pub(crate) fn begin_owned_create(self: &Arc<Self>, owner: &str) -> OwnedCreateGuard {
        let seq = self.next_create.fetch_add(1, Ordering::SeqCst);
        let sent_id = SentRequestId::default();
        self.owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(OwnedCreate {
                seq,
                owner: owner.to_string(),
                cancelled: false,
                sent_id: sent_id.clone(),
            });
        OwnedCreateGuard {
            activity: self.clone(),
            seq,
            sent_id,
        }
    }

    /// The JSON-RPC ids of the in-flight creates owned by `owner` that have
    /// gone out to the agent (#7397), for `request.cancel`.
    pub(crate) fn sent_ids_of(&self, owner: &str) -> Vec<u64> {
        self.owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|c| c.owner == owner)
            .map(|c| c.sent_id.load(Ordering::SeqCst))
            .filter(|id| *id != 0)
            .collect()
    }

    /// The owner of a round that names the `connection.create` it belongs to
    /// by its JSON-RPC id (#7409): the in-flight owned create sent with that
    /// id. `None` when no owned create went out with it — an unowned create
    /// (a probe) or one already answered — so the round is left unowned,
    /// never attributed to another tab.
    pub(crate) fn owner_of_create(&self, create_id: &Value) -> Option<RoundOwner> {
        let id = create_id.as_u64().filter(|id| *id != 0)?;
        self.owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|c| c.sent_id.load(Ordering::SeqCst) == id)
            .map(|c| RoundOwner {
                owner: c.owner.clone(),
                cancelled: c.cancelled,
            })
    }

    /// The owner of the round an agent that does not name the create raises
    /// (before protocol 0.60.0): the **earliest** in-flight owned create
    /// (#3437). Exact for an agent that runs one request at a time, where the
    /// create it executes is the oldest one still awaiting its response; a
    /// best guess for one that runs creates side by side, which is why newer
    /// agents name the create ([`owner_of_create`](Self::owner_of_create)).
    /// `None` when no owned create is in flight (the round is left unowned).
    pub(crate) fn current_owner(&self) -> Option<RoundOwner> {
        self.owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .first()
            .map(|c| RoundOwner {
                owner: c.owner.clone(),
                cancelled: c.cancelled,
            })
    }

    /// Mark every in-flight create owned by `owner` cancelled (#3437), so a
    /// round it raises after the tab closed — the prompt notification may still
    /// be on the wire — is answered `null` instead of opening a dialog. Returns
    /// whether such a create was in flight. An agent that serves
    /// `request.cancel` is also sent one per [`sent_ids_of`](Self::sent_ids_of)
    /// (#7397), which ends the connect itself.
    pub(crate) fn cancel_owner(&self, owner: &str) -> bool {
        let mut found = false;
        for c in self
            .owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter_mut()
            .filter(|c| c.owner == owner)
        {
            c.cancelled = true;
            found = true;
        }
        found
    }

    fn touch(&self) {
        *self.last_change.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }

    /// The instant a request started at `started` with bound `timeout` really
    /// times out: prompt time is excluded, so while a prompt is open the
    /// deadline keeps moving, and it restarts from the last prompt change.
    pub(crate) fn deadline(&self, started: Instant, timeout: Duration) -> Option<Instant> {
        if self.open.load(Ordering::SeqCst) > 0 {
            return None;
        }
        let last = *self.last_change.lock().unwrap_or_else(|e| e.into_inner());
        Some(started.max(last) + timeout)
    }
}

/// One in-flight `connection.create` owned by a desktop connect (#3437).
#[derive(Debug)]
struct OwnedCreate {
    seq: u64,
    owner: String,
    /// The owning connect was cancelled (its tab closed): any further round
    /// this create raises is answered `null` at once instead of shown.
    cancelled: bool,
    /// The id the create went out with (#7397).
    sent_id: SentRequestId,
}

/// The owner a relayed round is attributed to (#3437).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RoundOwner {
    pub(crate) owner: String,
    /// The owning connect was already cancelled.
    pub(crate) cancelled: bool,
}

/// Ends an owned create registered by
/// [`AgentPromptActivity::begin_owned_create`] when dropped.
pub(crate) struct OwnedCreateGuard {
    activity: Arc<AgentPromptActivity>,
    seq: u64,
    sent_id: SentRequestId,
}

impl OwnedCreateGuard {
    /// Where the I/O task records the id this create goes out with (#7397).
    pub(crate) fn sent_id(&self) -> SentRequestId {
        self.sent_id.clone()
    }
}

impl Drop for OwnedCreateGuard {
    fn drop(&mut self) {
        self.activity
            .owned_creates
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|c| c.seq != self.seq);
    }
}

struct ActivityGuard(Arc<AgentPromptActivity>);

impl Drop for ActivityGuard {
    fn drop(&mut self) {
        self.0.open.fetch_sub(1, Ordering::SeqCst);
        self.0.touch();
    }
}

/// Wait for `rx` with a `timeout` that excludes agent-relayed prompt time.
/// `Err(())` = timed out.
pub(crate) async fn recv_excluding_prompts<T>(
    rx: tokio::sync::oneshot::Receiver<T>,
    timeout: Duration,
    activity: &AgentPromptActivity,
) -> Result<Result<T, tokio::sync::oneshot::error::RecvError>, ()> {
    /// How often an open prompt re-checks the deadline.
    const POLL: Duration = Duration::from_millis(500);
    let started = Instant::now();
    tokio::pin!(rx);
    loop {
        let wake = match activity.deadline(started, timeout) {
            Some(deadline) if deadline <= Instant::now() => return Err(()),
            Some(deadline) => deadline,
            None => Instant::now() + POLL,
        };
        tokio::select! {
            result = &mut rx => return Ok(result),
            _ = tokio::time::sleep_until(wake) => {}
        }
    }
}

/// Relays one agent's prompt rounds to the desktop dialog. Dropping it aborts
/// every open round (closing their dialogs).
pub(crate) struct AgentKiPromptRelay {
    /// Shown in the dialog as "via …" (the agent's host).
    via: String,
    prompter: Option<Arc<dyn KeyboardInteractivePrompter>>,
    respond: RespondFn,
    activity: Arc<AgentPromptActivity>,
    rounds: Arc<Mutex<HashMap<String, AbortHandle>>>,
}

impl AgentKiPromptRelay {
    /// A relay showing rounds through `prompter` (the desktop's registered
    /// dialog prompter; `None` → every round is cancelled) and answering via
    /// `respond`.
    pub(crate) fn new(
        via: String,
        prompter: Option<Arc<dyn KeyboardInteractivePrompter>>,
        respond: RespondFn,
        activity: Arc<AgentPromptActivity>,
    ) -> Self {
        Self {
            via,
            prompter,
            respond,
            activity,
            rounds: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Handle an agent notification, returning `true` if it was a prompt-relay
    /// one (so the caller skips its other routing).
    pub(crate) fn handle_notification(&self, method: &str, params: &Value) -> bool {
        match method {
            m if m == SSH_KEYBOARD_INTERACTIVE_PROMPT => {
                if let Ok(n) =
                    serde_json::from_value::<KbdInteractivePromptNotification>(params.clone())
                {
                    self.start_round(n);
                }
                true
            }
            m if m == SSH_KEYBOARD_INTERACTIVE_CLOSED => {
                if let Ok(n) =
                    serde_json::from_value::<KbdInteractiveClosedNotification>(params.clone())
                {
                    self.abort_round(&n.request_id);
                }
                true
            }
            _ => false,
        }
    }

    fn start_round(&self, n: KbdInteractivePromptNotification) {
        let request_id = n.request_id.clone();
        let request = KbdInteractiveRequest {
            host: n.host,
            port: n.port,
            username: n.username,
            name: n.name,
            instructions: n.instructions,
            prompts: n
                .prompts
                .into_iter()
                .map(|p| KbdInteractivePrompt {
                    prompt: p.prompt,
                    echo: p.echo,
                })
                .collect(),
            round: n.round,
            via: Some(self.via.clone()),
        };
        debug!(
            host = %request.host,
            via = %self.via,
            round = request.round,
            "agent-relayed SSH keyboard-interactive prompt"
        );
        // Attribute the round to the connect it belongs to (#3437) so closing
        // that tab cancels it; the prompter records it via the task-local scope.
        // A round naming its create goes to that create's tab (#7409).
        let owner = match &n.create_id {
            Some(create_id) => self.activity.owner_of_create(create_id),
            None => self.activity.current_owner(),
        };
        if owner.as_ref().is_some_and(|o| o.cancelled) {
            debug!(host = %request.host, "agent-relayed prompt of a cancelled connect; cancelling");
            (self.respond)(request_id, None);
            return;
        }
        let owner = owner.map(|o| o.owner);
        let prompter = self.prompter.clone();
        let respond = self.respond.clone();
        let rounds = self.rounds.clone();
        let outstanding = self.activity.begin();
        let id = request_id.clone();
        let mut guard = self.rounds.lock().unwrap_or_else(|e| e.into_inner());
        // Not app-owned (#3105): one prompt round; cancelled with its owning session/round.
        let task = tokio::spawn(async move {
            let _outstanding = outstanding;
            let answer = match prompter {
                Some(p) if p.is_available() => {
                    with_prompt_owner(owner.as_deref(), p.prompt(&request)).await
                }
                _ => KbdInteractiveAnswer::Cancelled,
            };
            rounds.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            let responses = match answer {
                KbdInteractiveAnswer::Responses(r) => Some(r),
                KbdInteractiveAnswer::Cancelled => None,
            };
            respond(id, responses);
        });
        guard.insert(request_id, task.abort_handle());
    }

    fn abort_round(&self, request_id: &str) {
        if let Some(task) = self
            .rounds
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id)
        {
            task.abort();
        }
    }

    /// Abort every open round — the agent connection dropped, so nobody is
    /// waiting for these answers any more.
    pub(crate) fn cancel_all(&self) {
        for (_, task) in self
            .rounds
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
        {
            task.abort();
        }
    }

    /// Number of open rounds.
    #[cfg(test)]
    pub(crate) fn open_rounds(&self) -> usize {
        self.rounds.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

impl Drop for AgentKiPromptRelay {
    fn drop(&mut self) {
        self.cancel_all();
    }
}

#[cfg(test)]
#[path = "agent_ki_prompt_tests.rs"]
mod tests;
