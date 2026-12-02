//! Input after a resize, for shells on the MSYS (Cygwin) runtime (#6078).
//!
//! A bash on the MSYS runtime (`msys-2.0.dll`: Git Bash, MSYS2) in a ConPTY
//! loses the first key typed after a resize in about one resize in eight,
//! however long after the resize the key comes. cmd.exe and pwsh in the same
//! pseudoconsoles never lose one, and nothing is lost without a resize
//! (Windows SSH Host run 46867201673).
//!
//! The cause is in the runtime's console layer (`fhandler/console.cc`): the
//! resize puts a `WINDOW_BUFFER_SIZE_EVENT` record in the console's input
//! buffer. When the shell's `read()` meets it, it sends `SIGWINCH` with the
//! input mutex released for a moment, then discards the record with a
//! blocking `ReadConsoleInputW`. If the runtime's input thread
//! (`cons_master_thread`, which polls every 40 ms) takes the mutex in that
//! moment, it removes the same record. The buffer is then empty, so the
//! discard blocks until the next input record arrives and throws that one
//! away: the first key the user types, at any time later.
//!
//! [`ResizeInputHold`] owes the runtime that one record. After each resize of
//! an MSYS session it holds the user's input for a short time (so the
//! resize's record is surely queued first), then writes [`RESIZE_NUDGE`]
//! (one key-up of the Shift key, which the runtime and every console program
//! ignore) and then the held input, in order. A discard that is waiting takes
//! the nudge; when no discard waits, the nudge is ignored. Other shells get
//! none of this: [`MsysResizeHold::hold_for`] finds the runtime beside the
//! program at spawn.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One key-up of the left Shift key in win32-input-mode
/// (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`), which ConPTY turns into exactly one
/// `KEY_EVENT` input record. The MSYS runtime ignores key-up records (and so
/// does every console program), so it is a harmless record for a discard that
/// waits for one.
pub const RESIZE_NUDGE: &[u8] = b"\x1b[16;42;0;0;0;1_";

/// How long input waits after a resize of an MSYS session, so the resize's
/// `WINDOW_BUFFER_SIZE_EVENT` is queued before the nudge.
pub const DEFAULT_HOLD: Duration = Duration::from_millis(30);

/// Whether a session holds input after a resize (#6078).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MsysResizeHold {
    /// The production choice: hold for [`DEFAULT_HOLD`] on Windows when the
    /// program runs on the MSYS (or Cygwin) runtime, else never.
    #[default]
    Detect,
    /// Never: the unmitigated session (the #6078 grid's control).
    Off,
    /// Always hold for this long, whatever the program and platform (the
    /// #6078 grid's variants).
    Always(Duration),
}

impl MsysResizeHold {
    /// How long a session running `program` holds input after a resize, or
    /// `None` when it does not hold at all.
    pub fn hold_for(self, program: &str) -> Option<Duration> {
        match self {
            Self::Detect => {
                (cfg!(windows) && runs_on_msys_runtime(Path::new(program))).then_some(DEFAULT_HOLD)
            }
            Self::Off => None,
            Self::Always(hold) => Some(hold),
        }
    }
}

/// The runtime DLLs whose console layer has the bug: MSYS2 / Git for Windows
/// and Cygwin, which MSYS is a fork of.
const RUNTIME_DLLS: [&str; 2] = ["msys-2.0.dll", "cygwin1.dll"];

/// Whether `program` runs on the MSYS or Cygwin runtime: its DLL lies beside
/// the program, or in `usr/bin` of the install the program launches from
/// (Git for Windows' `bin\bash.exe` and `git-bash.exe` are launchers that
/// run `usr\bin\bash.exe` in the same console). A bare program name is looked
/// up on `PATH`.
pub fn runs_on_msys_runtime(program: &Path) -> bool {
    let Some(program) = locate(program) else {
        return false;
    };
    let Some(dir) = program.parent() else {
        return false;
    };
    let dirs = [
        dir.to_path_buf(),
        dir.join("usr").join("bin"),
        dir.join("..").join("usr").join("bin"),
    ];
    dirs.iter()
        .any(|d| RUNTIME_DLLS.iter().any(|dll| d.join(dll).is_file()))
}

/// The program's path: as given when it names a directory, else the first
/// match on `PATH` (with `.exe` added when it has no extension).
fn locate(program: &Path) -> Option<PathBuf> {
    if program.components().count() > 1 {
        return Some(program.to_path_buf());
    }
    let mut names = vec![program.to_path_buf()];
    if program.extension().is_none() {
        names.push(program.with_extension("exe"));
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| candidate.is_file())
}

/// The hold's state, without the writer or a clock: every step takes `now`,
/// so the tests drive it without waiting.
#[derive(Debug)]
pub(crate) struct HoldState {
    hold: Duration,
    /// A resize owes the nudge, and the held input waits for it, until
    /// `release_at`.
    owed: bool,
    release_at: Option<Instant>,
    held: Vec<u8>,
}

impl HoldState {
    pub(crate) fn new(hold: Duration) -> Self {
        Self {
            hold,
            owed: false,
            release_at: None,
            held: Vec::new(),
        }
    }

    /// A resize happened at `now`: hold input until `now + hold` (a later
    /// resize moves the release on; one nudge after the last one is enough,
    /// as the runtime owes at most one record at a time).
    pub(crate) fn after_resize_at(&mut self, now: Instant) {
        self.owed = true;
        self.release_at = Some(now + self.hold);
    }

