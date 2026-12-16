//! The Docker / shell whole-file save (#7725) on a real POSIX `sh`: what a
//! container runs for the editor's save.

use std::io::Write;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use base64::Engine as _;

use super::*;

/// Run the save script for `dest` through `partial`, feeding `data` base64
/// encoded on stdin. `shim` is put first on `PATH` when given.
fn save(dest: &Path, partial: &Path, data: &[u8], shim: Option<&Path>) -> Output {
    let path = match shim {
        Some(dir) => format!("{}:/usr/bin:/bin", dir.display()),
        None => "/usr/bin:/bin".to_string(),
    };
    let mut child = Command::new("sh")
        .arg("-c")
        .arg(write_file_script())
        .arg("sh")
        .arg(dest)
        .arg(partial)
        .env_clear()
        .env("PATH", path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run sh");
    let encoded = base64::engine::general_purpose::STANDARD.encode(data);
    // A script that refuses the save exits before reading its input, so the
    // write can fail with a broken pipe; the exit status tells the outcome.
    if let Err(e) = child
        .stdin
        .take()
        .expect("stdin")
        .write_all(encoded.as_bytes())
    {
        assert_eq!(e.kind(), std::io::ErrorKind::BrokenPipe, "feed stdin: {e}");
    }
    child.wait_with_output().expect("wait")
}

fn chmod(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
}

fn partials(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".termihub-part"))
        .collect()
}

struct Fixture {
    dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }
    fn dest(&self) -> std::path::PathBuf {
        self.dir.path().join("nginx.conf")
    }
    fn partial(&self) -> std::path::PathBuf {
        self.dir.path().join(".nginx.conf.t7725.termihub-part")
    }
}

/// A `base64` that writes half its output and then dies, as a killed exec or
/// bad input does.
fn dying_base64(dir: &Path) {
    let shim = dir.join("base64");
    std::fs::write(&shim, "#!/bin/sh\nprintf 'half'\nexit 1\n").unwrap();
    chmod(&shim, 0o755);
}

#[test]
fn an_interrupted_save_leaves_the_old_file_intact() {
    let f = Fixture::new();
    std::fs::write(f.dest(), b"server { listen 80; }\n").unwrap();
    let shims = tempfile::tempdir().unwrap();
    dying_base64(shims.path());

    let out = save(&f.dest(), &f.partial(), b"server {}", Some(shims.path()));

    assert!(!out.status.success(), "{out:?}");
    assert_eq!(std::fs::read(f.dest()).unwrap(), b"server { listen 80; }\n");
    assert!(partials(f.dir.path()).is_empty(), "{out:?}");
}

#[test]
fn an_interrupted_save_of_a_new_file_leaves_nothing() {
    let f = Fixture::new();
    let shims = tempfile::tempdir().unwrap();
    dying_base64(shims.path());

    let out = save(&f.dest(), &f.partial(), b"x", Some(shims.path()));

    assert!(!out.status.success(), "{out:?}");
    assert!(!f.dest().exists());
    assert!(partials(f.dir.path()).is_empty());
}

#[test]
fn a_save_replaces_the_file_in_one_step_and_keeps_its_mode() {
    let f = Fixture::new();
    std::fs::write(f.dest(), b"the old and longer contents").unwrap();
    chmod(&f.dest(), 0o640);
    let before = std::fs::metadata(f.dest()).unwrap().ino();

    let out = save(&f.dest(), &f.partial(), b"new", None);

    assert!(out.status.success(), "{out:?}");
    assert_eq!(std::fs::read(f.dest()).unwrap(), b"new");
    assert_eq!(mode(&f.dest()), 0o640);
    assert_ne!(std::fs::metadata(f.dest()).unwrap().ino(), before);
    assert!(partials(f.dir.path()).is_empty());
}

#[test]
fn a_save_creates_a_missing_file() {
    let f = Fixture::new();

    let out = save(&f.dest(), &f.partial(), b"hello", None);

    assert!(out.status.success(), "{out:?}");
    assert_eq!(std::fs::read(f.dest()).unwrap(), b"hello");
    assert!(partials(f.dir.path()).is_empty());
}

#[test]
fn a_hard_linked_file_is_written_in_place() {
    let f = Fixture::new();
    let other = f.dir.path().join("other.conf");
    std::fs::write(f.dest(), b"old").unwrap();
    std::fs::hard_link(f.dest(), &other).unwrap();

    let out = save(&f.dest(), &f.partial(), b"new", None);

    assert!(out.status.success(), "{out:?}");
    assert_eq!(std::fs::read(&other).unwrap(), b"new");
    assert!(partials(f.dir.path()).is_empty());
}

#[test]
fn a_symlink_is_written_through_and_stays_a_link() {
    let f = Fixture::new();
    let link = f.dir.path().join("link.conf");
    std::fs::write(f.dest(), b"old").unwrap();
    std::os::unix::fs::symlink(f.dest(), &link).unwrap();

    let out = save(&link, &f.partial(), b"new", None);

    assert!(out.status.success(), "{out:?}");
    assert!(link.is_symlink());
    assert_eq!(std::fs::read(f.dest()).unwrap(), b"new");
}

/// A rename would get around the write protection an in-place write
/// respects: the save fails and the file is untouched.
#[test]
fn a_read_only_file_is_not_replaced() {
    let f = Fixture::new();
    std::fs::write(f.dest(), b"old").unwrap();
    chmod(&f.dest(), 0o444);
    if std::fs::OpenOptions::new()
        .write(true)
        .open(f.dest())
        .is_ok()
    {
        return; // running as root: nothing is read-only
    }

    let out = save(&f.dest(), &f.partial(), b"new", None);

    assert!(!out.status.success(), "{out:?}");
    assert_eq!(std::fs::read(f.dest()).unwrap(), b"old");
    assert!(partials(f.dir.path()).is_empty());
}

#[test]
fn the_save_script_references_paths_only_as_quoted_positionals() {
    let script = write_file_script();
    for (i, _) in script.match_indices('$') {
        let rest = &script[i + 1..];
        let quoted = (rest.starts_with('1') || rest.starts_with('2')) && script[..i].ends_with('"');
        let own = ["n", "m", "o", "e", "p", "r", "s", "?", "("]
            .iter()
            .any(|v| rest.starts_with(v));
        assert!(quoted || own, "{script}");
    }
}
