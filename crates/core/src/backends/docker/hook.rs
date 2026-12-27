//! Initial command timing and the opt-in shell hook of a Docker / Podman
//! session (#9504).
//!
//! Local, WSL and SSH sessions already had both; Docker had neither.
//!
//! * **Initial command.** The session owner types a connection's
//!   `initialCommand` once the shell waits at its prompt: the hook's OSC 133
//!   prompt mark, else the backend's prompt probe, else a timeout. An exec's
//!   output is a remote shell's output, so the probe is SSH's: the output ends
//!   mid-line, as a prompt does, and stays quiet ([`OutputSettle`]). With the
//!   hook on, the probe waits until the hook has run, so the command never
//!   lands between the prompt and the hook.
//! * **Shell hook.** As over SSH, the hook is typed into the shell once its
//!   first prompt is up, and a [`SetupEchoFilter`] takes its echo off the
//!   screen. The Shell field may be Auto (bash, else sh), so the hook runs
//!   only under bash or zsh: in any other POSIX shell the line does nothing
//!   but print its end mark, so its echo is still hidden. Never typed blind:
//!   without a prompt within [`HOOK_READY_CAP`] it is skipped.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use tracing::debug;

use crate::output::prompt_settle::OutputSettle;
use crate::output::setup_echo::{SetupEchoFilter, SETUP_DONE_PRINTF};
use crate::session::shell::osc7_setup_command;

/// How long the hook waits for the shell's first prompt before it is skipped.
pub(super) const HOOK_READY_CAP: Duration = Duration::from_secs(10);

/// How often the hook task looks for the first prompt.
const HOOK_POLL: Duration = Duration::from_millis(20);

/// The shells the hook is typed into: Auto (empty), and the POSIX shells
/// whose line editor echoes a typed line. Any other program gets nothing.
fn takes_the_hook(shell: Option<&str>) -> bool {
    let Some(shell) = shell.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let name = shell.rsplit('/').next().unwrap_or(shell);
    matches!(name, "bash" | "zsh" | "sh" | "ash" | "dash")
}

/// The hook line typed into the container's `shell` (with its newline), or
/// `None` for a shell that gets no hook.
///
/// It is SSH's bash / zsh hook run through `eval` only under bash or zsh, so
/// a plain sh parses it without error; it starts with a space (kept out of
/// the history where the shell ignores such lines) and always ends by
/// printing the setup-done mark the echo filter waits for.
pub(super) fn hook_line(shell: Option<&str>) -> Option<String> {
    if !takes_the_hook(shell) {
        return None;
    }
    let typed = osc7_setup_command("bash")?;
    let body = typed
        .strip_prefix(' ')?
        .strip_suffix(SETUP_DONE_PRINTF)?
        .trim_end()
        .strip_suffix(';')?;
    let quoted = body.replace('\'', r"'\''");
    Some(format!(
        " if [ -n \"${{BASH_VERSION-}}${{ZSH_VERSION-}}\" ]; then eval '{quoted}'; fi; \
         {DONE_PRINTF_OCTAL}\n"
    ))
}

/// The setup-done mark as a `printf` every POSIX shell understands: dash's
/// `printf` knows no `\e`, so the escape is spelled in octal.
const DONE_PRINTF_OCTAL: &str = r"printf '\033]6973;termihub-setup-done\007'";

/// The typed hook, until it has been typed.
struct Hook {
    pending: Option<Vec<u8>>,
    filter: SetupEchoFilter,
    /// The hook was skipped (no prompt in time) or its filter is done.
    settled: bool,
}

/// What a Docker session's output reader does with the exec's output: watch
/// it for a settled prompt and, with the hook on, hide the hook's echo.
pub(super) struct ExecTap {
    settle: OutputSettle,
    hook: Option<Mutex<Hook>>,
    /// Set once nothing is pending or held, so the reader skips the lock.
    hook_settled: AtomicBool,
}

impl ExecTap {
    /// A tap for a session that types `hook` (a line from [`hook_line`]) into
    /// a terminal `cols` wide, or types nothing.
    pub(super) fn new(hook: Option<String>, cols: u16) -> Arc<Self> {
        let hook_settled = hook.is_none();
        Arc::new(Self {
            settle: OutputSettle::new(),
            hook: hook.map(|line| {
                let mut filter = SetupEchoFilter::new();
                filter.set_width(cols);
                Mutex::new(Hook {
                    pending: Some(line.into_bytes()),
                    filter,
                    settled: false,
                })
            }),
            hook_settled: AtomicBool::new(hook_settled),
        })
    }

