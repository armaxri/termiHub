//! Tests for SSH key generation and public-key lookup (#6967).
//!
//! Every test works in its own temp dir; none touches the real `~/.ssh`.

use std::fs;

use russh::keys::ssh_key::{Algorithm, PublicKey};

use super::*;

fn dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("temp dir")
}

#[test]
fn next_free_key_path_starts_with_the_default_name() {
    let d = dir();
    assert_eq!(
        next_free_key_path(d.path()),
        d.path().join(DEFAULT_KEY_NAME)
    );
}

#[test]
fn next_free_key_path_skips_a_taken_private_key_or_pub_file() {
    let d = dir();
    fs::write(d.path().join(DEFAULT_KEY_NAME), "x").unwrap();
    fs::write(d.path().join(format!("{DEFAULT_KEY_NAME}_2.pub")), "x").unwrap();
    assert_eq!(
        next_free_key_path(d.path()),
        d.path().join(format!("{DEFAULT_KEY_NAME}_3"))
    );
}

#[test]
fn public_key_path_appends_pub() {
    assert_eq!(
        public_key_path(Path::new("/a/id_x")),
        PathBuf::from("/a/id_x.pub")
    );
}

#[test]
fn generates_an_unencrypted_ed25519_keypair() {
    let d = dir();
    let path = d.path().join("id_test");
    let key = generate_ed25519_key(&path, None, "me@box").expect("generate");

    assert_eq!(key.private_key_path, path.display().to_string());
    assert_eq!(key.public_key_path, format!("{}.pub", path.display()));
    assert!(key.public_key.starts_with("ssh-ed25519 "));
    assert!(key.public_key.ends_with(" me@box"));
    assert!(key.fingerprint.starts_with("SHA256:"));

    let private = fs::read_to_string(&path).unwrap();
    assert!(private.starts_with("-----BEGIN OPENSSH PRIVATE KEY-----"));
    let parsed = PrivateKey::from_openssh(&private).unwrap();
    assert!(!parsed.is_encrypted());
    assert_eq!(parsed.algorithm(), Algorithm::Ed25519);

    let pub_text = fs::read_to_string(public_key_path(&path)).unwrap();
    assert_eq!(pub_text, format!("{}\n", key.public_key));
    assert_eq!(
        PublicKey::from_openssh(pub_text.trim()).unwrap().key_data(),
        parsed.public_key().key_data()
    );
}

#[test]
fn an_empty_passphrase_writes_an_unencrypted_key() {
    let d = dir();
    let path = d.path().join("id_test");
    generate_ed25519_key(&path, Some(""), "c").unwrap();
    let parsed = PrivateKey::from_openssh(fs::read_to_string(&path).unwrap()).unwrap();
    assert!(!parsed.is_encrypted());
}

#[test]
fn a_passphrase_encrypts_the_private_key() {
    let d = dir();
    let path = d.path().join("id_test");
    let key = generate_ed25519_key(&path, Some("correct horse battery"), "c").unwrap();

    let private = fs::read_to_string(&path).unwrap();
    let parsed = PrivateKey::from_openssh(&private).unwrap();
    assert!(parsed.is_encrypted());
    assert!(parsed.decrypt("wrong").is_err());
    let decrypted = parsed.decrypt("correct horse battery").unwrap();
    assert_eq!(
        decrypted.public_key().to_openssh().unwrap(),
        // The .pub line carries the comment; the key material must match.
        key.public_key
    );
    // The connect path's loader opens it with the passphrase, too.
    assert!(russh::keys::decode_secret_key(&private, Some("correct horse battery")).is_ok());
}

#[test]
fn refuses_to_overwrite_an_existing_private_key() {
    let d = dir();
    let path = d.path().join("id_test");
    fs::write(&path, "keep me").unwrap();
    let err = generate_ed25519_key(&path, None, "c").unwrap_err();
    assert!(err.contains("already exists"), "{err}");
    assert_eq!(fs::read_to_string(&path).unwrap(), "keep me");
    assert!(!public_key_path(&path).exists());
}

#[test]
fn refuses_when_only_the_pub_file_exists() {
    let d = dir();
    let path = d.path().join("id_test");
    fs::write(public_key_path(&path), "keep me").unwrap();
    let err = generate_ed25519_key(&path, None, "c").unwrap_err();
    assert!(err.contains("already exists"), "{err}");
    assert!(!path.exists());
    assert_eq!(
        fs::read_to_string(public_key_path(&path)).unwrap(),
        "keep me"
    );
}

