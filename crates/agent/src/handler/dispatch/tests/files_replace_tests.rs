//! `connection.files.rename` with `replace: true` (protocol 0.57.0, #7361):
//! the agent plans a staged upload and moves its finished partial over the
//! destination in one step, or says it cannot.

use super::*;

#[tokio::test]
async fn initialize_advertises_file_replace() {
    let handler = make_handler();
    let r = dispatch(&handler, "initialize", init_params(), 1).await;
    assert_eq!(r["result"]["capabilities"]["fileReplace"], true, "{r}");
}

async fn rename(handler: &AgentHandler, params: Value) -> Value {
    dispatch(handler, pm::CONNECTION_FILES_RENAME, params, 7).await
}

fn replace_params(connection_id: Value, partial: &Path, dest: &Path, plan: bool) -> Value {
    let mut params = json!({
        "connection_id": connection_id,
        "old_path": partial.to_str().unwrap(),
        "new_path": dest.to_str().unwrap(),
        "replace": true,
    });
    if plan {
        params["plan"] = json!(true);
    }
    params
}

/// The whole staged upload, on the agent host and in an agent-hosted local
/// session: the plan creates the partial and leaves the destination alone,
/// and the replace moves the partial over it.
#[tokio::test]
async fn a_planned_replace_moves_the_partial_over_the_destination() {
    let handler = local_truncate_handler().await;
    for connection_id in [json!(null), json!("local-session")] {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("a.txt");
        let partial = dir.path().join(".a.txt.t1.termihub-part");
        std::fs::write(&dest, b"old").unwrap();

        let params = replace_params(connection_id.clone(), &partial, &dest, true);
        let r = rename(&handler, params).await;
        assert_eq!(r["result"], json!({"staged": true, "existed": true}), "{r}");
        assert_eq!(std::fs::read(&dest).unwrap(), b"old", "plan moves nothing");
        assert_eq!(std::fs::read(&partial).unwrap(), b"");

        std::fs::write(&partial, b"new bytes").unwrap();
        let r = rename(
            &handler,
            replace_params(connection_id, &partial, &dest, false),
        )
        .await;
        assert_eq!(r["result"], json!({}), "{r}");
        assert_eq!(std::fs::read(&dest).unwrap(), b"new bytes");
        assert!(!partial.exists());
    }
}

/// A destination that is not there yet is staged too, so a cancelled upload
/// leaves nothing under the real name.
#[tokio::test]
async fn a_missing_destination_is_planned_as_staged() {
    let dir = tempfile::tempdir().expect("tempdir");
    let dest = dir.path().join("new.txt");
    let partial = dir.path().join(".new.txt.t1.termihub-part");
    let handler = local_truncate_handler().await;

    let r = rename(&handler, replace_params(json!(null), &partial, &dest, true)).await;

    assert_eq!(r["result"]["staged"], true, "{r}");
    assert!(!dest.exists());
}

/// A symlink or a file with another hard link is written in place: the plan
/// says so, and a replace sent anyway is refused with `-32013` and changes
/// nothing.
#[cfg(unix)]
#[tokio::test]
async fn a_symlink_or_hard_linked_destination_is_never_replaced() {
    let dir = tempfile::tempdir().expect("tempdir");
    let real = dir.path().join("real.txt");
    let link = dir.path().join("link.txt");
    let twin = dir.path().join("twin.txt");
    std::fs::write(&real, b"old").unwrap();
    std::os::unix::fs::symlink(&real, &link).unwrap();
    std::fs::hard_link(&real, &twin).unwrap();
    let partial = dir.path().join(".x.t1.termihub-part");
    let handler = local_truncate_handler().await;

    for dest in [&link, &twin] {
        let r = rename(&handler, replace_params(json!(null), &partial, dest, true)).await;
        assert_eq!(
            r["result"],
            json!({"staged": false, "existed": true}),
            "{r}"
        );
        assert!(!partial.exists(), "no partial for an in-place write");

        std::fs::write(&partial, b"new").unwrap();
        let r = rename(&handler, replace_params(json!(null), &partial, dest, false)).await;
        assert_eq!(
            r["error"]["code"],
            errors::FILE_BROWSING_NOT_SUPPORTED,
            "{r}"
        );
        assert_eq!(std::fs::read(&real).unwrap(), b"old");
        std::fs::remove_file(&partial).unwrap();
    }
    assert!(link.is_symlink());
}

/// The replaced file keeps its permission bits, as a file written in place
/// would have.
#[cfg(unix)]
#[tokio::test]
async fn a_replace_keeps_the_mode_of_the_file_it_replaces() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("tempdir");
    let dest = dir.path().join("run.sh");
    let partial = dir.path().join(".run.sh.t1.termihub-part");
    std::fs::write(&dest, b"old").unwrap();
    std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o750)).unwrap();
    std::fs::write(&partial, b"new").unwrap();
    let handler = local_truncate_handler().await;

    let r = rename(
        &handler,
        replace_params(json!(null), &partial, &dest, false),
    )
    .await;

    assert_eq!(r["result"], json!({}), "{r}");
    let mode = std::fs::metadata(&dest).unwrap().permissions().mode() & 0o7777;
    assert_eq!(mode, 0o750);
}

/// A session backend that cannot rename over a file, or has no ranged access
/// at all, answers `-32013` to both the plan and the replace: the desktop
/// writes in place.
#[tokio::test]
async fn a_backend_that_cannot_replace_is_not_supported() {
    let sessions = FilesSessionManager::new();
    let ftp = FakeBrowser::new("ftp");
    ftp.files
        .lock()
        .unwrap()
        .insert("/f".into(), b"old".to_vec());
    sessions.script("ftp-session", Ok(ftp.clone()));
    sessions.script("old-session", Ok(FakeBrowser::without_ranges("wsl")));
    let handler = handler_with(sessions).await;
    for id in ["ftp-session", "old-session"] {
        for plan in [true, false] {
            let params = replace_params(json!(id), Path::new("/.f.part"), Path::new("/f"), plan);
            let r = rename(&handler, params).await;
            assert_eq!(
                r["error"]["code"],
                errors::FILE_BROWSING_NOT_SUPPORTED,
                "{id} plan={plan}: {r}"
            );
        }
    }
    assert_eq!(ftp.files.lock().unwrap()["/f"], b"old");
}

/// `plan` only means something with `replace`.
#[tokio::test]
async fn plan_without_replace_is_refused() {
    let handler = local_truncate_handler().await;
    let r = rename(
        &handler,
        json!({"old_path": "/a", "new_path": "/b", "plan": true}),
    )
    .await;
    assert_eq!(r["error"]["code"], errors::INVALID_PARAMS, "{r}");
}

/// A rename without `replace` is the plain rename it always was.
#[tokio::test]
async fn a_plain_rename_is_unchanged() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (from, to) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
    std::fs::write(&from, b"data").unwrap();
    let handler = local_truncate_handler().await;

    let r = rename(
        &handler,
        json!({"old_path": from.to_str().unwrap(), "new_path": to.to_str().unwrap()}),
    )
    .await;

    assert_eq!(r["result"], json!({}), "{r}");
    assert_eq!(std::fs::read(&to).unwrap(), b"data");
    assert!(!from.exists());
}
