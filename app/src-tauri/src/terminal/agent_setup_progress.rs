//! What the agent setup dialog shows while a setup runs (#6647): which step of
//! how many this is, how far the binary upload got, and a plain kind for a
//! failure, so the dialog can say what to try next instead of only the raw
//! backend text.

use std::time::{Duration, Instant};

use super::agent_binary;
use super::agent_setup::{AgentBinarySource, AgentSetupConfig, AgentSetupFailureKind};
use crate::utils::errors::{IpcErrorCode, TerminalError};

/// Steps a setup reports while the dialog is open, in order. Only the steps a
/// run takes are counted: a local binary is not downloaded, and a Windows host
/// gets no POSIX setup script.
const CONNECT: &str = "connect";
const DOWNLOAD: &str = "download";
const UPLOAD: &str = "upload";
const SCRIPT: &str = "script";
const INSTALL: &str = "install";

/// The steps one setup run goes through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct SetupPlan {
    downloads: bool,
    posix_script: bool,
}

impl SetupPlan {
    /// The plan for a run configured as `config`.
    pub(super) fn for_config(config: &AgentSetupConfig) -> Self {
        Self {
            downloads: !matches!(config.binary_source, AgentBinarySource::LocalFile { .. }),
            posix_script: !agent_binary::is_windows_os(&config.remote_os),
        }
    }

    fn steps(self) -> impl Iterator<Item = &'static str> {
        [
            Some(CONNECT),
            self.downloads.then_some(DOWNLOAD),
            Some(UPLOAD),
            self.posix_script.then_some(SCRIPT),
            Some(INSTALL),
        ]
        .into_iter()
        .flatten()
    }

    /// `(index, total)` of `step`, 1-based, or `None` for a step outside the
    /// plan (an outcome such as `error` or `sent`).
    pub(super) fn position(self, step: &str) -> Option<(u32, u32)> {
        let total = self.steps().count() as u32;
        self.steps()
            .position(|s| s == step)
            .map(|i| (i as u32 + 1, total))
    }
}

/// How often an upload reports its bytes at most. A chunk is 256 KiB, so a
/// fast link would otherwise send dozens of events a second.
pub(super) const UPLOAD_PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

/// Thins the per-chunk upload reports to at most one per `interval`, always
/// keeping the first and the last (complete) one.
#[derive(Debug)]
pub(super) struct UploadThrottle {
    interval: Duration,
    last: Option<Instant>,
}

impl UploadThrottle {
    pub(super) fn new(interval: Duration) -> Self {
        Self {
            interval,
            last: None,
        }
    }

    /// Whether the report of `sent` of `total` bytes at `now` is shown.
    pub(super) fn should_emit(&mut self, now: Instant, sent: u64, total: u64) -> bool {
        let due = match self.last {
            None => true,
            Some(last) => sent >= total || now.duration_since(last) >= self.interval,
        };
        if due {
            self.last = Some(now);
        }
        due
    }
}

/// The kind of a failure to open the SFTP connection, from the error's
/// locale-independent code (never its text).
pub(super) fn connect_failure_kind(error: &TerminalError) -> AgentSetupFailureKind {
    use IpcErrorCode as C;
    match error.code() {
        C::AuthFailed | C::AgentAuthFailed | C::SecondFactorFailed => {
            AgentSetupFailureKind::SignInRejected
        }
        C::Unreachable
        | C::Refused
        | C::Dns
        | C::Timeout
        | C::ConnectionFailed
        | C::NetworkError => AgentSetupFailureKind::Unreachable,
        _ => AgentSetupFailureKind::Other,
    }
}

/// The kind of a failed SFTP transfer or remote preparation step. A typed code
/// wins; otherwise the SFTP status name the library reports (`Permission
/// denied`, `No space left on device`), which is the protocol's fixed English
/// status text, not a localized message.
pub(super) fn transfer_failure_kind(error: &TerminalError) -> AgentSetupFailureKind {
    use IpcErrorCode as C;
    match error.code() {
        C::PermissionDenied => return AgentSetupFailureKind::NoWriteAccess,
        C::DiskFull => return AgentSetupFailureKind::DiskFull,
        C::Timeout | C::ConnectionLost | C::Unreachable => {
            return AgentSetupFailureKind::Unreachable
        }
        _ => {}
    }
    let text = error.to_string().to_ascii_lowercase();
    if text.contains("permission denied") || text.contains("permissiondenied") {
        AgentSetupFailureKind::NoWriteAccess
    } else if text.contains("no space") || text.contains("quota") || text.contains("disk full") {
        AgentSetupFailureKind::DiskFull
    } else {
        AgentSetupFailureKind::Other
    }
}

