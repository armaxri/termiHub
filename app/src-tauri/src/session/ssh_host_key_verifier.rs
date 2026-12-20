//! Interactive SSH host-key verifier wiring the core hook to the desktop UI
//! (#1959).
//!
//! Implements [`termihub_core`'s `HostKeyVerifier`](termihub_core::backends::ssh::host_key)
//! for the desktop app: it consults the persisted [`SshTrustStore`] and, for an
//! unknown or changed host key, emits a `ssh-host-key-prompt` event and blocks
//! the SSH handshake until the user's verdict arrives via the
//! `ssh_host_key_decision` command. It is the SSH analogue of the RDP
//! certificate-prompt flow in [`graphical_manager`](super::graphical_manager),
//! and follows the same event-sink-for-testability shape.
//!
//! Trust-on-first-use semantics:
//! - **Trusted** (fingerprint already remembered) → accept silently, no prompt.
//! - **Unknown** (host not remembered) → prompt for first-contact confirmation.
//! - **Changed** (host remembered with a different key) → prompt with a
//!   prominent possible-MITM warning; never auto-accept.
//! - A key `~/.ssh/known_hosts` reports **changed** is never accepted silently,
//!   even when termiHub remembers it: the changed-key prompt lists both sources
//!   (#7755), as the unattended path refuses it.
//!
//! Prompts are single-flight per `host:port` (#7755): while one is open, a
//! second connect to the same host waits and then classifies its key again, so
//! two first-contact prompts can never both remember a key. A first-contact
//! "Accept for host" only remembers the key while the host still has none.
//!
//! "Accept for host" (`accept && remember`) persists the fingerprint so the host
//! is not prompted again — on a changed key ("Replace trusted key") it replaces
//! the previously-trusted key(s) for the host (#5627); plain "Accept" is session-scoped; "Reject" (or the
//! dialog being dismissed / the prompt future being dropped) aborts the connect.
//!
//! When the connect gives up while the prompt is open (abort, timeout) the core
//! drops the prompt future; the verifier then emits `ssh-host-key-prompt-closed`
//! so the dialog closes, and a late answer to it is ignored (#5185).
//!
//! Every accepted key of a connect that names its owner (a terminal tab's
//! `connect_id`) is reported as `ssh-host-key-trusted` with *how* it came to be
//! trusted, so the status-bar SSH chip can say so in its tooltip (#5669).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use serde::Serialize;
use termihub_core::backends::ssh::host_key::{
    HostKeyDecision, HostKeyInfo, HostKeyRole, HostKeyVerifier, KnownHostsStatus, RecordedHostKey,
};
use termihub_core::backends::ssh::prompt_owner::current_prompt_connection_name;
use tokio::sync::oneshot;
use tracing::warn;

use super::ssh_keyboard_interactive::current_prompt_owner;
use super::ssh_trust_store::{SshTrustStore, TrustLookup};

/// `ssh-host-key-prompt` payload: a server presented an untrusted host key that
/// needs an interactive trust decision (#1959).
///
/// `changed` distinguishes first contact (`false`) from a *changed* fingerprint
/// for a previously-trusted host (`true`) — the possible-MITM case the dialog
/// warns about prominently. `prompt_id` correlates the reply
/// (`ssh_host_key_decision`) back to the blocked handshake.
///
/// `previous_keys` carries the key(s) that were trusted for this host before
/// when the presented key *changed* — remembered in termiHub's own trust store
/// and/or recorded in the user's `~/.ssh/known_hosts` — so the prompt can show
/// the previously-trusted key beside the new one for comparison
/// (#5627). It is `null` for first contact.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshHostKeyPromptEvent {
    pub prompt_id: String,
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint: String,
    pub changed: bool,
    pub previous_keys: Option<Vec<PreviousHostKey>>,
    /// `true` when the user's `~/.ssh/known_hosts` records this host only
    /// under other key types than the presented one (#7768), as OpenSSH's
    /// "keys of a different type are already known for this host". The
    /// changed-key dialog then says so instead of a generic changed key.
    /// Absent when `false`, so the wire shape of every other prompt is
    /// unchanged.
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub other_key_type: bool,
    /// `true` when the user's known_hosts trusts a certificate authority for
    /// this host (an `@cert-authority` line, #7769): its admin uses SSH host
    /// certificates, which termiHub does not verify yet. The dialog says so
    /// and asks the user to compare the fingerprint. Absent when `false`, so
    /// the wire shape of every other prompt is unchanged.
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cert_authority: bool,
    /// The `connect_id` of the connect that raised this prompt (for a terminal
    /// tab `${tabId}:${retryCount}`), when known (#5243). The frontend pauses
    /// that tab's own connect deadline while the prompt is open. `null` for a
    /// prompt with no owning connect.
    pub owner: Option<String>,
    /// The name of the connection the connect runs for — a saved connection
    /// (also on its session's own later SFTP, monitoring and process logins),
    /// a tunnel, an agent or the editor's Test — when the connect named it
    /// (#5943). The dialog shows it so a prompt with no owning terminal tab
    /// still says which connection asks; a terminal tab's own title wins over
    /// it. Absent when unknown, so the wire shape of an unnamed prompt is
    /// unchanged.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_name: Option<String>,
    /// Where the host sits on a jump-host path (#6968): a hop, or the target
    /// behind hops. The dialog says so, so a bastion that is not the
    /// connection's own host is explained rather than alarming. Absent for a
    /// direct connect, so its wire shape is unchanged.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<SshHostKeyRole>,
}

/// Where a host whose key is prompted for sits on a jump-host path (#6968).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub enum SshHostKeyRole {
    /// Jump host `index` (1-based, outermost first) of `count`.
    JumpHost { index: u32, count: u32 },
    /// The connection's own target, reached through `hops` jump hosts.
    Target { hops: u32 },
}

impl From<HostKeyRole> for SshHostKeyRole {
    fn from(role: HostKeyRole) -> Self {
        let n = |v: usize| u32::try_from(v).unwrap_or(u32::MAX);
        match role {
            HostKeyRole::JumpHost { index, count } => SshHostKeyRole::JumpHost {
                index: n(index),
                count: n(count),
            },
            HostKeyRole::Target { hops } => SshHostKeyRole::Target { hops: n(hops) },
        }
    }
}

/// Where a previously-trusted host key is recorded (#7755).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub enum HostKeySource {
    /// Remembered in termiHub's own trust store.
    Termihub,
    /// Recorded in the user's `~/.ssh/known_hosts`.
    KnownHosts,
    /// Recorded in both.
    Both,
}

/// A host key that was trusted for a host before its key changed (#5627).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct PreviousHostKey {
    /// The key algorithm, e.g. `ssh-ed25519`. `null` when only the fingerprint
    /// is known (termiHub's own trust store remembers fingerprints only).
    pub key_type: Option<String>,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
    /// Where the key is recorded (#7755), so the prompt can say which source
    /// trusted it — e.g. a key termiHub remembers that `~/.ssh/known_hosts`
    /// has since replaced.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<HostKeySource>,
}

