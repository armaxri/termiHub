//! Tests for the per-user runtime directory (#7298 / SEC-02).
//!
//! A second local user is simulated by injecting a different `uid` and base
//! directories through [`RuntimeDirEnv`]; no root or real second account is
//! needed.

use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

/// A short-pathed temp dir (so home-based socket paths fit `sun_path` on macOS,
/// whose default temp dir is long) set to `mode`. Created via the literal
/// `/tmp`: only the final component is ever `lstat`ed, so the macOS
/// `/tmp -> /private/tmp` link does not matter and the path stays short.
fn short_tempdir(mode: u32) -> tempfile::TempDir {
    let dir = tempfile::Builder::new()
        .prefix("t")
        .tempdir_in("/tmp")
        .expect("tempdir");
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).expect("chmod");
    dir
}

fn mode_of(path: &Path) -> u32 {
    std::fs::symlink_metadata(path).expect("lstat").mode() & 0o7777
}

/// The environment of a user whose home is `home` and whose `/tmp` is `tmp`.
///
/// Guard: a test must never resolve — let alone create — anything under the
/// developer's real home (#7298 review), so every test env goes through here
/// and is checked.
fn env(uid: u32, home: Option<&Path>, tmp: &Path) -> RuntimeDirEnv {
    let e = RuntimeDirEnv {
        uid,
        home: home.map(Path::to_path_buf),
        hostname: "box.example.org".to_string(),
        tmp_dir: tmp.to_path_buf(),
        override_dir: None,
    };
    assert_not_under_real_home(&runtime_dir_for(&e).0);
    e
}

/// Fail if `path` lies under the real `$HOME` of the test process.
fn assert_not_under_real_home(path: &Path) {
    if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
        assert!(
            !path.starts_with(&home),
            "test resolved {} under the real HOME {}",
            path.display(),
            Path::new(&home).display()
        );
    }
}

fn me() -> u32 {
    effective_uid()
}

/// Some uid that is not ours — "another local user".
fn other_uid() -> u32 {
    me().wrapping_add(1)
}

#[test]
fn happy_path_creates_a_private_dir_under_home() {
    let home = short_tempdir(0o700);
    let tmp = short_tempdir(0o1777);
    let e = env(me(), Some(home.path()), tmp.path());

    let (expected, source) = runtime_dir_for(&e);
    assert_eq!(source, RuntimeDirSource::Home);
    assert_eq!(
        expected,
        home.path()
            .join(".termihub")
            .join(host_tag("box.example.org"))
    );

    let dir = ensure_runtime_dir(&e).expect("own fresh dir is accepted");
    assert_eq!(dir, expected);
    assert_eq!(mode_of(&dir), 0o700);
    verify_private_dir(&dir, me()).expect("verified private");
    // Idempotent.
    assert_eq!(ensure_runtime_dir(&e).expect("second call"), dir);
}

#[test]
fn own_dir_left_open_by_umask_is_tightened_to_0700() {
    let home = short_tempdir(0o700);
    let tmp = short_tempdir(0o1777);
    let e = env(me(), Some(home.path()), tmp.path());
    let (dir, _) = runtime_dir_for(&e);
    std::fs::create_dir_all(&dir).expect("pre-create");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    ensure_runtime_dir(&e).expect("our own dir is tightened, not refused");
    assert_eq!(mode_of(&dir), 0o700);
}

