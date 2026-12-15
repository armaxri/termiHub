//! An upload through an agent that advertises `fileReplace` is staged
//! (#7361): the bytes go to `.<name>.<id>.termihub-part`, and
//! `connection.files.rename` with `replace` moves it over the destination
//! once they have all arrived. An agent from before protocol 0.57.0 is never
//! sent `replace` and its upload writes in place. Checked end to end through
//! the agent double, which applies the protocol's rules to an in-memory file
//! tree.

use std::collections::HashMap;

use termihub_core::files::transfer::ranged::run_ranged_transfer;
use termihub_core::files::transfer::{
    ProgressSink, TransferDirection, TransferHandle, TransferRegistry, TransferStateTag, CHUNK_SIZE,
};

use super::ranged_tests::{contents, mock_agent, owned_proxy, serve_files};
use super::*;

const REMOTE: &str = "/srv/up.bin";
const ORIGINAL: &[u8] = b"the original";

pub(super) type Files = Arc<Mutex<HashMap<String, Vec<u8>>>>;

/// An agent double serving `files` that also renames over a file: a plan
/// creates the partial and answers "staged", a replace moves it.
pub(super) fn serve_replace(files: Files) -> Box<Responder> {
    let serve = serve_files(files.clone());
    Box::new(move |method, params| {
        if method != "connection.files.rename" {
            return serve(method, params);
        }
        assert_eq!(params["replace"], true, "only a replacing rename: {params}");
        let partial = params["old_path"].as_str().unwrap().to_string();
        let dest = params["new_path"].as_str().unwrap().to_string();
        let mut files = files.lock().unwrap();
        if params["plan"] == true {
            let existed = files.contains_key(&dest);
            files.entry(partial).or_default();
            return Some(Ok(json!({ "staged": true, "existed": existed })));
        }
        let Some(data) = files.remove(&partial) else {
            return Some(Err(TerminalError::RemoteError(format!(
                "not found: {partial}"
            ))));
        };
        files.insert(dest, data);
        Some(Ok(json!({})))
    })
}

/// A connected agent-hosted Docker session whose agent has `fileReplace`
/// set as given, holding [`ORIGINAL`] at [`REMOTE`].
async fn session(file_replace: bool) -> (Arc<FakeAgent>, RemoteProxy, Files) {
    let files: Files = Arc::new(Mutex::new(HashMap::new()));
    files
        .lock()
        .unwrap()
        .insert(REMOTE.to_string(), ORIGINAL.to_vec());
    let mut mock = mock_agent(true, true);
    mock.capabilities_mut().file_replace = file_replace;
    mock.responder = Some(serve_replace(files.clone()));
    let mock = Arc::new(mock);
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": "docker", "config": {"image": "alpine"} }))
        .await
        .expect("connect should succeed");
    (mock, proxy, files)
}

fn part(id: &str) -> String {
    termihub_core::files::partial::remote_partial_path(REMOTE, id)
}

fn enqueue(registry: &TransferRegistry, id: &str) -> Arc<TransferHandle> {
    registry.enqueue(
        id,
        "agent-session",
        TransferDirection::Upload,
        "up.bin",
        REMOTE,
        0,
    )
}

fn sink() -> ProgressSink {
    Arc::new(|_| {})
}

/// The `(method, path)` of every file request the agent received, in order.
/// A rename is recorded with the path it moves over.
fn file_requests(mock: &FakeAgent) -> Vec<(String, String)> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m.starts_with("connection.files."))
        .map(|(m, p)| {
            let path = p["path"].as_str().or(p["new_path"].as_str());
            let method = m.trim_start_matches("connection.files.");
            let method = match p["plan"] == true {
                true => format!("{method}:plan"),
                false => method.to_string(),
            };
            (method, path.unwrap_or_default().to_string())
        })
        .collect()
}