#[cfg(unix)]
#[test]
fn refuses_a_dangling_symlink() {
    let d = dir();
    let path = d.path().join("id_test");
    std::os::unix::fs::symlink(d.path().join("nowhere"), &path).unwrap();
    assert!(generate_ed25519_key(&path, None, "c").is_err());
    assert!(!d.path().join("nowhere").exists());
}

#[test]
fn refuses_a_pub_file_name() {
    let d = dir();
    let err = generate_ed25519_key(&d.path().join("id_test.pub"), None, "c").unwrap_err();
    assert!(err.contains(".pub"), "{err}");
}

#[test]
fn refuses_an_empty_path() {
    assert!(generate_ed25519_key(Path::new(""), None, "c").is_err());
}

#[test]
fn creates_a_missing_key_directory() {
    let d = dir();
    let path = d.path().join("new-ssh").join("id_test");
    generate_ed25519_key(&path, None, "c").unwrap();
    assert!(path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(d.path().join("new-ssh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}

#[cfg(unix)]
#[test]
fn writes_the_private_key_0600_and_the_public_key_0644() {
    use std::os::unix::fs::PermissionsExt;
    let d = dir();
    let path = d.path().join("id_test");
    generate_ed25519_key(&path, None, "c").unwrap();
    let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&path), 0o600);
    assert_eq!(mode(&public_key_path(&path)), 0o644);
}

#[test]
fn two_generated_keys_differ() {
    let d = dir();
    let a = generate_ed25519_key(&d.path().join("a"), None, "c").unwrap();
    let b = generate_ed25519_key(&d.path().join("b"), None, "c").unwrap();
    assert_ne!(a.public_key, b.public_key);
}

#[test]
fn public_key_for_reads_the_pub_file() {
    let d = dir();
    let path = d.path().join("id_test");
    let key = generate_ed25519_key(&path, Some("secret phrase"), "me@box").unwrap();
    let found = public_key_for(&path.display().to_string()).unwrap();
    assert_eq!(found, key.public_key);
}

#[test]
fn public_key_for_accepts_the_pub_path_itself() {
    let d = dir();
    let path = d.path().join("id_test");
    let key = generate_ed25519_key(&path, None, "me@box").unwrap();
    let found = public_key_for(&key.public_key_path).unwrap();
    assert_eq!(found, key.public_key);
}

#[test]
fn public_key_for_derives_from_an_unencrypted_key_without_pub() {
    let d = dir();
    let path = d.path().join("id_test");
    let key = generate_ed25519_key(&path, None, "me@box").unwrap();
    fs::remove_file(public_key_path(&path)).unwrap();
    let found = public_key_for(&path.display().to_string()).unwrap();
    assert_eq!(found, key.public_key);
}

#[test]
fn public_key_for_refuses_an_encrypted_key_without_pub() {
    let d = dir();
    let path = d.path().join("id_test");
    generate_ed25519_key(&path, Some("secret phrase"), "c").unwrap();
    fs::remove_file(public_key_path(&path)).unwrap();
    let err = public_key_for(&path.display().to_string()).unwrap_err();
    assert!(err.contains("passphrase"), "{err}");
    assert!(err.contains("id_test.pub"), "{err}");
}

#[test]
fn public_key_for_reports_a_missing_file() {
    let d = dir();
    let err = public_key_for(&d.path().join("nope").display().to_string()).unwrap_err();
    assert!(err.contains("not found"), "{err}");
}

#[test]
fn public_key_for_refuses_a_bad_pub_file() {
    let d = dir();
    let path = d.path().join("id_test");
    fs::write(&path, "x").unwrap();
    fs::write(public_key_path(&path), "not a key\n").unwrap();
    let err = public_key_for(&path.display().to_string()).unwrap_err();
    assert!(err.contains("not an OpenSSH public key"), "{err}");
}

#[test]
fn public_key_for_refuses_a_non_key_file() {
    let d = dir();
    let path = d.path().join("notes.txt");
    fs::write(&path, "hello").unwrap();
    assert!(public_key_for(&path.display().to_string()).is_err());
}

#[test]
fn public_key_for_refuses_an_empty_path() {
    assert!(public_key_for("  ").is_err());
}
