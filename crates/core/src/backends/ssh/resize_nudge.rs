//! Input after a resize, for an SSH session into a Windows OpenSSH host
//! (#6364).
//!
//! A bash on the MSYS runtime (Git Bash, MSYS2) loses the first key typed
//! after a ConPTY resize in about one resize in eight (#6078; the cause is in
//! the runtime's console layer, see `local_shell_resize_nudge`). A local
//! session is nudged by its own spawner; a session into Git Bash on a Windows
//! OpenSSH host runs in the **host's** ConPTY, which a `window-change`
//! request resizes. Nightly 47037918720 lost the `e` of a line typed 244 ms
//! after one.
//!
//! The same nudge reaches the host's ConPTY as channel data: right after each
//! `window-change` to a Windows OpenSSH host, the channel task sends
//! [`RESIZE_NUDGE`] (one key-up of the Shift key in win32-input-mode), on the
//! same ordered channel as the user's input, so it goes before any key typed
//! after the resize. ConPTY turns it into one key-up record, which a waiting
//! discard takes and every console program (cmd.exe, pwsh, the MSYS runtime)
//! ignores, so the host's shell need not be known.
//!
//! Only a Windows OpenSSH host gets it, told by its identification line
//! (`SSH-2.0-OpenSSH_for_Windows_9.5`, the same signal as #5134): any other
//! host has no ConPTY in front of its shell, and its readline would insert
//! the sequence as text.

use super::remote_shell::is_win32_openssh;

/// One key-up of the left Shift key in win32-input-mode
/// (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`): the bytes the local MSYS nudge writes
/// (`local_shell_resize_nudge::RESIZE_NUDGE`), which ConPTY turns into exactly
/// one `KEY_EVENT` input record.
pub const RESIZE_NUDGE: &[u8] = b"\x1b[16;42;0;0;0;1_";

/// Whether an SSH session sends [`RESIZE_NUDGE`] after a `window-change`
/// (#6364).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SshResizeNudge {
    /// The production choice: nudge when the server is Windows OpenSSH (its
    /// identification line says so), else never.
    #[default]
    Detect,
    /// Never: the unmitigated session (the #6078 grid's SSH control).
    Off,
}

impl SshResizeNudge {
    /// Whether a session to the server that identified itself as `server_id`
    /// is nudged after a resize. An unknown identification never is.
    pub fn applies_to(self, server_id: Option<&str>) -> bool {
        match self {
            Self::Detect => server_id.is_some_and(is_win32_openssh),
            Self::Off => false,
        }
    }

    /// What the channel task sends right after a successful `window-change`:
    /// the nudge when `applies` (see [`Self::applies_to`]), else nothing.
    pub fn after_window_change(applies: bool) -> Option<&'static [u8]> {
        applies.then_some(RESIZE_NUDGE)
    }
}

#[cfg(test)]
#[path = "resize_nudge_tests.rs"]
mod tests;