/// The previously-trusted keys to show for a changed key: termiHub's own
/// remembered fingerprints and the keys `~/.ssh/known_hosts` recorded, each
/// listed once (#5627). A fingerprint in both keeps the recorded key type.
/// `None` when there is nothing to show.
fn previous_keys(
    remembered: Vec<String>,
    recorded: &[RecordedHostKey],
) -> Option<Vec<PreviousHostKey>> {
    let mut keys: Vec<PreviousHostKey> = Vec::new();
    for fingerprint in remembered {
        if keys.iter().all(|k| k.fingerprint != fingerprint) {
            keys.push(PreviousHostKey {
                key_type: None,
                fingerprint,
                source: Some(HostKeySource::Termihub),
            });
        }
    }
    for recorded in recorded {
        match keys
            .iter_mut()
            .find(|k| k.fingerprint == recorded.fingerprint)
        {
            Some(known) => {
                known.key_type = Some(recorded.key_type.clone());
                known.source = Some(HostKeySource::Both);
            }
            None => keys.push(PreviousHostKey {
                key_type: Some(recorded.key_type.clone()),
                fingerprint: recorded.fingerprint.clone(),
                source: Some(HostKeySource::KnownHosts),
            }),
        }
    }
    (!keys.is_empty()).then_some(keys)
}

/// `ssh-host-key-prompt-closed` payload: the connect that raised prompt
/// `prompt_id` was aborted or timed out before anybody answered (#5185). The
/// dialog closes; an answer sent anyway is ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshHostKeyPromptClosedEvent {
    pub prompt_id: String,
}

/// How an accepted SSH host key came to be trusted for a connect (#5669).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub enum SshHostKeyTrust {
    /// Recorded in the user's own `~/.ssh/known_hosts`.
    KnownHosts,
    /// Remembered in termiHub's trust store from an earlier "Accept for host".
    Remembered,
    /// First seen on this connect; the user accepted and remembered it.
    FirstSeenRemembered,
    /// First seen on this connect; the user accepted it for this session only.
    FirstSeenOnce,
    /// The key changed; the user replaced the previously-trusted key with it.
    ChangedReplaced,
    /// The key changed; the user accepted it for this session only.
    ChangedOnce,
}

/// `ssh-host-key-trusted` payload: a connect accepted a host key and how it was
/// trusted (#5669), for the status-bar SSH chip of the tab that owns the
/// connect. Only sent for a connect that names its owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SshHostKeyTrustedEvent {
    /// The `connect_id` of the connect (for a terminal tab
    /// `${tabId}:${retryCount}`).
    pub owner: String,
    /// The host as configured (a jump hop's or the target's).
    pub host: String,
    pub port: u16,
    pub key_type: String,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
    pub trust: SshHostKeyTrust,
}

/// Abstracts frontend event delivery so the verifier is unit-testable without a
/// Tauri runtime. The production impl wraps `tauri::AppHandle`.
pub trait SshHostKeyEventSink: Send + Sync + 'static {
    /// Emit an interactive host-key trust prompt.
    fn emit_prompt(&self, event: &SshHostKeyPromptEvent);

    /// Withdraw a prompt nobody answered because its connect is gone (#5185).
    fn emit_closed(&self, event: &SshHostKeyPromptClosedEvent);

    /// Report how an owned connect's accepted host key was trusted (#5669).
    fn emit_trusted(&self, event: &SshHostKeyTrustedEvent);
}

impl<R: tauri::Runtime> SshHostKeyEventSink for tauri::AppHandle<R> {
    fn emit_prompt(&self, event: &SshHostKeyPromptEvent) {
        use tauri::Emitter;
        let _ = self.emit("ssh-host-key-prompt", event);
    }

    fn emit_closed(&self, event: &SshHostKeyPromptClosedEvent) {
        use tauri::Emitter;
        let _ = self.emit("ssh-host-key-prompt-closed", event);
    }

    fn emit_trusted(&self, event: &SshHostKeyTrustedEvent) {
        use tauri::Emitter;
        let _ = self.emit("ssh-host-key-trusted", event);
    }
}

/// The key a pending prompt asks about, for a confirmed "Replace trusted
/// key" that writes it into known_hosts (#8252).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptedHostKey {
    /// The host being connected to.
    pub host: String,
    /// Its SSH port.
    pub port: u16,
    /// The presented key in OpenSSH `type base64` form.
    pub public_key: String,
}

/// A prompt awaiting the user's verdict.
struct PendingPrompt {
    reply: oneshot::Sender<Decision>,
    key: PromptedHostKey,
}

/// Prompts awaiting a verdict, keyed by `prompt_id`.
type PendingPrompts = Mutex<HashMap<String, PendingPrompt>>;

/// The user's verdict for a pending prompt.
#[derive(Debug, Clone, Copy)]
struct Decision {
    accept: bool,
    remember: bool,
}

/// What the trust sources say about a presented key, before any prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// Trusted already: accept without asking.
    Accept(SshHostKeyTrust),
    /// Ask the user; `changed` is the possible-MITM case.
    Prompt { changed: bool },
    /// Refuse without asking: the key is revoked in known_hosts (#7754).
    Refuse,
}

/// One async lock per `host:port` with a prompt in flight (#7755).
type HostLocks = Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>;

/// Holds a host's prompt lock; on drop it releases the lock and removes the
/// host's entry once nobody else holds or waits for it.
struct HostTurn<'a> {
    locks: &'a HostLocks,
    host_port: String,
    lock: Arc<tokio::sync::Mutex<()>>,
    guard: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for HostTurn<'_> {
    fn drop(&mut self) {
        self.guard.take();
        let mut locks = self.locks.lock().unwrap_or_else(|e| e.into_inner());
        // The map and this turn hold the only references: nobody waits.
        if Arc::strong_count(&self.lock) == 2 {
            locks.remove(&self.host_port);
        }
    }
}

/// Desktop SSH host-key verifier backed by a persisted trust store and an
/// interactive prompt.
pub struct SshHostKeyVerifier {
    trust_store: Arc<SshTrustStore>,
    sink: Arc<dyn SshHostKeyEventSink>,
    /// Prompts awaiting a user verdict, keyed by `prompt_id`.
    pending: PendingPrompts,
    /// Hosts with a prompt in flight, so prompts are one at a time per
    /// `host:port` (#7755).
    host_locks: HostLocks,
}

/// RAII guard that removes a pending prompt entry when dropped, so the entry is
/// cleaned up even if the `prompt` future is dropped mid-await (e.g. the connect
/// times out) — not only on the normal resolve/reply path (#1979). Without it, a
/// timed-out unknown-host connect leaked one `pending` entry per attempt.
///
/// An entry still present at drop was never answered: its connect gave up. The
/// guard then tells the frontend to close the dialog (#5185); removing the entry
/// is what makes a late answer to it a no-op in [`SshHostKeyVerifier::resolve`].
struct PendingGuard<'a> {
    pending: &'a PendingPrompts,
    sink: &'a dyn SshHostKeyEventSink,
    prompt_id: String,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        // Never panic in Drop — a poisoned mutex is recovered, as everywhere
        // else in this verifier, so the entry is still removed.
        let unanswered = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.prompt_id)
            .is_some();
        if unanswered {
            self.sink.emit_closed(&SshHostKeyPromptClosedEvent {
                prompt_id: std::mem::take(&mut self.prompt_id),
            });
        }
    }
}

impl SshHostKeyVerifier {
    /// Build a verifier that persists trust to `trust_store` and prompts through
    /// `sink`.
    pub fn new(trust_store: Arc<SshTrustStore>, sink: Arc<dyn SshHostKeyEventSink>) -> Self {
        Self {
            trust_store,
            sink,
            pending: Mutex::new(HashMap::new()),
            host_locks: Mutex::new(HashMap::new()),
        }
    }

