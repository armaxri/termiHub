//! A failed remote→remote copy carries the typed cause of the end that failed
//! (#9157): the row words its reason like the other transfers, and a
//! permanent cause (no permission, a missing file, a full disk) fails at once
//! instead of spending the retry budget.

use super::*;
use crate::files::transfer::{TransferSide, MAX_RETRIES};

/// Every event's `(phase, code, side, attempt)`.
type Event = (
    TransferPhase,
    Option<&'static str>,
    Option<TransferSide>,
    u32,
);

/// Copy `src_path` on `src` to `dst_path` on `dst` until the copy completes or
/// fails for good, and return its events and end state.
async fn copy(
    src: Arc<dyn CopyEndpoint>,
    dst: Arc<dyn CopyEndpoint>,
    src_path: &str,
    dst_path: &str,
) -> (Vec<Event>, TransferStateTag) {
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(
        "t9157",
        "dst",
        TransferDirection::Upload,
        "data.bin",
        dst_path,
        0,
    );
    let events = Arc::new(Mutex::new(Vec::<Event>::new()));
    let rec = events.clone();
    let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
        rec.lock()
            .expect("events")
            .push((p.phase, p.code, p.side, p.attempt));
    });
    let mut task = tokio::spawn(run_copy(
        src,
        dst,
        src_path.to_string(),
        dst_path.to_string(),
        handle.clone(),
        registry,
        sink,
        ResumeMode::Resume,
        0,
    ));
    let ended = async {
        loop {
            tokio::select! {
                _ = &mut task => return,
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
        .expect("the copy ends");
    let events = events.lock().expect("events").clone();
    (events, handle.state().tag())
}

/// The final error's `(code, side)`.
fn failure_of(events: &[Event]) -> (Option<&'static str>, Option<TransferSide>) {
    let error = events
        .iter()
        .rev()
        .find(|e| e.0 == TransferPhase::Error)
        .unwrap_or_else(|| panic!("no error event: {events:?}"));
    (error.1, error.2)
}

/// The most attempts any event reported.
fn attempts(events: &[Event]) -> u32 {
    events.iter().map(|e| e.3).max().unwrap_or_default()
}

// ── the engine, over mock ends ──────────────────────────────────────────────

fn mock_copy_into(dst: Arc<MockEndpoint>) -> (Arc<MockEndpoint>, Arc<MockEndpoint>) {
    let src = MockEndpoint::server();
    src.put(SRC, content(64 * 1024, 3), 1);
    (src, dst)
}

/// A destination refusing the create for want of permission fails after one
/// attempt, with the cause on the remote side.
#[tokio::test]
async fn a_permission_refusal_makes_one_attempt() {
    let (src, dst) = mock_copy_into(MockEndpoint::with("server", |ep| {
        ep.refuse_write_open = Some(FileErrorKind::PermissionDenied);
    }));
    let (events, state) = copy(src, dst, SRC, DST).await;
    assert_eq!(
        failure_of(&events),
        (Some("permission_denied"), Some(TransferSide::Remote))
    );
    assert_eq!(attempts(&events), 1, "{events:?}");
    assert_eq!(state, TransferStateTag::Failed);
}

/// A destination whose writes hit a full disk fails after one attempt.
#[tokio::test]
async fn a_disk_full_write_makes_one_attempt() {
    let (src, dst) = mock_copy_into(MockEndpoint::with("container", |ep| {
        ep.fail_writes = Some(io::ErrorKind::StorageFull);
    }));
    let (events, state) = copy(src, dst, SRC, DST).await;
    assert_eq!(
        failure_of(&events),
        (Some("disk_full"), Some(TransferSide::Remote))
    );
    assert_eq!(attempts(&events), 1, "{events:?}");
    assert_eq!(state, TransferStateTag::Failed);
}

/// A lost connection may come back: it is still retried, the whole budget.
#[tokio::test]
async fn a_transient_failure_is_still_retried() {
    let (src, dst) = mock_copy_into(MockEndpoint::with("server", |ep| {
        ep.fail_writes = Some(io::ErrorKind::ConnectionReset);
    }));
    let (events, state) = copy(src, dst, SRC, DST).await;
    assert_eq!(
        failure_of(&events),
        (Some("connection_lost"), Some(TransferSide::Remote))
    );
    assert_eq!(attempts(&events), MAX_RETRIES, "{events:?}");
    assert_eq!(state, TransferStateTag::Failed);
}

/// A write that raced the destination's exit fails with a broken pipe, which
/// says nothing; the destination's close knows the real cause (a container
/// `cat` that could not create the file, #9629), and that cause decides.
#[tokio::test]
async fn a_broken_write_is_typed_by_the_destinations_close() {
    let (src, dst) = mock_copy_into(MockEndpoint::with("container", |ep| {
        ep.fail_writes = Some(io::ErrorKind::BrokenPipe);
        ep.fail_finish = Some(io::ErrorKind::PermissionDenied);
    }));
    let (events, state) = copy(src, dst, SRC, DST).await;
    assert_eq!(
        failure_of(&events),
        (Some("permission_denied"), Some(TransferSide::Remote))
    );
    assert_eq!(attempts(&events), 1, "{events:?}");
    assert_eq!(state, TransferStateTag::Failed);
}

// ── the SFTP end, over the in-process server ────────────────────────────────

#[cfg(feature = "ssh")]
mod sftp {
    use super::*;
    use crate::backends::ssh::locking_sftp_test_server::{browser, Disk, SharedDisk};

    const FROM: &str = "/srv/data.bin";
    const TO: &str = "/in/data.bin";

    fn server(f: impl FnOnce(&mut Disk)) -> SharedDisk {
        let mut disk = Disk::default();
        f(&mut disk);
        Arc::new(Mutex::new(disk))
    }

    fn holding_the_source() -> SharedDisk {
        server(|disk| {
            disk.files.insert(FROM.to_string(), content(600_000, 7));
        })
    }

    async fn end(disk: &SharedDisk) -> Arc<dyn CopyEndpoint> {
        RemoteCopyEndpoint::Sftp(browser(disk).await).into_endpoint()
    }

    async fn sftp_copy(src: &SharedDisk, dst: &SharedDisk) -> (Vec<Event>, TransferStateTag) {
        copy(end(src).await, end(dst).await, FROM, TO).await
    }

    #[tokio::test]
    async fn a_missing_source_is_not_found_and_not_retried() {
        let (src, dst) = (server(|_| {}), server(|_| {}));
        let (events, state) = sftp_copy(&src, &dst).await;
        assert_eq!(
            failure_of(&events),
            (Some("not_found"), Some(TransferSide::Remote))
        );
        assert_eq!(attempts(&events), 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Failed);
    }

    #[tokio::test]
    async fn a_refused_destination_is_permission_denied_and_not_retried() {
        let src = holding_the_source();
        let dst = server(|disk| {
            disk.write_denied.insert(TO.to_string());
        });
        let (events, state) = sftp_copy(&src, &dst).await;
        assert_eq!(
            failure_of(&events),
            (Some("permission_denied"), Some(TransferSide::Remote))
        );
        assert_eq!(attempts(&events), 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Failed);
    }

    /// OpenSSH answers a write onto a full disk with the bare `Failure`; a
    /// destination that shows no space left makes it a full disk.
    #[tokio::test]
    async fn a_bare_failure_on_a_full_destination_is_disk_full_and_not_retried() {
        let src = holding_the_source();
        let dst = server(|disk| {
            disk.failing_writes = 1000;
            disk.statvfs_free_blocks = Some(0);
        });
        let (events, state) = sftp_copy(&src, &dst).await;
        assert_eq!(
            failure_of(&events),
            (Some("disk_full"), Some(TransferSide::Remote))
        );
        assert_eq!(attempts(&events), 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Failed);
    }

    /// The same bare `Failure` with room to spare says nothing: it is retried,
    /// and the retry succeeds.
    #[tokio::test]
    async fn a_bare_failure_with_space_left_stays_untyped_and_is_retried() {
        let src = holding_the_source();
        let dst = server(|disk| {
            disk.failing_writes = 1;
            disk.statvfs_free_blocks = Some(100_000);
        });
        let (events, state) = sftp_copy(&src, &dst).await;
        assert!(events.iter().all(|e| e.1.is_none()), "{events:?}");
        assert!(attempts(&events) > 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Completed);
        assert_eq!(
            dst.lock().expect("disk").files.get(TO).map(Vec::len),
            Some(600_000)
        );
    }
}

// ── the Docker end, over a container exec run on the host ───────────────────

#[cfg(all(unix, feature = "docker"))]
mod docker {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::backends::docker::{DockerTransferTarget, HostExec};

    fn end() -> Arc<dyn CopyEndpoint> {
        RemoteCopyEndpoint::Docker(DockerTransferTarget::with_exec(
            "c9157",
            Arc::new(HostExec::default()),
        ))
        .into_endpoint()
    }

    fn path(dir: &tempfile::TempDir, name: &str) -> String {
        dir.path().join(name).to_string_lossy().into_owned()
    }

    #[tokio::test]
    async fn a_missing_source_is_not_found_and_not_retried() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (events, state) = copy(
            end(),
            end(),
            &path(&dir, "missing.bin"),
            &path(&dir, "out.bin"),
        )
        .await;
        assert_eq!(
            failure_of(&events),
            (Some("not_found"), Some(TransferSide::Remote))
        );
        assert_eq!(attempts(&events), 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Failed);
    }

    #[tokio::test]
    async fn a_read_only_destination_is_permission_denied_and_not_retried() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = path(&dir, "data.bin");
        std::fs::write(&src, content(64 * 1024, 1)).expect("source");
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).expect("folder");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).expect("chmod");
        if std::fs::write(locked.join("probe"), b"x").is_ok() {
            // Running as root: nothing is read-only here.
            return;
        }
        let dst = locked.join("out.bin").to_string_lossy().into_owned();
        let (events, state) = copy(end(), end(), &src, &dst).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        assert_eq!(
            failure_of(&events),
            (Some("permission_denied"), Some(TransferSide::Remote))
        );
        assert_eq!(attempts(&events), 1, "{events:?}");
        assert_eq!(state, TransferStateTag::Failed);
    }
}