/// The SEC-02 regression: the old layout put every user under one shared
/// parent (`/tmp/termihub`) that the first user created and owned, so the
/// second user's `uid-<n>` dir could not be created. The new layout gives each
/// user a directory whose parent is a pre-existing base (their home, or the
/// sticky `/tmp`) — nothing the first user creates is in the second's way.
#[test]
fn two_users_get_disjoint_dirs_with_no_shared_parent() {
    let tmp = short_tempdir(0o1777);
    let home_a = short_tempdir(0o700);
    let home_b = short_tempdir(0o700);

    // Home-based: each user under their own home.
    let a = env(me(), Some(home_a.path()), tmp.path());
    let b = env(me(), Some(home_b.path()), tmp.path());
    let dir_a = ensure_runtime_dir(&a).expect("user A");
    let dir_b = ensure_runtime_dir(&b).expect("user B, after A");
    assert_ne!(dir_a, dir_b);
    assert!(!dir_b.starts_with(home_a.path()));

    // Tmp fallback (no usable home): both directly under the sticky tmp base.
    let a = env(me(), None, tmp.path());
    let b = env(other_uid(), None, tmp.path());
    let dir_a = ensure_runtime_dir(&a).expect("user A in tmp");
    let (dir_b, source) = runtime_dir_for(&b);
    assert_eq!(source, RuntimeDirSource::Tmp);
    assert_ne!(dir_a, dir_b);
    assert_eq!(dir_a.parent(), Some(tmp.path()));
    assert_eq!(dir_b.parent(), Some(tmp.path()));
    // A's setup created nothing but its own leaf in the shared base, so B's
    // directory has nothing of A's in its way.
    let created: Vec<_> = std::fs::read_dir(tmp.path())
        .expect("read tmp")
        .map(|e| e.expect("entry").path())
        .collect();
    assert_eq!(created, vec![dir_a.clone()]);
    assert!(!dir_b.exists());

    // The legacy layout shared a parent between the two users — the bug.
    assert_eq!(
        legacy_runtime_dir(me()).parent(),
        legacy_runtime_dir(other_uid()).parent()
    );
}

#[test]
fn hostile_pre_created_dir_owned_by_someone_else_is_refused() {
    // We are "user B" (simulated uid); the directory below was created by
    // another account (our real uid) before B's agent ever ran.
    let tmp = short_tempdir(0o1777);
    let victim = env(other_uid(), None, tmp.path());
    let (dir, source) = runtime_dir_for(&victim);
    assert_eq!(source, RuntimeDirSource::Tmp);
    std::fs::create_dir(&dir).expect("attacker pre-creates");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).expect("chmod");

    let err = ensure_runtime_dir(&victim).expect_err("foreign dir must be refused");
    assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
    assert!(err.to_string().contains("owned by uid"), "got: {err}");
    // Refused before any chmod: the attacker's directory is left as it was.
    assert_eq!(mode_of(&dir), 0o777);
}

#[test]
fn symlinked_dir_is_refused() {
    let tmp = short_tempdir(0o1777);
    let target = short_tempdir(0o755);
    let e = env(me(), None, tmp.path());
    let (dir, _) = runtime_dir_for(&e);
    symlink(target.path(), &dir).expect("plant symlink");

    let err = ensure_runtime_dir(&e).expect_err("symlink must be refused");
    assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
    // The symlink's target is never chmod'd.
    assert_eq!(mode_of(target.path()), 0o755);
    assert!(verify_private_dir(&dir, me()).is_err());
}

#[test]
fn verify_requires_mode_exactly_0700() {
    let d = short_tempdir(0o700);
    verify_private_dir(d.path(), me()).expect("0700 ok");
    for mode in [0o750, 0o755, 0o1700, 0o600] {
        std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(mode)).expect("chmod");
        assert!(
            verify_private_dir(d.path(), me()).is_err(),
            "mode {mode:o} must be refused"
        );
    }
    std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
    assert!(verify_private_dir(d.path(), other_uid()).is_err());
}

#[test]
fn unsafe_or_unusable_home_falls_back_to_tmp() {
    let tmp = short_tempdir(0o1777);

    // Group-writable home: another user could plant `.termihub`.
    let open_home = short_tempdir(0o770);
    let e = env(me(), Some(open_home.path()), tmp.path());
    assert_eq!(runtime_dir_for(&e).1, RuntimeDirSource::Tmp);

    // Home owned by someone else.
    let home = short_tempdir(0o700);
    let e = env(other_uid(), Some(home.path()), tmp.path());
    assert_eq!(runtime_dir_for(&e).1, RuntimeDirSource::Tmp);

    // Symlinked home.
    let link = tmp.path().join("h");
    symlink(home.path(), &link).expect("symlink");
    let e = env(me(), Some(&link), tmp.path());
    assert_eq!(runtime_dir_for(&e).1, RuntimeDirSource::Tmp);

    // Relative or missing home.
    let e = env(me(), Some(Path::new("relative/home")), tmp.path());
    assert_eq!(runtime_dir_for(&e).1, RuntimeDirSource::Tmp);
    let e = env(me(), None, tmp.path());
    assert_eq!(
        runtime_dir_for(&e).0,
        tmp.path().join(format!("termihub-{}", me()))
    );
}

