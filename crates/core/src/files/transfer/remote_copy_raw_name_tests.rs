//! Names that are not valid UTF-8 copied between two **different** sessions
//! (#7946): onto an end that holds names as bytes (an SFTP server, an agent
//! host) the copy keeps the name's bytes end to end; an end that cannot hold
//! such a name (a container, an agent-hosted SSH session on an agent that
//! does not say it decodes raw addresses) refuses it before anything opens.

#[cfg(unix)]
use crate::backends::docker::{DockerTransferTarget, HostExec};
use crate::backends::ssh::locking_sftp_test_server::{browser, key, Disk, SharedDisk};
use crate::files::raw_path::{encode_bytes, raw_address};
use crate::files::shared_fs::FilesystemId;
use crate::files::FileBrowser;

use super::*;

/// A Latin-1 file name on the source: not valid UTF-8.
const SRC: &[u8] = b"/srv/caf\xE9.txt";
/// Where it lands on the destination, its bytes kept.
const DST: &[u8] = b"/in/caf\xE9.txt";
/// The lossy spelling of [`DST`]: what a copy by text would create.
const DST_LOSSY: &str = "/in/caf\u{FFFD}.txt";
const DATA: &[u8] = b"latin-1 bytes";

fn raw_of(bytes: &[u8]) -> String {
    raw_address(&encode_bytes(bytes))
}

/// An SFTP server holding `files` (keyed by their bytes) in `/srv` and `/in`.
fn server(files: &[(&[u8], &[u8])]) -> SharedDisk {
    let mut disk = Disk::default();
    disk.posix_rename = true;
    disk.folders.insert("/srv".to_string());
    disk.folders.insert("/in".to_string());
    for (path, data) in files {
        disk.files.insert(key(path), data.to_vec());
    }
    Arc::new(Mutex::new(disk))
}

fn file(disk: &SharedDisk, bytes: &[u8]) -> Option<Vec<u8>> {
    disk.lock().expect("disk").files.get(&key(bytes)).cloned()
}

/// Copy `src_path` on `src` to `dst_path` on `dst` and return its end state.
async fn copy(
    src: RemoteCopyEndpoint,
    dst: RemoteCopyEndpoint,
    src_path: &str,
    dst_path: &str,
) -> TransferStateTag {
    let registry = TransferRegistry::new();
    let handle = registry.enqueue(
        "t7946",
        "dst",
        TransferDirection::Upload,
        "caf\u{FFFD}.txt",
        dst_path,
        DATA.len() as u64,
    );
    let task = tokio::spawn(run_remote_copy(
        src,
        dst,
        src_path.to_string(),
        dst_path.to_string(),
        handle.clone(),
        registry,
        Arc::new(|_| {}),
        DEFAULT_RESUME_MODE,
        0,
    ));
    tokio::time::timeout(Duration::from_secs(30), task)
        .await
        .expect("the copy ends")
        .expect("task");
    handle.state().tag()
}

/// An agent-hosted end on `fs`.
fn agent_end(fs: Option<FilesystemId>) -> Arc<MemRanged> {
    Arc::new(MemRanged {
        fs_id: fs,
        ..MemRanged::default()
    })
}

/// A container end. Its test seam runs commands with the host's POSIX `sh`,
/// so it exists only on unix.
#[cfg(unix)]
fn docker_end() -> RemoteCopyEndpoint {
    RemoteCopyEndpoint::Docker(DockerTransferTarget::with_exec(
        "c7946",
        Arc::new(HostExec::default()),
    ))
}

#[tokio::test]
async fn an_sftp_to_sftp_copy_across_two_servers_keeps_the_bytes() {
    let (src, dst) = (server(&[(SRC, DATA)]), server(&[]));
    let state = copy(
        RemoteCopyEndpoint::Sftp(browser(&src).await),
        RemoteCopyEndpoint::Sftp(browser(&dst).await),
        &raw_of(SRC),
        &raw_of(DST),
    )
    .await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(file(&dst, DST).as_deref(), Some(DATA), "the bytes are kept");
    assert_eq!(file(&dst, DST_LOSSY.as_bytes()), None, "no lossy name");
    assert_eq!(file(&src, SRC).as_deref(), Some(DATA), "the source is kept");
}

#[tokio::test]
async fn an_agent_host_to_sftp_copy_keeps_the_bytes() {
    let agent = agent_end(Some(FilesystemId::agent_host("a1")));
    // The agent host decodes the raw address itself; the in-memory end
    // stores the file under it.
    agent.put(&raw_of(SRC), DATA.to_vec(), 1);
    let dst = server(&[]);
    let state = copy(
        RemoteCopyEndpoint::Ranged(agent),
        RemoteCopyEndpoint::Sftp(browser(&dst).await),
        &raw_of(SRC),
        &raw_of(DST),
    )
    .await;
    assert_eq!(state, TransferStateTag::Completed);
    assert_eq!(file(&dst, DST).as_deref(), Some(DATA));
    assert_eq!(file(&dst, DST_LOSSY.as_bytes()), None);
}

#[tokio::test]
async fn an_sftp_end_keeps_raw_names_even_without_a_filesystem_id() {
    let disk = server(&[]);
    let sftp = browser(&disk).await;
    assert!(sftp.keeps_raw_names(), "SFTP names files by bytes (#7825)");
    ensure_raw_name_kept(&RemoteCopyEndpoint::Sftp(sftp), &raw_of(DST))
        .expect("an SFTP server takes the bytes");
}

#[tokio::test]
async fn an_end_that_cannot_hold_the_name_refuses_it() {
    let ssh = FilesystemId::ssh(&crate::config::SshConfig {
        host: "build.example".to_string(),
        username: "ci".to_string(),
        ..crate::config::SshConfig::default()
    })
    .expect("ssh");
    let old_agent_ssh = FilesystemId::Agent {
        agent_id: "a1".to_string(),
        backend: Box::new(ssh),
    };
    let refusing = [
        (
            "an agent-hosted SSH session",
            RemoteCopyEndpoint::Ranged(agent_end(Some(old_agent_ssh))),
        ),
        (
            "an end that cannot tell",
            RemoteCopyEndpoint::Ranged(agent_end(None)),
        ),
    ];
    // The container end's test seam exists only on unix.
    #[cfg(unix)]
    let refusing = refusing.into_iter().chain([("a container", docker_end())]);
    for (what, end) in refusing {
        let err = ensure_raw_name_kept(&end, &raw_of(DST)).expect_err(what);
        assert_eq!(
            err.to_string(),
            format!(
                "Operation failed: copy to {DST_LOSSY} refused: \
                 the destination cannot hold a name that is not valid UTF-8"
            ),
            "{what}"
        );
        ensure_raw_name_kept(&end, "/in/plain.txt").expect("a plain name copies");
    }
    let host = RemoteCopyEndpoint::Ranged(agent_end(Some(FilesystemId::agent_host("a1"))));
    ensure_raw_name_kept(&host, &raw_of(DST)).expect("the agent host takes the bytes");
}
