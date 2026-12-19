//! Replacing a stale host key in a known_hosts file (#7819, #8252).
//!
//! Every test writes its own `known_hosts` into a temp dir and passes the path
//! in, so nothing here reads or writes the real `~/.ssh`.

use std::path::PathBuf;

use super::*;

/// The key recorded for the host in most tests.
const OLD_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGvPs1dLFaPzeD8R5jSSrKLm3WqqOHx4W3e7VGFqojXJ";
/// Another ed25519 key: the server's new key in most tests.
const OTHER_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICiH/XInTaWEkjc02WF1n/O5ypuoc/j8XMLlY9CRkplT";
/// The new key the server presents.
const NEW_KEY: &str = OTHER_KEY;
/// An ECDSA key for the same host.
const ECDSA_KEY: &str = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBKAc7pUd+cLpZEJNhuaS9uAWGXu2aMKACaoAlRCujtQx4RqJZop3XHEIkrZwhDpNrf3DZPr1EFjIQYxGYo3h/5M=";

/// `OLD_KEY` hashed by `ssh-keygen -H` for `[127.0.0.1]:40022`.
const HASHED_PORT_HOST: &str = "|1|VH4QGE4FAF0BOGtRlMi0t/a18IA=|Uww5yS5XrAgaigmvOvZZ96bVUhY=";
/// `OLD_KEY` hashed by `ssh-keygen -H` for `hashed.example` (port 22).
const HASHED_HOST: &str = "|1|7NlWbc4yX8PdbxSO0w4fIM35wzY=|lkbNcRSKtgqLUFMhdn3aMOZiDO0=";

fn fp(openssh: &str) -> String {
    fingerprint_sha256(&PublicKey::from_openssh(openssh).unwrap())
}

fn recorded(openssh: &str) -> RecordedHostKey {
    let key = PublicKey::from_openssh(openssh).unwrap();
    RecordedHostKey {
        key_type: key.algorithm().as_str().to_string(),
        fingerprint: fingerprint_sha256(&key),
    }
}

/// A temp `.ssh` dir holding one `known_hosts`.
struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    fn with(contents: &str) -> Self {
        let home = Self {
            dir: tempfile::tempdir().unwrap(),
        };
        std::fs::write(home.file(), contents).unwrap();
        home
    }

    fn file(&self) -> PathBuf {
        self.dir.path().join("known_hosts")
    }

    fn backup(&self) -> PathBuf {
        self.dir.path().join("known_hosts.old")
    }

    fn contents(&self) -> String {
        std::fs::read_to_string(self.file()).unwrap()
    }

    fn replace(&self, host: &str, port: u16, fps: &[String]) -> KnownHostsReplacement {
        replace_known_host_keys(&self.file(), host, port, fps, NEW_KEY).unwrap()
    }
}

