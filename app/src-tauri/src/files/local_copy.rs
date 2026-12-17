//! Desktop side of a user-visible local copy (#3567, folders #3605):
//! route a file or a folder onto the direct path or the local transfer queue.
//!
//! - A **file** at or below the direct-copy threshold is copied directly; a
//!   larger one is enqueued under the reserved local session and copied in the
//!   background with progress, pause/resume, cancel and retry.
//! - A **folder** is planned once (bounded walk), its directories, symlinks and
//!   small files laid out directly (merging into an existing destination), and
//!   each large file enqueued as its own Transfer Queue row. The folder's rows
//!   form a group: cancelling one cancels the rest
//!   ([`run_local_transfer_in_group`](termihub_core::files::transfer::local_folder::run_local_transfer_in_group)).
//!   The group id is persisted with each row (#3613), so a relaunch after an
//!   app restart rebuilds the group
//!   (`crate::files::transfer::relaunch`).
//!
//! The core planning/layout/grouping lives in
//! `termihub_core::files::transfer::local_folder`; this module only wires it to
//! the registry, persistence and the `transfer-progress` event sink.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::Manager;
use termihub_core::files::raw_path::{self, display_path};
use termihub_core::files::transfer::local_folder::{
    self, FolderCopyError, FolderCopyLimits, FolderCopyPlan, FolderFile,
};
use tracing::debug;

use crate::files::transfer::registry::{TransferHandle, TransferRegistry};
use crate::files::transfer::{self, local, TransferDirection};
use crate::utils::errors::TerminalError;

/// One file copied in the background on the transfer queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct QueuedLocalCopy {
    /// Its Transfer Queue id.
    pub transfer_id: String,
    /// The file being copied (its queue row's name and path).
    pub src_path: String,
}

/// What `local_copy_start` started.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LocalCopyStarted {
    /// The files copied in the background, empty when the whole copy finished
    /// directly.
    pub queued: Vec<QueuedLocalCopy>,
    /// Items of a folder that were not copied (special files such as sockets,
    /// FIFOs and devices), as paths relative to the copied folder.
    pub skipped: Vec<String>,
}

/// Turn a folder-copy error into the command's error, keeping its message.
fn folder_error(e: FolderCopyError) -> TerminalError {
    let kind = match &e {
        FolderCopyError::Io { source, .. } => source.kind(),
        _ => std::io::ErrorKind::Other,
    };
    TerminalError::Io(std::io::Error::new(kind, e.to_string()))
}

/// Run blocking filesystem work off the async runtime.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, TerminalError> + Send + 'static,
) -> Result<T, TerminalError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| TerminalError::Io(std::io::Error::other(e.to_string())))?
}

/// Refuse `dest` when an entry is there (#7743) — a file, a folder or a
/// link, also one spelled in another case in a folder that does not tell
/// names apart by case — as already existing.
fn ensure_destination_free_sync(dest: &str) -> Result<(), TerminalError> {
    termihub_core::files::partial::ensure_absent_sync(&fs_path(dest)?)
        .map_err(|e| crate::commands::session::no_clobber_error(&display_path(dest), e))
}

/// The filesystem path `path` stands for: a raw address (#7824) decoded.
fn fs_path(path: &str) -> Result<PathBuf, TerminalError> {
    raw_path::fs_path(path).map_err(TerminalError::Io)
}

/// Copy the file `src` to `dest` directly (blocking). Without `overwrite`
/// an existing `dest` is refused and kept (#7743): the copy goes into a
/// partial beside it, moved in place only when nothing is there.
fn copy_direct(src: &str, dest: &str, overwrite: bool) -> Result<(), TerminalError> {
    if overwrite {
        return crate::files::local::copy_file(src, dest, false);
    }
    ensure_destination_free_sync(dest)?;
    let dest_fs = fs_path(dest)?;
    let part =
        termihub_core::files::partial::partial_path(&dest_fs, &uuid::Uuid::new_v4().to_string());
    // The partial sits in the destination's folder, which may itself have a
    // name that is not valid UTF-8 (#7842): hand it on by its address.
    crate::files::local::copy_file(src, &raw_path::address_of(&part), false)?;
    termihub_core::files::partial::promote_new_sync(&part, &dest_fs).map_err(|e| {
        // The partial is ours alone; never leave it behind.
        let _ = std::fs::remove_file(&part);
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            crate::commands::session::no_clobber_error(&display_path(dest), e)
        } else {
            TerminalError::Io(e)
        }
    })
}

