//! SSH server host-key verification hook (#1959).
//!
//! Historically [`TermiHubHandler::check_server_key`](super::handler) accepted
//! **every** server host key unconditionally — a blind-accept that defeats the
//! very man-in-the-middle protection SSH exists to provide (worse through a jump
//! host into an untrusted network). This module replaces that with a pluggable
//! [`HostKeyVerifier`]: the handler computes the presented key's SHA-256
//! fingerprint and asks the process-wide verifier whether to trust it.
//!
//! ## Why a process-global verifier
//!
//! An SSH connect is driven from a dozen call sites (terminal sessions, tunnels,
//! SFTP, agent deploy, monitoring, jump-host hops). Threading a verifier through
//! every one of them — and through the serializable [`SshConfig`](crate::config)
//! — would be invasive and collision-prone. Instead the desktop app registers a
//! single verifier once at startup via [`set_host_key_verifier`]; the handler
//! looks it up through [`host_key_verifier`]. The verifier implementation lives
//! in the host crate (`src-tauri`), which owns the config directory and the UI,
//! exactly like the RDP certificate trust store it mirrors.
//!
//! ## Default (no verifier registered) — strict, known_hosts-only (#1969)
//!
//! When no verifier is registered — the remote agent, other headless paths,
//! bare-`core` unit tests — there is no UI to ask, so the key **cannot** be
//! confirmed interactively. Rather than blind-accept (the pre-#1969 behaviour,
//! which merely warned), the default policy is strict: trust **only** keys
//! already recorded in the host's own OpenSSH `~/.ssh/known_hosts`, and refuse
//! everything else. An unknown host, a changed key, and a key the file cannot
//! vouch for are all rejected, so a headless agent connecting through a jump
//! host never silently accepts an arbitrary or changed server key. The
//! security-critical desktop client registers a trust-on-first-use verifier
//! that additionally prompts the user, so it can accept new hosts interactively.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use async_trait::async_trait;
use tracing::{debug, warn};

/// The SHA-256 fingerprint of a presented host key, in OpenSSH `SHA256:BASE64`
/// form (e.g. `SHA256:Nh0Me49Zh9fDw/VYUfq43IJmI1T+XrjiYONPND8GzaM`) — the same
/// string `ssh` prints and a server administrator can read out for comparison.
pub fn fingerprint_sha256(key: &russh::keys::PublicKey) -> String {
    key.fingerprint(russh::keys::HashAlg::Sha256).to_string()
}

/// The host key's algorithm name, e.g. `ssh-ed25519` / `ecdsa-sha2-nistp256`.
pub fn key_algorithm(key: &russh::keys::PublicKey) -> String {
    key.algorithm().as_str().to_string()
}

/// The host key in OpenSSH `type base64` form, as a known_hosts line records
/// it (#8252). Empty in the (not expected) case that the key cannot be
/// encoded; a replace then fails with a reason instead of writing a bad line.
pub fn openssh_public_key(key: &russh::keys::PublicKey) -> String {
    let mut key = key.clone();
    key.set_comment("");
    key.to_openssh().unwrap_or_default()
}

/// The verdict of consulting the OpenSSH known_hosts files (the user's
/// `~/.ssh/known_hosts`, then the system-wide `ssh_known_hosts`) for a
/// presented server key (#1969, #7754).
///
/// This is the trust source honoured everywhere: the desktop accepts a `Match`
/// silently (exactly as `ssh` would), and the headless default policy trusts a
/// `Match` and refuses anything else. `Changed` and `KnownOtherAlgorithm` are
/// the possible-MITM cases and must never be quietly accepted; `Revoked` is
/// refused before anybody is asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnownHostsStatus {
    /// The presented key matches an entry for this host — already trusted.
    Match,
    /// The host is recorded, but with a **different** key of the same
    /// algorithm (possible MITM).
    Changed,
    /// The host is not recorded or no known_hosts file exists — the files
    /// cannot vouch for this key.
    Unknown,
    /// The presented key is marked `@revoked` for this host (#7754). It must be
    /// refused outright: never offered for acceptance, never remembered.
    Revoked,
    /// The host is recorded only with keys of **other** algorithms (#7754).
    /// OpenSSH says "keys of a different type are already known"; this is
    /// warned about like a changed key, never treated as first contact.
    KnownOtherAlgorithm,
}

