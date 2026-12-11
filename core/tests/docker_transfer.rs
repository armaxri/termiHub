#![cfg(feature = "docker")]
//! Live integration tests for the streaming Docker transfer executor
//! (PARITY-004, #3567).
//!
//! Each test starts its own throwaway `alpine:3` container (busybox userland —
//! the minimal-tools case), streams a multi-MiB file through
//! `run_docker_transfer`, and byte-verifies the result against `sha256sum`
//! inside the container. The container is force-removed afterwards even when
//! the test body panics. Skips when no Linux-capable container daemon is
//! reachable — including a Windows-container-mode daemon (see `client()`) —
//! and fails instead under `TERMIHUB_REQUIRE_DOCKER=1` (#4338). The
//! client is resolved through the backend's own `connect_to_runtime` so it
//! reaches the daemon a session would (see `support/container.rs`, #3888).
//!
//! Killing the streaming process is made deterministic by arming an in-
//! container killer loop *before* resuming: it SIGKILLs the first `tail` /
//! `cat` that appears — which can only be the resumed attempt's exec.

mod support;

use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bollard::container::{Config, CreateContainerOptions, RemoveContainerOptions};
use bollard::exec::{CreateExecOptions, StartExecOptions, StartExecResults};
use futures_util::StreamExt;
use termihub_core::backends::docker::{
    reattach_transfer_target, DockerTransferTarget, ReattachError,
};
use termihub_core::files::transfer::docker::run_docker_transfer;
use termihub_core::files::transfer::{
    ProgressSink, TransferDirection, TransferPhase, TransferProgress, TransferRegistry,
    TransferStateTag,
};

/// `alpine:3` through the ECR Public mirror, not Docker Hub (#7210).
const IMAGE: &str = support::test_images::ALPINE_3;
const MIB: u64 = 1024 * 1024;
/// Generous: covers a 1 s + 2 s retry backoff on a slow CI daemon.
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(120);

/// A running throwaway container plus a local scratch directory.
struct Fixture {
    client: bollard::Docker,
    id: String,
    target: DockerTransferTarget,
    dir: tempfile::TempDir,
}

impl Fixture {
    /// Run `cmd` via `sh -c` in the container and return its stdout.
    async fn sh(&self, cmd: &str) -> String {
        let exec = self
            .client
            .create_exec(
                &self.id,
                CreateExecOptions {
                    attach_stdout: Some(true),
                    attach_stderr: Some(true),
                    cmd: Some(vec!["sh", "-c", cmd]),
                    ..Default::default()
                },
            )
            .await
            .expect("create exec");
        let mut out = String::new();
        if let StartExecResults::Attached { mut output, .. } = self
            .client
            .start_exec(&exec.id, None::<StartExecOptions>)
            .await
            .expect("start exec")
        {
            while let Some(Ok(frame)) = output.next().await {
                out.push_str(&frame.to_string());
            }
        }
        out
    }

    /// Start `cmd` detached (fire-and-forget) in the container.
    async fn sh_detached(&self, cmd: &str) {
        let exec = self
            .client
            .create_exec(
                &self.id,
                CreateExecOptions {
                    cmd: Some(vec!["sh", "-c", cmd]),
                    ..Default::default()
                },
            )
            .await
            .expect("create exec");
        self.client
            .start_exec(
                &exec.id,
                Some(StartExecOptions {
                    detach: true,
                    ..Default::default()
                }),
            )
            .await
            .expect("start detached exec");
    }

    /// `sha256sum` of a container file (hash only).
    async fn remote_sha(&self, path: &str) -> String {
        let out = self.sh(&format!("sha256sum '{path}'")).await;
        out.split_whitespace()
            .next()
            .unwrap_or_default()
            .to_string()
    }

    fn local(&self, name: &str) -> String {
        self.dir
            .path()
            .join(name)
            .to_str()
            .expect("utf8 temp path")
            .to_string()
    }

    /// Arm a loop that SIGKILLs the first process named `name` to appear.
    async fn arm_killer(&self, name: &str) {
        self.sh_detached(&format!(
            "timeout 60 sh -c 'until pkill -9 -x {name}; do sleep 0.01; done'"
        ))
        .await;
    }
}

