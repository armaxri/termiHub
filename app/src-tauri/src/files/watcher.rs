//! Watch open local editor files for external on-disk changes (#1620).
//!
//! When a local file is open in the built-in editor and another process
//! rewrites it on disk, the editor should be able to reflect the new content.
//! This module owns the OS-level file watchers (FSEvents / inotify /
//! ReadDirectoryChangesW via the `notify` crate) and emits a `local-file-changed`
//! event to the frontend, which decides whether to reload (only remote/SFTP
//! files are excluded — those never reach this module).
//!
//! Design notes:
//! - **Watch the parent directory, not the file.** Many tools save via
//!   write-to-temp-then-rename, which swaps in a fresh inode; a watch on the
//!   original file would go deaf after the first such write. Watching the parent
//!   directory (non-recursively) and filtering events to the target name catches
//!   both in-place writes and atomic-rename replacements.
//! - **Debounced.** A single logical save can fire several filesystem events;
//!   the debouncer coalesces them so the editor is not reload-stormed.
//! - **One watcher per editor instance**, keyed by an opaque `watch_id` supplied
//!   by the frontend. Re-watching the same id replaces the previous watcher, and
//!   dropping it stops the underlying OS watch — so a closed tab leaks nothing.
//!
//! The sidebar file browser (#1626) reuses this same machinery through the
//! [`FileWatchManager::watch_dir`] variant: instead of filtering events to one
//! target file name, it watches a **directory** (non-recursively) and fires on
//! any add / remove / rename / modify of a direct child, so the listing can
//! refresh itself. It shares the debounce, the per-`watch_id` keying and the
//! leak-free teardown; only the event filter and the emitted event name differ.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_full::notify::event::{AccessKind, AccessMode};
use notify_debouncer_full::notify::{EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    new_debouncer, DebounceEventResult, DebouncedEvent, Debouncer, RecommendedCache,
};
use tauri::{AppHandle, Emitter};
use tracing::{debug, warn};

use crate::utils::errors::TerminalError;

/// How long to wait for filesystem events to settle before notifying the
/// frontend. A single external save often emits several syscalls; coalescing
/// them here avoids reloading the editor multiple times for one logical change.
const DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(300);

/// Emitted to the frontend when a watched local file changes on disk. The
/// `watch_id` routes the event back to the exact editor instance that
/// registered the watch.
#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "LocalFileChangedPayload"))]
#[serde(rename_all = "camelCase")]
struct FileChangedPayload {
    watch_id: String,
    path: String,
}

/// Emitted to the frontend when the contents of a watched local directory
/// change on disk (a direct child added / removed / renamed / modified). The
/// `watch_id` routes the event back to the browser instance that registered the
/// watch; `path` echoes the watched directory (#1626).
#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[cfg_attr(test, ts(rename = "LocalDirChangedPayload"))]
#[serde(rename_all = "camelCase")]
struct DirChangedPayload {
    watch_id: String,
    path: String,
}

type FileDebouncer = Debouncer<RecommendedWatcher, RecommendedCache>;

/// Tracks one active watcher per `watch_id` (an opaque per-editor-instance key).
#[derive(Default)]
pub struct FileWatchManager {
    watchers: Mutex<HashMap<String, FileDebouncer>>,
}

