//! What runs in the foreground of a local shell's terminal (#6804).
//!
//! The close confirm's "Only when a program is running" choice (#6751) tells
//! an idle prompt from a running program by the shell's OSC 133 marks. A shell
//! without shell integration never sends them, so it used to ask every time.
//! The local backend owns the PTY, so on Unix it can ask the kernel instead:
//! the terminal's foreground process group is the shell itself while it waits
//! at its prompt, and the job it runs otherwise.

use serde::{Deserialize, Serialize};

/// The foreground program of a local shell's terminal, read on demand.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ForegroundProgram {
    /// Whether the foreground process group is the shell's own, i.e. no job
    /// runs in the foreground and the shell waits at its prompt (or is still
    /// starting). A nested shell is a program the outer shell runs.
    pub is_shell: bool,
    /// The foreground process group leader's program name (`make`, `vim`),
    /// `None` when the operating system did not tell it.
    pub name: Option<String>,
}

/// Classify the terminal's foreground process group `foreground` against the
/// shell's process (group) id `shell`, naming it through `name_of`.
///
/// `None` (cannot tell) unless both ids are known: the caller must then treat
/// the session as possibly running a program.
// Only the local shell on Unix has a foreground process group to classify.
#[cfg_attr(not(all(feature = "local-shell", unix)), allow(dead_code))]
pub(crate) fn classify_foreground(
    foreground: Option<u32>,
    shell: Option<u32>,
    name_of: impl FnOnce(u32) -> Option<String>,
) -> Option<ForegroundProgram> {
    let (foreground, shell) = (foreground?, shell?);
    Some(ForegroundProgram {
        is_shell: foreground == shell,
        name: name_of(foreground).filter(|n| !n.is_empty()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shell_in_the_foreground_is_idle() {
        let fg = classify_foreground(Some(40), Some(40), |_| Some("zsh".into()));
        assert_eq!(
            fg,
            Some(ForegroundProgram {
                is_shell: true,
                name: Some("zsh".into())
            })
        );
    }

    #[test]
    fn another_group_in_the_foreground_is_a_running_program() {
        let fg = classify_foreground(Some(77), Some(40), |pid| {
            assert_eq!(pid, 77, "the foreground group's leader is named");
            Some("make".into())
        });
        assert_eq!(
            fg,
            Some(ForegroundProgram {
                is_shell: false,
                name: Some("make".into())
            })
        );
    }

    #[test]
    fn an_unknown_id_cannot_tell() {
        assert_eq!(classify_foreground(None, Some(40), |_| None), None);
        assert_eq!(classify_foreground(Some(40), None, |_| None), None);
    }

    #[test]
    fn an_empty_or_unknown_name_is_none() {
        let fg = classify_foreground(Some(77), Some(40), |_| Some(String::new()));
        assert_eq!(fg.and_then(|f| f.name), None);
    }
}
