//! The known_hosts reader (#7754): markers, other-algorithm keys, per-line
//! tolerance, patterns and the global file.
//!
//! Every test writes its own `known_hosts` files into a temp dir and passes
//! them in explicitly, so nothing here reads the real `~/.ssh` or `/etc/ssh`.

use std::path::{Path, PathBuf};

use super::*;
use crate::backends::ssh::host_key::{fingerprint_sha256, KnownHostsStatus, RecordedHostKey};

/// The key recorded for the host in most tests.
const RECORDED_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ";
/// A different ed25519 key for the same host (a man-in-the-middle).
const IMPOSTOR_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICiH/XInTaWEkjc02WF1n/O5ypuoc/j8XMLlY9CRkplT";
/// An RSA key: another algorithm than the ed25519 keys.
const RSA_KEY: &str = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQDVY3GoxCLBMvTagiz4hgAmzYoISgaKYj5khYUSAw3kyrwxfWy+WjpohV5dnKXiQ/offo6DrVa7TnuY9rrT7VepCAGCqA8uvfcfxshuZoVGVwZn7GFU77z6vP02GlHM7v8Xs3v83LtFwWbB2zocODBJKmg55DkN0rT5IpjrMkcQvw==";
/// An ECDSA P-256 key.
const ECDSA_KEY: &str = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBKAc7pUd+cLpZEJNhuaS9uAWGXu2aMKACaoAlRCujtQx4RqJZop3XHEIkrZwhDpNrf3DZPr1EFjIQYxGYo3h/5M=";

/// `RECORDED_KEY` for `[127.0.0.1]:40022` and for `hashed.example` (port 22),
/// hashed by `ssh-keygen -H` (a real OpenSSH vector, not computed here).
const HASHED_LINES: &str = "\
|1|VH4QGE4FAF0BOGtRlMi0t/a18IA=|Uww5yS5XrAgaigmvOvZZ96bVUhY= ssh-ed25519 \
AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ
|1|7NlWbc4yX8PdbxSO0w4fIM35wzY=|lkbNcRSKtgqLUFMhdn3aMOZiDO0= ssh-ed25519 \
AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ
";

fn key(openssh: &str) -> PublicKey {
    PublicKey::from_openssh(openssh).expect("parse test public key")
}

/// A temp dir holding `known_hosts` files written by the test.
struct Files {
    dir: tempfile::TempDir,
}

impl Files {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }

    fn write(&self, name: &str, contents: &str) -> PathBuf {
        let path = self.dir.path().join(name);
        std::fs::write(&path, contents).unwrap();
        path
    }
}

fn status(host: &str, port: u16, presented: &str, files: &[PathBuf]) -> KnownHostsStatus {
    lookup(host, port, &key(presented), files).status
}

fn recorded(openssh: &str) -> RecordedHostKey {
    let k = key(openssh);
    RecordedHostKey {
        key_type: k.algorithm().as_str().to_string(),
        fingerprint: fingerprint_sha256(&k),
    }
}

// ── The basic verdicts (unchanged behaviour) ────────────────────────────────