impl KnownHostsStatus {
    /// Whether a prompt must warn as for a changed key (possible MITM) rather
    /// than offer first contact: a changed key, or a host known only under
    /// another key algorithm (#7754).
    pub fn warns_as_changed(self) -> bool {
        matches!(self, Self::Changed | Self::KnownOtherAlgorithm)
    }

    /// Whether the key is refused before any verifier or prompt is consulted:
    /// a key the user revoked (#7754).
    pub fn refuses_outright(self) -> bool {
        matches!(self, Self::Revoked)
    }
}

/// What the known_hosts files say about a presented key: the
/// [`status`](Self::status) and, when the key would replace recorded keys
/// ([`KnownHostsStatus::Changed`] or [`KnownHostsStatus::KnownOtherAlgorithm`]),
/// those [`previous`](Self::previous) keys, so a prompt can show them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownHostsVerdict {
    /// The verdict for the presented key.
    pub status: KnownHostsStatus,
    /// The recorded keys the presented one would replace; empty otherwise.
    pub previous: Vec<RecordedHostKey>,
    /// Whether an `@cert-authority` line in known_hosts covers this host
    /// (#7769): its admin uses SSH host certificates, which termiHub does not
    /// verify, so the plain key is checked and a prompt says so. Never set for
    /// [`KnownHostsStatus::Match`] or [`KnownHostsStatus::Revoked`].
    pub cert_authority: bool,
}

/// Consult the known_hosts files for a presented server key (#1969, #7754):
/// `~/.ssh/known_hosts`, then the system-wide file
/// (`/etc/ssh/ssh_known_hosts`, `%ProgramData%\ssh\ssh_known_hosts` on
/// Windows), both read-only. Lines that cannot be read are skipped with a log.
/// An empty host (never expected from a real connect) is `Unknown`. A
/// test-bridge build may redirect the lookup with
/// [`set_known_hosts_file_override`].
pub fn lookup_system_known_hosts(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
) -> KnownHostsVerdict {
    super::known_hosts::lookup(host, port, key, &system_known_hosts_files())
}

/// The [`KnownHostsStatus`] part of [`lookup_system_known_hosts`].
pub fn check_system_known_hosts(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
) -> KnownHostsStatus {
    lookup_system_known_hosts(host, port, key).status
}

/// The host-key algorithms to offer when connecting to `host:port`: russh's
/// default list with the key types already recorded in known_hosts for the
/// host first, as OpenSSH orders `HostKeyAlgorithms` (#7754), then the key
/// types the host-key verifier trusts for it (termiHub's own trust store,
/// #7770). The genuine server then presents the key that is on record instead
/// of one of another type, which would warn as a possible MITM.
///
/// `verifier` overrides the process-wide one (tests only); with neither, only
/// known_hosts is consulted.
pub fn preferred_host_key_algorithms(
    host: &str,
    port: u16,
    verifier: Option<Arc<dyn HostKeyVerifier>>,
) -> Vec<russh::keys::Algorithm> {
    let recorded = super::known_hosts::recorded_algorithms(host, port, &system_known_hosts_files());
    let trusted = verifier
        .or_else(host_key_verifier)
        .map(|v| v.trusted_key_types(host, port))
        .unwrap_or_default();
    host_key_algorithm_order(&recorded, &trusted, &russh::Preferred::DEFAULT.key)
}

/// `default` reordered so the `recorded` known_hosts key types come first,
/// then the `trusted` key types (algorithm names such as `ssh-ed25519`, from
/// the verifier's own store), then the rest (#7770). Names russh cannot parse
/// are skipped; nothing is added to or dropped from `default`.
fn host_key_algorithm_order(
    recorded: &[russh::keys::Algorithm],
    trusted: &[String],
    default: &[russh::keys::Algorithm],
) -> Vec<russh::keys::Algorithm> {
    let trusted: Vec<russh::keys::Algorithm> = trusted
        .iter()
        .filter_map(|name| match name.parse::<russh::keys::Algorithm>() {
            Ok(algorithm) => Some(algorithm),
            Err(_) => {
                debug!(key_type = %name, "ignoring an unknown trusted host-key type");
                None
            }
        })
        .collect();
    // Promote the store's types first, then known_hosts' over them: the
    // partition keeps relative order, so known_hosts types lead, store types
    // follow, and the remaining defaults come last.
    let by_store = super::known_hosts::preferred_key_order(&trusted, default);
    super::known_hosts::preferred_key_order(recorded, &by_store)
}