/// The upload writes the partial and the agent moves it over the
/// destination: the file arrives byte-exact and no partial is left.
#[tokio::test]
async fn an_upload_through_a_replacing_agent_is_staged_and_swapped_into_place() {
    let (mock, mut proxy, files) = session(true).await;
    let data = contents(CHUNK_SIZE + 9);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("up.bin");
    std::fs::write(&local, &data).unwrap();
    let registry = TransferRegistry::new();
    let handle = enqueue(&registry, "staged");
    mock.requests.lock().unwrap().clear();

    run_ranged_transfer(
        owned_proxy(&proxy),
        TransferDirection::Upload,
        REMOTE.into(),
        local.to_string_lossy().into_owned(),
        handle.clone(),
        registry,
        sink(),
        0,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(!handle.snapshot().in_place);
    assert_eq!(files.lock().unwrap()[REMOTE], data, "byte-exact");
    assert_eq!(files.lock().unwrap().len(), 1, "no partial left");
    let part = part("staged");
    let requests = file_requests(&mock);
    assert_eq!(
        requests.first(),
        Some(&("rename:plan".to_string(), REMOTE.to_string())),
        "planned before the first byte: {requests:?}"
    );
    assert_eq!(
        requests.last(),
        Some(&("rename".to_string(), REMOTE.to_string())),
        "{requests:?}"
    );
    let writes: Vec<_> = requests
        .iter()
        .filter(|(m, _)| m == "write_range")
        .map(|(_, path)| path.clone())
        .collect();
    assert_eq!(
        writes,
        vec![part.clone(), part],
        "only the partial is written"
    );
    proxy.disconnect().await.ok();
}

/// Replace, then Cancel: the destination keeps every byte it had and only
/// the upload's own partial is deleted.
#[tokio::test]
async fn cancelling_an_upload_through_a_replacing_agent_keeps_the_original() {
    let (mock, mut proxy, files) = session(true).await;
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("up.bin");
    std::fs::write(&local, contents(CHUNK_SIZE * 2)).unwrap();
    let registry = TransferRegistry::new();
    let handle = enqueue(&registry, "cancelled");
    assert!(registry.pause("cancelled"));
    mock.requests.lock().unwrap().clear();

    let task = tokio::spawn(run_ranged_transfer(
        owned_proxy(&proxy),
        TransferDirection::Upload,
        REMOTE.into(),
        local.to_string_lossy().into_owned(),
        handle.clone(),
        registry.clone(),
        sink(),
        0,
    ));
    for _ in 0..5_000 {
        if handle.state().tag() == TransferStateTag::Paused {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    assert_eq!(handle.state().tag(), TransferStateTag::Paused);
    assert!(files.lock().unwrap().contains_key(&part("cancelled")));
    assert!(registry.cancel("cancelled"));
    task.await.unwrap();

    assert_eq!(handle.state().tag(), TransferStateTag::Cancelled);
    assert_eq!(files.lock().unwrap()[REMOTE], ORIGINAL);
    assert_eq!(files.lock().unwrap().len(), 1, "the partial is removed");
    let deletes: Vec<_> = file_requests(&mock)
        .into_iter()
        .filter(|(m, _)| m == "delete")
        .map(|(_, path)| path)
        .collect();
    assert_eq!(deletes, vec![part("cancelled")], "never the destination");
    proxy.disconnect().await.ok();
}

/// An agent from before protocol 0.57.0 does not advertise `fileReplace`:
/// it is never sent a rename (it would ignore `replace`), and the upload
/// writes the destination in place, flagged on the row.
#[tokio::test]
async fn an_agent_without_file_replace_keeps_the_in_place_write() {
    let (mock, mut proxy, files) = session(false).await;
    let data = contents(CHUNK_SIZE + 9);
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("up.bin");
    std::fs::write(&local, &data).unwrap();
    let registry = TransferRegistry::new();
    let handle = enqueue(&registry, "old-agent");
    mock.requests.lock().unwrap().clear();

    run_ranged_transfer(
        owned_proxy(&proxy),
        TransferDirection::Upload,
        REMOTE.into(),
        local.to_string_lossy().into_owned(),
        handle.clone(),
        registry,
        sink(),
        0,
    )
    .await;

    assert_eq!(handle.state().tag(), TransferStateTag::Completed);
    assert!(handle.snapshot().in_place);
    assert_eq!(files.lock().unwrap()[REMOTE], data);
    let requests = file_requests(&mock);
    assert!(
        requests.iter().all(|(m, _)| !m.starts_with("rename")),
        "never asked to rename: {requests:?}"
    );
    assert!(
        requests.iter().all(|(_, path)| path == REMOTE),
        "only the destination is touched: {requests:?}"
    );
    proxy.disconnect().await.ok();
}