    /// When the held input is due, if anything is owed.
    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.release_at.filter(|_| self.owed)
    }

    /// The user typed `data` at `now`: the bytes to write now (the nudge and
    /// the held input first, when they are due), or `None` while holding.
    pub(crate) fn write_at(&mut self, data: &[u8], now: Instant) -> Option<Vec<u8>> {
        if self.holding(now) {
            self.held.extend_from_slice(data);
            return None;
        }
        let mut out = self.release_at(now).unwrap_or_default();
        out.extend_from_slice(data);
        Some(out)
    }

    /// The nudge and the held input, once they are due at `now`; `None`
    /// while holding or when nothing is owed.
    pub(crate) fn release_at(&mut self, now: Instant) -> Option<Vec<u8>> {
        if self.holding(now) {
            return None;
        }
        self.release_now()
    }

    /// The nudge and the held input whatever the deadline; `None` when
    /// nothing is owed.
    pub(crate) fn release_now(&mut self) -> Option<Vec<u8>> {
        if !self.owed {
            return None;
        }
        self.owed = false;
        self.release_at = None;
        let mut out = RESIZE_NUDGE.to_vec();
        out.append(&mut self.held);
        Some(out)
    }

    fn holding(&self, now: Instant) -> bool {
        self.deadline().is_some_and(|at| now < at)
    }
}

/// The writer and the hold's state, shared by the session's writer, its
/// resize and the thread that releases held input on time.
struct Shared {
    state: Mutex<(HoldState, Box<dyn Write + Send>)>,
    /// Wakes the release thread when a resize moves the deadline.
    changed: Condvar,
    /// A release thread is running.
    releasing: Mutex<bool>,
}

/// Holds an MSYS session's input after a resize; see the module doc.
#[derive(Clone)]
pub(crate) struct ResizeInputHold(Arc<Shared>);

impl ResizeInputHold {
    pub(crate) fn new(writer: Box<dyn Write + Send>, hold: Duration) -> Self {
        Self(Arc::new(Shared {
            state: Mutex::new((HoldState::new(hold), writer)),
            changed: Condvar::new(),
            releasing: Mutex::new(false),
        }))
    }

    fn lock(&self) -> io::Result<MutexGuard<'_, (HoldState, Box<dyn Write + Send>)>> {
        self.0
            .state
            .lock()
            .map_err(|e| io::Error::other(format!("resize hold lock poisoned: {e}")))
    }

    /// The session's writer: holds input while a resize's hold lasts.
    pub(crate) fn writer(&self) -> Box<dyn Write + Send> {
        Box::new(HeldWriter(self.clone()))
    }

    /// Call right after the pseudoconsole was resized.
    pub(crate) fn after_resize(&self) {
        match self.lock() {
            Ok(mut guard) => guard.0.after_resize_at(Instant::now()),
            Err(_) => return,
        }
        self.0.changed.notify_all();
        let mut releasing = match self.0.releasing.lock() {
            Ok(r) => r,
            Err(_) => return,
        };
        if *releasing {
            return;
        }
        let me = self.clone();
        let spawned = std::thread::Builder::new()
            .name("pty-resize-hold".to_string())
            .spawn(move || me.release_on_time());
        match spawned {
            Ok(_) => *releasing = true,
            Err(e) => {
                // No thread to release it later: release now, unheld.
                drop(releasing);
                tracing::warn!("resize hold: no release thread ({e}); writing at once");
                self.release_now();
            }
        }
    }

    /// Wait until the held input is due, write it, and end.
    fn release_on_time(&self) {
        let Ok(mut guard) = self.lock() else {
            return;
        };
        loop {
            let now = Instant::now();
            let Some(at) = guard.0.deadline() else {
                break;
            };
            if now >= at {
                if let Some(out) = guard.0.release_at(now) {
                    if let Err(e) = write_all(&mut guard.1, &out) {
                        tracing::debug!("resize hold: writing the held input failed: {e}");
                    }
                }
                break;
            }
            guard = match self.0.changed.wait_timeout(guard, at - now) {
                Ok((g, _)) => g,
                Err(_) => return,
            };
        }
        // Clear the flag while holding the state lock, so a resize that comes
        // now either finds this thread gone or was seen by the loop above.
        if let Ok(mut releasing) = self.0.releasing.lock() {
            *releasing = false;
        }
    }

    /// Release now, whatever the deadline.
    fn release_now(&self) {
        let Ok(mut guard) = self.lock() else {
            return;
        };
        if let Some(out) = guard.0.release_now() {
            if let Err(e) = write_all(&mut guard.1, &out) {
                tracing::debug!("resize hold: writing the held input failed: {e}");
            }
        }
    }
}

fn write_all(writer: &mut Box<dyn Write + Send>, data: &[u8]) -> io::Result<()> {
    writer.write_all(data)?;
    writer.flush()
}

/// The session's writer while [`ResizeInputHold`] is in place.
struct HeldWriter(ResizeInputHold);

impl Write for HeldWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut guard = self.0.lock()?;
        if let Some(out) = guard.0.write_at(buf, Instant::now()) {
            guard.1.write_all(&out)?;
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.lock()?.1.flush()
    }
}

#[cfg(test)]
#[path = "local_shell_resize_hold_tests.rs"]
mod tests;
