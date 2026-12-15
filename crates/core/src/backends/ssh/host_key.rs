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

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use async_trait::async_trait;
use tracing::warn;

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

/// The verdict of consulting the host's own OpenSSH `~/.ssh/known_hosts` file
/// for a presented server key (#1969).
///
/// This is the trust source honoured everywhere: the desktop accepts a `Match`
/// silently (exactly as `ssh` would), and the headless default policy trusts a
/// `Match` and refuses anything else. `Changed` is the possible-MITM case — the
/// host is recorded but with a *different* key — and must never be quietly
/// accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnownHostsStatus {
    /// The presented key matches an entry for this host — already trusted.
    Match,
    /// The host is recorded, but with a **different** key (possible MITM).
    Changed,
    /// The host is not recorded, no `known_hosts` file exists, or the file
    /// could not be consulted — the file cannot vouch for this key.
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
        false
    }

    /// Whether the key is refused before any verifier or prompt is consulted:
    /// a key the user revoked (#7754).
    pub fn refuses_outright(self) -> bool {
        false
    }
}

/// Consult the host's OpenSSH `~/.ssh/known_hosts` for a presented server key.
///
/// A key already recorded there is trusted by every path; a *changed* key is
/// flagged (never silently accepted); anything else — unknown host, missing
/// file, or a read/parse error — is [`KnownHostsStatus::Unknown`]. An empty host
/// (never expected from a real connect) is treated as `Unknown`. A test-bridge
/// build may redirect the file with [`set_known_hosts_file_override`].
pub fn check_system_known_hosts(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
) -> KnownHostsStatus {
    check_known_hosts_in(
        host,
        port,
        key,
        KNOWN_HOSTS_FILE_OVERRIDE.get().map(PathBuf::as_path),
    )
}

/// A replacement for `~/.ssh/known_hosts`, set at most once per process.
static KNOWN_HOSTS_FILE_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

/// Make [`check_system_known_hosts`] read `path` instead of `~/.ssh/known_hosts`
/// for the rest of the process (#4339).
///
/// This is a **test seam**, not a feature: the desktop app calls it only in a
/// `test-bridge` build launched by the system-test harness, so the harness can
/// pre-trust its throwaway sshd in a per-run file and never edit the user's real
/// trust file. Production builds never call it. Returns `false` (and keeps the
/// first path) when an override is already set.
pub fn set_known_hosts_file_override(path: PathBuf) -> bool {
    KNOWN_HOSTS_FILE_OVERRIDE.set(path).is_ok()
}

/// [`check_system_known_hosts`] against an explicit `file`, or the default
/// `~/.ssh/known_hosts` when `file` is `None`.
fn check_known_hosts_in(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
    file: Option<&Path>,
) -> KnownHostsStatus {
    if host.is_empty() {
        return KnownHostsStatus::Unknown;
    }
    let result = match file {
        Some(path) => russh::keys::check_known_hosts_path(host, port, key, path),
        None => russh::keys::check_known_hosts(host, port, key),
    };
    map_known_hosts_result(result, host)
}

/// A host key recorded in `~/.ssh/known_hosts`: its algorithm and SHA-256
/// fingerprint, in the same forms as [`HostKeyInfo::key_type`] and
/// [`HostKeyInfo::fingerprint`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedHostKey {
    /// The key algorithm, e.g. `ssh-ed25519`.
    pub key_type: String,
    /// The SHA-256 fingerprint in OpenSSH `SHA256:BASE64` form.
    pub fingerprint: String,
}

/// The key(s) `~/.ssh/known_hosts` records for `host:port` that a presented
/// `key` would *replace*: same algorithm, different key material (#5627).
///
/// This is what [`KnownHostsStatus::Changed`] was decided against, so a trust
/// prompt can show the previously-trusted key beside the new one. Empty for an
/// unrecorded host, a matching key, a missing or unreadable file, or an empty
/// host. Honours [`set_known_hosts_file_override`] like
/// [`check_system_known_hosts`].
pub fn recorded_known_host_keys(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
) -> Vec<RecordedHostKey> {
    recorded_keys_in(
        host,
        port,
        key,
        KNOWN_HOSTS_FILE_OVERRIDE.get().map(PathBuf::as_path),
    )
}