#[test]
fn replaces_the_plain_entry_in_place_and_keeps_every_other_line() {
    let before = format!(
        "# my hosts\nother.example {OTHER_KEY}\nserver.example {OLD_KEY}\n\n\
         @cert-authority *.corp {ECDSA_KEY}\nlast.example {OTHER_KEY} comment\n"
    );
    let home = Home::with(&before);
    let done = home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(done.replaced, vec![recorded(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!(
            "# my hosts\nother.example {OTHER_KEY}\nserver.example {NEW_KEY}\n\n\
             @cert-authority *.corp {ECDSA_KEY}\nlast.example {OTHER_KEY} comment\n"
        )
    );
}

#[test]
fn the_comment_and_line_ending_of_the_replaced_line_stay() {
    let home = Home::with(&format!("server.example\t{OLD_KEY}  me@laptop\r\n"));
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("server.example\t{NEW_KEY}  me@laptop\r\n")
    );
}

#[test]
fn host_names_compare_case_insensitively() {
    let home = Home::with(&format!("Server.Example {OLD_KEY}\n"));
    let done = home.replace("server.EXAMPLE", 22, &[fp(OLD_KEY)]);
    assert_eq!(done.replaced.len(), 1);
    assert_eq!(home.contents(), format!("Server.Example {NEW_KEY}\n"));
}

#[test]
fn replaces_the_bracketed_port_entry_only_for_that_port() {
    let home = Home::with(&format!(
        "server.example {OLD_KEY}\n[server.example]:2222 {OLD_KEY}\n"
    ));
    home.replace("server.example", 2222, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("server.example {OLD_KEY}\n[server.example]:2222 {NEW_KEY}\n")
    );
}

#[test]
fn a_hashed_entry_keeps_its_hashed_name() {
    let before = format!("{HASHED_PORT_HOST} {OLD_KEY}\n{HASHED_HOST} {OLD_KEY}\n");
    let home = Home::with(&before);
    let done = home.replace("127.0.0.1", 40022, &[fp(OLD_KEY)]);
    assert_eq!(done.replaced, vec![recorded(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("{HASHED_PORT_HOST} {NEW_KEY}\n{HASHED_HOST} {OLD_KEY}\n")
    );
    home.replace("hashed.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("{HASHED_PORT_HOST} {NEW_KEY}\n{HASHED_HOST} {NEW_KEY}\n")
    );
}

#[test]
fn a_shared_line_keeps_its_other_host_names_and_gains_a_line_for_the_host() {
    let home = Home::with(&format!(
        "alias.example,server.example,10.0.0.5 {OLD_KEY} me@laptop\r\nnext.example {ECDSA_KEY}\r\n"
    ));
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!(
            "alias.example,10.0.0.5 {OLD_KEY} me@laptop\r\nserver.example {NEW_KEY}\r\n\
             next.example {ECDSA_KEY}\r\n"
        )
    );
}

#[test]
fn a_shared_last_line_without_a_line_ending_stays_without_one() {
    let home = Home::with(&format!("alias.example,server.example {OLD_KEY}"));
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("alias.example {OLD_KEY}\nserver.example {NEW_KEY}")
    );
}

#[test]
fn several_old_keys_become_one_new_key() {
    let home = Home::with(&format!(
        "server.example {ECDSA_KEY}\nmid.example {OLD_KEY}\nserver.example {OLD_KEY}\n"
    ));
    let done = home.replace("server.example", 22, &[fp(ECDSA_KEY), fp(OLD_KEY)]);
    assert_eq!(done.replaced, vec![recorded(ECDSA_KEY), recorded(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("server.example {NEW_KEY}\nmid.example {OLD_KEY}\n")
    );
}

#[test]
fn a_new_key_already_recorded_is_not_written_twice() {
    let home = Home::with(&format!(
        "server.example {OLD_KEY}\nserver.example {NEW_KEY}\n"
    ));
    let done = home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(done.replaced, vec![recorded(OLD_KEY)]);
    assert_eq!(home.contents(), format!("server.example {NEW_KEY}\n"));
}

#[test]
fn a_wildcard_line_is_reported_and_never_changed() {
    let before = format!("*.example {OLD_KEY}\n");
    let home = Home::with(&before);
    let preview = preview_known_host_replacement(&home.file(), "server.example", 22).unwrap();
    assert!(preview.keys.is_empty());
    assert_eq!(preview.wildcard_lines, vec![1]);
    let done = home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert!(done.replaced.is_empty());
    assert_eq!(home.contents(), before);
    assert!(!home.backup().exists(), "nothing replaced, no backup");
}

#[test]
fn only_confirmed_fingerprints_are_replaced() {
    let home = Home::with(&format!(
        "server.example {OLD_KEY}\nserver.example {ECDSA_KEY}\n"
    ));
    let preview = preview_known_host_replacement(&home.file(), "server.example", 22).unwrap();
    assert_eq!(preview.keys, vec![recorded(OLD_KEY), recorded(ECDSA_KEY)]);
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("server.example {NEW_KEY}\nserver.example {ECDSA_KEY}\n")
    );
}

#[test]
fn cert_authority_lines_are_never_changed() {
    let before = format!("@cert-authority server.example {OLD_KEY}\n");
    let home = Home::with(&before);
    let done = home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert!(done.replaced.is_empty());
    assert_eq!(home.contents(), before);
}

#[test]
fn a_revoked_line_for_the_host_refuses_the_replace() {
    let before = format!(
        "server.example {OLD_KEY}\n# revoked by ops\n@revoked server.example {ECDSA_KEY}\n"
    );
    let home = Home::with(&before);
    let preview = preview_known_host_replacement(&home.file(), "server.example", 22).unwrap();
    assert_eq!(preview.revoked_lines, vec![3]);
    let err = replace_known_host_keys(&home.file(), "server.example", 22, &[fp(OLD_KEY)], NEW_KEY)
        .expect_err("a revoked entry must refuse the replace");
    assert!(matches!(&err, KnownHostsEditError::Revoked { lines, .. } if lines == &vec![3]));
    let message = err.to_string();
    assert!(message.contains("revoked (line 3)"), "{message}");
    assert!(message.contains("was not changed"), "{message}");
    assert_eq!(home.contents(), before);
    assert!(!home.backup().exists());
}

#[test]
fn a_revoked_wildcard_or_hashed_line_also_refuses() {
    let home = Home::with(&format!(
        "{HASHED_HOST} {OLD_KEY}\n@revoked *.example {ECDSA_KEY}\n"
    ));
    let preview = preview_known_host_replacement(&home.file(), "hashed.example", 22).unwrap();
    assert_eq!(preview.revoked_lines, vec![2]);
    let home = Home::with(&format!(
        "{HASHED_HOST} {OLD_KEY}\n@revoked {HASHED_HOST} {ECDSA_KEY}\n"
    ));
    let result =
        replace_known_host_keys(&home.file(), "hashed.example", 22, &[fp(OLD_KEY)], NEW_KEY);
    assert!(matches!(result, Err(KnownHostsEditError::Revoked { .. })));
}

#[test]
fn a_revoked_line_for_another_host_does_not_refuse() {
    let home = Home::with(&format!(
        "server.example {OLD_KEY}\n@revoked other.example {ECDSA_KEY}\n"
    ));
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    assert_eq!(
        home.contents(),
        format!("server.example {NEW_KEY}\n@revoked other.example {ECDSA_KEY}\n")
    );
}

#[test]
fn an_unreadable_new_key_writes_nothing() {
    let before = format!("server.example {OLD_KEY}\n");
    let home = Home::with(&before);
    for bad in ["", "ssh-ed25519", "ssh-ed25519 not-base64!"] {
        let result =
            replace_known_host_keys(&home.file(), "server.example", 22, &[fp(OLD_KEY)], bad);
        assert!(
            matches!(result, Err(KnownHostsEditError::InvalidKey { .. })),
            "{bad:?}"
        );
    }
    assert_eq!(home.contents(), before);
}

#[test]
fn a_comment_after_the_new_key_is_not_written() {
    let home = Home::with(&format!("server.example {OLD_KEY}\n"));
    replace_known_host_keys(
        &home.file(),
        "server.example",
        22,
        &[fp(OLD_KEY)],
        &format!("{NEW_KEY} root@server"),
    )
    .unwrap();
    assert_eq!(home.contents(), format!("server.example {NEW_KEY}\n"));
}

#[test]
fn a_backup_of_the_original_is_written_first() {
    let before = format!("server.example {OLD_KEY}\nother.example {OTHER_KEY}\n");
    let home = Home::with(&before);
    let done = home.replace("server.example", 22, &[fp(OLD_KEY)]);
    let backup = done.backup.expect("backup path");
    assert_eq!(
        std::fs::canonicalize(&backup).unwrap(),
        std::fs::canonicalize(home.backup()).unwrap()
    );
    assert_eq!(std::fs::read_to_string(backup).unwrap(), before);
}

#[test]
fn a_missing_file_has_nothing_to_replace() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("known_hosts");
    let preview = preview_known_host_replacement(&file, "server.example", 22).unwrap();
    assert!(preview.keys.is_empty());
    let done =
        replace_known_host_keys(&file, "server.example", 22, &[fp(OLD_KEY)], NEW_KEY).unwrap();
    assert!(done.replaced.is_empty());
    assert!(!file.exists());
}

#[test]
fn non_utf8_lines_are_kept_byte_for_byte() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("known_hosts");
    let mut before = b"# caf\xe9\n".to_vec();
    before.extend_from_slice(format!("server.example {OLD_KEY}\n").as_bytes());
    std::fs::write(&file, &before).unwrap();
    replace_known_host_keys(&file, "server.example", 22, &[fp(OLD_KEY)], NEW_KEY).unwrap();
    let mut after = b"# caf\xe9\n".to_vec();
    after.extend_from_slice(format!("server.example {NEW_KEY}\n").as_bytes());
    assert_eq!(std::fs::read(&file).unwrap(), after);
}