impl FileWatchManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start (or replace) a watch on `path` for `watch_id`. On any change to the
    /// file, a `local-file-changed` event carrying `watch_id` and `path` is
    /// emitted to the frontend.
    pub fn watch(
        &self,
        app: AppHandle,
        watch_id: String,
        path: String,
    ) -> Result<(), TerminalError> {
        // The path is echoed back so the frontend can confirm it matches the tab;
        // contents are never read or logged here.
        self.watch_with_sink(watch_id, path, move |watch_id, path| {
            let _ = app.emit("local-file-changed", FileChangedPayload { watch_id, path });
        })
    }

    /// Core of [`Self::watch`], parameterised by the notification `sink` so the
    /// OS-watch pipeline can be exercised against a real file without a Tauri
    /// `AppHandle`. The sink is called with `(watch_id, path)` on each debounced
    /// change to the target file.
    fn watch_with_sink<F>(
        &self,
        watch_id: String,
        path: String,
        sink: F,
    ) -> Result<(), TerminalError>
    where
        F: Fn(String, String) + Send + 'static,
    {
        // A raw address (#7842) watches the path it names.
        let target = termihub_core::files::raw_path::fs_path(&path).map_err(TerminalError::Io)?;
        // Watch the containing directory so atomic rename-replace writes (which
        // swap the inode) are still observed; events are filtered to the target
        // file name in the callback below.
        let watch_dir = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let target_for_cb = target.clone();
        let watch_id_cb = watch_id.clone();
        let emit_path = path.clone();

        let mut debouncer = new_debouncer(
            DEBOUNCE_TIMEOUT,
            None,
            move |result: DebounceEventResult| match result {
                Ok(events) => {
                    let touched = changed_paths(&events).any(|p| paths_match(p, &target_for_cb));
                    if touched {
                        sink(watch_id_cb.clone(), emit_path.clone());
                    }
                }
                Err(errors) => {
                    for e in errors {
                        warn!("local file watch error: {e}");
                    }
                }
            },
        )
        .map_err(|e| TerminalError::EditorError(format!("failed to create file watcher: {e}")))?;

        debouncer
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .map_err(|e| {
                TerminalError::EditorError(format!("failed to watch {}: {e}", watch_dir.display()))
            })?;

        // Inserting over an existing id drops the previous debouncer, which stops
        // its OS watch and background thread.
        let mut guard = self.watchers.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(watch_id.clone(), debouncer);
        debug!(watch_id, "watching local file for external changes");
        Ok(())
    }

    /// Start (or replace) a watch on the directory `path` for `watch_id`. On any
    /// add / remove / rename / modify of a direct child, a `local-dir-changed`
    /// event carrying `watch_id` and `path` is emitted to the frontend so the
    /// file-browser listing can refresh (#1626).
    pub fn watch_dir(
        &self,
        app: AppHandle,
        watch_id: String,
        path: String,
    ) -> Result<(), TerminalError> {
        self.watch_dir_with_sink(watch_id, path, move |watch_id, path| {
            let _ = app.emit("local-dir-changed", DirChangedPayload { watch_id, path });
        })
    }

    /// Core of [`Self::watch_dir`], parameterised by the notification `sink` so
    /// the OS-watch pipeline can be exercised against a real directory without a
    /// Tauri `AppHandle`. The sink is called with `(watch_id, path)` on each
    /// debounced change to a direct child of the watched directory.
    fn watch_dir_with_sink<F>(
        &self,
        watch_id: String,
        path: String,
        sink: F,
    ) -> Result<(), TerminalError>
    where
        F: Fn(String, String) + Send + 'static,
    {
        // The directory itself is the watch root (non-recursive), so events for
        // its direct children are reported; a filter keeps out deeper events that
        // the platform's recursive backend (e.g. FSEvents) may still surface.
        let watch_dir =
            termihub_core::files::raw_path::fs_path(&path).map_err(TerminalError::Io)?;

        // Match against the canonical form: macOS FSEvents reports canonical
        // `/private/var/...` paths even for a `/var/...` (symlinked) watch, so a
        // raw compare would miss every event. Fall back to the raw path when the
        // directory cannot be resolved.
        let dir_for_cb = canonicalize_or(&watch_dir);
        let watch_id_cb = watch_id.clone();
        let emit_path = path.clone();

        let mut debouncer = new_debouncer(
            DEBOUNCE_TIMEOUT,
            None,
            move |result: DebounceEventResult| match result {
                Ok(events) => {
                    let touched =
                        changed_paths(&events).any(|p| is_dir_child_or_self(p, &dir_for_cb));
                    if touched {
                        sink(watch_id_cb.clone(), emit_path.clone());
                    }
                }
                Err(errors) => {
                    for e in errors {
                        warn!("local dir watch error: {e}");
                    }
                }
            },
        )
        .map_err(|e| TerminalError::EditorError(format!("failed to create dir watcher: {e}")))?;

        debouncer
            .watch(&watch_dir, RecursiveMode::NonRecursive)
            .map_err(|e| {
                TerminalError::EditorError(format!("failed to watch {}: {e}", watch_dir.display()))
            })?;

        // Inserting over an existing id drops the previous debouncer, which stops
        // its OS watch and background thread — so re-targeting to a new directory
        // (or the same browser re-watching) leaks nothing.
        let mut guard = self.watchers.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(watch_id.clone(), debouncer);
        debug!(watch_id, "watching local directory for external changes");
        Ok(())
    }

    /// Stop watching for `watch_id`. Unknown ids are a harmless no-op.
    pub fn unwatch(&self, watch_id: &str) {
        let mut guard = self.watchers.lock().unwrap_or_else(|e| e.into_inner());
        if guard.remove(watch_id).is_some() {
            debug!(watch_id, "stopped watching local file");
        }
    }
}

/// Whether an event kind changes what is on disk. A read is not a change:
/// inotify reports every open of a watched entry (`notify` asks for
/// `IN_OPEN`), so the editor's own re-read, the browser's own listing or any
/// other reader would otherwise report a change and re-raise a conflict the
/// user had just dismissed (#8782). Closing a file opened for writing still
/// counts (inotify's `IN_CLOSE_WRITE`), so a finished write is never missed.
fn is_change(kind: &EventKind) -> bool {
    match kind {
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        EventKind::Access(_) => false,
        _ => true,
    }
}

