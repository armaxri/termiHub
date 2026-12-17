//! A transfer channel streams a file over a slow link (#7995).
//!
//! russh-sftp pipelines up to 16 reads or writes, and each one fails with its
//! own `Timeout` when its reply takes longer than the session's request
//! timeout (10 s by default). On a slow link the last request of a full
//! window waits for the replies queued before it, so it timed out while data
//! was still arriving: a download through a 1 MiB/s cap failed every attempt.
//! The in-process server answers one request at a time, each after a lag, so
//! the window queues the same way. Time is paused, so the test is fast.

use std::sync::Mutex;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};

const REMOTE: &str = "/srv/big.bin";
/// About 128 KiB/s for a full-size read, 16 KiB/s for a write.
const LAG: Duration = Duration::from_secs(2);

fn content(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn disk(read_lag: Duration, write_lag: Duration) -> SharedDisk {
    let mut disk = Disk::default();
    disk.read_lag = read_lag;
    disk.write_lag = write_lag;
    Arc::new(Mutex::new(disk))
}

#[tokio::test(start_paused = true)]
async fn a_download_over_a_slow_link_reads_the_whole_file() {
    // More than a full window of the largest reads the client asks for.
    let data = content(24 * 256 * 1024);
    let disk = disk(LAG, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), data.clone());
    let browser = browser(&disk).await;
    let channel = browser.open_dedicated_channel().await.expect("channel");

    let mut file = channel.open_read(REMOTE).await.expect("open");
    let mut read = Vec::new();
    file.read_to_end(&mut read)
        .await
        .expect("the download keeps going while data arrives");
    assert!(read == data, "read {} of {} bytes", read.len(), data.len());
}

#[tokio::test(start_paused = true)]
async fn a_resumed_download_over_a_slow_link_reads_the_rest() {
    let data = content(24 * 256 * 1024);
    let disk = disk(LAG, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), data.clone());
    let browser = browser(&disk).await;
    let channel = browser.open_dedicated_channel().await.expect("channel");

    let offset = 1_305_600;
    let mut file = channel.open_read_at(REMOTE, offset).await.expect("open");
    let mut read = Vec::new();
    file.read_to_end(&mut read).await.expect("read the rest");
    assert!(read == data[offset as usize..], "read {} bytes", read.len());
}

#[tokio::test(start_paused = true)]
async fn an_upload_over_a_slow_link_writes_the_whole_file() {
    // More than a full window of pipelined writes.
    let data = content(40 * 32 * 1024);
    let disk = disk(Duration::ZERO, LAG);
    let browser = browser(&disk).await;
    let channel = browser.open_dedicated_channel().await.expect("channel");

    let mut file = channel.create_write(REMOTE).await.expect("create");
    file.write_all(&data)
        .await
        .expect("the upload keeps going while writes are acknowledged");
    file.shutdown().await.expect("close");
    let landed = disk.lock().expect("disk").files.get(REMOTE).cloned();
    assert!(landed.as_deref() == Some(&data[..]), "the upload landed");
}

#[tokio::test(start_paused = true)]
async fn a_resumed_upload_over_a_slow_link_writes_the_rest() {
    let data = content(40 * 32 * 1024);
    let offset = 200_000;
    let disk = disk(Duration::ZERO, LAG);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), data[..offset].to_vec());
    let browser = browser(&disk).await;
    let channel = browser.open_dedicated_channel().await.expect("channel");

    let mut file = channel
        .open_write_at(REMOTE, offset as u64)
        .await
        .expect("open");
    file.write_all(&data[offset..])
        .await
        .expect("write the rest");
    file.shutdown().await.expect("close");
    let landed = disk.lock().expect("disk").files.get(REMOTE).cloned();
    assert!(landed.as_deref() == Some(&data[..]), "the upload landed");
}

#[tokio::test(start_paused = true)]
async fn a_request_outside_a_stream_still_gives_up_on_a_silent_server() {
    // Only a file's window waits longer. A lone request, such as the close
    // of the empty file `create_new` makes, keeps the short timeout, so a
    // best-effort step on a transfer channel cannot hang on a dead server.
    let disk = disk(Duration::ZERO, Duration::ZERO);
    disk.lock().expect("disk").close_lag = Duration::from_secs(3600);
    let browser = browser(&disk).await;
    let channel = browser.open_dedicated_channel().await.expect("channel");

    let started = tokio::time::Instant::now();
    let created = channel.create_new(REMOTE).await;
    assert!(created.is_err(), "the unanswered close times out");
    assert!(
        started.elapsed() < Duration::from_secs(60),
        "gave up after {:?}",
        started.elapsed()
    );
}

// The browsing session streams files too (#8002): the editor's open and save
// and the copy within one session. Their streams run on a channel of their
// own, so the browsing session keeps its short timeout for listings.