/// The known_hosts files consulted, in order: the override alone when one is
/// set, else the user's file and the system-wide one.
fn system_known_hosts_files() -> Vec<PathBuf> {
    match KNOWN_HOSTS_FILE_OVERRIDE.get() {
        Some(path) => vec![path.clone()],
        None => super::known_hosts::known_hosts_files(
            std::env::home_dir().as_deref(),
            super::known_hosts::global_known_hosts_file().as_deref(),
        ),
    }
}

pub use super::known_hosts_edit::{
    preview_known_host_replacement, replace_known_host_keys, KnownHostsEditError,
    KnownHostsReplacePreview, KnownHostsReplacement,
};

/// The user's own known_hosts file, the only one termiHub may change (#7819):
/// the [`set_known_hosts_file_override`] path when one is set, else
/// `~/.ssh/known_hosts`. `None` when the home directory is unknown. The
/// system-wide file is never changed.
pub fn user_known_hosts_file() -> Option<PathBuf> {
    match KNOWN_HOSTS_FILE_OVERRIDE.get() {
        Some(path) => Some(path.clone()),
        None => std::env::home_dir().map(|home| home.join(".ssh").join("known_hosts")),
    }
}

/// A replacement for the known_hosts files, set at most once per process.
static KNOWN_HOSTS_FILE_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

/// Make the known_hosts lookups read `path` **instead of** both
/// `~/.ssh/known_hosts` and the system-wide file for the rest of the process
/// (#4339, #7754).
///
/// This is a **test seam**, not a feature: the desktop app calls it only in a
/// `test-bridge` build launched by the system-test harness, so the harness can
/// pre-trust its throwaway sshd in a per-run file and never edit, or depend
/// on, the machine's real trust files. Production builds never call it.
/// Returns `false` (and keeps the first path) when an override is already set.
pub fn set_known_hosts_file_override(path: PathBuf) -> bool {
    KNOWN_HOSTS_FILE_OVERRIDE.set(path).is_ok()
}

/// A host key recorded in known_hosts: its algorithm and SHA-256
/// fingerprint, in the same forms as [`HostKeyInfo::key_type`] and
/// [`HostKeyInfo::fingerprint`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedHostKey {
    /// The key algorithm, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
}

/// The key(s) known_hosts records for `host:port` that a presented `key`
/// would *replace* (#5627): the [`previous`](KnownHostsVerdict::previous) part
/// of [`lookup_system_known_hosts`]. Empty unless the key is
/// [`KnownHostsStatus::Changed`] or [`KnownHostsStatus::KnownOtherAlgorithm`].
pub fn recorded_known_host_keys(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
) -> Vec<RecordedHostKey> {
    lookup_system_known_hosts(host, port, key).previous
}

/// The details of a server host key a [`HostKeyVerifier`] decides whether to
/// trust.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostKeyInfo {
    /// The host being connected to (the value from the connection config).
    pub host: String,
    /// The TCP port of the SSH server.
    pub port: u16,
    /// The key algorithm, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
    /// The presented key in OpenSSH `type base64` form, so a confirmed
    /// "Replace trusted key" can write it into known_hosts (#8252).
    pub public_key: String,
    /// What the host's own `~/.ssh/known_hosts` says about this key (#1969).
    /// Both the strict headless default and the desktop verifier consult it so a
    /// key recorded there is trusted and a *changed* key is never quietly
    /// accepted.
    pub known_hosts: KnownHostsStatus,
    /// When [`known_hosts`](Self::known_hosts) is
    /// [`KnownHostsStatus::Changed`], the key(s) that file had recorded for the
    /// host, so a prompt can show what was trusted before (#5627). Empty
    /// otherwise.
    pub known_hosts_previous: Vec<RecordedHostKey>,
    /// Whether known_hosts trusts a certificate authority for this host
    /// (an `@cert-authority` line, #7769). termiHub does not verify host
    /// certificates, so a prompt says the admin uses them and asks the user
    /// to compare the fingerprint instead.
    pub known_hosts_cert_authority: bool,
    /// Where this host sits on the connect's path (#6968): a jump-host hop or
    /// the target reached through hops. `None` for a direct connect, so a
    /// prompt for a host that is not the connection's own can say it is a hop.
    pub role: Option<HostKeyRole>,
}

