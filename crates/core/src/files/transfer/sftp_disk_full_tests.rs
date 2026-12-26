//! A full disk on an SFTP server (#9130): OpenSSH answers a write that hits
//! `ENOSPC` with the bare `SSH_FX_FAILURE`, so the executor asks
//! `statvfs@openssh.com` before it calls the failure a full disk.

use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};
use crate::files::transfer::{TransferSide, TransferStateTag};

const REMOTE: &str = "/srv/data.bin";

/// One emitted event: `(phase, code, side, attempt)`.
type Event = (
    TransferPhase,
    Option<&'static str>,
    Option<TransferSide>,
    u32,
);

/// A server whose writes all fail with the bare `Failure`, reporting
/// `free_blocks` free 4 KiB blocks over `statvfs@openssh.com`.
fn failing_disk(failing_writes: usize, free_blocks: u64) -> SharedDisk {
    let mut disk = Disk::default();
    disk.failing_writes = failing_writes;
    disk.statvfs_free_blocks = Some(free_blocks);
    Arc::new(Mutex::new(disk))
}

/// Upload 600 kB to the server and record every event, until the transfer
/// ends or fails for good.
async fn upload(disk: &SharedDisk) -> (Arc<TransferHandle>, Vec<Event>) {
    let data: Vec<u8> = (0..600_000).map(|i| (i % 251) as u8).collect();
    let dir = tempfile::tempdir().expect("tempdir");
    let local = dir.path().join("data.bin");
    std::fs::write(&local, &data).expect("write");
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(
        "t",
        "s",
        TransferDirection::Upload,
        "data.bin",
        REMOTE,
        data.len() as u64,
    );
    let events = Arc::new(Mutex::new(Vec::<Event>::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p| {
        rec.lock()
            .expect("events")
            .push((p.phase, p.code, p.side, p.attempt));
    });
    let task = Box::pin(run_sftp_transfer(
        browser(disk).await,
        TransferDirection::Upload,
        REMOTE.to_string(),
        local.to_string_lossy().into_owned(),
        handle.clone(),
        registry,
        sink,
        DEFAULT_RESUME_MODE,
        0,
    ));
    let ended = async {
        let mut task = task;
        loop {
            tokio::select! {
                () = &mut task => return,
                () = tokio::time::sleep(Duration::from_millis(10)) => {
                    let failed = events.lock().expect("events").iter()
                        .any(|e| e.0 == TransferPhase::Error);
                    if failed {
                        return;
                    }
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(30), ended)
        .await
        .expect("the transfer ends");
    let events = events.lock().expect("events").clone();
    (handle, events)
}

/// A bare `Failure` on a server with no space left is a full disk, and a
/// full disk is not retried.
#[tokio::test]
async fn a_bare_failure_on_a_full_server_is_disk_full_and_not_retried() {
    // 800 KiB free: room for the 600 kB upload, so the pre-flight check
    // (#9135) lets it start, yet under the 1 MiB "nearly full" mark.
    let disk = failing_disk(1000, 200);
    let (handle, events) = upload(&disk).await;
    let failures: Vec<&Event> = events.iter().filter(|e| e.1.is_some()).collect();
    assert_eq!(
        failures,
        [&(
            TransferPhase::Error,
            Some("disk_full"),
            Some(TransferSide::Remote),
            1
        )],
        "{events:?}"
    );
    assert!(
        !events
            .iter()
            .any(|e| e.0 == TransferPhase::Transferring && e.3 > 1),
        "no second attempt: {events:?}"
    );
    assert_eq!(handle.state().tag(), TransferStateTag::Failed);
}

/// A bare `Failure` on a server with room to spare says nothing typed: it is
/// retried, and the retry succeeds.
#[tokio::test]
async fn a_bare_failure_with_space_left_stays_untyped_and_is_retried() {
    let disk = failing_disk(1, 100_000);
    let (handle, events) = upload(&disk).await;
    assert!(events.iter().all(|e| e.1.is_none()), "{events:?}");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
}

/// An upload larger than the server's free space is refused before a byte is
/// written (#9135): the typed `disk_full` on the server, at once, with no
/// file left behind.
#[tokio::test]
async fn an_upload_that_cannot_fit_is_refused_up_front() {
    // 400 KiB free for a 600 kB upload; the writes themselves would succeed.
    let disk = failing_disk(0, 100);
    let (handle, events) = upload(&disk).await;
    let failures: Vec<&Event> = events.iter().filter(|e| e.1.is_some()).collect();
    assert_eq!(
        failures,
        [&(
            TransferPhase::Error,
            Some("disk_full"),
            Some(TransferSide::Remote),
            1
        )],
        "{events:?}"
    );
    assert_eq!(handle.state().tag(), TransferStateTag::Failed);
    // The upload may have created its file owner-only (#7727), but wrote
    // none of its bytes.
    let disk = disk.lock().expect("disk");
    assert!(
        disk.files.values().all(Vec::is_empty),
        "nothing was written: {:?}",
        disk.files.keys().collect::<Vec<_>>()
    );
}

/// An upload that fits in the server's free space runs as before.
#[tokio::test]
async fn an_upload_that_fits_is_not_refused() {
    let disk = failing_disk(0, 1000);
    let (handle, events) = upload(&disk).await;
    assert!(events.iter().all(|e| e.1.is_none()), "{events:?}");
    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
}