#[tokio::test(start_paused = true)]
async fn the_editor_opens_a_file_over_a_slow_link() {
    // More reads than a 10 s timeout lets queue behind each other.
    let data = content(24 * 256 * 1024);
    let disk = disk(LAG, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), data.clone());
    let browser = browser(&disk).await;

    let read = browser
        .read_file(REMOTE)
        .await
        .expect("the editor keeps reading while data arrives");
    assert!(read == data, "read {} of {} bytes", read.len(), data.len());
}

#[tokio::test(start_paused = true)]
async fn the_editor_saves_a_file_over_a_slow_link() {
    let data = content(40 * 32 * 1024);
    let disk = disk(Duration::ZERO, LAG);
    let browser = browser(&disk).await;

    browser
        .write_file(REMOTE, &data)
        .await
        .expect("the save keeps going while writes are acknowledged");
    let landed = disk.lock().expect("disk").files.get(REMOTE).cloned();
    assert!(landed.as_deref() == Some(&data[..]), "the save landed");
}

#[tokio::test(start_paused = true)]
async fn a_copy_in_the_session_over_a_slow_link_copies_the_whole_file() {
    let data = content(12 * 256 * 1024);
    let disk = disk(LAG, LAG);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), data.clone());
    let browser = browser(&disk).await;

    browser
        .copy(REMOTE, "/srv/copy.bin")
        .await
        .expect("the copy keeps going while data moves");
    let landed = disk
        .lock()
        .expect("disk")
        .files
        .get("/srv/copy.bin")
        .cloned();
    assert!(landed.as_deref() == Some(&data[..]), "the copy landed");
}

#[tokio::test(start_paused = true)]
async fn the_editor_gives_up_on_a_read_that_never_answers() {
    // The stream's requests may wait long, so its own guard ends a stream
    // that stops moving.
    let disk = disk(Duration::from_secs(24 * 3600), Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), content(1024));
    let browser = browser(&disk).await;

    let started = tokio::time::Instant::now();
    let read = browser.read_file(REMOTE).await;
    assert!(read.is_err(), "the stalled read fails");
    assert!(
        started.elapsed() <= sftp::STREAM_STALL_BOUND * 2,
        "gave up after {:?}",
        started.elapsed()
    );
}

#[tokio::test(start_paused = true)]
async fn the_editor_gives_up_on_a_save_that_is_never_acknowledged() {
    let disk = disk(Duration::ZERO, Duration::from_secs(24 * 3600));
    let browser = browser(&disk).await;

    let started = tokio::time::Instant::now();
    let saved = browser.write_file(REMOTE, &content(1024)).await;
    assert!(saved.is_err(), "the stalled save fails");
    assert!(
        started.elapsed() <= sftp::STREAM_STALL_BOUND * 2,
        "gave up after {:?}",
        started.elapsed()
    );
}

#[tokio::test(start_paused = true)]
async fn a_listing_on_a_silent_server_still_gives_up_fast() {
    let disk = disk(Duration::ZERO, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), content(16));
    let browser = browser(&disk).await;
    // Stream a file first: the browsing session must not have taken on the
    // stream's long timeout.
    browser.read_file(REMOTE).await.expect("read");
    disk.lock().expect("disk").listing_lag = Duration::from_secs(3600);

    let started = tokio::time::Instant::now();
    assert!(browser.list_dir("/srv").await.is_err(), "the listing fails");
    assert!(browser.stat(REMOTE).await.is_err(), "the stat fails");
    assert!(
        started.elapsed() < Duration::from_secs(60),
        "gave up after {:?}",
        started.elapsed()
    );
}

// A stream's channel is not the one the next request goes on, so a file it
// read is closed before the operation returns: the editor saves the file it
// just opened, and a server that locks open files refuses that save while
// the read handle is still open there.

#[tokio::test(start_paused = true)]
async fn the_editor_closes_the_file_it_read_before_it_returns() {
    let disk = disk(Duration::ZERO, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), content(1024));
    disk.lock().expect("disk").close_lag = Duration::from_secs(1);
    let browser = browser(&disk).await;

    browser.read_file(REMOTE).await.expect("read");
    assert_eq!(disk.lock().expect("disk").open(REMOTE), (0, 0));
    browser
        .write_file(REMOTE, &content(16))
        .await
        .expect("the file just read saves at once");
}

#[tokio::test(start_paused = true)]
async fn a_copy_in_the_session_closes_both_files_before_it_returns() {
    let disk = disk(Duration::ZERO, Duration::ZERO);
    disk.lock()
        .expect("disk")
        .files
        .insert(REMOTE.to_string(), content(1024));
    disk.lock().expect("disk").close_lag = Duration::from_secs(1);
    let browser = browser(&disk).await;

    browser.copy(REMOTE, "/srv/copy.bin").await.expect("copy");
    let disk = disk.lock().expect("disk");
    assert_eq!(disk.open(REMOTE), (0, 0));
    assert_eq!(disk.open("/srv/copy.bin"), (0, 0));
}