/// The kind of a failed agent binary download (#7881): a server that answered
/// "not found" (404/410) means no build is published for this version, channel
/// and processor, which a working connection cannot fix; anything else is a
/// download that did not get through.
pub(super) fn download_failure_kind(error: &anyhow::Error) -> AgentSetupFailureKind {
    if crate::utils::download::is_not_found_error(error) {
        AgentSetupFailureKind::NotPublished
    } else {
        AgentSetupFailureKind::DownloadFailed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(source: AgentBinarySource, os: &str) -> AgentSetupConfig {
        AgentSetupConfig {
            binary_source: source,
            remote_os: os.to_string(),
            remote_arch: "aarch64".to_string(),
            remote_path: None,
            detected_os: None,
            detected_arch: None,
            allow_arch_mismatch: false,
        }
    }

    #[test]
    fn a_posix_download_counts_five_steps() {
        let plan = SetupPlan::for_config(&config(AgentBinarySource::GithubDownload, "Linux"));
        assert_eq!(plan.position("connect"), Some((1, 5)));
        assert_eq!(plan.position("download"), Some((2, 5)));
        assert_eq!(plan.position("upload"), Some((3, 5)));
        assert_eq!(plan.position("script"), Some((4, 5)));
        assert_eq!(plan.position("install"), Some((5, 5)));
    }

    #[test]
    fn a_local_binary_skips_the_download_step() {
        let source = AgentBinarySource::LocalFile {
            path: "/tmp/agent".to_string(),
        };
        let plan = SetupPlan::for_config(&config(source, "Linux"));
        assert_eq!(plan.position("download"), None);
        assert_eq!(plan.position("upload"), Some((2, 4)));
        assert_eq!(plan.position("install"), Some((4, 4)));
    }

    #[test]
    fn a_windows_host_has_no_setup_script_step() {
        let source = AgentBinarySource::BranchBuild {
            branch: "feature/x".to_string(),
        };
        let plan = SetupPlan::for_config(&config(source, "Windows_NT"));
        assert_eq!(plan.position("script"), None);
        assert_eq!(plan.position("upload"), Some((3, 4)));
        assert_eq!(plan.position("install"), Some((4, 4)));
    }

    #[test]
    fn outcome_steps_have_no_position() {
        let plan = SetupPlan::for_config(&config(AgentBinarySource::GithubDownload, "Linux"));
        for step in ["error", "cancelled", "sent", "done", "ended"] {
            assert_eq!(plan.position(step), None, "{step}");
        }
    }

    #[test]
    fn the_throttle_keeps_first_and_last_and_thins_the_rest() {
        let mut throttle = UploadThrottle::new(Duration::from_millis(200));
        let t0 = Instant::now();
        assert!(throttle.should_emit(t0, 0, 100));
        assert!(!throttle.should_emit(t0 + Duration::from_millis(50), 10, 100));
        assert!(!throttle.should_emit(t0 + Duration::from_millis(199), 20, 100));
        assert!(throttle.should_emit(t0 + Duration::from_millis(200), 30, 100));
        assert!(!throttle.should_emit(t0 + Duration::from_millis(250), 40, 100));
        // The final report always goes out, however soon after the last one.
        assert!(throttle.should_emit(t0 + Duration::from_millis(260), 100, 100));
    }

    #[test]
    fn connect_failures_map_by_code() {
        assert_eq!(
            connect_failure_kind(&TerminalError::AuthFailed("bad password".into())),
            AgentSetupFailureKind::SignInRejected
        );
        assert_eq!(
            connect_failure_kind(&TerminalError::ConnectionFailed("no route".into())),
            AgentSetupFailureKind::Unreachable
        );
        assert_eq!(
            connect_failure_kind(&TerminalError::InternalError("bug".into())),
            AgentSetupFailureKind::Other
        );
    }

    #[test]
    fn transfer_failures_map_write_access_and_disk_full() {
        let denied = TerminalError::SshError(
            "create remote file failed: Status { status_code: PermissionDenied, \
             error_message: \"Permission denied\" }"
                .into(),
        );
        assert_eq!(
            transfer_failure_kind(&denied),
            AgentSetupFailureKind::NoWriteAccess
        );
        let full = TerminalError::SshError("write failed: No space left on device".into());
        assert_eq!(
            transfer_failure_kind(&full),
            AgentSetupFailureKind::DiskFull
        );
        let quota = TerminalError::SshError("write failed: Disk quota exceeded".into());
        assert_eq!(
            transfer_failure_kind(&quota),
            AgentSetupFailureKind::DiskFull
        );
        let other = TerminalError::SshError("write failed: broken pipe".into());
        assert_eq!(transfer_failure_kind(&other), AgentSetupFailureKind::Other);
    }

    #[test]
    fn a_download_the_server_does_not_have_is_not_published() {
        use crate::utils::download::HttpStatusError;
        for (status, kind) in [
            (404, AgentSetupFailureKind::NotPublished),
            (410, AgentSetupFailureKind::NotPublished),
            (500, AgentSetupFailureKind::DownloadFailed),
            (403, AgentSetupFailureKind::DownloadFailed),
        ] {
            let error = anyhow::Error::new(HttpStatusError {
                status,
                url: "https://example.invalid/termihub-agent-linux-x64".into(),
            })
            .context("Failed to obtain agent binary");
            assert_eq!(download_failure_kind(&error), kind, "HTTP {status}");
        }
    }

    #[test]
    fn a_download_that_did_not_get_through_is_a_download_failure() {
        let error = anyhow::anyhow!("Failed to start download from https://example.invalid/a");
        assert_eq!(
            download_failure_kind(&error),
            AgentSetupFailureKind::DownloadFailed
        );
    }
}
