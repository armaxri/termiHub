//! Tests for the MSYS resize nudge (#6078).

use std::io::Write;
use std::sync::{Arc, Mutex};

use super::*;

/// A writer that records what reached the "PTY".
#[derive(Clone, Default)]
struct Recorder(Arc<Mutex<Vec<u8>>>);

impl Write for Recorder {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Recorder {
    fn bytes(&self) -> Vec<u8> {
        self.0.lock().unwrap().clone()
    }
}

fn nudged(rest: &[u8]) -> Vec<u8> {
    let mut out = RESIZE_NUDGE.to_vec();
    out.extend_from_slice(rest);
    out
}

#[test]
fn without_a_resize_input_passes_straight_through() {
    let pty = Recorder::default();
    let nudge = ResizeNudge::new(Box::new(pty.clone()));
    let mut writer = nudge.writer();
    writer.write_all(b"echo").unwrap();
    writer.flush().unwrap();
    assert_eq!(pty.bytes(), b"echo");
}

#[test]
fn a_resize_writes_the_nudge_at_once_with_no_input() {
    let pty = Recorder::default();
    let nudge = ResizeNudge::new(Box::new(pty.clone()));
    nudge.after_resize();
    assert_eq!(pty.bytes(), RESIZE_NUDGE, "nothing waits for input");
}

#[test]
fn input_after_a_resize_follows_the_nudge_unheld() {
    let pty = Recorder::default();
    let nudge = ResizeNudge::new(Box::new(pty.clone()));
    let mut writer = nudge.writer();
    writer.write_all(b"ls").unwrap();
    nudge.after_resize();
    writer.write_all(b"echo QX\r").unwrap();
    // Written at once: no hold, no release thread to wait for.
    let mut want = b"ls".to_vec();
    want.extend_from_slice(&nudged(b"echo QX\r"));
    assert_eq!(pty.bytes(), want);
}

#[test]
fn every_resize_owes_its_own_nudge() {
    let pty = Recorder::default();
    let nudge = ResizeNudge::new(Box::new(pty.clone()));
    let mut writer = nudge.writer();
    nudge.after_resize();
    nudge.after_resize();
    writer.write_all(b"x").unwrap();
    let mut want = RESIZE_NUDGE.to_vec();
    want.extend_from_slice(&nudged(b"x"));
    assert_eq!(pty.bytes(), want);
}

#[test]
fn nothing_is_dropped_or_reordered_across_many_resizes() {
    let pty = Recorder::default();
    let nudge = ResizeNudge::new(Box::new(pty.clone()));
    let mut writer = nudge.writer();
    let resizer = {
        let nudge = nudge.clone();
        std::thread::spawn(move || {
            for _ in 0..50 {
                nudge.after_resize();
                std::thread::yield_now();
            }
        })
    };
    let mut typed = Vec::new();
    for i in 0..200u8 {
        let key = [b'a' + (i % 26)];
        writer.write_all(&key).unwrap();
        typed.push(key[0]);
    }
    resizer.join().unwrap();
    let raw = pty.bytes();
    let mut got = Vec::new();
    let mut nudges = 0;
    let mut i = 0;
    while i < raw.len() {
        if raw[i..].starts_with(RESIZE_NUDGE) {
            i += RESIZE_NUDGE.len();
            nudges += 1;
        } else {
            got.push(raw[i]);
            i += 1;
        }
    }
    assert_eq!(got, typed, "every key, in order, nudges aside");
    assert_eq!(nudges, 50, "one whole nudge per resize");
}

#[test]
fn only_msys_sessions_are_nudged_by_default() {
    // Detection never nudges off Windows, and `Off` never nudges anywhere.
    assert!(!MsysResizeNudge::Off.applies_to("bash"));
    let dir = tempfile::tempdir().unwrap();
    let bash = dir.path().join("bash.exe");
    std::fs::write(&bash, b"").unwrap();
    std::fs::write(dir.path().join("msys-2.0.dll"), b"").unwrap();
    assert_eq!(
        MsysResizeNudge::Detect.applies_to(&bash.display().to_string()),
        cfg!(windows)
    );
    assert!(!MsysResizeNudge::Off.applies_to(&bash.display().to_string()));
    assert!(!MsysResizeNudge::Detect.applies_to("/bin/sh"));
}

#[test]
fn the_runtime_is_found_beside_the_program() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("usr").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("bash.exe"), b"").unwrap();
    assert!(!runs_on_msys_runtime(&bin.join("bash.exe")), "no DLL yet");
    std::fs::write(bin.join("msys-2.0.dll"), b"").unwrap();
    assert!(runs_on_msys_runtime(&bin.join("bash.exe")));
}

#[test]
fn git_for_windows_launchers_find_the_runtime_in_usr_bin() {
    let root = tempfile::tempdir().unwrap();
    let usr_bin = root.path().join("usr").join("bin");
    let bin = root.path().join("bin");
    std::fs::create_dir_all(&usr_bin).unwrap();
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(usr_bin.join("msys-2.0.dll"), b"").unwrap();
    // bin\bash.exe and git-bash.exe launch usr\bin\bash.exe.
    assert!(runs_on_msys_runtime(&bin.join("bash.exe")));
    assert!(runs_on_msys_runtime(&root.path().join("git-bash.exe")));
}

#[test]
fn a_cygwin_program_counts_too() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("cygwin1.dll"), b"").unwrap();
    assert!(runs_on_msys_runtime(&dir.path().join("bash.exe")));
}

#[test]
fn native_programs_are_not_nudged() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("cmd.exe"), b"").unwrap();
    assert!(!runs_on_msys_runtime(&dir.path().join("cmd.exe")));
    assert!(!runs_on_msys_runtime(Path::new("surely-not-on-path-6078")));
}
