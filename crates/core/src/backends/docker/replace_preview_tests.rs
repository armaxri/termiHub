//! The conflict question's replace preview in a container (#9214) says when
//! an "Upload and replace" would write the destination in place, and leaves
//! the container's files as they were. The container is [`HostExec`]: the
//! preview's real script, run on the host against a scratch folder.

use std::path::Path;
use std::sync::Arc;

use super::host_exec::HostExec;
use super::*;

/// The names in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("list")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The preview of `dir/name`, checking it created nothing.
async fn preview(dir: &Path, name: &str) -> ReplacePreview {
    let before = names(dir);
    let target = DockerTransferTarget::with_exec("c9214", Arc::new(HostExec::default()));
    let dest = dir.join(name).to_string_lossy().into_owned();
    let preview = target.preview_upload(&dest).await;
    assert_eq!(names(dir), before, "the preview changed the folder");
    preview
}

#[tokio::test]
async fn a_plain_file_is_staged() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("report.pdf"), b"old").expect("seed");
    assert_eq!(
        preview(dir.path(), "report.pdf").await,
        ReplacePreview::Staged
    );
}

#[tokio::test]
async fn a_symbolic_link_is_replaced_in_place() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("real.pdf"), b"old").expect("seed");
    std::os::unix::fs::symlink("real.pdf", dir.path().join("report.pdf")).expect("link");
    assert_eq!(
        preview(dir.path(), "report.pdf").await,
        ReplacePreview::InPlace
    );
}

#[tokio::test]
async fn a_file_with_another_hard_link_is_replaced_in_place() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("report.pdf"), b"old").expect("seed");
    std::fs::hard_link(dir.path().join("report.pdf"), dir.path().join("other.pdf")).expect("link");
    assert_eq!(
        preview(dir.path(), "report.pdf").await,
        ReplacePreview::InPlace
    );
}

#[tokio::test]
async fn a_relative_path_is_unknown() {
    let target = DockerTransferTarget::with_exec("c9214", Arc::new(HostExec::default()));
    assert_eq!(
        target.preview_upload("report.pdf").await,
        ReplacePreview::Unknown
    );
}

#[test]
fn unexpected_output_is_unknown() {
    assert_eq!(parse_replace_preview("staged\n"), ReplacePreview::Staged);
    assert_eq!(parse_replace_preview("inplace\n"), ReplacePreview::InPlace);
    for other in ["", "sh: stat: not found"] {
        assert_eq!(parse_replace_preview(other), ReplacePreview::Unknown);
    }
}