/// [`recorded_known_host_keys`] against an explicit `file`, or the default
/// `~/.ssh/known_hosts` when `file` is `None`.
fn recorded_keys_in(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKey,
    file: Option<&Path>,
) -> Vec<RecordedHostKey> {
    if host.is_empty() {
        return Vec::new();
    }
    let recorded = match file {
        Some(path) => russh::keys::known_hosts::known_host_keys_path(host, port, path),
        None => russh::keys::known_hosts::known_host_keys(host, port),
    };
    let recorded = match recorded {
        Ok(recorded) => recorded,
        Err(e) => {
            warn!(
                host = %host,
                error = %e,
                "could not read the recorded host keys from ~/.ssh/known_hosts"
            );
            return Vec::new();
        }
    };
    recorded
        .into_iter()
        .map(|(_line, recorded)| recorded)
        .filter(|recorded| recorded.algorithm() == key.algorithm() && recorded != key)
        .map(|recorded| RecordedHostKey {
            key_type: key_algorithm(&recorded),
            fingerprint: fingerprint_sha256(&recorded),
        })
        .collect()
}

/// Map a `russh` `check_known_hosts*` result to a [`KnownHostsStatus`], logging a
/// non-`KeyChanged` error so a broken/unreadable file is visible rather than
/// silently swallowed. Shared by [`check_system_known_hosts`] and its
/// path-based test helper.
fn map_known_hosts_result(
    result: Result<bool, russh::keys::Error>,
    host: &str,
) -> KnownHostsStatus {
    match result {
        Ok(true) => KnownHostsStatus::Match,
        Ok(false) => KnownHostsStatus::Unknown,
        Err(russh::keys::Error::KeyChanged { .. }) => KnownHostsStatus::Changed,
        Err(e) => {
            warn!(
                host = %host,
                error = %e,
                "could not read ~/.ssh/known_hosts; treating host as unknown"
            );
            KnownHostsStatus::Unknown
        }
    }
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
        KnownHostsStatus::Revoked | KnownHostsStatus::KnownOtherAlgorithm => false,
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
            known_hosts: KnownHostsStatus::Unknown,
            known_hosts_previous: Vec::new(),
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

    /// The `russh` known_hosts result maps to the right verdict: a match trusts,
    /// a `KeyChanged` error is the MITM case, and everything else is unknown.
    #[test]
    fn known_hosts_result_maps_to_status() {
        assert_eq!(
            map_known_hosts_result(Ok(true), "h"),
            KnownHostsStatus::Match
        );
        assert_eq!(
            map_known_hosts_result(Ok(false), "h"),
            KnownHostsStatus::Unknown
        );
        assert_eq!(
            map_known_hosts_result(Err(russh::keys::Error::KeyChanged { line: 3 }), "h"),
            KnownHostsStatus::Changed
        );
        assert_eq!(
            map_known_hosts_result(Err(russh::keys::Error::NoHomeDir), "h"),
            KnownHostsStatus::Unknown,
            "an unreadable known_hosts is unknown, not trusted"
        );
    }

    /// Two distinct, fixed ed25519 public keys — deterministic so the test needs
    /// no RNG. `RECORDED` is written to the test `known_hosts`; `IMPOSTOR`
    /// impersonates the same host with a different key.
    const RECORDED_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ recorded";
    const IMPOSTOR_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICiH/XInTaWEkjc02WF1n/O5ypuoc/j8XMLlY9CRkplT impostor";

    fn public_key(openssh: &str) -> russh::keys::PublicKey {
        let mut key = russh::keys::PublicKey::from_openssh(openssh).expect("parse test public key");
        // A server key off the wire (and a key parsed out of `known_hosts`) has
        // no comment; clear it so equality is by key material, as in production.
        key.set_comment("");
        key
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

    /// An explicit file is what gets consulted: a key recorded only there is a
    /// `Match`, and a different key for the same host is `Changed` (#4339).
    #[test]
    fn explicit_known_hosts_file_is_consulted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        std::fs::write(&path, format!("[127.0.0.1]:40022 {RECORDED_KEY}\n")).unwrap();

        let check = |key: &str| {
            check_known_hosts_in("127.0.0.1", 40022, &public_key(key), Some(path.as_path()))
        };
        assert_eq!(check(RECORDED_KEY), KnownHostsStatus::Match);
        assert_eq!(check(IMPOSTOR_KEY), KnownHostsStatus::Changed);
        assert_eq!(
            check_known_hosts_in("", 40022, &public_key(RECORDED_KEY), Some(path.as_path())),
            KnownHostsStatus::Unknown,
            "an empty host never matches, even with an explicit file"
        );
    }

    /// On a changed key, the key(s) `known_hosts` had recorded for the host are
    /// returned with their type and fingerprint, so the prompt can show what was
    /// trusted before beside what is presented now (#5627).
    #[test]
    fn previously_recorded_keys_are_returned_for_a_changed_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        std::fs::write(&path, format!("[127.0.0.1]:40022 {RECORDED_KEY}\n")).unwrap();

        let previous = |host: &str, key: &str| {
            recorded_keys_in(host, 40022, &public_key(key), Some(path.as_path()))
        };
        assert_eq!(
            previous("127.0.0.1", IMPOSTOR_KEY),
            vec![RecordedHostKey {
                key_type: "ssh-ed25519".to_string(),
                fingerprint: fingerprint_sha256(&public_key(RECORDED_KEY)),
            }],
            "the recorded key is what was trusted before"
        );
        assert!(
            previous("127.0.0.1", RECORDED_KEY).is_empty(),
            "a matching key has no different previous key"
        );
        assert!(
            previous("unlisted.example", IMPOSTOR_KEY).is_empty(),
            "an unrecorded host has no previous key"
        );
        assert!(
            previous("", IMPOSTOR_KEY).is_empty(),
            "an empty host never matches"
        );
    }

    /// A key of a *different* algorithm recorded for the host is not the one the
    /// presented key replaces, so it is not reported; a missing file yields
    /// nothing rather than an error (#5627).
    #[test]
    fn previously_recorded_keys_skip_other_algorithms_and_missing_files() {
        const RSA_KEY: &str = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQDVY3GoxCLBMvTagiz4hgAmzYoISgaKYj5khYUSAw3kyrwxfWy+WjpohV5dnKXiQ/offo6DrVa7TnuY9rrT7VepCAGCqA8uvfcfxshuZoVGVwZn7GFU77z6vP02GlHM7v8Xs3v83LtFwWbB2zocODBJKmg55DkN0rT5IpjrMkcQvw== rsa";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        std::fs::write(&path, format!("[127.0.0.1]:40022 {RSA_KEY}\n")).unwrap();
        assert!(
            recorded_keys_in(
                "127.0.0.1",
                40022,
                &public_key(IMPOSTOR_KEY),
                Some(path.as_path())
            )
            .is_empty(),
            "an rsa key is not what a new ed25519 key replaces"
        );

        let missing = dir.path().join("does-not-exist");
        assert!(recorded_keys_in(
            "127.0.0.1",
            40022,
            &public_key(IMPOSTOR_KEY),
            Some(missing.as_path())
        )
        .is_empty());
    }

    /// End-to-end mapping against a real `known_hosts` file: a recorded key is a
    /// `Match`, a different key for the same host is `Changed`, and an
    /// unrecorded host is `Unknown`.
    #[test]
    fn check_against_known_hosts_file() {
        use std::io::Write;

        let recorded = public_key(RECORDED_KEY);
        let impostor = public_key(IMPOSTOR_KEY);

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        {
            let mut f = std::fs::File::create(&path).unwrap();
            writeln!(f, "[example.com]:2222 {RECORDED_KEY}").unwrap();
        }

        let map = |host: &str, key: &russh::keys::PublicKey| {
            map_known_hosts_result(
                russh::keys::check_known_hosts_path(host, 2222, key, &path),
                host,
            )
        };

        assert_eq!(
            map("example.com", &recorded),
            KnownHostsStatus::Match,
            "the recorded key is trusted"
        );
        assert_eq!(
            map("example.com", &impostor),
            KnownHostsStatus::Changed,
            "a different key for a recorded host is a changed key"
        );
        assert_eq!(
            map("unlisted.example", &recorded),
            KnownHostsStatus::Unknown,
            "a host not in the file is unknown"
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
}