#[test]
fn home_too_long_for_sun_path_falls_back_to_tmp() {
    let home = short_tempdir(0o700);
    let deep = home.path().join("a".repeat(40));
    std::fs::create_dir(&deep).expect("mkdir");
    std::fs::set_permissions(&deep, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let tmp = short_tempdir(0o1777);
    let e = env(me(), Some(&deep), tmp.path());
    assert_eq!(runtime_dir_for(&e).1, RuntimeDirSource::Tmp);
}

#[test]
fn host_tag_is_short_stable_and_distinguishes_hosts() {
    // FNV-1a 32 reference values: the tag must never change between versions.
    assert_eq!(host_tag(""), "811c9dc5");
    assert_eq!(host_tag("a"), "e40c292c");
    assert_eq!(host_tag("box.example.org").len(), 8);
    assert_ne!(host_tag("server01"), host_tag("server02"));
    // Path separators in a hostile host name never reach the path.
    assert!(host_tag("../../etc").chars().all(|c| c.is_ascii_hexdigit()));
}

/// Two machines sharing one (NFS) home get different directories, so neither
/// probes or reclaims the other's live sockets.
#[test]
fn hosts_sharing_a_home_get_different_dirs() {
    let home = short_tempdir(0o700);
    let tmp = short_tempdir(0o1777);
    let mut a = env(me(), Some(home.path()), tmp.path());
    let mut b = a.clone();
    a.hostname = "alpha".to_string();
    b.hostname = "beta".to_string();
    assert_ne!(runtime_dir_for(&a).0, runtime_dir_for(&b).0);
    assert!(runtime_dir_for(&a).0.starts_with(home.path()));
}

/// `from_process` reads the real uid and a sane tmp base; the home is swapped
/// for a scratch one before anything is resolved, so this never looks at a
/// path under the developer's real home.
#[test]
fn process_env_with_scratch_home_resolves_an_absolute_per_user_dir() {
    let home = short_tempdir(0o700);
    let mut e = RuntimeDirEnv::from_process();
    assert_eq!(e.uid, me());
    assert!(e.tmp_dir.is_absolute());
    e.home = Some(home.path().to_path_buf());
    e.override_dir = None;
    let (dir, source) = runtime_dir_for(&e);
    assert_eq!(source, RuntimeDirSource::Home);
    assert!(dir.starts_with(home.path()));
    assert!(fits_sun_path(&dir), "{} too long", dir.display());
    assert_ne!(dir.parent(), legacy_runtime_dir(me()).parent());
    assert_not_under_real_home(&dir);
}

#[test]
fn override_dir_wins_and_is_still_verified() {
    let base = short_tempdir(0o700);
    let home = short_tempdir(0o700);
    let tmp = short_tempdir(0o1777);
    let mut e = env(me(), Some(home.path()), tmp.path());
    e.override_dir = Some(base.path().join("run"));
    assert_eq!(
        runtime_dir_for(&e),
        (base.path().join("run"), RuntimeDirSource::Override)
    );
    let dir = ensure_runtime_dir(&e).expect("own override dir");
    assert_eq!(mode_of(&dir), 0o700);

    // A foreign-owned override is refused like any other directory.
    let mut foreign = e.clone();
    foreign.uid = other_uid();
    assert!(ensure_runtime_dir(&foreign).is_err());
}

#[test]
fn legacy_dir_is_the_pre_7298_layout() {
    assert_eq!(
        legacy_runtime_dir(1000),
        PathBuf::from("/tmp/termihub/uid-1000")
    );
}