#[cfg(unix)]
#[test]
fn permissions_are_kept() {
    use std::os::unix::fs::PermissionsExt;
    let home = Home::with(&format!(
        "server.example {OLD_KEY}\nb.example {OTHER_KEY}\n"
    ));
    std::fs::set_permissions(home.file(), std::fs::Permissions::from_mode(0o640)).unwrap();
    home.replace("server.example", 22, &[fp(OLD_KEY)]);
    let mode = std::fs::metadata(home.file()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o640);
}

#[cfg(unix)]
#[test]
fn a_symlinked_file_is_changed_at_its_target() {
    let home = Home::with(&format!("server.example {OLD_KEY}\n"));
    let link = home.dir.path().join("link_hosts");
    std::os::unix::fs::symlink(home.file(), &link).unwrap();
    replace_known_host_keys(&link, "server.example", 22, &[fp(OLD_KEY)], NEW_KEY).unwrap();
    assert!(std::fs::symlink_metadata(&link)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(home.contents(), format!("server.example {NEW_KEY}\n"));
}

#[cfg(unix)]
#[test]
fn an_unwritable_directory_fails_and_leaves_the_file_unchanged() {
    use std::os::unix::fs::PermissionsExt;
    let before = format!("server.example {OLD_KEY}\n");
    let home = Home::with(&before);
    let dir = home.dir.path();
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    // Running as root ignores the mode; there is nothing to prove then.
    let writable = std::fs::write(dir.join("probe"), b"").is_ok();
    let result =
        replace_known_host_keys(&home.file(), "server.example", 22, &[fp(OLD_KEY)], NEW_KEY);
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    if writable {
        return;
    }
    let err = result.expect_err("an unwritable directory must fail");
    let message = err.to_string();
    assert!(message.contains("The file was not changed"), "{message}");
    assert!(message.contains("known_hosts"), "{message}");
    assert_eq!(home.contents(), before);
}

#[cfg(unix)]
#[test]
fn an_unwritable_backup_fails_before_the_file_is_touched() {
    use std::os::unix::fs::PermissionsExt;
    let before = format!("server.example {OLD_KEY}\n");
    let home = Home::with(&before);
    std::fs::write(home.backup(), "older\n").unwrap();
    std::fs::set_permissions(home.backup(), std::fs::Permissions::from_mode(0o400)).unwrap();
    let writable = std::fs::OpenOptions::new()
        .write(true)
        .open(home.backup())
        .is_ok();
    let result =
        replace_known_host_keys(&home.file(), "server.example", 22, &[fp(OLD_KEY)], NEW_KEY);
    if writable {
        return;
    }
    assert!(matches!(result, Err(KnownHostsEditError::Backup { .. })));
    assert_eq!(home.contents(), before);
}

#[test]
fn the_presented_key_is_written_as_known_hosts_records_it() {
    let mut key = PublicKey::from_openssh(NEW_KEY).unwrap();
    key.set_comment("root@server");
    let text = super::super::host_key::openssh_public_key(&key);
    assert_eq!(text, NEW_KEY);
    let home = Home::with(&format!("server.example {OLD_KEY}\n"));
    replace_known_host_keys(&home.file(), "server.example", 22, &[fp(OLD_KEY)], &text).unwrap();
    assert_eq!(home.contents(), format!("server.example {NEW_KEY}\n"));
}
