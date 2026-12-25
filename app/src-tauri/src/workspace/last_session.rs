use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::config::{
    follow_connection_id_changes_in_groups, WorkspaceTabGroupDef, WorkspaceWindowDef,
};
use crate::connection::id_changes::ConnectionIdRemap;
use crate::utils::config_paths::resolve_app_config_dir;
use crate::utils::fs::write_atomic;
use crate::utils::migrate::{guard_not_newer, load_versioned, LoadOutcome, VersionedStore};
use termihub_core::util::persist::backup_corrupt_file;

const FILE_NAME: &str = "last-session.json";

/// The automatically persisted "last session": the open tab groups and their
/// panel layout at the time the app last had its state mutated.
///
/// This reuses the same [`WorkspaceTabGroupDef`] serialization format as named
/// workspaces, so the existing capture/restore utilities apply unchanged. Unlike
/// a workspace it has no name/id and is never shown in the workspace list — it is
/// silently saved on every layout change and silently restored on startup.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct LastSession {
    /// Schema version for forward compatibility.
    pub version: String,
    /// The captured tab groups (panel trees) of the session.
    pub tab_groups: Vec<WorkspaceTabGroupDef>,
    /// Index into `tab_groups` of the group that was active.
    #[serde(default)]
    pub active_group_index: usize,
    /// The set of windows the session spanned, in restore order (multi-window
    /// persistence, #1905). Absent/empty for a legacy single-window session,
    /// which restores entirely into the main window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub windows: Option<Vec<WorkspaceWindowDef>>,
    /// Id of the workspace whose settings overrides were active when
    /// the session was saved, so a restart re-activates it (#3517). Stamped by
    /// the backend from `WorkspaceManager` on every save — the frontend value is
    /// ignored — and kept in sync when the active workspace changes or is
    /// deleted. Absent when no workspace was active. Additive and optional, so
    /// the schema version is unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub active_workspace_id: Option<String>,
    /// Unknown top-level keys, captured verbatim so an older app preserves
    /// fields a newer version added rather than dropping them on save.
    #[serde(flatten, default)]
    #[cfg_attr(test, ts(skip))]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl crate::utils::migrate::VersionedStore for LastSession {
    const STORE_NAME: &'static str = "last-session.json";
    const CURRENT_VERSION: u32 = 1;
}

impl LastSession {
    /// True when the session holds no tab groups and therefore nothing to restore.
    pub fn is_empty(&self) -> bool {
        self.tab_groups.is_empty()
    }
}

/// Handles reading/writing the last-session JSON file.
pub struct LastSessionStorage {
    file_path: PathBuf,
}

impl LastSessionStorage {
    /// Create a new storage instance, resolving the config directory.
    ///
    /// If `TERMIHUB_CONFIG_DIR` is set, it overrides the default Tauri config directory.
    pub fn new<R: Runtime>(app_handle: &AppHandle<R>) -> Result<Self> {
        let config_dir = resolve_app_config_dir(app_handle)?;

        fs::create_dir_all(&config_dir).context("Failed to create config directory")?;

        Ok(Self {
            file_path: config_dir.join(FILE_NAME),
        })
    }