/// Register a queued local copy of `src` → `dest` (`size` bytes) with the
/// registry and, when present, the persisted queue — tagged with the folder's
/// cancel `group` when it is one file of a folder copy (#3613); returns its
/// id + handle. Without `overwrite` the copy never replaces a file (#7743),
/// also after a relaunch.
#[allow(clippy::too_many_arguments)]
fn enqueue(
    registry: &TransferRegistry,
    app_handle: &tauri::AppHandle,
    src: &str,
    dest: &str,
    size: u64,
    group: Option<&str>,
    overwrite: bool,
) -> (String, Arc<TransferHandle>) {
    let transfer_id = uuid::Uuid::new_v4().to_string();
    debug!(transfer_id, src, dest, "Local copy (queued)");
    let file_name = crate::utils::fs::file_name_of(src);
    let handle = registry.enqueue(
        &transfer_id,
        local::LOCAL_TRANSFER_SESSION,
        TransferDirection::Download,
        &file_name,
        src,
        size,
    );
    handle.set_no_clobber(!overwrite);
    if let Some(pm) = app_handle.try_state::<transfer::TransferPersistenceManager>() {
        pm.record_registration(
            &transfer_id,
            local::LOCAL_TRANSFER_SESSION,
            TransferDirection::Download,
            &file_name,
            src,
            Some(dest.to_string()),
            size,
        );
        if let Some(group) = group {
            pm.record_group(&transfer_id, group);
        }
        if !overwrite {
            pm.record_no_clobber(&transfer_id);
        }
    }
    (transfer_id, handle)
}

/// Start a local copy of `src_path` to `dest_path` (see the module docs).
/// `overwrite`: the user confirmed replacing what is at `dest_path`
/// (#7743); without it an existing destination is refused before anything
/// is written.
pub async fn start(
    src_path: String,
    dest_path: String,
    overwrite: bool,
    registry: &TransferRegistry,
    app_handle: &tauri::AppHandle,
) -> Result<LocalCopyStarted, TerminalError> {
    // A raw address (#7824) names a file whose path is not valid UTF-8.
    let raw = raw_path::is_raw_address(&src_path) || raw_path::is_raw_address(&dest_path);
    let meta = tokio::fs::metadata(fs_path(&src_path)?)
        .await
        .map_err(TerminalError::Io)?;
    if !overwrite {
        let dest = dest_path.clone();
        blocking(move || ensure_destination_free_sync(&dest)).await?;
    }
    if meta.is_dir() {
        return start_folder(src_path, dest_path, overwrite, registry, app_handle).await;
    }
    // Refuse a copy onto itself before either path runs (#5325): the queued
    // copy would only rewrite the file, but the refusal is the same either way.
    {
        let (src, dest) = (src_path.clone(), dest_path.clone());
        blocking(move || {
            termihub_core::files::copy_guard::ensure_local_copy_allowed_io(&src, &dest, false)
                .map_err(TerminalError::Io)
        })
        .await?;
    }
    // The transfer queue keeps a text path, so a raw address copies directly.
    if raw || !local::should_queue_local_copy(meta.len()) {
        debug!(src_path, dest_path, "Local copy (direct)");
        blocking(move || copy_direct(&src_path, &dest_path, overwrite)).await?;
        return Ok(LocalCopyStarted::default());
    }
    let (transfer_id, handle) = enqueue(
        registry,
        app_handle,
        &src_path,
        &dest_path,
        meta.len(),
        None,
        overwrite,
    );
    let queued = vec![QueuedLocalCopy {
        transfer_id,
        src_path: src_path.clone(),
    }];
    let registry = registry.clone();
    let sink = transfer::app_progress_sink(app_handle.clone());
    tauri::async_runtime::spawn(async move {
        local::run_local_transfer(src_path, dest_path, handle, registry, sink, 0).await;
    });
    Ok(LocalCopyStarted {
        queued,
        skipped: Vec::new(),
    })
}

