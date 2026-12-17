//! Paged listings of agent-hosted sessions (#7736).
//!
//! A folder over the listing bound lists page by page: the desktop sends a
//! `limit` and the cursor of the previous page, and the agent answers one
//! page with the cursor of the next. An older agent ignores both and answers
//! the whole folder without a cursor, which ends the walk after one page.

use termihub_core::files::listing::{list_page, page_of_listing, PageRequest};
use termihub_core::files::FileEntry;

use super::ranged_tests::{mock_agent, owned_proxy};
use super::*;

/// Files in the big folder: more than one listing may carry.
const BIG: usize = 120_000;

fn big_folder() -> Vec<FileEntry> {
    (0..BIG)
        .map(|i| FileEntry {
            name: format!("f{i:06}"),
            path: format!("/huge/f{i:06}"),
            ..FileEntry::default()
        })
        .collect()
}

/// An agent double that pages `connection.files.list` the way an agent
/// does, or ignores the paging fields like an agent from before #7736.
fn serve_listing(paging: bool) -> Box<Responder> {
    Box::new(move |method, params| {
        if method != "connection.files.list" {
            return None;
        }
        let mut all = big_folder();
        if !paging {
            all.truncate(10);
            return Some(Ok(json!({ "entries": all })));
        }
        let limit = params["limit"].as_u64().map(|l| l as u32);
        let request = PageRequest::parse(params["cursor"].as_str(), limit).unwrap();
        let page = page_of_listing(all, request).unwrap();
        Some(Ok(json!({
            "entries": page.entries,
            "next_cursor": page.next_cursor,
        })))
    })
}

async fn session(paging: bool) -> (Arc<FakeAgent>, RemoteProxy) {
    let mut mock = mock_agent(true, true);
    mock.responder = Some(serve_listing(paging));
    let mock = Arc::new(mock);
    let mut proxy = RemoteProxy::new("agent-1".to_string(), mock.clone());
    proxy
        .connect(json!({ "type": "docker", "config": {"image": "alpine"} }))
        .await
        .expect("connect should succeed");
    (mock, proxy)
}

fn list_requests(mock: &FakeAgent) -> Vec<serde_json::Value> {
    mock.requests
        .lock()
        .unwrap()
        .iter()
        .filter(|(m, _)| m == "connection.files.list")
        .map(|(_, p)| p.clone())
        .collect()
}

/// A folder of 120,000 entries lists completely over an agent, page by
/// page, each request carrying the cursor the previous reply gave.
#[tokio::test]
async fn a_folder_of_120k_entries_lists_completely_across_pages() {
    let (mock, proxy) = session(true).await;
    let browser = owned_proxy(&proxy);
    let mut names = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let request = PageRequest::parse(cursor.as_deref(), None).unwrap();
        let page = list_page(&*browser, "/huge", request).await.unwrap();
        termihub_core::files::check_listing(&page.entries).unwrap();
        names.extend(page.entries.into_iter().map(|e| e.name));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
        assert!(names.len() <= BIG, "the cursor never ends");
    }
    let expected: Vec<String> = (0..BIG).map(|i| format!("f{i:06}")).collect();
    assert_eq!(names, expected);

    let sent = list_requests(&mock);
    assert_eq!(sent.len(), 3);
    assert!(sent[0].get("cursor").is_none(), "{}", sent[0]);
    assert!(sent[0]["limit"].is_u64());
    assert_eq!(sent[1]["cursor"], "50000");
}

/// An agent from before #7736 answers the whole folder without a cursor:
/// the walk ends after that one page.
#[tokio::test]
async fn an_older_agent_answers_one_whole_page() {
    let (mock, proxy) = session(false).await;
    let browser = owned_proxy(&proxy);
    let page = list_page(&*browser, "/huge", PageRequest::first())
        .await
        .unwrap();
    assert_eq!(page.entries.len(), 10);
    assert_eq!(page.next_cursor, None);
    assert_eq!(list_requests(&mock).len(), 1);
}

// ── The session list-page command (#7747) ───────────────────────────

use crate::session::manager::SessionEntry;

type SessionMap = Arc<tokio::sync::Mutex<std::collections::HashMap<String, SessionEntry>>>;

/// A session map holding the agent-hosted session `proxy` under `sess`.
async fn sessions_with(proxy: RemoteProxy) -> SessionMap {
    use crate::session::line_ending::LineEnding;
    use crate::session::manager::session_io::SessionIo;
    use crate::session::manager::SessionInfo;

    let sessions: SessionMap = Arc::default();
    sessions.lock().await.insert(
        "sess".to_string(),
        SessionEntry {
            connection: Arc::new(proxy),
            info: SessionInfo {
                id: "sess".to_string(),
                title: "Agent".to_string(),
                connection_type: "remote-session".to_string(),
                alive: true,
                agent_id: Some("agent-1".to_string()),
                spawned: false,
                x11_forwarding: None,
                x11_forwarding_reason: None,
            },
            remote_session_id: None,
            line_ending: LineEnding::default(),
            reader_cancel: tokio_util::sync::CancellationToken::new(),
            io: SessionIo::default(),
            capture: Arc::default(),
        },
    );
    sessions
}

/// The list-page command behind `session_list_files_page` walks a folder of
/// 120,000 entries in full: each page keeps to the listing bounds and names
/// the cursor of the next, and the last page names none.
#[tokio::test]
async fn the_session_list_page_command_pages_a_120k_entry_folder() {
    use crate::session::file_ops::FileOps;

    let (_mock, proxy) = session(true).await;
    let sessions = sessions_with(proxy).await;
    let ops = FileOps::new(&sessions);

    let mut names = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let page = ops
            .list_dir_page("sess", "/huge", cursor.as_deref(), None)
            .await
            .unwrap();
        termihub_core::files::check_listing(&page.entries).unwrap();
        names.extend(page.entries.into_iter().map(|e| e.name));
        pages += 1;
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
        assert!(pages < 10, "the cursor never ends");
    }
    assert_eq!(pages, 3);
    let expected: Vec<String> = (0..BIG).map(|i| format!("f{i:06}")).collect();
    assert_eq!(names, expected);

    // A smaller limit makes smaller pages; a cursor that is not one a page
    // gave out is refused, not read as the first page.
    let small = ops
        .list_dir_page("sess", "/huge", None, Some(1_000))
        .await
        .unwrap();
    assert_eq!(small.entries.len(), 1_000);
    assert_eq!(small.next_cursor.as_deref(), Some("1000"));
    assert!(ops
        .list_dir_page("sess", "/huge", Some("not-a-cursor"), None)
        .await
        .is_err());
}