    /// Load the persisted last session, if any.
    ///
    /// Returns `Ok(None)` when the file is missing, unparseable, or written by a
    /// **newer** schema version — a corrupt, stale, or too-new last-session file
    /// should never block startup, so it is treated as "no session to restore".
    /// Crucially, a newer file is only *ignored*, never overwritten: the save
    /// path guards against clobbering it.
    ///
    /// A genuinely corrupt file is *preserved* — moved aside to a `<name>.bak`
    /// sidecar — before load proceeds as "no session". Otherwise the
    /// corrupt-but-maybe-recoverable bytes are lost the moment the next layout
    /// change saves over them (the save path's [`guard_not_newer`] deliberately
    /// allows overwriting a file with no readable version, i.e. a corrupt one).
    /// Backing it up on load hands the user/support a chance to recover, matching
    /// the corruption-recovery convention of the other JSON stores.
    pub fn load(&self) -> Result<Option<LastSession>> {
        if !self.file_path.exists() {
            return Ok(None);
        }

        // Bytes, not `read_to_string` (#7319): a file that is not valid UTF-8
        // failed the read, was never preserved, and the next save overwrote it
        // without a backup. It is corrupt like any other unreadable file.
        let bytes = fs::read(&self.file_path).context("Failed to read last-session file")?;
        let data = match String::from_utf8(bytes) {
            Ok(data) => data,
            Err(e) => {
                self.preserve_corrupt_file(&format!("not valid UTF-8: {}", e.utf8_error()));
                return Ok(None);
            }
        };

        match load_versioned::<LastSession>(&data) {
            LoadOutcome::Loaded { mut data, .. } => {
                // Rewrite legacy plugin connection-type ids in inline tab configs
                // to their stable namespaced form.
                if let Some(config_dir) = self.file_path.parent() {
                    let resolver = crate::connection::plugin_type_ids::legacy_resolver(config_dir);
                    crate::connection::plugin_type_ids::migrate_tab_groups(
                        &mut data.tab_groups,
                        &resolver,
                        "last session",
                    );
                }
                Ok(Some(data))
            }
            LoadOutcome::Newer(err) => {
                tracing::warn!("Last-session file written by a newer version, ignoring it: {err}");
                Ok(None)
            }
            LoadOutcome::Corrupt(e) => {
                self.preserve_corrupt_file(&e);
                Ok(None)
            }
        }
    }

    /// Move a corrupt last-session file aside to a `<name>.bak` sidecar so its
    /// bytes are preserved for recovery instead of being silently overwritten by
    /// the next save.
    ///
    /// Best-effort: a failure here must never block startup, so it only logs. The
    /// corrupt file is left in place on failure (never deleted without a backup),
    /// and load still proceeds as "no session".
    fn preserve_corrupt_file(&self, detail: &str) {
        // Copy to the first free `<name>.bak[.N]` slot (#7319), then remove the
        // original. The fixed `.bak` name used here before was overwritten by a
        // second corruption, losing the first preserved file.
        match backup_corrupt_file(&self.file_path) {
            Ok(backup) => {
                tracing::error!(
                    "Last-session file is corrupt ({detail}); preserved to {} and ignored",
                    backup.display()
                );
                if let Err(remove_err) = fs::remove_file(&self.file_path) {
                    tracing::warn!(
                        "Could not remove the corrupt last-session file after preserving it: \
                         {remove_err}"
                    );
                }
            }
            Err(backup_err) => tracing::error!(
                "Last-session file is corrupt ({detail}); failed to preserve it \
                 ({backup_err}); leaving it in place and ignoring it"
            ),
        }
    }

    /// Save the last session to disk (pretty-printed JSON).
    ///
    /// The write is atomic (temp file in the same directory + rename). This file
    /// is rewritten on every layout change, so a torn write is especially likely;
    /// an atomic replace guarantees the previous session survives an interrupted
    /// save instead of being silently discarded on next startup (#2318). Before
    /// writing, [`guard_not_newer`] refuses to overwrite a file written by a newer
    /// schema version.
    pub fn save(&self, session: &LastSession) -> Result<()> {
        guard_not_newer(
            &self.file_path,
            LastSession::STORE_NAME,
            LastSession::CURRENT_VERSION,
        )?;

        let data =
            serde_json::to_string_pretty(session).context("Failed to serialize last session")?;

        write_atomic(&self.file_path, &data).context("Failed to write last-session file")?;

        Ok(())
    }

    /// Remove the persisted last session, if it exists.
    pub fn clear(&self) -> Result<()> {
        if self.file_path.exists() {
            fs::remove_file(&self.file_path).context("Failed to remove last-session file")?;
        }
        Ok(())
    }
}

/// Manages the last-session lifecycle: load on startup, save on change, clear on demand.
///
/// Every write goes through `write_lock` so the layout auto-save and the
/// active-workspace sync (#3517) cannot interleave their load/modify/write steps.
pub struct LastSessionManager {
    storage: LastSessionStorage,
    write_lock: Mutex<()>,
    /// Set by [`Self::finalize`] once the app is going away: the stored
    /// session is final from then on (#7304).
    finalized: std::sync::atomic::AtomicBool,
}

