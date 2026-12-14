//! A concurrent SFTP upload as background load for the #6364 SSH resize leg.
//!
//! Nightly 47037918720 lost the first key of a line typed 244 ms after a
//! `window-change` into Git Bash on a Windows OpenSSH host while the test's
//! own SFTP transfer ran; in isolation the Windows SSH Host lane lost 0 of
//! 200. This load reproduces that condition: through the production SFTP
//! client ([`SftpFileBrowser`] on a connection of its own, as the app's
//! transfer queue dials one), it uploads a large file to the same sshd again
//! and again until it is stopped, then removes it. Included with `#[path]`
//! by `resize_input_repro.rs` only (`--features ssh`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use termihub_core::backends::ssh::SftpFileBrowser;
use termihub_core::config::SshConfig;
use tokio::io::AsyncWriteExt;
use tokio::task::JoinHandle;

/// The env var that picks the load: `sftp-transfer`, or unset / `none`.
pub const LOAD_ENV: &str = "TERMIHUB_RESIZE_INPUT_SSH_LOAD";

/// The remote file's name: in the fixture's scratch home when it has one
/// ([`remote_path`]), else relative to the login user's home.
pub const REMOTE_NAME: &str = "termihub-6364-load.bin";

/// One upload's size: large enough that an upload spans many rounds.
pub const UPLOAD_BYTES: usize = 64 * 1024 * 1024;

/// One write's size, as a transfer queue writes in chunks.
const CHUNK_BYTES: usize = 256 * 1024;

/// Whether `value` (the [`LOAD_ENV`] value) asks for the SFTP load. Any
/// other non-empty value than `none` is refused, so a typo cannot quietly
/// measure without load.
pub fn wants_sftp_load(value: Option<&str>) -> Result<bool, String> {
    match value.map(str::trim) {
        None | Some("") | Some("none") => Ok(false),
        Some("sftp-transfer") => Ok(true),
        Some(other) => Err(format!(
            "{LOAD_ENV}={other:?}: expected `sftp-transfer` or `none`"
        )),
    }
}

/// Where the load uploads: inside `scratch_home` (the native sshd fixture's
/// `TERMIHUB_NATIVE_SSHD_HOME`, so a local run never writes into the real
/// home), else [`REMOTE_NAME`] relative to the login user's home.
pub fn remote_path(scratch_home: Option<&str>) -> String {
    match scratch_home.map(|h| h.trim_end_matches(['/', '\\'])) {
        Some(home) if !home.is_empty() => format!("{home}/{REMOTE_NAME}"),
        _ => REMOTE_NAME.to_owned(),
    }
}

/// What the load did while it ran.
#[derive(Debug, Default, Clone)]
pub struct LoadTally {
    /// Bytes written, including a partial last upload.
    pub bytes: u64,
    /// Uploads completed.
    pub uploads: u64,
    /// How long the load ran.
    pub elapsed: Duration,
    /// The error that ended the load early, if any.
    pub error: Option<String>,
}

impl LoadTally {
    /// One line for the report, prefixed by the caller.
    pub fn describe(&self) -> String {
        let secs = self.elapsed.as_secs_f64().max(0.001);
        let mib = self.bytes as f64 / (1024.0 * 1024.0);
        let mut line = format!(
            "sftp-transfer: {mib:.0} MiB in {secs:.0} s ({:.1} MiB/s), {} upload(s) of {} MiB \
             completed",
            mib / secs,
            self.uploads,
            UPLOAD_BYTES / (1024 * 1024)
        );
        if let Some(error) = &self.error {
            line.push_str(&format!("; stopped early: {error}"));
        }
        line
    }
}

/// A running load: [`SftpLoad::stop`] ends it and returns its tally.
pub struct SftpLoad {
    stop: Arc<AtomicBool>,
    task: JoinHandle<LoadTally>,
}

impl SftpLoad {
    /// Connect and start uploading to the server of `config` in the
    /// background. The connect happens inside the task: a failure shows in
    /// the tally's `error`, never as a panic in the measured session.
    pub fn start(config: SshConfig, remote: String) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let task = tokio::spawn(async move {
            let begin = Instant::now();
            let mut tally = LoadTally::default();
            if let Err(e) = upload_until_stopped(config, &remote, &flag, &mut tally).await {
                tally.error = Some(e);
            }
            tally.elapsed = begin.elapsed();
            tally
        });
        Self { stop, task }
    }

    /// Stop the load and return what it did.
    pub async fn stop(self) -> LoadTally {
        self.stop.store(true, Ordering::SeqCst);
        match self.task.await {
            Ok(tally) => tally,
            Err(e) => LoadTally {
                error: Some(format!("load task failed: {e}")),
                ..LoadTally::default()
            },
        }
    }
}

async fn upload_until_stopped(
    config: SshConfig,
    remote: &str,
    stop: &AtomicBool,
    tally: &mut LoadTally,
) -> Result<(), String> {
    let browser = SftpFileBrowser::new(config);
    browser
        .connect()
        .await
        .map_err(|e| format!("connect: {e}"))?;
    let channel = browser
        .open_dedicated_channel()
        .await
        .map_err(|e| format!("open an sftp channel: {e}"))?;
    let chunk = vec![0x5au8; CHUNK_BYTES];
    'uploads: while !stop.load(Ordering::SeqCst) {
        let mut file = channel
            .create_write(remote)
            .await
            .map_err(|e| format!("create {remote}: {e}"))?;
        let mut written = 0usize;
        while written < UPLOAD_BYTES {
            if stop.load(Ordering::SeqCst) {
                let _ = file.shutdown().await;
                break 'uploads;
            }
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("write: {e}"))?;
            written += chunk.len();
            tally.bytes += chunk.len() as u64;
        }
        file.shutdown().await.map_err(|e| format!("close: {e}"))?;
        tally.uploads += 1;
    }
    // Leave nothing behind in the login user's home.
    let _ = channel.remove_partial(remote).await;
    Ok(())
}