/// Reach a daemon that can run Linux containers, or `Err(reason)` to skip.
///
/// Two legitimate skip cases, both environments where `alpine:3` cannot run:
/// no reachable daemon at all, and a daemon in *Windows-container* mode
/// (the GitHub `windows-latest` runner — its Docker reports `OSType:
/// windows` and refuses to pull any Linux image with "no matching
/// manifest"). A Linux-capable daemon (Linux, Docker Desktop / Podman on
/// macOS) always runs the tests, so a real failure there stays a failure.
async fn client() -> Result<bollard::Docker, String> {
    let client = termihub_core::backends::docker::connect_to_runtime(
        &termihub_core::config::ContainerRuntime::Auto,
    )
    .await
    .map_err(|e| format!("no container daemon reachable ({e})"))?;
    client
        .ping()
        .await
        .map_err(|e| format!("container daemon unreachable ({e})"))?;
    let info = client
        .info()
        .await
        .map_err(|e| format!("container daemon info failed ({e})"))?;
    match info.os_type.as_deref() {
        Some("linux") => Ok(client),
        other => Err(format!(
            "container daemon cannot run Linux containers (OSType: {})",
            other.unwrap_or("unknown")
        )),
    }
}

/// Start a container, run `body`, then force-remove the container whether
/// or not `body` panicked.
async fn with_container<F, Fut>(test: &str, body: F)
where
    F: FnOnce(Arc<Fixture>) -> Fut,
    Fut: Future<Output = ()> + Send + 'static,
{
    let client = match client().await {
        Ok(client) => client,
        Err(reason) => {
            support::container::docker_missing(&format!("{reason} ({test})"));
            return;
        }
    };
    // Retried with backoff; a pull that still fails (e.g. a registry rate
    // limit) skips with a clear message, or fails under TERMIHUB_REQUIRE_DOCKER.
    if let Err(reason) = support::test_images::ensure_image(&client, IMAGE).await {
        support::container::docker_missing(&format!("{reason} ({test})"));
        return;
    }
    let name = format!("termihub-xfer-{}-{test}", std::process::id());
    let created = client
        .create_container(
            Some(CreateContainerOptions {
                name: name.as_str(),
                platform: None,
            }),
            Config {
                image: Some(IMAGE),
                cmd: Some(vec!["sleep", "600"]),
                ..Default::default()
            },
        )
        .await
        .expect("create container");
    client
        .start_container::<String>(&created.id, None)
        .await
        .expect("start container");
    let fixture = Arc::new(Fixture {
        client: client.clone(),
        id: created.id.clone(),
        target: DockerTransferTarget::new(client.clone(), created.id.clone()),
        dir: tempfile::tempdir().expect("tempdir"),
    });
    let result = tokio::spawn(body(fixture)).await;
    let _ = client
        .remove_container(
            &created.id,
            Some(RemoveContainerOptions {
                force: true,
                ..Default::default()
            }),
        )
        .await;
    if let Err(e) = result {
        std::panic::resume_unwind(e.into_panic());
    }
}

/// One progress event, reduced to what the assertions need.
#[derive(Debug, Clone)]
struct Event {
    transferred: u64,
    phase: TransferPhase,
    message: Option<String>,
}