    /// The trust store backing this verifier, for the trust-management commands.
    pub fn trust_store(&self) -> &Arc<SshTrustStore> {
        &self.trust_store
    }

    /// Deliver the user's verdict for a pending prompt, unblocking the handshake.
    ///
    /// Returns `true` when a prompt with `prompt_id` was waiting (a stale or
    /// duplicate reply returns `false`). Persisting an accepted-for-host decision
    /// happens on the waiting side once the verdict is received.
    pub fn resolve(&self, prompt_id: &str, accept: bool, remember: bool) -> bool {
        let sender = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(prompt_id);
        match sender {
            Some(pending) => {
                let _ = pending.reply.send(Decision { accept, remember });
                true
            }
            None => false,
        }
    }

    /// The key the pending prompt `prompt_id` asks about (#8252); `None` once it
    /// is answered or its connect gave up. The frontend never supplies key
    /// material: a replace in known_hosts writes exactly the presented key.
    pub fn prompted_key(&self, prompt_id: &str) -> Option<PromptedHostKey> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(prompt_id)
            .map(|pending| pending.key.clone())
    }

    /// Accept `info`, reporting how it was trusted to the connect's owner, if
    /// any (#5669).
    fn accept(&self, info: &HostKeyInfo, trust: SshHostKeyTrust) -> HostKeyDecision {
        if let Some(owner) = current_prompt_owner() {
            self.sink.emit_trusted(&SshHostKeyTrustedEvent {
                owner,
                host: info.host.clone(),
                port: info.port,
                key_type: info.key_type.clone(),
                fingerprint: info.fingerprint.clone(),
                trust,
            });
        }
        HostKeyDecision::Accepted
    }

    /// Classify a presented key against `~/.ssh/known_hosts` and termiHub's
    /// own store. One place for the attended and the unattended path, so both
    /// agree (#7755); a new known_hosts status is a new arm here.
    fn classify(&self, info: &HostKeyInfo) -> Verdict {
        match info.known_hosts {
            // Recorded in the user's own known_hosts: trusted, as `ssh` would.
            KnownHostsStatus::Match => Verdict::Accept(SshHostKeyTrust::KnownHosts),
            // Changed relative to known_hosts: the possible-MITM case, never
            // accepted silently — not even when termiHub remembers the key
            // (#1969, #7755).
            // Known there only under another key type (#7754): OpenSSH's "keys
            // of a different type are already known" — warned like a changed
            // key, never first contact, and never accepted silently either.
            KnownHostsStatus::Changed | KnownHostsStatus::KnownOtherAlgorithm => {
                Verdict::Prompt { changed: true }
            }
            // Marked `@revoked` (#7754): refused before any prompt. The core
            // handler already refuses it before asking a verifier; this arm
            // keeps the verifier safe on its own.
            KnownHostsStatus::Revoked => Verdict::Refuse,
            KnownHostsStatus::Unknown => {
                match self
                    .trust_store
                    .lookup(&info.host_port(), &info.fingerprint)
                {
                    TrustLookup::Trusted => Verdict::Accept(SshHostKeyTrust::Remembered),
                    TrustLookup::Unknown => Verdict::Prompt { changed: false },
                    TrustLookup::Changed => Verdict::Prompt { changed: true },
                }
            }
        }
    }

    /// Wait for this host's turn to prompt (#7755): one prompt per `host:port`
    /// at a time. Cancel-safe: dropping the future or the turn releases it.
    async fn host_turn(&self, host_port: &str) -> HostTurn<'_> {
        let lock = self
            .host_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(host_port.to_string())
            .or_default()
            .clone();
        let mut turn = HostTurn {
            locks: &self.host_locks,
            host_port: host_port.to_string(),
            lock: lock.clone(),
            guard: None,
        };
        turn.guard = Some(lock.lock_owned().await);
        turn
    }

    /// Prompt for `info` and apply the answer, holding the host's turn.
    /// `None` means the store gained a different key for the host while a
    /// first-contact prompt was open, so the caller must classify again.
    async fn prompt_and_apply(&self, info: &HostKeyInfo, changed: bool) -> Option<HostKeyDecision> {
        let host_port = info.host_port();
        // On a changed key the prompt shows what was trusted before beside the
        // new key (#5627): what termiHub's own store remembered and/or what
        // the user's `~/.ssh/known_hosts` recorded.
        let previous = changed
            .then(|| {
                previous_keys(
                    self.trust_store.fingerprints_for(&host_port),
                    &info.known_hosts_previous,
                )
            })
            .flatten();
        let decision = self.prompt(info, changed, previous).await;
        if !decision.accept {
            return Some(HostKeyDecision::RejectedByUser);
        }
        let trust = match (decision.remember, changed) {
            (true, true) => {
                // "Replace trusted key": the old key is no longer trusted (#5627).
                self.trust_store
                    .replace(&host_port, &info.fingerprint, Some(&info.key_type));
                SshHostKeyTrust::ChangedReplaced
            }
            (true, false) => {
                // Only while the host still has no key: a first-contact answer
                // never adds a second key beside another one (#7755).
                let before = self.trust_store.remember_if_unknown(
                    &host_port,
                    &info.fingerprint,
                    Some(&info.key_type),
                );
                if before == TrustLookup::Changed {
                    return None;
                }
                SshHostKeyTrust::FirstSeenRemembered
            }
            (false, true) => SshHostKeyTrust::ChangedOnce,
            (false, false) => SshHostKeyTrust::FirstSeenOnce,
        };
        Some(self.accept(info, trust))
    }

    /// Emit a prompt and await the verdict, returning `false` if the waiting side
    /// is dropped before a reply (e.g. the connect timed out).
    ///
    /// `previous_keys` are the keys trusted for this host before when the
    /// presented key is a *changed* one (#5627); `None` for first
    /// contact.
    async fn prompt(
        &self,
        info: &HostKeyInfo,
        changed: bool,
        previous_keys: Option<Vec<PreviousHostKey>>,
    ) -> Decision {
        let prompt_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                prompt_id.clone(),
                PendingPrompt {
                    reply: tx,
                    key: PromptedHostKey {
                        host: info.host.clone(),
                        port: info.port,
                        public_key: info.public_key.clone(),
                    },
                },
            );
        // Guarantee the pending entry is removed on every exit path — including
        // when this future is dropped mid-await (connect timeout) — not just the
        // normal resolve/reply path (#1979).
        let _guard = PendingGuard {
            pending: &self.pending,
            sink: self.sink.as_ref(),
            prompt_id: prompt_id.clone(),
        };

        if changed {
            warn!(
                host = %info.host,
                port = info.port,
                "SSH host key CHANGED for a previously-trusted host (possible MITM)"
            );
        }

        self.sink.emit_prompt(&SshHostKeyPromptEvent {
            prompt_id: prompt_id.clone(),
            host: info.host.clone(),
            port: info.port,
            key_type: info.key_type.clone(),
            fingerprint: info.fingerprint.clone(),
            changed,
            previous_keys,
            other_key_type: info.known_hosts == KnownHostsStatus::KnownOtherAlgorithm,
            cert_authority: info.known_hosts_cert_authority,
            owner: current_prompt_owner(),
            connection_name: current_prompt_connection_name(),
            role: info.role.map(SshHostKeyRole::from),
        });

        let decision = rx.await.unwrap_or(Decision {
            accept: false,
            remember: false,
        });
        // `_guard` removes the pending entry on drop (here on the reply path, or
        // if this future is cancelled mid-await). `resolve` may have removed it
        // already on the happy path — the guard's remove is then a no-op.
        decision
    }
}