#[test]
fn a_recorded_key_matches_and_a_different_key_of_its_type_is_changed() {
    let f = Files::new();
    let kh = f.write("kh", &format!("[127.0.0.1]:40022 {RECORDED_KEY}\n"));
    let files = [kh];
    assert_eq!(
        status("127.0.0.1", 40022, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
    assert_eq!(
        status("127.0.0.1", 40022, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed
    );
    assert_eq!(
        lookup("127.0.0.1", 40022, &key(IMPOSTOR_KEY), &files).previous,
        vec![recorded(RECORDED_KEY)],
        "a changed key carries the key it replaces"
    );
    assert_eq!(
        status("unlisted.example", 40022, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown
    );
    assert_eq!(
        status("127.0.0.1", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown,
        "a [host]:port entry does not cover port 22"
    );
}

#[test]
fn port_22_uses_the_bare_host_name() {
    let f = Files::new();
    let files = [f.write("kh", &format!("server.example {RECORDED_KEY}\n"))];
    assert_eq!(
        status("server.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
    assert_eq!(
        status("server.example", 2222, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown
    );
}

#[test]
fn missing_files_and_an_empty_host_are_unknown() {
    let f = Files::new();
    let missing = f.dir.path().join("does-not-exist");
    assert_eq!(
        status("h", 22, RECORDED_KEY, &[missing]),
        KnownHostsStatus::Unknown
    );
    let files = [f.write("kh", &format!("* {RECORDED_KEY}\n"))];
    assert_eq!(
        status("", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown
    );
}

#[test]
fn hashed_host_names_match() {
    let f = Files::new();
    let files = [f.write("kh", HASHED_LINES)];
    assert_eq!(
        status("127.0.0.1", 40022, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
    assert_eq!(
        status("hashed.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed
    );
    assert_eq!(
        status("other.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown
    );
}

// ── #7754 gap 2: markers ────────────────────────────────────────────────────

#[test]
fn a_revoked_key_is_revoked_even_when_also_recorded_as_trusted() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!("server.example {RECORDED_KEY}\n@revoked * {RECORDED_KEY}\n"),
    )];
    assert_eq!(
        status("server.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Revoked
    );
    assert_eq!(
        status("elsewhere.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Revoked,
        "a revoked key under `*` is revoked for every host"
    );
    assert_eq!(
        status("elsewhere.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Unknown,
        "revoking one key says nothing about another"
    );
}

#[test]
fn a_revoked_line_only_applies_to_its_host_patterns() {
    let f = Files::new();
    let files = [f.write("kh", &format!("@revoked bad.example {IMPOSTOR_KEY}\n"))];
    assert_eq!(
        status("bad.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Revoked
    );
    assert_eq!(
        status("good.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Unknown
    );
}

#[test]
fn a_cert_authority_line_is_not_a_recorded_host_key() {
    let f = Files::new();
    let files = [f.write("kh", &format!("@cert-authority *.corp {RECORDED_KEY}\n"))];
    assert_eq!(
        status("db.corp", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Unknown,
        "a CA key is not the host's own key"
    );
    assert_eq!(
        status("db.corp", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Unknown,
        "and a CA line does not make another key a changed one"
    );
}

/// A host that a known_hosts `@cert-authority` line covers is flagged (#7769), so
/// the prompt can say its admin uses host certificates termiHub does not check.
#[test]
fn a_cert_authority_line_for_the_host_is_flagged() {
    let f = Files::new();
    let files = [f.write("kh", &format!("@cert-authority *.corp {RECORDED_KEY}\n"))];
    let found = lookup("db.corp", 22, &key(IMPOSTOR_KEY), &files);
    assert_eq!(found.status, KnownHostsStatus::Unknown);
    assert!(found.cert_authority, "known_hosts trusts a CA for db.corp");
    assert!(
        found.previous.is_empty(),
        "a CA key is not a previous host key"
    );
}

#[test]
fn a_cert_authority_line_for_another_host_is_not_flagged() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!("@cert-authority *.corp,!db.corp {RECORDED_KEY}\nweb.example {RSA_KEY}\n"),
    )];
    assert!(!lookup("db.corp", 22, &key(IMPOSTOR_KEY), &files).cert_authority);
    assert!(!lookup("other.example", 22, &key(IMPOSTOR_KEY), &files).cert_authority);
    assert!(
        !lookup("web.example", 22, &key(IMPOSTOR_KEY), &files).cert_authority,
        "a plain recorded key is not a CA"
    );
}

#[test]
fn a_cert_authority_flag_rides_along_with_a_changed_key() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!("@cert-authority *.corp {RSA_KEY}\ndb.corp {RECORDED_KEY}\n"),
    )];
    let changed = lookup("db.corp", 22, &key(IMPOSTOR_KEY), &files);
    assert_eq!(changed.status, KnownHostsStatus::Changed);
    assert!(changed.cert_authority);
    let matched = lookup("db.corp", 22, &key(RECORDED_KEY), &files);
    assert_eq!(matched.status, KnownHostsStatus::Match);
}

// ── #7754 gap 1: other algorithms ───────────────────────────────────────────

#[test]
fn a_host_known_only_under_another_algorithm_is_not_first_contact() {
    let f = Files::new();
    let files = [f.write("kh", &format!("server.example {RSA_KEY}\n"))];
    let found = lookup("server.example", 22, &key(IMPOSTOR_KEY), &files);
    assert_eq!(found.status, KnownHostsStatus::KnownOtherAlgorithm);
    assert_eq!(
        found.previous,
        vec![recorded(RSA_KEY)],
        "the prompt shows the key type(s) already recorded"
    );
    assert!(found.status.warns_as_changed());
}

#[test]
fn a_match_wins_over_keys_of_other_algorithms() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!("server.example {RSA_KEY}\nserver.example {RECORDED_KEY}\n"),
    )];
    assert_eq!(
        status("server.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
    let changed = lookup("server.example", 22, &key(IMPOSTOR_KEY), &files);
    assert_eq!(changed.status, KnownHostsStatus::Changed);
    assert_eq!(
        changed.previous,
        vec![recorded(RECORDED_KEY)],
        "a changed key lists only the key of its own type"
    );
}

#[test]
fn recorded_algorithms_list_the_types_known_for_the_host() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!(
            "server.example {RSA_KEY}\nserver.example {ECDSA_KEY}\n\
             other.example {RECORDED_KEY}\n@revoked server.example {RECORDED_KEY}\n"
        ),
    )];
    let algorithms = recorded_algorithms("server.example", 22, &files);
    assert_eq!(
        algorithms,
        vec![key(RSA_KEY).algorithm(), key(ECDSA_KEY).algorithm()],
        "only the host's own, non-revoked keys, in file order"
    );
    assert!(recorded_algorithms("unknown.example", 22, &files).is_empty());
}

#[test]
fn preferred_order_puts_recorded_types_first_and_keeps_the_rest() {
    let default = russh::Preferred::DEFAULT.key.to_vec();
    let rsa = key(RSA_KEY).algorithm();
    let ordered = preferred_key_order(&[rsa], &default);
    assert_eq!(
        ordered.len(),
        default.len(),
        "nothing dropped or duplicated"
    );
    for algorithm in &default {
        assert!(ordered.contains(algorithm));
    }
    let first_non_rsa = ordered
        .iter()
        .position(|a| !matches!(a, Algorithm::Rsa { .. }))
        .unwrap();
    assert!(
        ordered[..first_non_rsa]
            .iter()
            .all(|a| matches!(a, Algorithm::Rsa { .. })),
        "every RSA signature variant comes first: {ordered:?}"
    );
    assert!(
        first_non_rsa >= 2,
        "rsa-sha2-512 and -256 lead: {ordered:?}"
    );

    assert_eq!(
        preferred_key_order(&[], &default),
        default,
        "nothing recorded keeps russh's own order"
    );
    let ecdsa = key(ECDSA_KEY).algorithm();
    assert_eq!(
        preferred_key_order(std::slice::from_ref(&ecdsa), &default)[0],
        ecdsa
    );
}

// ── #7754 gap 3: per-line tolerance ─────────────────────────────────────────

#[test]
fn an_unparseable_sibling_line_does_not_hide_a_changed_key() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!(
            "server.example ssh-dss AAAAB3NzaC1kc3MAAACBAP\n\
             server.example ssh-ed25519 !!!not-base64!!!\n\
             server.example\n\
             @bogus-marker server.example {IMPOSTOR_KEY}\n\
             server.example {RECORDED_KEY}\n"
        ),
    )];
    assert_eq!(
        status("server.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed
    );
    assert_eq!(
        status("server.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
}

#[test]
fn tab_separated_double_spaced_and_commented_lines_are_read() {
    let f = Files::new();
    let files = [f.write(
        "kh",
        &format!(
            "# a comment\n\n   \n\
             tabbed.example\t{}\n\
             spaced.example   {}  trailing comment\n\
             \t@revoked\t revoked.example  {IMPOSTOR_KEY}\n",
            RECORDED_KEY.replace(' ', "\t"),
            RECORDED_KEY.replace(' ', "  "),
        ),
    )];
    assert_eq!(
        status("tabbed.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
    assert_eq!(
        status("spaced.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed
    );
    assert_eq!(
        status("revoked.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Revoked
    );
}

// ── #7754 gap 4: patterns and the global file ───────────────────────────────

#[test]
fn wildcard_and_negated_patterns() {
    assert!(host_matches("*.corp", "db.corp"));
    assert!(!host_matches("*.corp", "corp"));
    assert!(host_matches("db?.corp", "db1.corp"));
    assert!(!host_matches("db?.corp", "db12.corp"));
    assert!(host_matches("a.example,*.corp", "x.corp"));
    assert!(!host_matches("*.corp,!secret.corp", "secret.corp"));
    assert!(host_matches("*.corp,!secret.corp", "public.corp"));
    assert!(
        !host_matches("!secret.corp", "other.corp"),
        "negation alone never matches"
    );
    assert!(
        host_matches("DB.Corp", "db.corp"),
        "host names compare case-insensitively"
    );
    assert!(host_matches("[*.corp]:2222", "[db.corp]:2222"));
    assert!(!host_matches("*.corp", "[db.corp]:2222"));

    let f = Files::new();
    let files = [f.write("kh", &format!("*.corp,!secret.corp {RECORDED_KEY}\n"))];
    assert_eq!(
        status("db.corp", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed
    );
    assert_eq!(
        status("secret.corp", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Unknown
    );
}

#[test]
fn the_global_file_is_read_after_the_user_file() {
    let f = Files::new();
    let user = f.write("user", &format!("mine.example {RECORDED_KEY}\n"));
    let global = f.write("global", &format!("pinned.example {RECORDED_KEY}\n"));
    let files = [user, global];
    assert_eq!(
        status("pinned.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match,
        "a centrally pinned host is trusted"
    );
    assert_eq!(
        status("pinned.example", 22, IMPOSTOR_KEY, &files),
        KnownHostsStatus::Changed,
        "and a different key for it is a changed key, not first contact"
    );
    assert_eq!(
        status("mine.example", 22, RECORDED_KEY, &files),
        KnownHostsStatus::Match
    );
}

#[test]
fn a_global_revocation_beats_a_user_match() {
    let f = Files::new();
    let user = f.write("user", &format!("server.example {RECORDED_KEY}\n"));
    let global = f.write("global", &format!("@revoked * {RECORDED_KEY}\n"));
    assert_eq!(
        status("server.example", 22, RECORDED_KEY, &[user, global]),
        KnownHostsStatus::Revoked
    );
}

#[test]
fn the_default_file_list_is_the_user_file_then_the_global_one() {
    let home = Path::new("/scratch-home");
    let global = Path::new("/scratch-etc/ssh_known_hosts");
    assert_eq!(
        known_hosts_files(Some(home), Some(global)),
        vec![home.join(".ssh").join("known_hosts"), global.to_path_buf()]
    );
    assert_eq!(
        known_hosts_files(None, Some(global)),
        vec![global.to_path_buf()]
    );
    assert_eq!(
        known_hosts_files(Some(home), None),
        vec![home.join(".ssh").join("known_hosts")]
    );
}

#[test]
fn the_global_file_is_the_platform_one() {
    let global = global_known_hosts_file().expect("every platform has one");
    if cfg!(windows) {
        assert!(global.ends_with(Path::new("ssh").join("ssh_known_hosts")));
    } else {
        assert_eq!(global, Path::new("/etc/ssh/ssh_known_hosts"));
    }
}
