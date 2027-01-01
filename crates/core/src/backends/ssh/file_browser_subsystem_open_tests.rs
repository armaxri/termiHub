//! Opening a transfer channel does not hold up browsing (#10039).
//!
//! Each `sftp` subsystem makes the server start a process: `sftp-server.exe`
//! on a Windows OpenSSH host, which took seconds on a loaded nightly runner.
//! The browser used to hold its lock across the open, so every listing and
//! `stat` of the session waited behind it, and three parallel downloads plus
//! a folder walk ran one channel start after another. The in-process server
//! answers a new subsystem's `init` only after a lag. Time is paused, so the
//! tests are fast.

use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};

const FILE: &str = "/srv/a.txt";
/// Below russh-sftp's 10 s request timeout, so the slow open still succeeds.
const START_LAG: Duration = Duration::from_secs(5);
/// How long a browsing request may take while a channel is starting.
const BROWSE_BUDGET: Duration = Duration::from_secs(1);

fn disk() -> SharedDisk {
    let mut disk = Disk::default();
    disk.files.insert(FILE.to_string(), b"a\n".to_vec());
    Arc::new(Mutex::new(disk))
}

/// Start opening a transfer channel against a slow-starting subsystem and let
/// it reach the server.
async fn start_slow_open(
    browser: &Arc<SftpFileBrowser>,
    disk: &SharedDisk,
) -> tokio::task::JoinHandle<Result<(), FileError>> {
    disk.lock().expect("disk").subsystem_start_lag = START_LAG;
    let opening = tokio::spawn({
        let browser = browser.clone();
        async move { browser.open_dedicated_channel().await.map(|_| ()) }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!opening.is_finished(), "the open waits for the slow start");
    opening
}

#[tokio::test(start_paused = true)]
async fn a_stat_does_not_wait_for_a_starting_transfer_channel() {
    let disk = disk();
    let browser = browser(&disk).await;
    let opening = start_slow_open(&browser, &disk).await;

    let stat = tokio::time::timeout(BROWSE_BUDGET, browser.stat(FILE))
        .await
        .expect("the stat answered while the channel was still starting");
    assert_eq!(stat.expect("stat").size, 2);
    assert!(!opening.is_finished(), "the channel was still starting");

    opening
        .await
        .expect("join")
        .expect("the slow channel opens");
}

#[tokio::test(start_paused = true)]
async fn channel_opens_start_side_by_side() {
    let disk = disk();
    let browser = browser(&disk).await;
    let first = start_slow_open(&browser, &disk).await;

    // A second open must not queue behind the first one's slow start.
    let second = tokio::time::timeout(START_LAG + BROWSE_BUDGET, browser.open_dedicated_channel())
        .await
        .expect("the second open started beside the first");
    second.expect("second channel");
    first.await.expect("join").expect("first channel");
}
