//! The conflict question's replace preview over an agent (#9214) says when
//! an "Upload and replace" would write the destination in place, and sends
//! nothing that changes the far side.

use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

/// A far side that records any request that could change something.
#[derive(Default)]
struct Far {
    replaces: Option<bool>,
    symlink: bool,
    changes: AtomicUsize,
}

impl Far {
    fn change(&self) -> Result<(), FileError> {
        self.changes.fetch_add(1, Ordering::SeqCst);
        Err(FileError::NotSupported)
    }
}

#[async_trait::async_trait]
impl RangedFileAccess for Far {
    async fn read_range(&self, _: &str, _: u64, _: u32) -> Result<Vec<u8>, FileError> {
        Ok(Vec::new())
    }

    async fn write_range(&self, _: &str, _: u64, _: &[u8]) -> Result<(), FileError> {
        self.change()
    }
}

#[async_trait::async_trait]
impl RangedTransferTarget for Far {
    async fn stat(&self, path: &str) -> Result<FileEntry, FileError> {
        Ok(FileEntry {
            name: "report.pdf".into(),
            path: path.into(),
            is_symlink: self.symlink,
            ..FileEntry::default()
        })
    }

    async fn remove_file(&self, _: &str) -> Result<(), FileError> {
        self.change()
    }

    async fn plan_replace(&self, _: &str, _: &str) -> Result<ReplacePlan, FileError> {
        self.change().map(|()| ReplacePlan::Staged)
    }

    fn replaces_in_one_step(&self) -> Option<bool> {
        self.replaces
    }
}

async fn preview(far: &Far) -> ReplacePreview {
    let preview = preview_write(far, "/srv/report.pdf").await;
    assert_eq!(
        far.changes.load(Ordering::SeqCst),
        0,
        "the preview changed the far side"
    );
    preview
}

#[tokio::test]
async fn an_agent_that_cannot_replace_in_one_step_writes_in_place() {
    let far = Far {
        replaces: Some(false),
        ..Far::default()
    };
    assert_eq!(preview(&far).await, ReplacePreview::InPlace);
}

#[tokio::test]
async fn a_symbolic_link_is_replaced_in_place() {
    let far = Far {
        replaces: Some(true),
        symlink: true,
        ..Far::default()
    };
    assert_eq!(preview(&far).await, ReplacePreview::InPlace);
}

/// Only the far side's own plan can tell a plain file's link count or its
/// backend, so the preview stays silent.
#[tokio::test]
async fn a_plain_file_is_unknown() {
    let far = Far {
        replaces: Some(true),
        ..Far::default()
    };
    assert_eq!(preview(&far).await, ReplacePreview::Unknown);
}