impl LastSessionManager {
    /// Create a manager backed by on-disk storage.
    pub fn new<R: Runtime>(app_handle: &AppHandle<R>) -> Result<Self> {
        Ok(Self::with_storage(LastSessionStorage::new(app_handle)?))
    }

    /// A manager backed by a file in `dir`. Test-only; production uses `new()`.
    #[cfg(test)]
    pub(crate) fn new_for_test(dir: &std::path::Path) -> Self {
        Self::with_storage(LastSessionStorage {
            file_path: dir.join(FILE_NAME),
        })
    }

    fn with_storage(storage: LastSessionStorage) -> Self {
        Self {
            storage,
            write_lock: Mutex::new(()),
            finalized: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// Make the stored session final: the app is going away (#7304).
    ///
    /// The app teardown closes the sessions, and the windows — still running
    /// for a moment — react by closing those tabs. Saving that would replace
    /// the session the user quit with by one without its tabs, and the next
    /// start would have nothing to restore. So from here on a window's save or
    /// clear is accepted and dropped.
    pub fn finalize(&self) {
        self.finalized
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn is_final(&self) -> bool {
        self.finalized.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>> {
        self.write_lock
            .lock()
            .map_err(|e| anyhow::anyhow!("last-session lock poisoned: {e}"))
    }

    /// Load the persisted last session, if any (never errors on corrupt data).
    pub fn load(&self) -> Result<Option<LastSession>> {
        self.storage.load()
    }

    /// Persist the given session as-is, or clear the file when it is empty.
    /// Production saves go through [`Self::save_with_active`].
    #[cfg(test)]
    pub fn save(&self, session: LastSession) -> Result<()> {
        let _guard = self.lock()?;
        self.save_unlocked(session)
    }

    fn save_unlocked(&self, session: LastSession) -> Result<()> {
        if session.is_empty() {
            self.storage.clear()
        } else {
            self.storage.save(&session)
        }
    }

    /// Persist `session` stamped with the currently active workspace id (#3517).
    ///
    /// `active` is read *inside* the write lock, so a concurrent
    /// [`Self::set_active_workspace_id`] can never be overwritten by a stale id.
    pub fn save_with_active(
        &self,
        mut session: LastSession,
        active: impl FnOnce() -> Option<String>,
    ) -> Result<()> {
        let _guard = self.lock()?;
        if self.is_final() {
            return Ok(());
        }
        session.active_workspace_id = active();
        self.save_unlocked(session)
    }

    /// Update the active workspace id recorded in the stored session (#3517).
    ///
    /// A no-op when no session is stored (nothing to restore, so nothing to
    /// re-activate) or when the id is already current.
    pub fn set_active_workspace_id(&self, id: Option<String>) -> Result<()> {
        let _guard = self.lock()?;
        let Some(mut session) = self.storage.load()? else {
            return Ok(());
        };
        if session.active_workspace_id == id {
            return Ok(());
        }
        session.active_workspace_id = id;
        self.save_unlocked(session)
    }

    /// Re-point the stored session's tab `connectionRef`s along `remap` (#3596),
    /// so a restart restores tabs of a renamed connection. A no-op when no
    /// session is stored or no reference changed. Returns whether it changed.
    pub fn follow_connection_id_changes(&self, remap: &ConnectionIdRemap) -> Result<bool> {
        let _guard = self.lock()?;
        let Some(mut session) = self.storage.load()? else {
            return Ok(false);
        };
        if !follow_connection_id_changes_in_groups(&mut session.tab_groups, remap) {
            return Ok(false);
        }
        self.save_unlocked(session)?;
        Ok(true)
    }

    /// The active workspace id recorded in the stored session, if any.
    pub fn active_workspace_id(&self) -> Option<String> {
        self.storage
            .load()
            .ok()
            .flatten()
            .and_then(|s| s.active_workspace_id)
    }

    /// Re-activate the workspace recorded in the stored session (#3517).
    ///
    /// `activate` returns whether the workspace could be made active. A recorded
    /// workspace that no longer exists is logged and cleared from the stored
    /// session so it is not retried on every start. Returns the re-activated id.
    pub fn restore_active_workspace(&self, activate: impl FnOnce(&str) -> bool) -> Option<String> {
        let id = self.active_workspace_id()?;
        if activate(&id) {
            tracing::info!("Re-activated workspace {id} from the last session");
            return Some(id);
        }
        tracing::warn!(
            "Last session recorded active workspace {id}, which no longer exists; clearing it"
        );
        if let Err(e) = self.set_active_workspace_id(None) {
            tracing::warn!("Failed to clear stale active workspace from last session: {e}");
        }
        None
    }

    /// Remove the persisted last session.
    pub fn clear(&self) -> Result<()> {
        let _guard = self.lock()?;
        if self.is_final() {
            return Ok(());
        }
        self.storage.clear()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::config::WorkspaceLayoutNode;
    use tempfile::TempDir;

    fn create_test_storage(dir: &TempDir) -> LastSessionStorage {
        LastSessionStorage {
            file_path: dir.path().join(FILE_NAME),
        }
    }

    fn sample_session() -> LastSession {
        LastSession {
            version: "1".to_string(),
            tab_groups: vec![WorkspaceTabGroupDef {
                name: "Group 1".to_string(),
                color: None,
                window_id: None,
                layout: WorkspaceLayoutNode::Leaf {
                    tabs: vec![],
                    active_tab_index: None,
                },
                active: false,
                active_panel_index: None,
            }],
            active_group_index: 0,
            windows: None,
            active_workspace_id: None,
            extra: Default::default(),
        }
    }

    #[test]
    fn a_finalized_session_survives_what_the_windows_save_during_teardown() {
        // #7304: the teardown closes the sessions; a window reacting to its
        // tabs closing must not replace or clear the session the user quit with.
        let dir = TempDir::new().unwrap();
        let manager = LastSessionManager::new_for_test(dir.path());
        manager
            .save_with_active(sample_session(), || Some("ws".to_string()))
            .unwrap();

        manager.finalize();

        // An empty session (every tab closed) would clear the file…
        let mut emptied = sample_session();
        emptied.tab_groups.clear();
        manager.save_with_active(emptied, || None).unwrap();
        // …and so would an explicit clear.
        manager.clear().unwrap();

        let stored = manager.load().unwrap().expect("the session is kept");
        assert_eq!(stored.tab_groups.len(), 1);
        assert_eq!(stored.active_workspace_id.as_deref(), Some("ws"));
    }

    #[test]
    fn load_missing_file_returns_none() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        assert!(storage.load().unwrap().is_none());
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let session = sample_session();

        storage.save(&session).unwrap();
        let loaded = storage.load().unwrap().unwrap();

        assert_eq!(loaded, session);
        assert_eq!(loaded.tab_groups.len(), 1);
        assert_eq!(loaded.tab_groups[0].name, "Group 1");
    }

    #[test]
    fn corrupt_file_is_ignored_returns_none() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        fs::write(&storage.file_path, "this is not valid json {{{").unwrap();

        // Must never error — a corrupt last session should not block startup.
        assert!(storage.load().unwrap().is_none());
    }

    /// #7319: a second corrupt file must not overwrite the one preserved
    /// before it — each goes to the next free `.bak[.N]` slot.
    #[test]
    fn a_second_corruption_keeps_the_first_preserved_file() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        fs::write(&storage.file_path, "first corrupt {{{").unwrap();
        assert!(storage.load().unwrap().is_none());
        fs::write(&storage.file_path, "second corrupt {{{").unwrap();
        assert!(storage.load().unwrap().is_none());

        let first = storage.file_path.with_extension("json.bak");
        let second = storage.file_path.with_extension("json.bak.1");
        assert_eq!(fs::read_to_string(first).unwrap(), "first corrupt {{{");
        assert_eq!(fs::read_to_string(second).unwrap(), "second corrupt {{{");
        assert!(
            !storage.file_path.exists(),
            "the corrupt file is moved aside"
        );
    }

    /// #7319: a file that is not valid UTF-8 is corrupt like any other — it
    /// used to fail the load and then be overwritten without a backup.
    #[test]
    fn a_file_with_invalid_utf8_is_preserved_and_ignored() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let bytes = [b'{', 0xFF, 0xFE, b'}'];
        fs::write(&storage.file_path, bytes).unwrap();

        assert!(storage.load().unwrap().is_none());

        assert_eq!(
            fs::read(storage.file_path.with_extension("json.bak")).unwrap(),
            bytes
        );
        // A later save starts a fresh file; the preserved bytes stay.
        storage.save(&sample_session()).unwrap();
        assert!(storage.load().unwrap().is_some());
        assert_eq!(
            fs::read(storage.file_path.with_extension("json.bak")).unwrap(),
            bytes
        );
    }

    /// A corrupt last-session file must be preserved to a `.bak` sidecar
    /// on load, not silently discarded. Without the backup the corrupt-but-maybe-
    /// recoverable data is lost the moment the next layout change overwrites it
    /// (the save path's `guard_not_newer` explicitly allows overwriting a file
    /// with no readable version, i.e. a corrupt one). Preserving it on load gives
    /// the user/support a chance to recover before it is gone.
    #[test]
    fn corrupt_file_is_backed_up_to_bak_on_load() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let corrupt = "this is not valid json {{{";
        fs::write(&storage.file_path, corrupt).unwrap();

        // Load treats it as "no session" (never errors, never blocks startup)...
        assert!(storage.load().unwrap().is_none());

        // ...but the corrupt bytes are preserved to a `.bak` sidecar, not lost.
        let backup = storage.file_path.with_extension("json.bak");
        assert!(backup.exists(), "corrupt file must be backed up to a .bak");
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            corrupt,
            "the .bak must hold the original corrupt bytes verbatim"
        );