/// The paths of the events in `events` that change what is on disk.
fn changed_paths(events: &[DebouncedEvent]) -> impl Iterator<Item = &PathBuf> {
    events
        .iter()
        .filter(|ev| is_change(&ev.kind))
        .flat_map(|ev| ev.paths.iter())
}

/// Whether a filesystem event path refers to the watched target file. Because
/// the watch is scoped to the target's own directory (non-recursive), a matching
/// final path component uniquely identifies the file and also matches the
/// rename-destination event of an atomic replace.
fn paths_match(event_path: &Path, target: &Path) -> bool {
    match (event_path.file_name(), target.file_name()) {
        (Some(a), Some(b)) => a == b,
        _ => event_path == target,
    }
}

/// Canonicalize `p`, falling back to `p` unchanged when it cannot be resolved
/// (e.g. a just-removed child, or a non-existent path in a unit test). Directory
/// matching canonicalizes both sides so a symlinked path prefix does not defeat
/// the compare — macOS FSEvents reports canonical `/private/var/...` paths for a
/// `/var/...` watch.
fn canonicalize_or(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// Whether a filesystem event path is a **direct child** of the watched
/// directory (an entry the listing shows) or the directory itself. This scopes
/// the browser refresh to add / remove / rename / modify of the listing's own
/// entries and filters out deeper events a recursive OS backend may surface.
///
/// `canonical_dir` must already be canonicalized (see [`canonicalize_or`]); the
/// event path (or, for a child, its still-existing parent) is canonicalized here
/// so the two are compared in the same form.
fn is_dir_child_or_self(event_path: &Path, canonical_dir: &Path) -> bool {
    if canonicalize_or(event_path) == canonical_dir {
        return true;
    }
    match event_path.parent() {
        Some(parent) => canonicalize_or(parent) == canonical_dir,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_same_file_name_in_dir() {
        assert!(paths_match(
            Path::new("/home/u/notes.txt"),
            Path::new("/home/u/notes.txt")
        ));
    }

    #[test]
    fn ignores_staged_temp_file_of_atomic_replace() {
        // Atomic replace stages a differently-named temp file, then renames it
        // onto the target. The temp write must not be mistaken for the target;
        // only the rename-to-target event (matched above) counts.
        assert!(!paths_match(
            Path::new("/home/u/.notes.txt.tmp1234"),
            Path::new("/home/u/notes.txt")
        ));
    }

    #[test]
    fn ignores_other_files_in_dir() {
        assert!(!paths_match(
            Path::new("/home/u/other.txt"),
            Path::new("/home/u/notes.txt")
        ));
    }

    #[test]
    fn ignores_the_directory_itself() {
        assert!(!paths_match(
            Path::new("/home/u"),
            Path::new("/home/u/notes.txt")
        ));
    }

    /// End-to-end against a real file: an external write to a watched file must
    /// drive the sink with the file's `watch_id`. Exercises the actual OS watcher
    /// (FSEvents / inotify / ReadDirectoryChangesW), not a mock.
    #[test]
    fn sink_fires_on_real_external_write() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "before").expect("seed file");

        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_with_sink(
                "w1".to_string(),
                file.to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        // Let the OS watch arm before writing (FSEvents in particular is lazy).
        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(&file, "after external change").expect("external write");

        let got = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("a change event should arrive");
        assert_eq!(got, "w1");

        manager.unwatch("w1");
    }

    #[test]
    fn a_read_is_not_a_change() {
        use notify_debouncer_full::notify::event::ModifyKind;
        assert!(!is_change(&EventKind::Access(AccessKind::Open(
            AccessMode::Any
        ))));
        assert!(!is_change(&EventKind::Access(AccessKind::Close(
            AccessMode::Read
        ))));
        assert!(!is_change(&EventKind::Access(AccessKind::Read)));
        assert!(is_change(&EventKind::Access(AccessKind::Close(
            AccessMode::Write
        ))));
        assert!(is_change(&EventKind::Modify(ModifyKind::Any)));
        assert!(is_change(&EventKind::Create(
            notify_debouncer_full::notify::event::CreateKind::File
        )));
        assert!(is_change(&EventKind::Any));
    }

    /// Reading the watched file must not reach the sink. On Linux inotify
    /// reports the open; before #8782 that re-raised the editor's dismissed
    /// "changed on disk" banner on the editor's own re-read.
    #[test]
    fn sink_ignores_a_plain_read() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "before").expect("seed file");

        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_with_sink(
                "w1".to_string(),
                file.to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        // Wait until the watch is quiet before reading. A fixed sleep and a
        // non-blocking drain raced the seed write: FSEvents can deliver that
        // write after the stream starts (on a loaded macOS runner ~200 ms in),
        // and the 300 ms debounce then held it past the drain, so it surfaced
        // after the read and looked like one. Quiet means no event for well
        // over one debounce window.
        let quiet = DEBOUNCE_TIMEOUT * 4;
        for _ in 0..20 {
            if rx.recv_timeout(quiet).is_err() {
                break;
            }
        }

        let text = std::fs::read_to_string(&file).expect("read the file");
        assert_eq!(text, "before");
        assert!(
            rx.recv_timeout(quiet).is_err(),
            "a read must not report a change"
        );

        // The silence must come from the filter, not from a dead watch: a real
        // write after the read still reaches the sink. (FSEvents never reports
        // reads, so on macOS this is what keeps the test meaningful.)
        std::fs::write(&file, "after external change").expect("external write");
        let got = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("a write after the read should still report a change");
        assert_eq!(got, "w1");
        manager.unwatch("w1");
    }

    /// Dropping the watch (via `unwatch`) stops delivery: writes after teardown
    /// must not reach the sink — the resource-cleanup guarantee.
    #[test]
    fn sink_stops_after_unwatch() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let file = dir.path().join("notes.txt");
        std::fs::write(&file, "before").expect("seed file");

        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_with_sink(
                "w1".to_string(),
                file.to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        manager.unwatch("w1");
        // Drain any event that may have been queued before teardown.
        while rx.try_recv().is_ok() {}

        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(&file, "after teardown").expect("external write");

        assert!(
            rx.recv_timeout(Duration::from_millis(800)).is_err(),
            "no event should arrive after unwatch"
        );
    }

    #[test]
    fn dir_matches_direct_child() {
        assert!(is_dir_child_or_self(
            Path::new("/home/u/new.txt"),
            Path::new("/home/u")
        ));
    }

    #[test]
    fn dir_matches_itself() {
        assert!(is_dir_child_or_self(
            Path::new("/home/u"),
            Path::new("/home/u")
        ));
    }

    #[test]
    fn dir_ignores_grandchild() {
        // A modify deep in a subtree is not a change to this listing's entries.
        assert!(!is_dir_child_or_self(
            Path::new("/home/u/sub/deep.txt"),
            Path::new("/home/u")
        ));
    }

    #[test]
    fn dir_ignores_sibling_entry() {
        assert!(!is_dir_child_or_self(
            Path::new("/home/other.txt"),
            Path::new("/home/u")
        ));
    }

    /// End-to-end against a real directory: creating a new file in the watched
    /// directory must drive the sink with the directory's `watch_id`. Exercises
    /// the actual OS watcher, not a mock.
    #[test]
    fn dir_sink_fires_on_child_created() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_dir_with_sink(
                "d1".to_string(),
                dir.path().to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        // Let the OS watch arm before writing (FSEvents in particular is lazy).
        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(dir.path().join("added.txt"), "hello").expect("create child");

        let got = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("a change event should arrive");
        assert_eq!(got, "d1");

        manager.unwatch("d1");
    }

    /// Removing an entry from the watched directory must also drive the sink —
    /// the listing has to reflect deletions, not just additions.
    #[test]
    fn dir_sink_fires_on_child_removed() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let victim = dir.path().join("victim.txt");
        std::fs::write(&victim, "bye").expect("seed child");

        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_dir_with_sink(
                "d1".to_string(),
                dir.path().to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        std::thread::sleep(Duration::from_millis(400));
        std::fs::remove_file(&victim).expect("remove child");

        let got = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("a removal event should arrive");
        assert_eq!(got, "d1");

        manager.unwatch("d1");
    }

    /// Dropping the directory watch (via `unwatch`) stops delivery: changes after
    /// teardown must not reach the sink — the resource-cleanup guarantee.
    #[test]
    fn dir_sink_stops_after_unwatch() {
        use std::sync::mpsc;

        let dir = tempfile::tempdir().expect("temp dir");
        let manager = FileWatchManager::new();
        let (tx, rx) = mpsc::channel();
        manager
            .watch_dir_with_sink(
                "d1".to_string(),
                dir.path().to_string_lossy().to_string(),
                move |watch_id, _path| {
                    let _ = tx.send(watch_id);
                },
            )
            .expect("watch starts");

        manager.unwatch("d1");
        // Drain any event that may have been queued before teardown.
        while rx.try_recv().is_ok() {}

        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(dir.path().join("after.txt"), "late").expect("create child");

        assert!(
            rx.recv_timeout(Duration::from_millis(800)).is_err(),
            "no event should arrive after unwatch"
        );
    }
}
