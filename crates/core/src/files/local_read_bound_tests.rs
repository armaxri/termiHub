//! A whole-file read of the local filesystem is bounded (#7663).
//!
//! The agent serves `connection.files.read` from [`LocalFileBrowser`], so an
//! unbounded `std::fs::read` let a huge file, `/dev/zero` or a FIFO exhaust
//! the agent's memory or park a blocking thread forever.

use std::time::Duration;

use super::*;
use crate::errors::FileErrorKind;
use crate::files::{FileBrowser, MAX_REMOTE_READ_BYTES};

/// Every read here must settle well before this; a hang is a failure.
const SETTLE: Duration = Duration::from_secs(5);

/// The error of a read that must fail; a success reports only its length.
fn refused(outcome: Result<Vec<u8>, FileError>, what: &str) -> FileError {
    match outcome {
        Ok(data) => panic!("{what}: read {} bytes instead of failing", data.len()),
        Err(e) => e,
    }
}

async fn read(path: &std::path::Path) -> Result<Vec<u8>, FileError> {
    let browser = LocalFileBrowser::new();
    let path = path.to_str().unwrap().to_string();
    tokio::time::timeout(SETTLE, async move { browser.read_file(&path).await })
        .await
        .expect("the read must settle, not hang")
}

/// A file over the shared cap is refused as too large, without reading it.
/// The file is sparse, so it costs no disk.
#[tokio::test]
async fn a_file_over_the_cap_is_too_large() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("huge.bin");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(MAX_REMOTE_READ_BYTES + 1).unwrap();
    drop(file);

    let err = refused(read(&path).await, "over the cap");
    assert_eq!(err.kind(), FileErrorKind::TooLarge, "{err:?}");
}

/// A regular file under the cap still reads byte-exact.
#[tokio::test]
async fn a_regular_file_reads_whole() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    std::fs::write(&path, b"hello").unwrap();
    assert_eq!(read(&path).await.unwrap(), b"hello");
}

/// A directory keeps its typed "is a directory" failure.
#[tokio::test]
async fn a_directory_is_not_read() {
    let dir = tempfile::tempdir().unwrap();
    let err = refused(read(dir.path()).await, "a directory");
    assert_eq!(err.kind(), FileErrorKind::IsDirectory, "{err:?}");
}

/// `/dev/zero` never reaches end of file: it is refused as not a regular
/// file, never read until memory runs out.
#[cfg(unix)]
#[tokio::test]
async fn dev_zero_is_refused() {
    let err = refused(read(std::path::Path::new("/dev/zero")).await, "/dev/zero");
    assert!(err.to_string().contains("not a regular file"), "{err:?}");
}

/// A FIFO with no writer would block `open` forever: it is refused at once.
#[cfg(unix)]
#[tokio::test]
async fn a_fifo_is_refused_without_hanging() {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;

    let dir = tempfile::tempdir().unwrap();
    let fifo = dir.path().join("pipe");
    let c_path = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
    // SAFETY: `c_path` is a valid NUL-terminated path for the call.
    assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);

    let browser = LocalFileBrowser::new();
    let path = fifo.to_str().unwrap().to_string();
    let outcome = tokio::time::timeout(SETTLE, async move { browser.read_file(&path).await }).await;
    // Free a reader still blocked in `open`, so a failing run ends instead of
    // waiting on its blocking thread. Non-blocking: with no reader it fails.
    let _ = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(&fifo);

    let err = refused(outcome.expect("the read must settle, not hang"), "a FIFO");
    assert!(err.to_string().contains("not a regular file"), "{err:?}");
}