/// A running transfer and everything it emitted.
struct Run {
    registry: TransferRegistry,
    handle: Arc<termihub_core::files::transfer::TransferHandle>,
    events: Arc<Mutex<Vec<Event>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Run {
    fn start(fx: &Fixture, direction: TransferDirection, remote: &str, local: &str) -> Self {
        let registry = TransferRegistry::new();
        let handle = registry.enqueue("t", "s", direction, "f", remote, 0);
        let events = Arc::new(Mutex::new(Vec::new()));
        let recorder = events.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            recorder.lock().expect("lock").push(Event {
                transferred: p.transferred,
                phase: p.phase,
                message: p.message.clone(),
            });
        });
        let task = tokio::spawn(run_docker_transfer(
            fx.target.clone(),
            direction,
            remote.to_string(),
            local.to_string(),
            handle.clone(),
            registry.clone(),
            sink,
            0,
        ));
        Self {
            registry,
            handle,
            events,
            task,
        }
    }

    /// Wait until the transfer has moved at least one byte, then pause it and
    /// wait for the Paused state. Returns the event index at the pause.
    async fn pause_mid_flight(&self) -> usize {
        tokio::time::timeout(TRANSFER_TIMEOUT, async {
            while self.handle.snapshot().transferred == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            assert!(self.registry.pause("t"), "pause accepted");
            while self.handle.snapshot().state != TransferStateTag::Paused {
                assert_ne!(
                    self.handle.snapshot().state,
                    TransferStateTag::Completed,
                    "transfer finished before it could be paused"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("pause in time");
        self.events.lock().expect("lock").len()
    }

    /// Wait for the executor to reach a terminal state.
    async fn finish(self) -> Vec<Event> {
        tokio::time::timeout(TRANSFER_TIMEOUT, self.task)
            .await
            .expect("transfer finished in time")
            .expect("executor task");
        let events = self.events.lock().expect("lock").clone();
        events
    }
}

fn last_phase(events: &[Event]) -> TransferPhase {
    events.last().expect("some events").phase
}

fn messages(events: &[Event]) -> Vec<String> {
    events.iter().filter_map(|e| e.message.clone()).collect()
}

fn local_sha(path: &str) -> String {
    use sha2::{Digest, Sha256};
    let data = std::fs::read(path).expect("read local file");
    hex::encode(Sha256::digest(&data))
}

/// Create a random `mib`-MiB file in the container.
async fn make_remote(fx: &Fixture, path: &str, mib: u64) {
    fx.sh(&format!("head -c {} /dev/urandom > '{path}'", mib * MIB))
        .await;
}

/// Create a random `mib`-MiB local file.
fn make_local(path: &str, mib: u64) {
    let mut data = vec![0u8; (mib * MIB) as usize];
    let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
    for chunk in data.chunks_mut(8) {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        chunk.copy_from_slice(&x.to_le_bytes()[..chunk.len()]);
    }
    std::fs::write(path, data).expect("write local source");
}

#[tokio::test]
async fn large_download_is_byte_exact() {
    with_container("dl-exact", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 32).await;
        let local = fx.local("dl.bin");
        let run = Run::start(&fx, TransferDirection::Download, "/tmp/src.bin", &local);
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        assert_eq!(local_sha(&local), fx.remote_sha("/tmp/src.bin").await);
        assert_eq!(std::fs::metadata(&local).expect("meta").len(), 32 * MIB);
    })
    .await;
}

#[tokio::test]
async fn large_upload_to_a_hostile_path_is_byte_exact() {
    with_container("ul-exact", |fx| async move {
        // Spaces, quotes, `$(...)`, backticks and `;` must all reach `cat`
        // verbatim (as one argument), never be evaluated by a shell.
        let remote = "/tmp/up load $(touch pwned) `touch pwned2`; 'q' \"x\".bin";
        let local = fx.local("src.bin");
        make_local(&local, 32);
        let run = Run::start(&fx, TransferDirection::Upload, remote, &local);
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        let evaluated = fx
            .sh("for f in /pwned /pwned2 /tmp/pwned /tmp/pwned2; do [ -e $f ] && echo $f; done")
            .await;
        assert!(
            evaluated.trim().is_empty(),
            "path was shell-evaluated: {evaluated}"
        );
        // Find the file by listing rather than re-quoting the hostile name.
        let hash = fx.sh("sha256sum /tmp/up\\ load*").await;
        assert_eq!(
            hash.split_whitespace().next().unwrap_or_default(),
            local_sha(&local)
        );
        assert!(hash.contains(remote), "exact name preserved: {hash}");
        assert_eq!(partials(&fx).await, "", "the staged partial was moved");
    })
    .await;
}

#[tokio::test]
async fn upload_to_a_missing_directory_fails_fast_with_the_reason() {
    with_container("ul-missing", |fx| async move {
        let local = fx.local("src.bin");
        make_local(&local, 8);
        let started = std::time::Instant::now();
        let run = Run::start(&fx, TransferDirection::Upload, "/nope/dst.bin", &local);
        // Fails permanently after the retry budget; wait for that, not the task
        // (which then idles awaiting a manual retry).
        tokio::time::timeout(TRANSFER_TIMEOUT, async {
            while run.handle.snapshot().state != TransferStateTag::Failed
                || run.handle.snapshot().attempt < 3
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("fails in time");
        // Three attempts with 1 s + 2 s backoff — nowhere near the 60 s stall.
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "{:?}",
            started.elapsed()
        );
        let events = run.events.lock().expect("lock").clone();
        assert!(
            messages(&events)
                .iter()
                .any(|m| m.contains("nonexistent directory")),
            "{:?}",
            messages(&events)
        );
        assert!(run.registry.cancel("t"));
        run.finish().await;
    })
    .await;
}

#[tokio::test]
async fn download_killed_after_resume_retries_and_resumes_byte_exact() {
    with_container("dl-kill", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 96).await;
        let local = fx.local("dl.bin");
        let run = Run::start(&fx, TransferDirection::Download, "/tmp/src.bin", &local);
        let paused_at = run.pause_mid_flight().await;
        // The resumed attempt reads from the offset with `tail`; kill it.
        fx.arm_killer("tail").await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(run.registry.resume("t"));
        let events = run.finish().await;

        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        assert_eq!(local_sha(&local), fx.remote_sha("/tmp/src.bin").await);
        let after = &events[paused_at..];
        assert!(
            messages(after)
                .iter()
                .any(|m| m.contains("container read failed")),
            "the killed exec must surface as a retried failure: {:?}",
            messages(after)
        );
        assert!(
            after.iter().all(|e| e.transferred > 0),
            "a verified resume never restarts from zero"
        );
    })
    .await;
}