/// Plan the folder `src` and lay out everything but its large files at `dest`
/// (blocking). Nothing is written when the plan is refused.
fn plan_and_lay_out(src: &Path, dest: &Path) -> Result<FolderCopyPlan, TerminalError> {
    local_folder::check_not_into_itself(src, dest).map_err(folder_error)?;
    let plan =
        local_folder::plan_folder_copy(src, &FolderCopyLimits::default()).map_err(folder_error)?;
    local_folder::lay_out_folder_copy(src, dest, &plan).map_err(folder_error)?;
    Ok(plan)
}

/// Take the large files of `plan` whose source or destination path is not
/// valid UTF-8 (in a folder of such a name, or of such a name itself) out of
/// its queue (#7842): the transfer queue keeps and shows text paths, so they
/// are copied directly instead.
fn take_raw_files(plan: &mut FolderCopyPlan, src: &Path, dest: &Path) -> Vec<FolderFile> {
    let is_text = |path: PathBuf| path.to_str().is_some();
    let (raw, queued) = std::mem::take(&mut plan.queued)
        .into_iter()
        .partition(|file| !is_text(src.join(&file.rel)) || !is_text(dest.join(&file.rel)));
    plan.queued = queued;
    raw
}

/// Copy each of `files` from `src` to `dest` directly (blocking), by the
/// address of its path, with [`copy_direct`]'s no-clobber rule.
fn copy_files_directly(
    src: &Path,
    dest: &Path,
    files: &[FolderFile],
    overwrite: bool,
) -> Result<(), TerminalError> {
    for file in files {
        let from = raw_path::address_of(&src.join(&file.rel));
        let to = raw_path::address_of(&dest.join(&file.rel));
        copy_direct(&from, &to, overwrite)?;
    }
    Ok(())
}

