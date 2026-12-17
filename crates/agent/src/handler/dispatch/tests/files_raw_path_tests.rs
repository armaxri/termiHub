//! `connection.files.*` on a name that is not valid UTF-8 (#7824): the
//! listing sends the path's raw bytes, and a request that gives the raw
//! address acts on that file, never on a sibling named by the lossy string.
//!
//! Linux only: ext4 and tmpfs hold such a name, while APFS refuses it.

use super::*;
use std::os::unix::ffi::OsStrExt;

use termihub_core::files::raw_path::raw_address;

/// The lossy spelling of `caf\xE9.txt`.
const LOSSY: &str = "caf\u{FFFD}.txt";

/// A folder holding `caf\xE9.txt` and a decoy literally named `caf�.txt`.
fn seed() -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    let raw = dir.path().join(std::ffi::OsStr::from_bytes(b"caf\xE9.txt"));
    std::fs::write(raw, b"latin-1").expect("a Linux filesystem holds the name");
    std::fs::write(dir.path().join(LOSSY), b"decoy").expect("decoy");
    dir
}

/// List `dir` on the agent host and return the flagged entry's raw address.
async fn listed_address(handler: &AgentHandler, dir: &Path) -> String {
    let r = dispatch(
        handler,
        pm::CONNECTION_FILES_LIST,
        json!({"path": dir.to_str().expect("utf-8")}),
        2,
    )
    .await;
    let entries = r["result"]["entries"].as_array().expect("entries").clone();
    assert_eq!(entries.len(), 2, "{r}");
    let flagged: Vec<_> = entries
        .iter()
        .filter(|e| e["undecodableName"] == true)
        .collect();
    assert_eq!(flagged.len(), 1, "{r}");
    assert_eq!(flagged[0]["name"], LOSSY);
    let raw = flagged[0]["rawPath"].as_str().expect("rawPath");
    let decoy = entries.iter().find(|e| e["undecodableName"] != true);
    assert!(decoy.expect("decoy").get("rawPath").is_none(), "{r}");
    raw_address(raw)
}

#[tokio::test]
async fn a_raw_address_reads_renames_and_keeps_the_twin() {
    let handler = make_handler();
    init_handler(&handler).await;
    let dir = seed();
    let address = listed_address(&handler, dir.path()).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_READ,
        json!({"path": address}),
        3,
    )
    .await;
    let data = base64::engine::general_purpose::STANDARD
        .decode(r["result"]["data"].as_str().expect("data"))
        .expect("base64");
    assert_eq!(data, b"latin-1", "{r}");

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_STAT,
        json!({"path": address}),
        4,
    )
    .await;
    assert_eq!(r["result"]["undecodableName"], true, "{r}");
    assert_eq!(r["result"]["size"], 7, "{r}");

    let fixed = dir.path().join("cafe.txt");
    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_RENAME,
        json!({"old_path": address, "new_path": fixed.to_str().expect("utf-8")}),
        5,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");
    assert_eq!(std::fs::read(&fixed).expect("renamed"), b"latin-1");
    assert_eq!(
        std::fs::read(dir.path().join(LOSSY)).expect("twin"),
        b"decoy"
    );
}

#[tokio::test]
async fn a_raw_address_deletes_the_file_not_its_twin() {
    let handler = make_handler();
    init_handler(&handler).await;
    let dir = seed();
    let address = listed_address(&handler, dir.path()).await;

    let r = dispatch(
        &handler,
        pm::CONNECTION_FILES_DELETE,
        json!({"path": address, "is_directory": false}),
        3,
    )
    .await;
    assert!(r.get("error").is_none(), "{r}");
    let left: Vec<_> = std::fs::read_dir(dir.path())
        .expect("read_dir")
        .map(|e| e.expect("entry").file_name())
        .collect();
    assert_eq!(left, vec![std::ffi::OsString::from(LOSSY)]);
}
