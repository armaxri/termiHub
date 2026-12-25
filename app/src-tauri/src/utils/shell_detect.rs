//! Shell detection — thin delegation layer to `termihub_core`.
//!
//! The canonical implementation now lives in `termihub_core::session::shell`.
//! This module re-exports the functions for backward compatibility with
//! existing callers in the desktop crate.

/// Detect available shells on the current platform.
///
/// Delegates to [`termihub_core::session::shell::detect_available_shells()`].
pub fn detect_available_shells() -> Vec<String> {
    termihub_core::session::shell::detect_available_shells()
}

/// Detect the user's default shell on this platform.
///
/// Delegates to [`termihub_core::session::shell::detect_default_shell()`].
pub fn detect_default_shell() -> Option<String> {
    termihub_core::session::shell::detect_default_shell()
}

/// The WSL distributions the local shell pickers offer (#8845): the three
/// states of [`termihub_core::session::shell::WslDistroList`] (#8848), as the
/// frontend reads them.
///
/// Off Windows, where WSL cannot exist, the answer is always
/// [`WslDistributionListing::NoneInstalled`].
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum WslDistributionListing {
    /// The installed distributions, in `wsl.exe`'s order (never empty).
    Listed {
        /// Distribution names, e.g. `"Ubuntu"`.
        distros: Vec<String>,
    },
    /// WSL answered and no distribution is installed (or this is not Windows).
    NoneInstalled,
    /// The list could not be read; `reason` says why, for the user.
    Unreadable {
        /// A short reason taken from `wsl.exe`'s output.
        reason: String,
    },
}

impl From<termihub_core::session::shell::WslDistroList> for WslDistributionListing {
    fn from(list: termihub_core::session::shell::WslDistroList) -> Self {
        use termihub_core::session::shell::WslDistroList;
        match list {
            WslDistroList::Listed(distros) if !distros.is_empty() => Self::Listed { distros },
            WslDistroList::Listed(_) | WslDistroList::NoneInstalled => Self::NoneInstalled,
            WslDistroList::Unreadable(reason) => Self::Unreadable { reason },
        }
    }
}

/// List the installed WSL distributions (#8845). Blocks for up to the
/// listing's timeout on Windows; call it off the main thread.
pub fn list_wsl_distributions() -> WslDistributionListing {
    #[cfg(windows)]
    {
        termihub_core::session::shell::list_wsl_distros().into()
    }
    #[cfg(not(windows))]
    {
        WslDistributionListing::NoneInstalled
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use termihub_core::session::shell::WslDistroList;

    #[test]
    fn listed_distributions_keep_their_order() {
        let listing: WslDistributionListing =
            WslDistroList::Listed(vec!["Ubuntu".into(), "Debian".into()]).into();
        assert_eq!(
            listing,
            WslDistributionListing::Listed {
                distros: vec!["Ubuntu".into(), "Debian".into()]
            }
        );
    }

    #[test]
    fn an_empty_list_reads_as_none_installed() {
        let listing: WslDistributionListing = WslDistroList::Listed(Vec::new()).into();
        assert_eq!(listing, WslDistributionListing::NoneInstalled);
        let listing: WslDistributionListing = WslDistroList::NoneInstalled.into();
        assert_eq!(listing, WslDistributionListing::NoneInstalled);
    }

    #[test]
    fn an_unreadable_list_keeps_its_reason() {
        let listing: WslDistributionListing =
            WslDistroList::Unreadable("wsl.exe did not answer".into()).into();
        assert_eq!(
            listing,
            WslDistributionListing::Unreadable {
                reason: "wsl.exe did not answer".into()
            }
        );
    }

    #[test]
    fn serializes_with_a_state_tag() {
        let json = serde_json::to_value(WslDistributionListing::Listed {
            distros: vec!["Ubuntu".into()],
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "state": "listed", "distros": ["Ubuntu"] })
        );
        let json = serde_json::to_value(WslDistributionListing::NoneInstalled).unwrap();
        assert_eq!(json, serde_json::json!({ "state": "noneInstalled" }));
        let json = serde_json::to_value(WslDistributionListing::Unreadable { reason: "x".into() })
            .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "state": "unreadable", "reason": "x" })
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn off_windows_none_is_installed() {
        assert_eq!(
            list_wsl_distributions(),
            WslDistributionListing::NoneInstalled
        );
    }
}