    fn with_hook<T>(&self, f: impl FnOnce(&mut Hook) -> T) -> Option<T> {
        let hook = self.hook.as_ref()?;
        let mut hook = hook.lock().unwrap_or_else(PoisonError::into_inner);
        let out = f(&mut hook);
        if hook.settled {
            self.hook_settled.store(true, Ordering::SeqCst);
        }
        Some(out)
    }

    /// Feed a chunk of the exec's output; returns the bytes to show now.
    pub(super) fn feed(&self, data: &[u8], now: Instant) -> Vec<u8> {
        self.settle.observe(data, now);
        if self.hook_settled.load(Ordering::SeqCst) {
            return data.to_vec();
        }
        self.with_hook(|hook| {
            let shown = hook.filter.feed(data, now);
            if hook.filter.take_finished() {
                hook.settled = true;
            }
            shown
        })
        .unwrap_or_else(|| data.to_vec())
    }

    /// When the reader must call [`poll`](Self::poll) next, while the echo
    /// filter holds output back.
    pub(super) fn next_deadline(&self) -> Option<Instant> {
        if self.hook_settled.load(Ordering::SeqCst) {
            return None;
        }
        self.with_hook(|hook| hook.filter.next_deadline()).flatten()
    }

    /// Whatever a deadline releases.
    pub(super) fn poll(&self, now: Instant) -> Vec<u8> {
        self.with_hook(|hook| {
            let shown = hook.filter.poll(now);
            if hook.filter.take_finished() {
                hook.settled = true;
            }
            shown
        })
        .unwrap_or_default()
    }

    /// Everything still held, when the output ends: output is delayed by the
    /// filter, never dropped.
    pub(super) fn flush(&self) -> Vec<u8> {
        let far = Instant::now() + Duration::from_secs(3600);
        let mut out = Vec::new();
        // A hold gives up at its deadline; a reprompt then resolves.
        for _ in 0..2 {
            out.extend(self.poll(far));
        }
        out
    }

    /// The terminal's new width, for the rows a wrapped prompt takes.
    pub(super) fn set_width(&self, cols: u16) {
        self.with_hook(|hook| hook.filter.set_width(cols));
    }

    /// Take the hook line to type now, arming the echo filter first so no
    /// byte of its echo passes unseen. `None` once typed or skipped.
    pub(super) fn take_hook(&self, now: Instant) -> Option<Vec<u8>> {
        self.with_hook(|hook| {
            let line = hook.pending.take()?;
            hook.filter.arm(&line, now);
            Some(line)
        })
        .flatten()
    }

    /// Give up on the hook: it is never typed.
    fn skip_hook(&self) {
        self.with_hook(|hook| {
            if hook.pending.take().is_some() {
                hook.settled = true;
            }
        });
    }

    fn hook_pending(&self) -> bool {
        self.with_hook(|hook| hook.pending.is_some())
            .unwrap_or(false)
    }

    /// Whether the shell's output has settled at a prompt by `now`.
    pub(super) fn prompt_settled(&self, now: Instant) -> bool {
        self.settle.is_settled(now)
    }

    /// Whether the shell waits at its prompt, for timing the initial command:
    /// a settled prompt, and with the hook on only once the hook has run (or
    /// was skipped), so the command never goes in ahead of it.
    pub(super) fn ready_for_command(&self, now: Instant) -> bool {
        self.hook_settled.load(Ordering::SeqCst) && self.settle.is_settled(now)
    }
}

/// Type the hook once the shell's first prompt has settled, through `send`
/// (the exec's input queue). Skipped after [`HOOK_READY_CAP`] without a
/// prompt, and when the session ends (`alive` cleared). User input typed
/// before then takes the hook along first (see `Docker::write`).
pub(super) async fn type_hook_when_ready<F, Fut>(tap: Arc<ExecTap>, alive: Arc<AtomicBool>, send: F)
where
    F: FnOnce(Vec<u8>) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    // Tokio's clock, so a test can run the cap in paused time.
    let start = tokio::time::Instant::now();
    loop {
        if !alive.load(Ordering::SeqCst) || !tap.hook_pending() {
            return;
        }
        if tap.prompt_settled(Instant::now()) {
            break;
        }
        if start.elapsed() >= HOOK_READY_CAP {
            debug!("Docker shell hook: no prompt in time; not typing it");
            tap.skip_hook();
            return;
        }
        tokio::time::sleep(HOOK_POLL).await;
    }
    if let Some(line) = tap.take_hook(Instant::now()) {
        debug!("Docker shell hook: prompt is up; typing it");
        send(line).await;
    }
}

#[cfg(test)]
#[path = "hook_tests.rs"]
mod tests;