        // The corrupt file is moved aside so the next save writes a fresh file
        // instead of clobbering the still-corrupt original.
        assert!(
            !storage.file_path.exists(),
            "the corrupt file must be moved aside, not left to be overwritten"
        );
    }

    /// A subsequent save after a corrupt load writes a fresh valid file and leaves
    /// the `.bak` backup intact — the recovered data stays available.
    #[test]
    fn save_after_corrupt_load_keeps_backup_intact() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let corrupt = "totally not json !!!";
        fs::write(&storage.file_path, corrupt).unwrap();

        assert!(storage.load().unwrap().is_none());
        storage.save(&sample_session()).unwrap();

        let backup = storage.file_path.with_extension("json.bak");
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            corrupt,
            "the corrupt backup must survive a later save"
        );
        // The live file is now a valid, loadable session again.
        assert_eq!(storage.load().unwrap().unwrap(), sample_session());
    }

    #[test]
    fn clear_removes_file() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        storage.save(&sample_session()).unwrap();
        assert!(storage.file_path.exists());

        storage.clear().unwrap();
        assert!(!storage.file_path.exists());
        assert!(storage.load().unwrap().is_none());
    }

    #[test]
    fn clear_on_missing_file_is_ok() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        // Clearing a non-existent file must succeed silently.
        assert!(storage.clear().is_ok());
    }

    /// Regression (#2318): the last-session file is rewritten on every layout
    /// change, so a torn write is especially likely. A save that cannot durably
    /// complete must fail without destroying the previously-saved session. The
    /// old truncate-in-place `fs::write` overwrites the existing file here (red);
    /// the atomic temp+rename write leaves it untouched.
    #[cfg(unix)]
    #[test]
    fn failed_save_preserves_previous_session() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);

        storage.save(&sample_session()).unwrap();
        let before = fs::read_to_string(&storage.file_path).unwrap();

        let restore = fs::metadata(dir.path()).unwrap().permissions();
        let mut ro = restore.clone();
        ro.set_mode(0o500);
        fs::set_permissions(dir.path(), ro).unwrap();

        // Root can write regardless of mode — skip in that case.
        let probe = dir.path().join(".probe");
        if fs::write(&probe, b"x").is_ok() {
            let _ = fs::remove_file(&probe);
            fs::set_permissions(dir.path(), restore).unwrap();
            return;
        }

        let mut updated = sample_session();
        updated.version = "2".to_string();
        let result = storage.save(&updated);

        fs::set_permissions(dir.path(), restore).unwrap();

        assert!(
            result.is_err(),
            "a save that cannot durably complete must report an error"
        );
        let after = fs::read_to_string(&storage.file_path).unwrap();
        assert_eq!(
            before, after,
            "a failed save must leave the previous session fully intact"
        );
        serde_json::from_str::<LastSession>(&after).expect("preserved session still parses");
    }

    #[test]
    fn deserialize_without_active_group_index_defaults_to_zero() {
        let json = r#"{"version":"1","tabGroups":[]}"#;
        let session: LastSession = serde_json::from_str(json).unwrap();
        assert_eq!(session.active_group_index, 0);
        assert!(session.is_empty());
    }

    #[test]
    fn window_dimension_round_trips() {
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let mut session = sample_session();
        session.tab_groups[0].window_id = Some("win-1".to_string());
        session.windows = Some(vec![
            WorkspaceWindowDef {
                id: "main".to_string(),
                geometry: None,
                focused: false,
            },
            WorkspaceWindowDef {
                id: "win-1".to_string(),
                geometry: None,
                focused: false,
            },
        ]);

        storage.save(&session).unwrap();
        let loaded = storage.load().unwrap().unwrap();

        assert_eq!(loaded, session);
        assert_eq!(loaded.windows.unwrap().len(), 2);
        assert_eq!(loaded.tab_groups[0].window_id.as_deref(), Some("win-1"));
    }

    #[test]
    fn focused_window_is_recorded_and_round_trips() {
        // #8684: the window that had focus is saved, so the restore can focus it.
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        let mut session = sample_session();
        session.tab_groups[0].window_id = Some("win-2".to_string());
        session.windows = Some(vec![
            WorkspaceWindowDef {
                id: "main".to_string(),
                geometry: None,
                focused: false,
            },
            WorkspaceWindowDef {
                id: "win-2".to_string(),
                geometry: None,
                focused: true,
            },
        ]);

        let json = serde_json::to_string(&session).unwrap();
        assert_eq!(json.matches("\"focused\":true").count(), 1);
        assert!(!json.contains("\"focused\":false"));

        storage.save(&session).unwrap();
        let loaded = storage.load().unwrap().unwrap();
        let windows = loaded.windows.unwrap();
        assert!(!windows[0].focused);
        assert!(windows[1].focused);
    }

    #[test]
    fn session_saved_without_focused_field_still_loads() {
        // A session saved before #8684 has windows but no `focused` field.
        let json = r#"{"version":"1","tabGroups":[],"windows":[{"id":"main"},{"id":"win-1"}]}"#;
        let session: LastSession = serde_json::from_str(json).unwrap();
        let windows = session.windows.unwrap();
        assert_eq!(windows.len(), 2);
        assert!(windows.iter().all(|w| !w.focused));
    }

    #[test]
    fn legacy_session_without_window_dimension_deserializes() {
        // A pre-multi-window last session: no windows set, no windowId.
        let json =
            r#"{"version":"1","tabGroups":[{"name":"Main","layout":{"type":"leaf","tabs":[]}}]}"#;
        let session: LastSession = serde_json::from_str(json).unwrap();
        assert!(session.windows.is_none());
        assert!(session.tab_groups[0].window_id.is_none());
    }

    #[test]
    fn windows_omitted_when_none_in_json() {
        let json = serde_json::to_string(&sample_session()).unwrap();
        assert!(!json.contains("\"windows\""));
    }

    #[test]
    fn manager_save_empty_session_clears_file() {
        let dir = TempDir::new().unwrap();
        let storage = LastSessionStorage {
            file_path: dir.path().join(FILE_NAME),
        };
        storage.save(&sample_session()).unwrap();
        assert!(storage.file_path.exists());

        // Saving an empty session through the manager should clear the file
        // rather than persist an empty session.
        let manager = LastSessionManager::with_storage(storage);
        manager
            .save(LastSession {
                version: "1".to_string(),
                tab_groups: vec![],
                active_group_index: 0,
                windows: None,
                active_workspace_id: None,
                extra: Default::default(),
            })
            .unwrap();

        assert!(manager.load().unwrap().is_none());
    }

    /// A legacy plugin type id in the last session's inline tab config
    /// is migrated to the namespaced id on load.
    #[test]
    fn load_migrates_legacy_plugin_type_ids() {
        let dir = TempDir::new().unwrap();
        crate::connection::plugin_type_ids::write_backend_plugin_manifest(
            dir.path(),
            "beta",
            "k8s",
        );
        let storage = create_test_storage(&dir);
        let raw = r#"{"version":"1","tabGroups":[{"name":"Main","layout":{"type":"leaf","tabs":[
            {"inlineConfig":{"type":"k8s-beta","config":{}}}]}}]}"#;
        fs::write(&storage.file_path, raw).unwrap();

        let session = storage.load().unwrap().unwrap();
        let WorkspaceLayoutNode::Leaf { tabs, .. } = &session.tab_groups[0].layout else {
            panic!("leaf expected");
        };
        assert_eq!(
            tabs[0].inline_config.as_ref().unwrap()["type"],
            "plugin:beta:k8s"
        );
    }
    fn test_manager(dir: &TempDir) -> LastSessionManager {
        LastSessionManager::with_storage(create_test_storage(dir))
    }

    fn with_active(id: Option<&str>) -> LastSession {
        LastSession {
            active_workspace_id: id.map(str::to_string),
            ..sample_session()
        }
    }

    /// #3517: the backend stamps the active workspace on save, overriding
    /// whatever the frontend sent, and it survives a simulated restart.
    #[test]
    fn save_with_active_stamps_id_and_survives_restart() {
        let dir = TempDir::new().unwrap();
        test_manager(&dir)
            .save_with_active(with_active(Some("from-frontend")), || {
                Some("ws-1".to_string())
            })
            .unwrap();

        let restarted = test_manager(&dir);
        assert_eq!(restarted.active_workspace_id().as_deref(), Some("ws-1"));
        let raw = fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert!(raw.contains("\"activeWorkspaceId\": \"ws-1\""));

        restarted
            .save_with_active(with_active(Some("stale")), || None)
            .unwrap();
        assert_eq!(test_manager(&dir).active_workspace_id(), None);
        let raw = fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert!(
            !raw.contains("activeWorkspaceId"),
            "absent when none active"
        );
    }

    #[test]
    fn legacy_session_without_active_id_loads_as_none() {
        let json = r#"{"version":"1","tabGroups":[],"activeGroupIndex":0}"#;
        let session: LastSession = serde_json::from_str(json).unwrap();
        assert_eq!(session.active_workspace_id, None);
    }

    /// Activating / deleting a workspace updates the stored session in place
    /// (tabs untouched), and is a no-op when no session is stored.
    #[test]
    fn set_active_workspace_id_patches_stored_session() {
        let dir = TempDir::new().unwrap();
        let manager = test_manager(&dir);
        manager
            .set_active_workspace_id(Some("ws-1".into()))
            .unwrap();
        assert!(
            !dir.path().join(FILE_NAME).exists(),
            "no session stored, nothing created"
        );

        manager.save(sample_session()).unwrap();
        manager
            .set_active_workspace_id(Some("ws-1".into()))
            .unwrap();
        let loaded = test_manager(&dir).load().unwrap().unwrap();
        assert_eq!(loaded.active_workspace_id.as_deref(), Some("ws-1"));
        assert_eq!(loaded.tab_groups, sample_session().tab_groups);

        // Deleting the active workspace clears it.
        manager.set_active_workspace_id(None).unwrap();
        assert_eq!(test_manager(&dir).active_workspace_id(), None);
    }

    /// Restoring re-activates a recorded workspace that still exists.
    #[test]
    fn restore_active_workspace_reactivates_existing() {
        let dir = TempDir::new().unwrap();
        let manager = test_manager(&dir);
        manager.save(with_active(Some("ws-1"))).unwrap();

        let mut activated = None;
        let restored = test_manager(&dir).restore_active_workspace(|id| {
            activated = Some(id.to_string());
            true
        });
        assert_eq!(restored.as_deref(), Some("ws-1"));
        assert_eq!(activated.as_deref(), Some("ws-1"));
        assert_eq!(manager.active_workspace_id().as_deref(), Some("ws-1"));
    }

    /// A recorded workspace that no longer exists restores with none active and
    /// is cleared from the stored session (tabs kept).
    #[test]
    fn restore_active_workspace_clears_missing() {
        let dir = TempDir::new().unwrap();
        let manager = test_manager(&dir);
        manager.save(with_active(Some("deleted"))).unwrap();

        assert_eq!(manager.restore_active_workspace(|_| false), None);
        let loaded = manager.load().unwrap().unwrap();
        assert_eq!(loaded.active_workspace_id, None);
        assert!(!loaded.tab_groups.is_empty());
    }

    #[test]
    fn restore_active_workspace_without_session_is_noop() {
        let dir = TempDir::new().unwrap();
        let called = std::cell::Cell::new(false);
        let restored = test_manager(&dir).restore_active_workspace(|_| {
            called.set(true);
            true
        });
        assert_eq!(restored, None);
        assert!(!called.get());
    }

    fn remap(changes: &[(&str, &str)]) -> ConnectionIdRemap {
        let changes: Vec<crate::connection::id_changes::ConnectionIdChange> = changes
            .iter()
            .map(|(o, n)| crate::connection::id_changes::ConnectionIdChange::new(*o, *n))
            .collect();
        ConnectionIdRemap::new(&changes)
    }

    fn tab(connection_ref: &str) -> crate::workspace::config::WorkspaceTabDef {
        crate::workspace::config::WorkspaceTabDef {
            connection_ref: Some(connection_ref.to_string()),
            inline_config: None,
            agent_ref: None,
            title: None,
            initial_command: None,
            pending_initial_command: None,
            inline_config_unconfirmed: false,
            ..Default::default()
        }
    }

    /// #3596: the stored session's tabs follow a folder rename, so a restart
    /// reopens the renamed connection instead of a dangling id.
    #[test]
    fn stored_session_tabs_follow_connection_id_changes() {
        let dir = TempDir::new().unwrap();
        let mgr = test_manager(&dir);
        let mut session = sample_session();
        session.tab_groups[0].layout = WorkspaceLayoutNode::Leaf {
            tabs: vec![tab("Work/a"), tab("other")],
            active_tab_index: None,
        };
        mgr.save(session).unwrap();

        assert!(mgr
            .follow_connection_id_changes(&remap(&[("Work/a", "Job/a")]))
            .unwrap());

        let loaded = test_manager(&dir).load().unwrap().unwrap();
        let WorkspaceLayoutNode::Leaf { tabs, .. } = &loaded.tab_groups[0].layout else {
            panic!("leaf expected");
        };
        assert_eq!(tabs[0].connection_ref.as_deref(), Some("Job/a"));
        assert_eq!(tabs[1].connection_ref.as_deref(), Some("other"));
    }

    #[test]
    fn following_id_changes_without_a_stored_session_or_match_writes_nothing() {
        let dir = TempDir::new().unwrap();
        let mgr = test_manager(&dir);
        assert!(!mgr
            .follow_connection_id_changes(&remap(&[("a", "b")]))
            .unwrap());
        assert!(!dir.path().join(FILE_NAME).exists());

        mgr.save(sample_session()).unwrap();
        let before = fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert!(!mgr
            .follow_connection_id_changes(&remap(&[("a", "b")]))
            .unwrap());
        assert_eq!(
            fs::read_to_string(dir.path().join(FILE_NAME)).unwrap(),
            before
        );
    }

    // ── On-disk byte-compatibility (ts-rs rollout, #3088) ──────────────────
    //
    // A `last-session.json` in the format this backend has always written must
    // load and re-save byte for byte (unknown keys included), so generating the
    // TS `LastSession` from this struct is invisible on disk.
    #[test]
    fn legacy_last_session_file_round_trips_byte_identical() {
        const LEGACY: &str = include_str!("testdata/last_session_legacy.json");
        let dir = TempDir::new().unwrap();
        let storage = create_test_storage(&dir);
        fs::write(dir.path().join(FILE_NAME), LEGACY).unwrap();
        let session = storage.load().unwrap().expect("session loads");
        assert_eq!(session.active_group_index, 1);
        assert_eq!(session.active_workspace_id.as_deref(), Some("ws-1"));
        storage.save(&session).unwrap();
        let saved = fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        assert_eq!(saved, LEGACY.trim_end());
    }
}