#[async_trait]
impl HostKeyVerifier for SshHostKeyVerifier {
    async fn verify(&self, info: &HostKeyInfo) -> bool {
        self.decide(info).await.is_accepted()
    }

    /// Trust-on-first-use with a prompt; a refusal after the prompt is the
    /// user's own [`HostKeyDecision::RejectedByUser`] (#5185).
    async fn decide(&self, info: &HostKeyInfo) -> HostKeyDecision {
        match self.classify(info) {
            Verdict::Accept(trust) => return self.accept(info, trust),
            Verdict::Refuse => return HostKeyDecision::Refused,
            Verdict::Prompt { .. } => {}
        }
        // One prompt per host at a time (#7755): wait for any open prompt for
        // this host, then classify again — its answer may have settled ours.
        let _turn = self.host_turn(&info.host_port()).await;
        loop {
            let changed = match self.classify(info) {
                Verdict::Accept(trust) => return self.accept(info, trust),
                Verdict::Refuse => return HostKeyDecision::Refused,
                Verdict::Prompt { changed } => changed,
            };
            if let Some(decision) = self.prompt_and_apply(info, changed).await {
                return decision;
            }
        }
    }

    /// An unattended connect (a scheduled run, #3527) never prompts: only a key
    /// already trusted — in `~/.ssh/known_hosts` or remembered here — passes.
    /// An unknown or changed key is refused without asking.
    async fn verify_unattended(&self, info: &HostKeyInfo) -> bool {
        match self.classify(info) {
            Verdict::Accept(_) => true,
            Verdict::Refuse | Verdict::Prompt { .. } => {
                warn!(
                    host = %info.host,
                    port = info.port,
                    known_hosts = ?info.known_hosts,
                    "unattended connect refused: SSH host key is not trusted"
                );
                false
            }
        }
    }