#[tokio::test]
async fn upload_killed_after_resume_retries_and_resumes_byte_exact() {
    with_container("ul-kill", |fx| async move {
        let local = fx.local("src.bin");
        make_local(&local, 96);
        let run = Run::start(&fx, TransferDirection::Upload, "/tmp/dst.bin", &local);
        let paused_at = run.pause_mid_flight().await;
        // The resumed attempt appends with `cat >>`; kill it.
        fx.arm_killer("cat").await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(run.registry.resume("t"));
        let events = run.finish().await;

        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        assert_eq!(fx.remote_sha("/tmp/dst.bin").await, local_sha(&local));
        assert_eq!(
            partials(&fx).await,
            "",
            "a completed upload leaves no partial"
        );
        let after = &events[paused_at..];
        assert!(
            !messages(after).is_empty(),
            "the killed exec must surface as a retried failure"
        );
        assert!(
            after.iter().all(|e| e.transferred > 0),
            "a verified resume never restarts from zero"
        );
    })
    .await;
}

#[tokio::test]
async fn cancelled_download_removes_the_local_partial() {
    with_container("dl-cancel", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 96).await;
        let local = fx.local("dl.bin");
        let run = Run::start(&fx, TransferDirection::Download, "/tmp/src.bin", &local);
        run.pause_mid_flight().await;
        assert!(run.registry.cancel("t"));
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Cancelled);
        assert!(!std::path::Path::new(&local).exists(), "partial removed");
    })
    .await;
}

/// Replace, then cancel (#7299, #7360): an upload over a file that was
/// already in the container writes a staged partial beside it, so a cancel
/// leaves that file exactly as it was and removes only the partial.
#[tokio::test]
async fn cancelled_upload_keeps_an_existing_container_file() {
    with_container("ul-cancel-keep", |fx| async move {
        fx.sh("echo original > /tmp/dst.bin").await;
        let local = fx.local("src.bin");
        make_local(&local, 96);
        let run = Run::start(&fx, TransferDirection::Upload, "/tmp/dst.bin", &local);
        run.pause_mid_flight().await;
        assert!(!run.handle.snapshot().in_place, "staged, not in place");
        assert!(run.registry.cancel("t"));
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Cancelled);
        assert_eq!(fx.sh("cat /tmp/dst.bin").await, "original\n");
        assert_eq!(partials(&fx).await, "", "the partial is removed");
    })
    .await;
}

#[tokio::test]
async fn cancelled_upload_removes_the_container_partial() {
    with_container("ul-cancel", |fx| async move {
        let local = fx.local("src.bin");
        make_local(&local, 96);
        let run = Run::start(&fx, TransferDirection::Upload, "/tmp/dst.bin", &local);
        run.pause_mid_flight().await;
        assert!(run.registry.cancel("t"));
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Cancelled);
        assert_eq!(
            fx.sh("[ -e /tmp/dst.bin ] || echo gone").await.trim(),
            "gone"
        );
        assert_eq!(partials(&fx).await, "", "the staged partial is removed");
    })
    .await;
}

/// The hidden partials (#7360) left in the container's `/tmp`.
async fn partials(fx: &Fixture) -> String {
    fx.sh("ls -a /tmp | grep termihub-part || true")
        .await
        .trim()
        .to_string()
}