/// Where a host whose key is checked sits on a connect's jump-host path
/// (#6968).
///
/// A connection through `ssh -J edge,bastion prod` checks three host keys; the
/// trust prompt for `edge` would otherwise show a host the user did not open
/// and could not tell from an attack.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyRole {
    /// Hop `index` (1-based, outermost first) of a chain of `count` jump hosts.
    JumpHost { index: usize, count: usize },
    /// The connection's own target, reached through `hops` jump hosts.
    Target { hops: usize },
}

impl HostKeyInfo {
    /// The `host:port` key used to index a trust store, matching the RDP store's
    /// keying (#1767).
    pub fn host_port(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

/// How long an interactive host-key trust prompt may stay unanswered before
/// the connect fails (#5185).
///
/// The prompt's wait is excluded from the connect timeout (comparing a
/// fingerprint with what an administrator reads out takes time), so this is the
/// only bound on it. It matches the keyboard-interactive prompt's bound.
pub const HOST_KEY_PROMPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// The outcome of a host-key trust decision (#5185).
///
/// A plain `bool` cannot tell a **person** saying no from a policy refusing
/// without asking — and the two need different words: "You rejected the host
/// key" is only true when somebody actually did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyDecision {
    /// Trust the key and proceed with the handshake.
    Accepted,
    /// Refused by policy, without asking anybody (the strict headless default,
    /// or a verifier that cannot prompt).
    Refused,
    /// The user was asked and rejected the key (the trust prompt's Reject, or
    /// closing it).
    RejectedByUser,
}

impl HostKeyDecision {
    /// Whether the handshake may proceed.
    pub fn is_accepted(self) -> bool {
        matches!(self, Self::Accepted)
    }
}

/// Decides whether a presented server host key should be trusted (#1959).
///
/// Called from the russh handshake (on russh's session task); implementations
/// may block on an interactive user prompt. That wait is excluded from the
/// connect timeout and bounded by [`HOST_KEY_PROMPT_TIMEOUT`] instead; when the
/// connect is aborted or times out the pending decision future is dropped, so
/// an implementation must treat a drop as "no answer" (#5185).
#[async_trait]
pub trait HostKeyVerifier: Send + Sync {
    /// Return `true` to accept the key and proceed, `false` to reject and abort
    /// the connection.
    async fn verify(&self, info: &HostKeyInfo) -> bool;

    /// Like [`verify`](Self::verify), but saying whether a refusal came from the
    /// user (#5185). The default maps `false` to [`HostKeyDecision::Refused`];
    /// a verifier that prompts overrides it to report
    /// [`HostKeyDecision::RejectedByUser`] when the user said no.
    async fn decide(&self, info: &HostKeyInfo) -> HostKeyDecision {
        if self.verify(info).await {
            HostKeyDecision::Accepted
        } else {
            HostKeyDecision::Refused
        }
    }

    /// Decide **without prompting** whether to trust the key, for an
    /// unattended connect (a scheduled run, #3527): only a key that is already
    /// trusted is accepted; anything that would need the user's decision is
    /// refused. The default is the strict headless policy (trust only
    /// `~/.ssh/known_hosts`); a verifier with its own trust store overrides it
    /// to consult that store too.
    async fn verify_unattended(&self, info: &HostKeyInfo) -> bool {
        default_verify(info)
    }