    /// The key types remembered for `host:port` in termiHub's trust store
    /// (#7770), so the connect offers them right after known_hosts' own.
    fn trusted_key_types(&self, host: &str, port: u16) -> Vec<String> {
        self.trust_store.key_types_for(&format!("{host}:{port}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::ssh_keyboard_interactive::with_prompt_owner;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Records emitted prompts and returns the last `prompt_id` so a test can
    /// resolve it.
    #[derive(Default)]
    struct RecordingSink {
        prompts: Mutex<Vec<SshHostKeyPromptEvent>>,
        count: AtomicUsize,
        dismissed: Mutex<Vec<String>>,
        trusted: Mutex<Vec<SshHostKeyTrustedEvent>>,
    }

    impl SshHostKeyEventSink for RecordingSink {
        fn emit_prompt(&self, event: &SshHostKeyPromptEvent) {
            self.count.fetch_add(1, Ordering::SeqCst);
            self.prompts
                .lock()
                .expect("prompts mutex")
                .push(event.clone());
        }

        fn emit_closed(&self, event: &SshHostKeyPromptClosedEvent) {
            self.dismissed
                .lock()
                .expect("dismissed mutex")
                .push(event.prompt_id.clone());
        }

        fn emit_trusted(&self, event: &SshHostKeyTrustedEvent) {
            self.trusted
                .lock()
                .expect("trusted mutex")
                .push(event.clone());
        }
    }

    fn info(host: &str, port: u16, fp: &str) -> HostKeyInfo {
        info_kh(host, port, fp, KnownHostsStatus::Unknown)
    }

    fn info_kh(host: &str, port: u16, fp: &str, known_hosts: KnownHostsStatus) -> HostKeyInfo {
        HostKeyInfo {
            host: host.to_string(),
            port,
            key_type: "ssh-ed25519".to_string(),
            fingerprint: fp.to_string(),
            public_key: format!("ssh-ed25519 KEY-{fp}"),
            known_hosts,
            known_hosts_previous: Vec::new(),
            known_hosts_cert_authority: false,
            role: None,
        }
    }

    /// A previously-trusted key as the prompt carries it.
    fn prev(key_type: Option<&str>, fp: &str, source: HostKeySource) -> PreviousHostKey {
        PreviousHostKey {
            key_type: key_type.map(str::to_string),
            fingerprint: fp.to_string(),
            source: Some(source),
        }
    }

    /// Resolve the single pending prompt after a short spin so `verify` has had
    /// time to register it.
    async fn resolve_when_ready(
        verifier: &Arc<SshHostKeyVerifier>,
        sink: &Arc<RecordingSink>,
        accept: bool,
        remember: bool,
    ) {
        loop {
            let id = sink
                .prompts
                .lock()
                .expect("prompts mutex")
                .last()
                .map(|p| p.prompt_id.clone());
            if let Some(id) = id {
                if verifier.resolve(&id, accept, remember) {
                    return;
                }
            }
            tokio::task::yield_now().await;
        }
    }

    /// A pending prompt hands out the key it asks about, so a confirmed
    /// replace writes exactly the presented key (#8252); once answered, it is
    /// gone.
    #[tokio::test]
    async fn a_pending_prompt_exposes_its_key_until_answered() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));
        let changed = info_kh("srv", 2222, "SHA256:NEW", KnownHostsStatus::Changed);
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&changed).await });
        let id = loop {
            let id = sink
                .prompts
                .lock()
                .unwrap()
                .last()
                .map(|p| p.prompt_id.clone());
            if let Some(id) = id {
                break id;
            }
            tokio::task::yield_now().await;
        };
        assert_eq!(
            verifier.prompted_key(&id),
            Some(PromptedHostKey {
                host: "srv".to_string(),
                port: 2222,
                public_key: "ssh-ed25519 KEY-SHA256:NEW".to_string(),
            })
        );
        assert_eq!(verifier.prompted_key("other"), None);
        assert!(verifier.resolve(&id, false, false));
        assert!(!handle.await.unwrap());
        assert_eq!(verifier.prompted_key(&id), None);
    }

    // ── Unattended connects (#3527): never prompt ─────────────────────

    /// A key remembered here or recorded in `~/.ssh/known_hosts` is trusted
    /// unattended, with no prompt.
    #[tokio::test]
    async fn unattended_accepts_only_already_trusted_keys() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store, sink.clone());

        assert!(
            verifier
                .verify_unattended(&info("h", 22, "SHA256:AA"))
                .await
        );
        let kh = info_kh("k", 22, "SHA256:KK", KnownHostsStatus::Match);
        assert!(verifier.verify_unattended(&kh).await);
        assert_eq!(sink.count.load(Ordering::SeqCst), 0);
    }

    /// An unknown host, a changed key, and a key changed in known_hosts are all
    /// refused unattended — immediately, without emitting a prompt.
    #[tokio::test]
    async fn unattended_refuses_unknown_and_changed_keys_without_prompting() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:OLD");
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store.clone(), sink.clone());

        assert!(
            !verifier
                .verify_unattended(&info("new", 22, "SHA256:N"))
                .await
        );
        assert!(
            !verifier
                .verify_unattended(&info("h", 22, "SHA256:NEW"))
                .await
        );
        store.remember("c:22", "SHA256:C");
        let changed = info_kh("c", 22, "SHA256:C", KnownHostsStatus::Changed);
        assert!(!verifier.verify_unattended(&changed).await);
        assert_eq!(sink.count.load(Ordering::SeqCst), 0, "never prompts");
        assert!(
            !store
                .fingerprints_for("new:22")
                .contains(&"SHA256:N".to_string()),
            "a refusal never remembers the key"
        );
    }

    /// A remembered fingerprint is accepted with no prompt at all.
    #[tokio::test]
    async fn known_host_is_trusted_without_prompt() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        assert!(verifier.verify(&info("h", 22, "SHA256:AA")).await);
        assert_eq!(
            sink.count.load(Ordering::SeqCst),
            0,
            "no prompt for a known host"
        );
    }

    /// An unknown host prompts (changed=false); accepting-for-host persists the
    /// fingerprint so the next connect is silent.
    #[tokio::test]
    async fn unknown_host_prompts_and_remember_persists() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:BB")).await });
        resolve_when_ready(&verifier, &sink, true, true).await;

        assert!(handle.await.unwrap(), "accepted key connects");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(!prompt.changed, "first contact is not a changed-key prompt");
        assert_eq!(prompt.fingerprint, "SHA256:BB");
        assert!(
            prompt.previous_keys.is_none(),
            "first contact has no previously-trusted fingerprint to show"
        );
        assert!(
            !prompt.other_key_type,
            "first contact has no other key type"
        );
        // Remembered: a second verify is silent.
        assert_eq!(store.lookup("h:22", "SHA256:BB"), TrustLookup::Trusted);
        assert!(verifier.verify(&info("h", 22, "SHA256:BB")).await);
        assert_eq!(
            sink.count.load(Ordering::SeqCst),
            1,
            "no re-prompt after remember"
        );
    }

    /// #6968: a jump-host prompt carries the hop's place on the path, and an
    /// accepted-for-host key is remembered with its key type.
    #[tokio::test]
    async fn hop_prompt_carries_its_role_and_remember_keeps_the_key_type() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let hop = HostKeyInfo {
            role: Some(HostKeyRole::JumpHost { index: 1, count: 2 }),
            ..info("bastion", 22, "SHA256:HOP")
        };
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&hop).await });
        resolve_when_ready(&verifier, &sink, true, true).await;
        assert!(handle.await.unwrap());

        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert_eq!(
            prompt.role,
            Some(SshHostKeyRole::JumpHost { index: 1, count: 2 })
        );
        let wire = serde_json::to_value(&prompt).unwrap();
        assert_eq!(
            wire["role"],
            serde_json::json!({ "kind": "jumpHost", "index": 1, "count": 2 })
        );
        let key = &store.keys_for("bastion:22")[0];
        assert_eq!(key.key_type.as_deref(), Some("ssh-ed25519"));
        assert!(key.added_at.is_some(), "the date it was trusted is kept");
    }

    /// #7770: the verifier reports the key types its trust store remembers for
    /// a `host:port`, so the connect offers them first; another port or an
    /// unknown host reports none.
    #[test]
    fn trusted_key_types_come_from_the_trust_store() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store.clone(), sink);
        assert!(verifier.trusted_key_types("h", 22).is_empty());

        store.remember_key("h:22", "SHA256:ED", Some("ssh-ed25519"));
        assert_eq!(verifier.trusted_key_types("h", 22), vec!["ssh-ed25519"]);
        assert!(verifier.trusted_key_types("h", 2222).is_empty());
        assert!(verifier.trusted_key_types("other", 22).is_empty());
    }

    /// A direct connect's prompt has no role on the wire (#6968).
    #[tokio::test]
    async fn direct_prompt_has_no_role_field() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:D")).await });
        resolve_when_ready(&verifier, &sink, false, false).await;
        assert!(!handle.await.unwrap());
        let wire = serde_json::to_value(&sink.prompts.lock().unwrap()[0]).unwrap();
        assert!(wire.get("role").is_none(), "got {wire}");
    }

    /// Verify `info` as connect `owner`, answering any prompt with
    /// `answer` (`(accept, remember)`), and return the trust reported for it.
    async fn trust_reported(
        verifier: &Arc<SshHostKeyVerifier>,
        sink: &Arc<RecordingSink>,
        info: HostKeyInfo,
        answer: Option<(bool, bool)>,
    ) -> Option<SshHostKeyTrust> {
        let v = verifier.clone();
        let handle =
            tokio::spawn(async move { with_prompt_owner(Some("tab-t:0"), v.verify(&info)).await });
        if let Some((accept, remember)) = answer {
            resolve_when_ready(verifier, sink, accept, remember).await;
        }
        handle.await.unwrap();
        let event = sink.trusted.lock().unwrap().pop()?;
        assert_eq!(event.owner, "tab-t:0", "reported to the owning connect");
        Some(event.trust)
    }

    /// Each way a key comes to be trusted is reported to the owning connect
    /// for the status-bar SSH chip (#5669); a rejection reports nothing.
    #[tokio::test]
    async fn accepted_keys_report_how_they_were_trusted() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("r:22", "SHA256:R");
        store.remember("c:22", "SHA256:OLD");
        store.remember("d:22", "SHA256:OLD");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));
        let known = info_kh("k", 22, "SHA256:K", KnownHostsStatus::Match);

        let cases = [
            (known, None, Some(SshHostKeyTrust::KnownHosts)),
            (
                info("r", 22, "SHA256:R"),
                None,
                Some(SshHostKeyTrust::Remembered),
            ),
            (
                info("n", 22, "SHA256:N"),
                Some((true, true)),
                Some(SshHostKeyTrust::FirstSeenRemembered),
            ),
            (
                info("o", 22, "SHA256:O"),
                Some((true, false)),
                Some(SshHostKeyTrust::FirstSeenOnce),
            ),
            (
                info("c", 22, "SHA256:NEW"),
                Some((true, true)),
                Some(SshHostKeyTrust::ChangedReplaced),
            ),
            (
                info("d", 22, "SHA256:NEW"),
                Some((true, false)),
                Some(SshHostKeyTrust::ChangedOnce),
            ),
            (info("x", 22, "SHA256:X"), Some((false, false)), None),
        ];
        for (info, answer, expected) in cases {
            let host = info.host.clone();
            assert_eq!(
                trust_reported(&verifier, &sink, info, answer).await,
                expected,
                "host {host}"
            );
        }
    }

    /// A connect with no owner (SFTP, tunnels) reports no trust; the event's
    /// wire shape is snake_case with a camelCase trust (#5669).
    #[tokio::test]
    async fn unowned_connect_reports_no_trust_and_wire_shape() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        assert!(verifier.verify(&info("h", 22, "SHA256:AA")).await);
        assert!(sink.trusted.lock().unwrap().is_empty());

        let wire = serde_json::to_value(SshHostKeyTrustedEvent {
            owner: "tab:0".into(),
            host: "h".into(),
            port: 22,
            key_type: "ssh-ed25519".into(),
            fingerprint: "SHA256:AA".into(),
            trust: SshHostKeyTrust::FirstSeenRemembered,
        })
        .unwrap();
        assert_eq!(wire["trust"], "firstSeenRemembered");
        assert_eq!(wire["key_type"], "ssh-ed25519");
    }

    /// The prompt names the connect that raised it (#5243), so the frontend
    /// pauses that tab's own connect deadline; unscoped, it names none.
    #[tokio::test]
    async fn prompt_carries_the_connects_owner() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let v = verifier.clone();
        let owned = tokio::spawn(async move {
            with_prompt_owner(Some("tab-a:2"), v.verify(&info("h", 22, "SHA256:O"))).await
        });
        resolve_when_ready(&verifier, &sink, true, false).await;
        assert!(owned.await.unwrap());

        let v = verifier.clone();
        let unowned = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:O")).await });
        resolve_when_ready(&verifier, &sink, true, false).await;
        assert!(unowned.await.unwrap());

        let prompts = sink.prompts.lock().unwrap().clone();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0].owner.as_deref(), Some("tab-a:2"));
        assert_eq!(prompts[1].owner, None);
        let wire = serde_json::to_value(&prompts[0]).unwrap();
        assert_eq!(wire["owner"], "tab-a:2", "the owner is on the wire");
    }

    /// The prompt names the connection its connect runs for (#5943) — a
    /// tunnel, an SFTP browser, an agent — so a prompt with no owning tab still
    /// says which connection asks. Unscoped, the field is left off the wire,
    /// so an older frontend sees the shape it knows.
    #[tokio::test]
    async fn prompt_carries_the_connects_connection_name() {
        use termihub_core::backends::ssh::prompt_owner::with_prompt_connection_name;
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let v = verifier.clone();
        let named = tokio::spawn(async move {
            with_prompt_connection_name(Some("web (tunnel)"), v.verify(&info("h", 22, "SHA256:N")))
                .await
        });
        resolve_when_ready(&verifier, &sink, true, false).await;
        assert!(named.await.unwrap());

        let v = verifier.clone();
        let unnamed = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:N")).await });
        resolve_when_ready(&verifier, &sink, true, false).await;
        assert!(unnamed.await.unwrap());

        let prompts = sink.prompts.lock().unwrap().clone();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0].connection_name.as_deref(), Some("web (tunnel)"));
        assert_eq!(prompts[0].owner, None, "a named connect need not be owned");
        assert_eq!(prompts[1].connection_name, None);
        let wire = serde_json::to_value(&prompts[0]).unwrap();
        assert_eq!(wire["connection_name"], "web (tunnel)");
        let wire = serde_json::to_value(&prompts[1]).unwrap();
        assert!(
            wire.get("connection_name").is_none(),
            "an unnamed prompt keeps the old wire shape: {wire}"
        );
    }

    /// A changed key prompts with `changed=true` and is NOT persisted unless
    /// explicitly accepted-for-host; rejecting it aborts the connect.
    #[tokio::test]
    async fn changed_key_warns_and_reject_aborts() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:EVIL")).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(
            !handle.await.unwrap(),
            "rejecting a changed key aborts the connect"
        );
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(prompt.changed, "a changed key must flag the MITM warning");
        assert_eq!(
            prompt.previous_keys,
            Some(vec![prev(None, "SHA256:AA", HostKeySource::Termihub)]),
            "a changed key must carry the previously-trusted fingerprint for comparison"
        );
        // The impostor key was not remembered; the original trust stands.
        assert_eq!(store.lookup("h:22", "SHA256:EVIL"), TrustLookup::Changed);
        assert_eq!(store.lookup("h:22", "SHA256:AA"), TrustLookup::Trusted);
    }

    /// "Replace trusted key" on a changed key replaces what was trusted for the
    /// host: the new key is trusted and the old one no longer is (#5627).
    #[tokio::test]
    async fn changed_key_accept_for_host_replaces_the_old_key() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        store.remember("h:22", "SHA256:BB");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:NEW")).await });
        resolve_when_ready(&verifier, &sink, true, true).await;

        assert!(handle.await.unwrap(), "the replaced key connects");
        assert_eq!(
            store.fingerprints_for("h:22"),
            vec!["SHA256:NEW".to_string()],
            "the old keys are no longer trusted"
        );
        assert_eq!(store.lookup("h:22", "SHA256:AA"), TrustLookup::Changed);
    }

    /// Accept-once (remember=false) connects but does not persist the key.
    #[tokio::test]
    async fn accept_once_does_not_persist() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:CC")).await });
        resolve_when_ready(&verifier, &sink, true, false).await;

        assert!(handle.await.unwrap());
        assert_eq!(
            store.lookup("h:22", "SHA256:CC"),
            TrustLookup::Unknown,
            "accept-once must not remember the key"
        );
    }

    /// A key already present in the user's `~/.ssh/known_hosts` is accepted
    /// silently, with no store lookup and no prompt (#1969).
    #[tokio::test]
    async fn system_known_hosts_match_is_trusted_without_prompt() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        assert!(
            verifier
                .verify(&info_kh("h", 22, "SHA256:AA", KnownHostsStatus::Match))
                .await
        );
        assert_eq!(
            sink.count.load(Ordering::SeqCst),
            0,
            "a key in ~/.ssh/known_hosts needs no prompt"
        );
    }

    /// A key unknown to termiHub's own store but *changed* in the user's
    /// `~/.ssh/known_hosts` prompts with the changed-key MITM warning, not a
    /// first-contact prompt (#1969).
    #[tokio::test]
    async fn changed_in_system_known_hosts_warns_as_changed() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move {
            v.verify(&info_kh("h", 22, "SHA256:NEW", KnownHostsStatus::Changed))
                .await
        });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap(), "rejecting the changed key aborts");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(
            prompt.changed,
            "a key changed in ~/.ssh/known_hosts must flag the MITM warning"
        );
        assert!(
            !prompt.other_key_type,
            "a key of the same type that changed is not an other-type key (#7768)"
        );
        assert!(
            prompt.previous_keys.is_none(),
            "no recorded key was passed in, so there is no prior to show"
        );
    }

    /// A key revoked in known_hosts is refused without a prompt, attended or
    /// unattended, even when termiHub remembers it (#7754).
    #[tokio::test]
    async fn revoked_in_known_hosts_is_refused_without_a_prompt() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store.clone(), sink.clone());
        store.remember("h:22", "SHA256:REV");
        let revoked = info_kh("h", 22, "SHA256:REV", KnownHostsStatus::Revoked);

        assert_eq!(verifier.decide(&revoked).await, HostKeyDecision::Refused);
        assert!(!verifier.verify_unattended(&revoked).await);
        assert!(sink.prompts.lock().unwrap().is_empty(), "nobody is asked");
    }

    /// A host known in known_hosts only under another key type prompts with
    /// the changed-key warning, never first contact (#7754); unattended, it is
    /// refused even when this store remembers the key.
    #[tokio::test]
    async fn known_under_another_algorithm_warns_as_changed() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));
        let other = || info_kh("h", 22, "SHA256:NEW", KnownHostsStatus::KnownOtherAlgorithm);

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&other()).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap(), "rejecting the key aborts");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(prompt.changed);
        assert!(
            prompt.other_key_type,
            "the prompt says keys of a different type are on record (#7768)"
        );

        store.remember("h:22", "SHA256:NEW");
        assert!(!verifier.verify_unattended(&other()).await);
    }

    /// A host that known_hosts covers only by an `@cert-authority` line gets a
    /// first-contact prompt flagged `cert_authority`, so the dialog says its
    /// admin uses host certificates termiHub does not check (#7769).
    #[tokio::test]
    async fn cert_authority_host_prompts_with_the_flag() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));
        let ca = HostKeyInfo {
            known_hosts_cert_authority: true,
            ..info("db.corp", 22, "SHA256:NEW")
        };

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&ca).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap(), "rejecting the key aborts");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(!prompt.changed, "a CA-covered host is still first contact");
        assert!(
            prompt.cert_authority,
            "the prompt says a CA is trusted (#7769)"
        );
        assert!(!prompt.other_key_type);
    }

    /// A plain unknown host carries no `cert_authority` flag (#7769).
    #[tokio::test]
    async fn plain_unknown_host_has_no_cert_authority_flag() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:NEW")).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap());
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(!prompt.cert_authority);
    }

    /// A key changed in `~/.ssh/known_hosts` carries the key that file had
    /// recorded — with its key type — so the prompt can show what was trusted
    /// before beside what is presented now (#5627).
    #[tokio::test]
    async fn changed_in_system_known_hosts_carries_the_recorded_key() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let mut presented = info_kh("h", 22, "SHA256:NEW", KnownHostsStatus::Changed);
        presented.known_hosts_previous = vec![RecordedHostKey {
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:OLD".to_string(),
        }];
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&presented).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap(), "rejecting the changed key aborts");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(prompt.changed);
        assert_eq!(
            prompt.previous_keys,
            Some(vec![prev(
                Some("ssh-ed25519"),
                "SHA256:OLD",
                HostKeySource::KnownHosts
            )]),
            "the key recorded in ~/.ssh/known_hosts is shown as previously trusted"
        );
    }

    /// When both termiHub's store and `~/.ssh/known_hosts` flag the change, the
    /// prompt lists each previously-trusted key once, preferring the entry that
    /// knows the key type (#5627).
    #[tokio::test]
    async fn changed_in_both_stores_lists_each_prior_once() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:OLD");
        store.remember("h:22", "SHA256:OLDER");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let mut presented = info_kh("h", 22, "SHA256:NEW", KnownHostsStatus::Changed);
        presented.known_hosts_previous = vec![RecordedHostKey {
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:OLD".to_string(),
        }];
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&presented).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap());
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert_eq!(
            prompt.previous_keys,
            Some(vec![
                prev(Some("ssh-ed25519"), "SHA256:OLD", HostKeySource::Both),
                prev(None, "SHA256:OLDER", HostKeySource::Termihub),
            ]),
        );
    }

    /// A changed key with several remembered fingerprints (a rotated host)
    /// surfaces every previously-trusted fingerprint for comparison.
    #[tokio::test]
    async fn changed_key_carries_all_remembered_fingerprints() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        store.remember("h:22", "SHA256:BB");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.verify(&info("h", 22, "SHA256:EVIL")).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert!(!handle.await.unwrap(), "rejecting a changed key aborts");
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(prompt.changed);
        assert_eq!(
            prompt.previous_keys,
            Some(vec![
                prev(None, "SHA256:AA", HostKeySource::Termihub),
                prev(None, "SHA256:BB", HostKeySource::Termihub)
            ]),
            "all remembered fingerprints must be shown for a rotated host"
        );
    }

    /// The other-key-type flag is on the wire only when set, so every other
    /// prompt keeps its wire shape (#7768).
    #[test]
    fn other_key_type_is_serialized_only_when_set() {
        let mut event = SshHostKeyPromptEvent {
            prompt_id: "p".to_string(),
            host: "h".to_string(),
            port: 22,
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:NEW".to_string(),
            changed: true,
            previous_keys: None,
            other_key_type: false,
            cert_authority: false,
            owner: None,
            connection_name: None,
            role: None,
        };
        let json = serde_json::to_value(&event).unwrap();
        assert!(json.get("other_key_type").is_none());
        event.other_key_type = true;
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["other_key_type"], serde_json::json!(true));
    }

    /// The cert-authority flag is on the wire only when set, so every other
    /// prompt keeps its wire shape (#7769).
    #[test]
    fn cert_authority_is_serialized_only_when_set() {
        let mut event = SshHostKeyPromptEvent {
            prompt_id: "p".to_string(),
            host: "h".to_string(),
            port: 22,
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:NEW".to_string(),
            changed: false,
            previous_keys: None,
            other_key_type: false,
            cert_authority: false,
            owner: None,
            connection_name: None,
            role: None,
        };
        let json = serde_json::to_value(&event).unwrap();
        assert!(json.get("cert_authority").is_none());
        event.cert_authority = true;
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["cert_authority"], serde_json::json!(true));
    }

    /// A stale/duplicate decision for an unknown prompt id is a no-op.
    #[test]
    fn resolve_unknown_prompt_is_noop() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store, sink);
        assert!(!verifier.resolve("nope", true, true));
    }

    /// A prompt future dropped mid-await (e.g. the connect timed out before the
    /// user answered) must not leak its pending entry (#1979).
    #[tokio::test]
    async fn dropped_prompt_leaves_no_pending_entry() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        // An unknown host prompts and awaits a verdict; never resolve it, and let
        // the timeout drop the future.
        let result = tokio::time::timeout(
            std::time::Duration::from_millis(50),
            verifier.verify(&info("ghost", 22, "SHA256:ZZ")),
        )
        .await;
        assert!(result.is_err(), "verify must not resolve without a verdict");
        assert_eq!(
            sink.count.load(Ordering::SeqCst),
            1,
            "the unknown host should have prompted"
        );

        // The dropped prompt future must have cleaned up its pending entry.
        assert_eq!(
            verifier.pending.lock().expect("pending mutex").len(),
            0,
            "pending prompt entry leaked after the future was dropped"
        );
    }

    // ── Reject vs dismiss (#5185) ─────────────────────────────────────

    /// Rejecting in the prompt is reported as the user's own rejection, so the
    /// connect can say "You rejected the host key" instead of "failed".
    #[tokio::test]
    async fn reject_is_reported_as_rejected_by_user() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.decide(&info("h", 22, "SHA256:EVIL")).await });
        resolve_when_ready(&verifier, &sink, false, false).await;

        assert_eq!(handle.await.unwrap(), HostKeyDecision::RejectedByUser);
        assert!(
            sink.dismissed.lock().unwrap().is_empty(),
            "an answered prompt is not dismissed"
        );
    }

    /// Trusted keys and accepted prompts decide `Accepted`.
    #[tokio::test]
    async fn trusted_and_accepted_keys_decide_accepted() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:AA");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store, sink.clone()));
        assert_eq!(
            verifier.decide(&info("h", 22, "SHA256:AA")).await,
            HostKeyDecision::Accepted
        );

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.decide(&info("n", 22, "SHA256:N")).await });
        resolve_when_ready(&verifier, &sink, true, false).await;
        assert_eq!(handle.await.unwrap(), HostKeyDecision::Accepted);
    }

    /// A prompt whose connect gave up (the core drops the prompt future on an
    /// abort or timeout) is withdrawn from the frontend, and an answer that
    /// arrives afterwards is ignored — a stale "Accept for host" must never
    /// remember a key for a connect that no longer exists (#5185).
    #[tokio::test]
    async fn abandoned_prompt_is_dismissed_and_a_late_answer_ignored() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let result = tokio::time::timeout(
            std::time::Duration::from_millis(50),
            verifier.decide(&info("late", 22, "SHA256:LATE")),
        )
        .await;
        assert!(result.is_err(), "nobody answered");

        let prompt_id = sink.prompts.lock().unwrap()[0].prompt_id.clone();
        assert_eq!(
            *sink.dismissed.lock().unwrap(),
            vec![prompt_id.clone()],
            "the unanswered prompt must be dismissed exactly once"
        );
        assert!(
            !verifier.resolve(&prompt_id, true, true),
            "a late answer to a dismissed prompt must be ignored"
        );
        assert_eq!(
            store.lookup("late:22", "SHA256:LATE"),
            TrustLookup::Unknown,
            "a late Accept for host must not remember the key"
        );
    }

    // ── known_hosts "changed" beats a remembered key; one first contact per host (#7755) ──

    /// Wait until `n` prompts have been emitted (failing after a few seconds
    /// rather than hanging).
    async fn wait_for_prompts(sink: &Arc<RecordingSink>, n: usize) {
        let wait = async {
            while sink.count.load(Ordering::SeqCst) < n {
                tokio::task::yield_now().await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), wait)
            .await
            .unwrap_or_else(|_| panic!("expected {n} prompt(s)"));
    }

    /// Await `fut`, failing after a few seconds rather than hanging.
    async fn within<T>(fut: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(std::time::Duration::from_secs(5), fut)
            .await
            .expect("timed out")
    }

    /// Let spawned decides run for a while without answering anything.
    async fn settle() {
        for _ in 0..200 {
            tokio::task::yield_now().await;
        }
    }

    /// A key remembered in termiHub must not silently override a "changed"
    /// verdict from `~/.ssh/known_hosts` (K1 leaked, the host was re-keyed to
    /// K2 through known_hosts, an attacker presents K1): the attended path
    /// shows the changed-key prompt listing both trust sources.
    #[tokio::test]
    async fn remembered_key_with_changed_known_hosts_prompts_as_changed() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:K1");
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let mut presented = info_kh("h", 22, "SHA256:K1", KnownHostsStatus::Changed);
        presented.known_hosts_previous = vec![RecordedHostKey {
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:K2".to_string(),
        }];
        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.decide(&presented).await });
        let answered = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            resolve_when_ready(&verifier, &sink, false, false),
        );
        let _ = answered.await;

        assert_eq!(
            within(handle).await.unwrap(),
            HostKeyDecision::RejectedByUser,
            "a remembered key must not connect silently past a changed known_hosts"
        );
        let prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(prompt.changed, "the changed-key warning is shown");
        assert_eq!(
            prompt.previous_keys,
            Some(vec![
                prev(None, "SHA256:K1", HostKeySource::Termihub),
                prev(Some("ssh-ed25519"), "SHA256:K2", HostKeySource::KnownHosts),
            ]),
            "the prompt names the remembered key and the known_hosts key"
        );
    }

    /// The unattended path refuses the same case, without prompting.
    #[tokio::test]
    async fn remembered_key_with_changed_known_hosts_is_refused_unattended() {
        let store = Arc::new(SshTrustStore::in_memory());
        store.remember("h:22", "SHA256:K1");
        let sink = Arc::new(RecordingSink::default());
        let verifier = SshHostKeyVerifier::new(store, sink.clone());

        assert!(
            !verifier
                .verify_unattended(&info_kh("h", 22, "SHA256:K1", KnownHostsStatus::Changed))
                .await
        );
        assert_eq!(sink.count.load(Ordering::SeqCst), 0);
    }

    /// Two concurrent first contacts for one new host with different keys
    /// (one of them an attacker's) must never both end up trusted: only one
    /// prompt is open at a time, and the second is re-checked after the first
    /// is answered — it is now a *changed* key, so "Accept for host" replaces
    /// rather than appends.
    #[tokio::test]
    async fn concurrent_first_contact_prompts_trust_exactly_one_key() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v1 = verifier.clone();
        let first = tokio::spawn(async move { v1.decide(&info("h", 22, "SHA256:K1")).await });
        let v2 = verifier.clone();
        let second = tokio::spawn(async move { v2.decide(&info("h", 22, "SHA256:K2")).await });

        wait_for_prompts(&sink, 1).await;
        settle().await;
        assert_eq!(
            sink.count.load(Ordering::SeqCst),
            1,
            "only one prompt per host:port is open at a time"
        );
        let first_prompt = sink.prompts.lock().unwrap()[0].clone();
        assert!(!first_prompt.changed, "the first one is first contact");
        assert!(verifier.resolve(&first_prompt.prompt_id, true, true));

        wait_for_prompts(&sink, 2).await;
        let second_prompt = sink.prompts.lock().unwrap()[1].clone();
        assert!(
            second_prompt.changed,
            "after the first key was remembered, the other key is a changed key"
        );
        assert_ne!(first_prompt.fingerprint, second_prompt.fingerprint);
        assert!(verifier.resolve(&second_prompt.prompt_id, true, true));

        assert_eq!(first.await.unwrap(), HostKeyDecision::Accepted);
        assert_eq!(second.await.unwrap(), HostKeyDecision::Accepted);
        assert_eq!(
            store.fingerprints_for("h:22"),
            vec![second_prompt.fingerprint.clone()],
            "exactly one key is trusted for the host"
        );
    }

    /// A second connect presenting the key the first prompt just remembered
    /// waits for that prompt and then connects without a prompt of its own.
    #[tokio::test]
    async fn concurrent_first_contact_with_the_same_key_prompts_once() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v1 = verifier.clone();
        let first = tokio::spawn(async move { v1.decide(&info("h", 22, "SHA256:K1")).await });
        let v2 = verifier.clone();
        let second = tokio::spawn(async move { v2.decide(&info("h", 22, "SHA256:K1")).await });

        wait_for_prompts(&sink, 1).await;
        settle().await;
        let id = sink.prompts.lock().unwrap()[0].prompt_id.clone();
        assert!(verifier.resolve(&id, true, true));

        assert_eq!(within(first).await.unwrap(), HostKeyDecision::Accepted);
        assert_eq!(within(second).await.unwrap(), HostKeyDecision::Accepted);
        assert_eq!(sink.count.load(Ordering::SeqCst), 1, "one prompt only");
        assert_eq!(
            store.fingerprints_for("h:22"),
            vec!["SHA256:K1".to_string()]
        );
    }

    /// If a different key was remembered for the host while a first-contact
    /// prompt was open (e.g. by an import), "Accept for host" does not append a
    /// second key: the decision is asked again as a changed key.
    #[tokio::test]
    async fn store_changed_during_first_contact_prompt_asks_again_as_changed() {
        let store = Arc::new(SshTrustStore::in_memory());
        let sink = Arc::new(RecordingSink::default());
        let verifier = Arc::new(SshHostKeyVerifier::new(store.clone(), sink.clone()));

        let v = verifier.clone();
        let handle = tokio::spawn(async move { v.decide(&info("h", 22, "SHA256:K2")).await });
        wait_for_prompts(&sink, 1).await;
        store.remember("h:22", "SHA256:K1");
        let id = sink.prompts.lock().unwrap()[0].prompt_id.clone();
        assert!(verifier.resolve(&id, true, true));

        wait_for_prompts(&sink, 2).await;
        let again = sink.prompts.lock().unwrap()[1].clone();
        assert!(again.changed, "asked again as a changed key");
        assert!(verifier.resolve(&again.prompt_id, false, false));

        assert_eq!(handle.await.unwrap(), HostKeyDecision::RejectedByUser);
        assert_eq!(
            store.fingerprints_for("h:22"),
            vec!["SHA256:K1".to_string()]
        );
    }
}
