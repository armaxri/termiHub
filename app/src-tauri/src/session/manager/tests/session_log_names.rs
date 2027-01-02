//! Default transcripts are named after the tab and never shared (#10232):
//! the file is called what the user calls the terminal, and two sessions
//! that start logging in the same second each get a file of their own.

use super::*;

use termihub_core::output::session_log_retention::RetentionPolicy;

/// A policy that deletes nothing, so the sweep never touches the test files.
fn keep_all() -> RetentionPolicy {
    RetentionPolicy {
        max_age: std::time::Duration::from_secs(365 * 24 * 60 * 60),
        max_total_bytes: u64::MAX,
    }
}

async fn manager_with(ids: &[&str]) -> SessionManager {
    let manager = SessionManager::new(
        ConnectionTypeRegistry::new(),
        Arc::new(FakeAgent::offline()),
    );
    for id in ids {
        manager
            .insert_test_session(id, Box::new(MockConnection::default()))
            .await;
    }
    manager
}

fn file_name(path: &std::path::Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}

#[tokio::test]
async fn the_transcript_is_named_after_the_tab() {
    let dir = tempfile::tempdir().unwrap();
    let manager = manager_with(&["s1"]).await;
    let path = manager
        .start_session_logging_in(
            "s1",
            None,
            Some("api"),
            false,
            &keep_all(),
            Some(dir.path().to_path_buf()),
        )
        .await
        .unwrap();
    assert_eq!(path.parent(), Some(dir.path()));
    // The test session's built title is "test"; the tab's name wins.
    assert!(file_name(&path).starts_with("api-"), "{}", path.display());
}

#[tokio::test]
async fn without_a_name_the_built_title_is_used() {
    let dir = tempfile::tempdir().unwrap();
    let manager = manager_with(&["s1"]).await;
    let path = manager
        .start_session_logging_in(
            "s1",
            None,
            None,
            false,
            &keep_all(),
            Some(dir.path().to_path_buf()),
        )
        .await
        .unwrap();
    assert!(file_name(&path).starts_with("test-"), "{}", path.display());
}

#[tokio::test]
async fn two_logs_started_in_the_same_second_get_two_files() {
    let dir = tempfile::tempdir().unwrap();
    let ids: Vec<String> = (0..10).map(|i| format!("s{i}")).collect();
    let id_refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let manager = manager_with(&id_refs).await;
    // The name is stamped to the second. Two starts back to back share the
    // second unless the clock ticks between them, so try a few pairs and
    // require one pair that shared it: that pair must get two files.
    let mut shared_a_second = false;
    for pair in id_refs.chunks(2) {
        let mut paths = Vec::new();
        for id in pair {
            let path = manager
                .start_session_logging_in(
                    id,
                    None,
                    Some("web"),
                    false,
                    &keep_all(),
                    Some(dir.path().to_path_buf()),
                )
                .await
                .unwrap();
            paths.push(path);
        }
        let (first, second) = (&paths[0], &paths[1]);
        assert_ne!(first, second);
        assert!(first.exists() && second.exists());
        if file_name(second) == file_name(first).replace(".log", "-2.log") {
            shared_a_second = true;
            break;
        }
    }
    assert!(shared_a_second, "no two starts shared a second");
    for id in &id_refs {
        manager.stop_session_logging(id);
    }
}