    /// The host-key types (algorithm names such as `ssh-ed25519`) this
    /// verifier already trusts for `host:port` in its own store, so the
    /// connect can offer them first and the genuine server presents the
    /// remembered key (#7770). known_hosts is consulted separately; the
    /// default trusts nothing beyond it.
    fn trusted_key_types(&self, _host: &str, _port: u16) -> Vec<String> {
        Vec::new()
    }
}

/// The process-wide verifier, registered once by the host application.
static VERIFIER: OnceLock<Arc<dyn HostKeyVerifier>> = OnceLock::new();

/// Register the process-wide host-key verifier. Returns `false` if one was
/// already registered (first registration wins); the app registers exactly once
/// at startup.
pub fn set_host_key_verifier(verifier: Arc<dyn HostKeyVerifier>) -> bool {
    VERIFIER.set(verifier).is_ok()
}

/// The registered verifier, or `None` when none has been set (agent / tests).
pub fn host_key_verifier() -> Option<Arc<dyn HostKeyVerifier>> {
    VERIFIER.get().cloned()
}

/// Decide whether to accept a presented host key.
///
/// Delegates to the registered [`HostKeyVerifier`]'s
/// [`decide`](HostKeyVerifier::decide); with none registered it applies the
/// strict headless default ([`default_verify`]) — trust only keys already in
/// `~/.ssh/known_hosts`, refuse everything else (see the module docs).
///
/// `verifier` overrides the process-wide one (tests only).
pub(crate) async fn decide_host_key(
    info: &HostKeyInfo,
    verifier: Option<Arc<dyn HostKeyVerifier>>,
) -> HostKeyDecision {
    match verifier.or_else(host_key_verifier) {
        Some(verifier) => verifier.decide(info).await,
        None if default_verify(info) => HostKeyDecision::Accepted,
        None => HostKeyDecision::Refused,
    }
}

/// Decide whether to accept a presented host key for an **unattended**
/// connect (#3527): never prompts. Delegates to the registered verifier's
/// [`HostKeyVerifier::verify_unattended`], or the strict headless default.
pub(crate) async fn verify_host_key_unattended(info: &HostKeyInfo) -> bool {
    match host_key_verifier() {
        Some(verifier) => verifier.verify_unattended(info).await,
        None => default_verify(info),
    }
}

/// The strict default policy for headless paths with no interactive verifier
/// (the remote agent, other server-side paths, tests) — #1969.
///
/// Trusts **only** a key already present in the host's `~/.ssh/known_hosts`
/// ([`KnownHostsStatus::Match`]); an unknown host, a *changed* key, and a key the
/// file cannot vouch for are all refused. It never blind-accepts, so a headless
/// agent connecting through a jump host cannot be silently man-in-the-middled.
/// The refusal is logged so the desktop (which surfaces the agent's stderr) can
/// see why a connect failed.
fn default_verify(info: &HostKeyInfo) -> bool {
    match info.known_hosts {
        KnownHostsStatus::Match => true,
        KnownHostsStatus::Changed => {
            warn!(
                host = %info.host,
                port = info.port,
                fingerprint = %info.fingerprint,
                "SSH host key CHANGED from ~/.ssh/known_hosts and no verifier is registered; \
                 refusing the connection (possible MITM)"
            );
            false
        }
        KnownHostsStatus::Revoked => {
            warn!(
                host = %info.host,
                port = info.port,
                fingerprint = %info.fingerprint,
                "SSH host key is REVOKED in known_hosts; refusing the connection"
            );
            false
        }
        KnownHostsStatus::KnownOtherAlgorithm => {
            warn!(
                host = %info.host,
                port = info.port,
                fingerprint = %info.fingerprint,
                key_type = %info.key_type,
                "SSH host is known with keys of a different type and no verifier is \
                 registered; refusing the connection (possible MITM)"
            );
            false
        }
        KnownHostsStatus::Unknown => {
            warn!(
                host = %info.host,
                port = info.port,
                fingerprint = %info.fingerprint,
                "unknown SSH host key and no verifier is registered; refusing the connection \
                 (add the host to ~/.ssh/known_hosts to trust it)"
            );
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct FixedVerifier {
        accept: bool,
        called: AtomicBool,
    }

    #[async_trait]
    impl HostKeyVerifier for FixedVerifier {
        async fn verify(&self, _info: &HostKeyInfo) -> bool {
            self.called.store(true, Ordering::SeqCst);
            self.accept
        }
    }

    fn sample_info() -> HostKeyInfo {
        HostKeyInfo {
            host: "example.com".to_string(),
            port: 2222,
            key_type: "ssh-ed25519".to_string(),
            fingerprint: "SHA256:AABBCC".to_string(),
            public_key: String::new(),
            known_hosts: KnownHostsStatus::Unknown,
            known_hosts_previous: Vec::new(),
            known_hosts_cert_authority: false,
            role: None,
        }
    }

    #[test]
    fn host_port_keys_like_the_rdp_store() {
        assert_eq!(sample_info().host_port(), "example.com:2222");
    }

    /// The strict headless default (no verifier registered) trusts a key already
    /// in `~/.ssh/known_hosts` and refuses an unknown or changed key — it must
    /// never blind-accept as it did before #1969.
    #[test]
    fn default_policy_trusts_only_known_hosts_matches() {
        let with = |status| HostKeyInfo {
            known_hosts: status,
            ..sample_info()
        };
        assert!(
            default_verify(&with(KnownHostsStatus::Match)),
            "a key recorded in ~/.ssh/known_hosts is trusted"
        );
        assert!(
            !default_verify(&with(KnownHostsStatus::Unknown)),
            "an unknown host key must be refused headless (no blind accept)"
        );
        assert!(
            !default_verify(&with(KnownHostsStatus::Changed)),
            "a changed host key must be refused headless (possible MITM)"
        );
    }

    /// A revoked key and a host known only under another algorithm are both
    /// refused headless, and both warn like a changed key (#7754).
    #[test]
    fn revoked_and_other_algorithm_keys_are_never_trusted() {
        let with = |status| HostKeyInfo {
            known_hosts: status,
            ..sample_info()
        };
        assert!(!default_verify(&with(KnownHostsStatus::Revoked)));
        assert!(!default_verify(&with(
            KnownHostsStatus::KnownOtherAlgorithm
        )));
        assert!(KnownHostsStatus::Changed.warns_as_changed());
        assert!(KnownHostsStatus::KnownOtherAlgorithm.warns_as_changed());
        assert!(!KnownHostsStatus::Unknown.warns_as_changed());
        assert!(!KnownHostsStatus::Match.warns_as_changed());
    }

    /// Only a revoked key is refused before any verifier is asked (#7754).
    #[test]
    fn only_a_revoked_key_is_refused_outright() {
        assert!(KnownHostsStatus::Revoked.refuses_outright());
        for status in [
            KnownHostsStatus::Match,
            KnownHostsStatus::Changed,
            KnownHostsStatus::Unknown,
            KnownHostsStatus::KnownOtherAlgorithm,
        ] {
            assert!(!status.refuses_outright(), "{status:?}");
        }
    }

    /// A fixed ed25519 public key (the known_hosts reader itself is tested in
    /// `known_hosts_tests.rs`, #7754).
    const RECORDED_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ recorded";

    fn public_key(openssh: &str) -> russh::keys::PublicKey {
        russh::keys::PublicKey::from_openssh(openssh).expect("parse test public key")
    }

    /// An empty host (never expected from a real connect) resolves to `Unknown`
    /// rather than touching the filesystem, so the strict default refuses it.
    #[test]
    fn empty_host_is_unknown() {
        assert_eq!(
            check_system_known_hosts("", 22, &public_key(RECORDED_KEY)),
            KnownHostsStatus::Unknown
        );
    }

    /// The default `decide` reports a `false` verdict as a policy refusal, never
    /// as the user's rejection — only a prompting verifier can claim that
    /// (#5185).
    #[tokio::test]
    async fn default_decide_maps_verify_to_policy_outcomes() {
        let refuse = FixedVerifier {
            accept: false,
            called: AtomicBool::new(false),
        };
        assert_eq!(
            refuse.decide(&sample_info()).await,
            HostKeyDecision::Refused
        );
        let accept = FixedVerifier {
            accept: true,
            called: AtomicBool::new(false),
        };
        assert_eq!(
            accept.decide(&sample_info()).await,
            HostKeyDecision::Accepted
        );
        assert!(HostKeyDecision::Accepted.is_accepted());
        assert!(!HostKeyDecision::Refused.is_accepted());
        assert!(!HostKeyDecision::RejectedByUser.is_accepted());
    }

    /// A registered verifier's verdict is what `decide_host_key` returns, and the
    /// verifier is actually consulted (no blind accept).
    #[tokio::test]
    async fn registered_verifier_is_consulted() {
        // OnceLock is process-global and set-once; exercise the trait directly so
        // this test does not depend on global registration order.
        let verifier = FixedVerifier {
            accept: false,
            called: AtomicBool::new(false),
        };
        let accepted = verifier.verify(&sample_info()).await;
        assert!(!accepted, "a rejecting verifier must reject");
        assert!(
            verifier.called.load(Ordering::SeqCst),
            "the verifier must be consulted"
        );
    }

    // ── #7770: trust-store key types in the host-key preference ─────────────

    use russh::keys::Algorithm;

    fn ed25519() -> Algorithm {
        "ssh-ed25519".parse().unwrap()
    }

    fn ecdsa() -> Algorithm {
        "ecdsa-sha2-nistp256".parse().unwrap()
    }

    /// The issue's case: the server prefers ecdsa, termiHub remembers its
    /// ed25519 key, known_hosts knows nothing. ed25519 must be offered first.
    #[test]
    fn trusted_store_type_is_offered_first() {
        let default = vec![ecdsa(), ed25519()];
        let ordered = host_key_algorithm_order(&[], &["ssh-ed25519".to_string()], &default);
        assert_eq!(ordered, vec![ed25519(), ecdsa()]);
    }

    #[test]
    fn known_hosts_types_lead_store_types() {
        let rsa: Algorithm = "rsa-sha2-512".parse().unwrap();
        let default = vec![ed25519(), ecdsa(), rsa.clone()];
        let ordered = host_key_algorithm_order(
            std::slice::from_ref(&rsa),
            &["ecdsa-sha2-nistp256".to_string()],
            &default,
        );
        assert_eq!(ordered, vec![rsa, ecdsa(), ed25519()]);
    }

    #[test]
    fn store_types_are_promoted_without_adding_or_dropping() {
        let default = russh::Preferred::DEFAULT.key.to_vec();
        let ordered = host_key_algorithm_order(
            &[],
            &[
                "ssh-rsa".to_string(),
                "not-a-key-type".to_string(),
                "ssh-ed25519".to_string(),
            ],
            &default,
        );
        assert_eq!(ordered.len(), default.len(), "nothing dropped or added");
        let first_other = ordered
            .iter()
            .position(|a| !matches!(a, Algorithm::Rsa { .. } | Algorithm::Ed25519))
            .unwrap();
        assert!(
            first_other >= 3,
            "ed25519 and every RSA variant lead: {ordered:?}"
        );
        assert_eq!(
            host_key_algorithm_order(&[], &[], &default),
            default,
            "nothing trusted keeps russh's own order"
        );
    }

    #[test]
    fn default_verifier_trusts_no_key_types() {
        let verifier = FixedVerifier {
            accept: true,
            called: AtomicBool::new(false),
        };
        assert!(verifier.trusted_key_types("example.com", 22).is_empty());
    }

    struct StoreVerifier;

    #[async_trait]
    impl HostKeyVerifier for StoreVerifier {
        async fn verify(&self, _info: &HostKeyInfo) -> bool {
            false
        }

        fn trusted_key_types(&self, host: &str, port: u16) -> Vec<String> {
            if (host, port) == ("store.example", 2222) {
                vec!["ecdsa-sha2-nistp256".to_string()]
            } else {
                Vec::new()
            }
        }
    }

    /// The connect path asks the given verifier for the host's trusted types.
    /// The host is unknown to any known_hosts file, so only the store counts.
    #[test]
    fn preferred_algorithms_consult_the_verifier() {
        let verifier: Arc<dyn HostKeyVerifier> = Arc::new(StoreVerifier);
        let ordered = preferred_host_key_algorithms("store.example", 2222, Some(verifier.clone()));
        // ecdsa is not russh's first choice, so leading proves the promotion.
        assert_ne!(russh::Preferred::DEFAULT.key[0], ecdsa());
        assert_eq!(ordered[0], ecdsa());
        assert_eq!(ordered.len(), russh::Preferred::DEFAULT.key.len());
        let other = preferred_host_key_algorithms("other.example", 2222, Some(verifier));
        assert_eq!(other, russh::Preferred::DEFAULT.key.to_vec());
    }
}