#[tokio::test]
async fn upload_over_an_existing_file_replaces_it_and_keeps_its_mode() {
    with_container("ul-replace", |fx| async move {
        fx.sh("printf original > /tmp/dst.bin && chmod 640 /tmp/dst.bin")
            .await;
        let local = fx.local("src.bin");
        make_local(&local, 8);
        let events = Run::start(&fx, TransferDirection::Upload, "/tmp/dst.bin", &local)
            .finish()
            .await;
        assert_eq!(last_phase(&events), TransferPhase::Done);
        assert_eq!(fx.remote_sha("/tmp/dst.bin").await, local_sha(&local));
        assert_eq!(fx.sh("stat -c %a /tmp/dst.bin").await.trim(), "640");
        assert_eq!(partials(&fx).await, "");
    })
    .await;
}

#[tokio::test]
async fn upload_onto_a_hard_linked_file_writes_in_place() {
    with_container("ul-hardlink", |fx| async move {
        fx.sh("printf original > /tmp/dst.bin && ln /tmp/dst.bin /tmp/other.bin")
            .await;
        let local = fx.local("src.bin");
        make_local(&local, 8);
        let run = Run::start(&fx, TransferDirection::Upload, "/tmp/dst.bin", &local);
        let handle = run.handle.clone();
        let events = run.finish().await;
        assert_eq!(last_phase(&events), TransferPhase::Done);
        assert!(
            handle.snapshot().in_place,
            "a hard-linked file is written in place"
        );
        // Both names still share the new contents.
        assert_eq!(fx.remote_sha("/tmp/other.bin").await, local_sha(&local));
        assert_eq!(partials(&fx).await, "");
    })
    .await;
}

#[tokio::test]
async fn container_without_tail_refuses_resume_and_restarts_byte_exact() {
    with_container("no-tail", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 64).await;
        // Busybox applets are symlinks; removing it leaves no offset reader.
        fx.sh("rm -f /usr/bin/tail /bin/tail").await;
        let local = fx.local("dl.bin");
        let run = Run::start(&fx, TransferDirection::Download, "/tmp/src.bin", &local);
        run.pause_mid_flight().await;
        assert!(run.registry.resume("t"));
        let events = run.finish().await;

        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        assert!(
            messages(&events)
                .iter()
                .any(|m| m == "resume not supported by container; restarting from start"),
            "{:?}",
            messages(&events)
        );
        assert_eq!(local_sha(&local), fx.remote_sha("/tmp/src.bin").await);
    })
    .await;
}

/// An app restart kills the executor mid-transfer; the relaunch (#3585)
/// re-attaches to the persisted container **id** and resumes from the
/// persisted checkpoint through the normal resume gate, byte-exact.
#[tokio::test]
async fn relaunch_reattaches_by_container_id_and_resumes_from_the_checkpoint() {
    with_container("relaunch", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 96).await;
        let local = fx.local("dl.bin");
        let run = Run::start(&fx, TransferDirection::Download, "/tmp/src.bin", &local);
        run.pause_mid_flight().await;
        let checkpoint = run.handle.snapshot().transferred;
        let total = run.handle.snapshot().total;
        assert!(checkpoint > 0 && checkpoint < total, "{checkpoint}/{total}");
        // The app quits: the executor dies, the local partial stays behind.
        run.task.abort();
        let _ = run.task.await;

        // Next launch: no session, only the persisted container id.
        let target = reattach_transfer_target(&fx.id)
            .await
            .expect("the same running container re-attaches");
        let registry = TransferRegistry::new();
        let handle = registry.enqueue(
            "t",
            "gone-session",
            TransferDirection::Download,
            "f",
            "/tmp/src.bin",
            total,
        );
        let events = Arc::new(Mutex::new(Vec::new()));
        let recorder = events.clone();
        let sink: ProgressSink = Arc::new(move |p: &TransferProgress| {
            recorder.lock().expect("lock").push(Event {
                transferred: p.transferred,
                phase: p.phase,
                message: p.message.clone(),
            });
        });
        let task = tokio::spawn(run_docker_transfer(
            target,
            TransferDirection::Download,
            "/tmp/src.bin".to_string(),
            local.clone(),
            handle,
            registry,
            sink,
            checkpoint,
        ));
        tokio::time::timeout(TRANSFER_TIMEOUT, task)
            .await
            .expect("relaunch finished in time")
            .expect("executor task");
        let events = events.lock().expect("lock").clone();

        assert_eq!(last_phase(&events), TransferPhase::Done, "{events:?}");
        assert_eq!(local_sha(&local), fx.remote_sha("/tmp/src.bin").await);
        assert!(
            events.iter().all(|e| e.transferred >= checkpoint),
            "the relaunch resumed from the checkpoint, never from zero: {events:?}"
        );
    })
    .await;
}

