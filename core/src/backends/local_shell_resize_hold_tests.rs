//! Tests for the MSYS resize hold (#6078).

use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::*;

const HOLD: Duration = Duration::from_millis(30);

fn nudged(rest: &[u8]) -> Vec<u8> {
    let mut out = RESIZE_NUDGE.to_vec();
    out.extend_from_slice(rest);
    out
}

#[test]
fn without_a_resize_input_passes_straight_through() {
    let mut state = HoldState::new(HOLD);
    let now = Instant::now();
    assert_eq!(state.write_at(b"echo", now), Some(b"echo".to_vec()));
    assert_eq!(state.deadline(), None);
    assert_eq!(state.release_at(now + HOLD * 10), None, "nothing is owed");
}

#[test]
fn input_after_a_resize_is_held_until_the_hold_ends() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    assert_eq!(state.deadline(), Some(t0 + HOLD));
    assert_eq!(state.write_at(b"ec", t0), None);
    assert_eq!(state.write_at(b"ho", t0 + HOLD / 2), None);
    assert_eq!(state.release_at(t0 + HOLD / 2), None, "not yet due");
}

#[test]
fn the_held_input_follows_the_nudge_in_order_and_whole() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    state.write_at(b"e", t0);
    state.write_at(b"cho QX\r", t0 + Duration::from_millis(1));
    assert_eq!(state.release_at(t0 + HOLD), Some(nudged(b"echo QX\r")));
    assert_eq!(state.deadline(), None, "the hold is over");
    assert_eq!(state.write_at(b"ls", t0 + HOLD), Some(b"ls".to_vec()));
}

#[test]
fn a_write_after_the_hold_carries_the_nudge_and_held_input_first() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    state.write_at(b"a", t0);
    // The release thread has not run yet: the write itself releases.
    assert_eq!(state.write_at(b"b", t0 + HOLD * 2), Some(nudged(b"ab")));
    assert_eq!(state.release_at(t0 + HOLD * 3), None, "released once only");
}

#[test]
fn a_resize_with_no_input_still_owes_the_nudge() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    assert_eq!(state.release_at(t0 + HOLD), Some(RESIZE_NUDGE.to_vec()));
}

#[test]
fn a_later_resize_moves_the_release_on_and_owes_one_nudge() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    state.write_at(b"x", t0);
    let t1 = t0 + HOLD / 2;
    state.after_resize_at(t1);
    assert_eq!(
        state.release_at(t0 + HOLD),
        None,
        "held on by the second resize"
    );
    assert_eq!(state.write_at(b"y", t0 + HOLD), None);
    assert_eq!(state.release_at(t1 + HOLD), Some(nudged(b"xy")));
}

#[test]
fn a_zero_hold_still_puts_the_nudge_first() {
    let mut state = HoldState::new(Duration::ZERO);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    assert_eq!(state.write_at(b"e", t0), Some(nudged(b"e")));
}

#[test]
fn release_now_ignores_the_deadline() {
    let mut state = HoldState::new(HOLD);
    let t0 = Instant::now();
    state.after_resize_at(t0);
    state.write_at(b"q", t0);
    assert_eq!(state.release_now(), Some(nudged(b"q")));
    assert_eq!(state.release_now(), None);
}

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

    /// Wait (bounded) until `want` arrived.
    fn wait_for(&self, want: &[u8]) -> Vec<u8> {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if self.bytes() == want {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        self.bytes()
    }
}

#[test]
fn the_hold_expires_on_its_own_without_further_input() {
    let pty = Recorder::default();
    let hold = ResizeInputHold::new(Box::new(pty.clone()), Duration::from_millis(300));
    let mut writer = hold.writer();
    hold.after_resize();
    writer.write_all(b"echo QX\r").unwrap();
    writer.flush().unwrap();
    assert!(pty.bytes().is_empty(), "held right after the resize");
    assert_eq!(pty.wait_for(&nudged(b"echo QX\r")), nudged(b"echo QX\r"));
}

#[test]
fn nothing_is_dropped_or_reordered_across_many_resizes() {
    let pty = Recorder::default();
    let hold = ResizeInputHold::new(Box::new(pty.clone()), Duration::from_millis(2));
    let mut writer = hold.writer();
    let mut typed = Vec::new();
    for i in 0..50u8 {
        if i % 5 == 0 {
            hold.after_resize();
        }
        let key = [b'a' + (i % 26)];
        writer.write_all(&key).unwrap();
        typed.push(key[0]);
        if i % 7 == 0 {
            std::thread::sleep(Duration::from_millis(3));
        }
    }
    // Let the last hold expire.
    std::thread::sleep(Duration::from_millis(30));
    let got: Vec<u8> = {
        let raw = pty.bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < raw.len() {
            if raw[i..].starts_with(RESIZE_NUDGE) {
                i += RESIZE_NUDGE.len();
            } else {
                out.push(raw[i]);
                i += 1;
            }
        }
        out
    };
    assert_eq!(got, typed, "every key, in order, nudges aside");
    let nudges = pty
        .bytes()
        .windows(RESIZE_NUDGE.len())
        .filter(|w| *w == RESIZE_NUDGE)
        .count();
    assert!(nudges >= 1, "the resizes were nudged");
}

#[test]
fn only_msys_sessions_hold_by_default() {
    // Detection never holds off Windows, and `Off` never holds anywhere.
    assert_eq!(MsysResizeHold::Off.hold_for("bash"), None);
    assert_eq!(
        MsysResizeHold::Always(HOLD).hold_for("/bin/zsh"),
        Some(HOLD)
    );
    let dir = tempfile::tempdir().unwrap();
    let bash = dir.path().join("bash.exe");
    std::fs::write(&bash, b"").unwrap();
    std::fs::write(dir.path().join("msys-2.0.dll"), b"").unwrap();
    let expected = cfg!(windows).then_some(DEFAULT_HOLD);
    assert_eq!(
        MsysResizeHold::Detect.hold_for(&bash.display().to_string()),
        expected
    );
    assert_eq!(MsysResizeHold::Detect.hold_for("/bin/sh"), None);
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
fn native_programs_do_not_hold() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("cmd.exe"), b"").unwrap();
    assert!(!runs_on_msys_runtime(&dir.path().join("cmd.exe")));
    assert!(!runs_on_msys_runtime(Path::new("surely-not-on-path-6078")));
}
