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
//! `ResizeNudge` owes the runtime that one record. Right after each resize of
//! an MSYS session it writes [`RESIZE_NUDGE`] (one key-up of the Shift key,
//! which the runtime and every console program ignore), through the same
//! writer as the user's input, so the nudge goes before any input typed after
//! the resize and nothing is held or reordered. A discard that is waiting
//! takes the nudge; when no discard waits, the nudge is ignored. Input is not
//! held before the nudge: Windows SSH Host run 46897136917 lost 0 of 240 keys
//! with the nudge alone, the same as with a 30 ms hold first (#6308). Other
//! shells get none of this: [`MsysResizeNudge::applies_to`] finds the runtime
//! beside the program at spawn.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// One key-up of the left Shift key in win32-input-mode
/// (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`), which ConPTY turns into exactly one
/// `KEY_EVENT` input record. The MSYS runtime ignores key-up records (and so
/// does every console program), so it is a harmless record for a discard that
/// waits for one.
pub const RESIZE_NUDGE: &[u8] = b"\x1b[16;42;0;0;0;1_";

/// Whether a session writes [`RESIZE_NUDGE`] after a resize (#6078).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MsysResizeNudge {
    /// The production choice: nudge on Windows when the program runs on the
    /// MSYS (or Cygwin) runtime, else never.
    #[default]
    Detect,
    /// Never: the unmitigated session (the #6078 grid's control).
    Off,
}

impl MsysResizeNudge {
    /// Whether a session running `program` is nudged after a resize.
    pub fn applies_to(self, program: &str) -> bool {
        match self {
            Self::Detect => cfg!(windows) && runs_on_msys_runtime(Path::new(program)),
            Self::Off => false,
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

/// Nudges an MSYS session after a resize; see the module doc. The session's
/// writer and the resize share one writer behind a lock, so the nudge and the
/// user's input reach the pseudoconsole whole and in the order they came.
#[derive(Clone)]
pub(crate) struct ResizeNudge(Arc<Mutex<Box<dyn Write + Send>>>);

impl ResizeNudge {
    pub(crate) fn new(writer: Box<dyn Write + Send>) -> Self {
        Self(Arc::new(Mutex::new(writer)))
    }

    fn lock(&self) -> io::Result<MutexGuard<'_, Box<dyn Write + Send>>> {
        self.0
            .lock()
            .map_err(|e| io::Error::other(format!("resize nudge lock poisoned: {e}")))
    }

    /// The session's writer, sharing the lock with [`Self::after_resize`].
    pub(crate) fn writer(&self) -> Box<dyn Write + Send> {
        Box::new(NudgedWriter(self.clone()))
    }

    /// Call right after the pseudoconsole was resized: writes the nudge
    /// before any input that comes after.
    pub(crate) fn after_resize(&self) {
        let written = self.lock().and_then(|mut w| {
            w.write_all(RESIZE_NUDGE)?;
            w.flush()
        });
        if let Err(e) = written {
            tracing::debug!("resize nudge: writing the nudge failed: {e}");
        }
    }
}

/// The session's writer while [`ResizeNudge`] is in place.
struct NudgedWriter(ResizeNudge);

impl Write for NudgedWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock()?.write(buf)
    }

    fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
        // One lock for the whole buffer, so a nudge never splits it.
        self.0.lock()?.write_all(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.lock()?.flush()
    }
}

#[cfg(test)]
#[path = "local_shell_resize_nudge_tests.rs"]
mod tests;