/// A container stopped while the app was closed is reported as such (the
/// user can start it and retry); one recreated under the **same name** is a
/// different filesystem and must never be resumed into (#3585).
#[tokio::test]
async fn relaunch_refuses_a_stopped_or_recreated_container() {
    with_container("reattach-id", |fx| async move {
        let info = fx
            .client
            .inspect_container(&fx.id, None)
            .await
            .expect("inspect");
        let name = info
            .name
            .expect("container name")
            .trim_start_matches('/')
            .to_string();

        fx.client
            .kill_container::<String>(&fx.id, None)
            .await
            .expect("kill");
        assert!(
            matches!(
                reattach_transfer_target(&fx.id).await,
                Err(ReattachError::NotRunning(_))
            ),
            "a stopped container is not running"
        );

        // Recreate a container under the same name: same name, new id.
        fx.client
            .remove_container(
                &fx.id,
                Some(RemoveContainerOptions {
                    force: true,
                    ..Default::default()
                }),
            )
            .await
            .expect("remove original");
        let recreated = fx
            .client
            .create_container(
                Some(CreateContainerOptions {
                    name: name.as_str(),
                    platform: None,
                }),
                Config {
                    image: Some(IMAGE),
                    cmd: Some(vec!["sleep", "600"]),
                    ..Default::default()
                },
            )
            .await
            .expect("recreate");
        let started = fx
            .client
            .start_container::<String>(&recreated.id, None)
            .await;
        let old = reattach_transfer_target(&fx.id).await;
        let new = reattach_transfer_target(&recreated.id).await;
        let _ = fx
            .client
            .remove_container(
                &recreated.id,
                Some(RemoveContainerOptions {
                    force: true,
                    ..Default::default()
                }),
            )
            .await;

        started.expect("start recreated");
        assert_ne!(recreated.id, fx.id);
        assert!(
            matches!(old, Err(ReattachError::Gone(_))),
            "the old id must not resolve to the same-name container: {old:?}"
        );
        assert!(new.is_ok(), "the recreated container itself re-attaches");
    })
    .await;
}

/// Ranged slices (#3587) — what an agent-hosted Docker session's queued
/// transfer moves through: a file read slice by slice and written back slice
/// by slice is byte-exact, a short slice is the real end, a misplaced write and
/// a missing file fail, and a hostile path is never evaluated.
#[tokio::test]
async fn ranged_slices_round_trip_byte_exact() {
    with_container("ranges", |fx| async move {
        make_remote(&fx, "/tmp/src.bin", 3).await;
        let slice = 256 * 1024u32;
        let mut data = Vec::new();
        loop {
            let chunk = fx
                .target
                .read_range("/tmp/src.bin", data.len() as u64, slice)
                .await
                .expect("read slice");
            let short = chunk.len() < slice as usize;
            data.extend_from_slice(&chunk);
            if short {
                break;
            }
        }
        assert_eq!(data.len() as u64, 3 * MIB);
        let local = fx.local("slices.bin");
        std::fs::write(&local, &data).expect("write local");
        assert_eq!(local_sha(&local), fx.remote_sha("/tmp/src.bin").await);

        // Write it back in uneven slices to a hostile path.
        let hostile = "/tmp/a 'b' $(touch pwned) `touch pwned2`;.bin";
        let mut offset = 0usize;
        for piece in data.chunks(200_000) {
            fx.target
                .write_range(hostile, offset as u64, piece)
                .await
                .expect("write slice");
            offset += piece.len();
        }
        assert_eq!(fx.target.file_size(hostile).await, Some(3 * MIB));
        let evaluated = fx
            .sh("for f in /pwned /pwned2 /tmp/pwned /tmp/pwned2; do [ -e $f ] && echo $f; done")
            .await;
        assert!(evaluated.trim().is_empty(), "evaluated: {evaluated}");

        // A write that would not land at the end is refused and changes nothing.
        let err = fx
            .target
            .write_range(hostile, 5, b"X")
            .await
            .expect_err("misplaced write");
        assert!(err.to_string().contains("expected 5"), "{err}");
        assert_eq!(fx.target.file_size(hostile).await, Some(3 * MIB));

        // A missing file is an error, not an empty end of file.
        assert!(fx.target.read_range("/tmp/missing", 0, 16).await.is_err());
        assert!(fx.target.read_range("/tmp/missing", 9, 16).await.is_err());
    })
    .await;
}