/// A path relative to the copied folder, `/`-separated for display.
fn display_rel(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

/// Copy the folder `src_path` to `dest_path`: lay it out directly, then queue
/// each large file as one member of the folder's cancel group.
async fn start_folder(
    src_path: String,
    dest_path: String,
    overwrite: bool,
    registry: &TransferRegistry,
    app_handle: &tauri::AppHandle,
) -> Result<LocalCopyStarted, TerminalError> {
    let (src, dest) = (fs_path(&src_path)?, fs_path(&dest_path)?);
    let mut plan = {
        let (src, dest) = (src.clone(), dest.clone());
        blocking(move || plan_and_lay_out(&src, &dest)).await?
    };
    let raw_files = take_raw_files(&mut plan, &src, &dest);
    if !raw_files.is_empty() {
        let (src, dest) = (src.clone(), dest.clone());
        blocking(move || copy_files_directly(&src, &dest, &raw_files, overwrite)).await?;
    }
    debug!(
        src_path,
        dest_path,
        direct = plan.direct.len(),
        queued = plan.queued.len(),
        skipped = plan.skipped.len(),
        "Local folder copy"
    );
    let group_id = uuid::Uuid::new_v4().to_string();
    let jobs: Vec<(String, String, Arc<TransferHandle>)> = plan
        .queued
        .iter()
        .map(|file| {
            let from = src.join(&file.rel).to_string_lossy().into_owned();
            let to = dest.join(&file.rel).to_string_lossy().into_owned();
            let (_, handle) = enqueue(
                registry,
                app_handle,
                &from,
                &to,
                file.size,
                Some(&group_id),
                overwrite,
            );
            (from, to, handle)
        })
        .collect();
    let queued: Vec<QueuedLocalCopy> = jobs
        .iter()
        .map(|(from, _, handle)| QueuedLocalCopy {
            transfer_id: handle.transfer_id.clone(),
            src_path: from.clone(),
        })
        .collect();
    let group: Arc<[String]> = queued.iter().map(|q| q.transfer_id.clone()).collect();
    for (from, to, handle) in jobs {
        let (registry, group) = (registry.clone(), group.clone());
        let sink = transfer::app_progress_sink(app_handle.clone());
        tauri::async_runtime::spawn(async move {
            local_folder::run_local_transfer_in_group(from, to, handle, registry, sink, group, 0)
                .await;
        });
    }
    Ok(LocalCopyStarted {
        queued,
        skipped: plan.skipped.iter().map(|rel| display_rel(rel)).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_and_lay_out_copies_small_files_and_leaves_large_ones_queued() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src");
        std::fs::create_dir_all(src.join("sub")).expect("mkdir");
        std::fs::write(src.join("sub/small.txt"), b"hi").expect("write");
        let big = std::fs::File::create(src.join("big.bin")).expect("create");
        big.set_len(local::DIRECT_COPY_MAX_BYTES + 1)
            .expect("set_len");
        let dest = dir.path().join("dest");

        let plan = plan_and_lay_out(&src, &dest).expect("plan");

        assert_eq!(
            std::fs::read(dest.join("sub/small.txt")).expect("read"),
            b"hi"
        );
        assert_eq!(plan.queued.len(), 1);
        assert!(!dest.join("big.bin").exists());
    }

    #[test]
    fn plan_and_lay_out_refuses_a_copy_into_itself_without_writing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src");
        std::fs::create_dir_all(&src).expect("mkdir");
        let dest = src.join("copy");

        let err = plan_and_lay_out(&src, &dest).expect_err("into itself");

        assert!(err.to_string().contains("into itself"), "{err}");
        assert!(!dest.exists());
    }

    /// Whether `dir` treats `CaseProbe` and `caseprobe` as one name.
    fn folds_case(dir: &Path) -> bool {
        std::fs::write(dir.join("CaseProbe"), b"").expect("probe");
        let folds = dir.join("caseprobe").exists();
        std::fs::remove_file(dir.join("CaseProbe")).expect("probe");
        folds
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    /// A direct local copy the user did not confirm as a Replace leaves an
    /// existing file as it is (#7743).
    #[test]
    fn a_direct_copy_onto_an_existing_file_is_refused_without_replace() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src.txt");
        std::fs::write(&src, b"incoming").expect("write");
        let dest = dir.path().join("dest.txt");
        std::fs::write(&dest, b"keep").expect("seed");

        let err = copy_direct(&s(&src), &s(&dest), false).expect_err("refused");

        assert!(err.to_string().contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&dest).expect("read"), b"keep");
    }

    #[test]
    fn a_direct_copy_onto_a_case_variant_is_refused_without_replace() {
        let dir = tempfile::tempdir().expect("tempdir");
        if !folds_case(dir.path()) {
            return; // Readme.md and README.md are two files here.
        }
        let src = dir.path().join("src.md");
        std::fs::write(&src, b"incoming").expect("write");
        let existing = dir.path().join("README.md");
        std::fs::write(&existing, b"keep").expect("seed");

        let err =
            copy_direct(&s(&src), &s(&dir.path().join("Readme.md")), false).expect_err("refused");

        assert!(err.to_string().contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&existing).expect("read"), b"keep");
    }

    #[test]
    fn a_direct_copy_with_a_confirmed_replace_overwrites() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src.txt");
        std::fs::write(&src, b"incoming").expect("write");
        let dest = dir.path().join("dest.txt");
        std::fs::write(&dest, b"keep").expect("seed");

        copy_direct(&s(&src), &s(&dest), true).expect("replaced");

        assert_eq!(std::fs::read(&dest).expect("read"), b"incoming");
    }

    #[test]
    fn a_direct_copy_to_a_free_name_copies_without_replace() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join("src.txt");
        std::fs::write(&src, b"incoming").expect("write");
        let dest = dir.path().join("sub/dest.txt");

        copy_direct(&s(&src), &s(&dest), false).expect("copied");

        assert_eq!(std::fs::read(&dest).expect("read"), b"incoming");
    }

    /// A folder copied onto an existing entry without a confirmed Replace
    /// is refused before anything is written (#7743).
    #[test]
    fn a_folder_copy_onto_an_existing_folder_is_refused_without_replace() {
        let dir = tempfile::tempdir().expect("tempdir");
        let dest = dir.path().join("dest");
        std::fs::create_dir_all(&dest).expect("mkdir");

        let err = ensure_destination_free_sync(&s(&dest)).expect_err("refused");

        assert!(err.to_string().contains("already exists"), "{err}");
        ensure_destination_free_sync(&s(&dir.path().join("free"))).expect("free");
    }

    /// A large file whose path is not valid UTF-8 never enters the queue,
    /// which keeps text paths (#7842). Pure: no such name is created.
    #[cfg(unix)]
    #[test]
    fn a_large_file_with_a_raw_path_is_taken_out_of_the_queue() {
        use std::os::unix::ffi::OsStrExt;
        let file = |rel: &Path| FolderFile {
            rel: rel.to_path_buf(),
            size: local::DIRECT_COPY_MAX_BYTES + 1,
        };
        let raw_name = Path::new(std::ffi::OsStr::from_bytes(b"caf\xE9.iso"));
        let mut plan = FolderCopyPlan {
            queued: vec![file(Path::new("big.iso")), file(raw_name)],
            ..FolderCopyPlan::default()
        };
        let raw = take_raw_files(&mut plan, Path::new("/src"), Path::new("/dest"));
        assert_eq!(raw.len(), 1);
        assert_eq!(raw[0].rel, raw_name);
        assert_eq!(plan.queued.len(), 1);

        // Below a raw source folder every file is raw.
        let raw_src = Path::new(std::ffi::OsStr::from_bytes(b"/src/caf\xE9"));
        let raw = take_raw_files(&mut plan, raw_src, Path::new("/dest"));
        assert_eq!(raw.len(), 1);
        assert!(plan.queued.is_empty());
    }

    /// A folder whose name is not valid UTF-8 is copied whole, its large
    /// file included, and the twin named by its lossy text is not touched
    /// (#7842). Linux only: APFS refuses such a name.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_raw_folder_lays_out_and_copies_its_large_files_directly() {
        use std::os::unix::ffi::OsStrExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let src = dir.path().join(std::ffi::OsStr::from_bytes(b"caf\xE9"));
        std::fs::create_dir_all(src.join("sub")).expect("mkdir");
        std::fs::write(src.join("sub/small.txt"), b"hi").expect("write");
        let big = std::fs::File::create(src.join("big.bin")).expect("create");
        big.set_len(local::DIRECT_COPY_MAX_BYTES + 1)
            .expect("set_len");
        let twin = dir.path().join("caf\u{FFFD}");
        std::fs::create_dir(&twin).expect("twin");
        let dest = dir
            .path()
            .join(std::ffi::OsStr::from_bytes(b"caf\xE9 copy"));

        let mut plan = plan_and_lay_out(&src, &dest).expect("plan");
        let raw = take_raw_files(&mut plan, &src, &dest);
        copy_files_directly(&src, &dest, &raw, false).expect("copy");

        assert!(plan.queued.is_empty());
        assert_eq!(
            std::fs::read(dest.join("sub/small.txt")).expect("read"),
            b"hi"
        );
        assert_eq!(
            std::fs::metadata(dest.join("big.bin")).expect("big").len(),
            local::DIRECT_COPY_MAX_BYTES + 1
        );
        assert_eq!(std::fs::read_dir(&twin).expect("twin").count(), 0);
    }

    #[test]
    fn folder_rel_paths_display_with_forward_slashes() {
        assert_eq!(display_rel(Path::new("a").join("b").as_path()), "a/b");
    }
}
