//! The folders of the Monitors list (#9935), the one folder tree's: the
//! stored half of the folders Services, Automations and Workspaces have.
//!
//! The folders are stored in `http-monitors.json` beside the monitors, and
//! each monitor names its folder in `folderId`. The rules (nesting, sibling
//! names, what a deleted folder's monitors do) are the shared
//! [`list_folders`] ones. A monitor's running state keeps the config it was
//! started with, so the list takes each monitor's folder from what is stored.

use std::collections::HashMap;

use termihub_core::util::list_folders::{self, ListFolder};

use super::http_monitor::{HttpMonitorConfig, HttpMonitorState};
use super::http_monitor_storage::{self, HttpMonitorStore};
use super::NetworkManager;
use crate::utils::errors::TerminalError;

impl NetworkManager {
    /// Remember each persisted monitor's folder, for the list.
    pub(super) fn remember_monitor_folders(&self, configs: &[HttpMonitorConfig]) {
        if let Ok(mut folders) = self.monitor_folders.lock() {
            *folders = configs
                .iter()
                .filter_map(|c| c.folder_id.clone().map(|f| (c.id.clone(), f)))
                .collect::<HashMap<_, _>>();
        }
    }

    /// Put each listed monitor in the folder it is stored in.
    pub(super) fn place_in_folders(&self, states: &mut [HttpMonitorState]) {
        let folders = self
            .monitor_folders
            .lock()
            .map(|f| f.clone())
            .unwrap_or_default();
        for state in states {
            state.config.folder_id = folders.get(&state.config.id).cloned();
        }
    }

    /// The stored monitors and folders, whatever a hand-edited file holds.
    pub(super) fn load_monitor_store(&self) -> HttpMonitorStore {
        http_monitor_storage::load_http_monitor_store(&self.config_dir).unwrap_or_else(|e| {
            tracing::error!("Failed to load persisted HTTP monitors: {e}");
            HttpMonitorStore::default()
        })
    }

    /// Change the stored monitors and folders; store and announce it when
    /// `change` says something changed. Its error is told in words.
    fn change_monitor_store(
        &self,
        change: impl FnOnce(&mut HttpMonitorStore) -> Result<bool, String>,
    ) -> Result<(), TerminalError> {
        {
            let _writing = self.lock_monitor_store();
            let mut store = self.load_monitor_store();
            if !change(&mut store).map_err(TerminalError::InternalError)? {
                return Ok(());
            }
            http_monitor_storage::save_http_monitor_store(&self.config_dir, &store)
                .map_err(|e| TerminalError::InternalError(e.to_string()))?;
            self.remember_monitor_order(&store.monitors);
        }
        self.announce_monitors();
        Ok(())
    }

    /// The Monitors folders, in sibling order (#9935).
    pub fn http_monitor_folders(&self) -> Vec<ListFolder> {
        self.load_monitor_store().folders
    }

    /// Store the whole folder list (create, rename, move, sort, open/close).
    /// A list that does not hold together is refused; a monitor whose folder
    /// is no longer in it moves to the top level.
    pub fn save_http_monitor_folders(&self, folders: Vec<ListFolder>) -> Result<(), TerminalError> {
        self.change_monitor_store(|store| {
            list_folders::replace_folders(&mut store.folders, &mut store.monitors, folders)
                .map(|()| true)
        })
    }

    /// Delete a folder; its monitors and subfolders move to its parent.
    pub fn delete_http_monitor_folder(&self, folder_id: &str) -> Result<(), TerminalError> {
        self.change_monitor_store(|store| {
            list_folders::delete_folder(&mut store.folders, &mut store.monitors, folder_id)
                .map(|()| true)
        })
    }

    /// Put monitors into a folder; `None` is the top level.
    pub fn move_http_monitors_to_folder(
        &self,
        ids: &[String],
        folder_id: Option<&str>,
    ) -> Result<(), TerminalError> {
        self.change_monitor_store(|store| {
            list_folders::move_to_folder(&store.folders, &mut store.monitors, ids, folder_id)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::http_monitor::HttpMonitorService;

    fn manager_in(dir: &std::path::Path) -> NetworkManager {
        let mut mgr = NetworkManager::new();
        mgr.config_dir = dir.to_path_buf();
        mgr
    }

    /// Persist a monitor checking `url` and list it (stopped, as on launch).
    fn add(mgr: &NetworkManager, url: &str) -> String {
        let config = HttpMonitorConfig::new(url.into(), 30_000, "GET".into(), 200, 5_000);
        let id = config.id.clone();
        mgr.persist_monitor_config(config.clone()).expect("persist");
        mgr.http_monitors
            .lock()
            .expect("lock")
            .insert(id.clone(), HttpMonitorService::stopped_with(config));
        id
    }

    fn folder(id: &str, name: &str) -> ListFolder {
        ListFolder {
            id: id.into(),
            name: name.into(),
            parent_id: None,
            is_expanded: true,
            extra: serde_json::Map::new(),
        }
    }

    fn folder_of(mgr: &NetworkManager, id: &str) -> Option<String> {
        mgr.list_http_monitors()
            .into_iter()
            .find(|s| s.config.id == id)
            .and_then(|s| s.config.folder_id)
    }

    #[test]
    fn a_monitor_moves_into_a_folder_and_back_and_the_list_says_so() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        let b = add(&mgr, "https://b.example.com");
        mgr.save_http_monitor_folders(vec![folder("prod", "Prod")])
            .expect("save folders");

        mgr.move_http_monitors_to_folder(&[a.clone(), b.clone()], Some("prod"))
            .expect("move");
        assert_eq!(folder_of(&mgr, &a).as_deref(), Some("prod"));
        assert_eq!(folder_of(&mgr, &b).as_deref(), Some("prod"));
        assert_eq!(mgr.http_monitor_folders(), vec![folder("prod", "Prod")]);

        mgr.move_http_monitors_to_folder(std::slice::from_ref(&a), None)
            .expect("move back");
        assert_eq!(folder_of(&mgr, &a), None);
    }

    #[test]
    fn moving_into_an_unknown_folder_is_refused() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        assert!(mgr
            .move_http_monitors_to_folder(&[a], Some("gone"))
            .is_err());
    }

    #[test]
    fn deleting_a_folder_keeps_its_monitors_at_its_parent() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        mgr.save_http_monitor_folders(vec![folder("prod", "Prod")])
            .expect("save folders");
        mgr.move_http_monitors_to_folder(std::slice::from_ref(&a), Some("prod"))
            .expect("move");

        mgr.delete_http_monitor_folder("prod").expect("delete");

        assert!(mgr.http_monitor_folders().is_empty());
        assert_eq!(folder_of(&mgr, &a), None);
        assert_eq!(mgr.list_http_monitors().len(), 1);
    }

    #[test]
    fn an_edit_keeps_the_monitors_folder() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        mgr.save_http_monitor_folders(vec![folder("prod", "Prod")])
            .expect("save folders");
        mgr.move_http_monitors_to_folder(std::slice::from_ref(&a), Some("prod"))
            .expect("move");

        // The form's save carries no folder: the stored one stays.
        let mut edited = HttpMonitorConfig::new(
            "https://a.example.com/health".into(),
            30_000,
            "GET".into(),
            200,
            5_000,
        );
        edited.id = a.clone();
        mgr.persist_monitor_config(edited).expect("persist");

        assert_eq!(folder_of(&mgr, &a).as_deref(), Some("prod"));
        let stored = mgr.load_persisted_monitor_configs();
        assert_eq!(stored[0].folder_id.as_deref(), Some("prod"));
        assert_eq!(stored[0].url, "https://a.example.com/health");
    }

    #[test]
    fn a_folder_list_that_does_not_hold_together_is_refused() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let twins = vec![folder("a", "Prod"), folder("b", "Prod")];
        assert!(mgr.save_http_monitor_folders(twins).is_err());
        assert!(mgr.http_monitor_folders().is_empty());
    }

    #[test]
    fn the_folders_are_read_back_on_launch() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        mgr.save_http_monitor_folders(vec![folder("prod", "Prod")])
            .expect("save folders");
        mgr.move_http_monitors_to_folder(std::slice::from_ref(&a), Some("prod"))
            .expect("move");

        let reopened = manager_in(dir.path());
        let configs = http_monitor_storage::load_http_monitors(dir.path()).expect("load");
        reopened.remember_monitor_order(&configs);
        for config in configs {
            reopened.load_http_monitor_stopped(config);
        }

        assert_eq!(folder_of(&reopened, &a).as_deref(), Some("prod"));
        assert_eq!(
            reopened.http_monitor_folders(),
            vec![folder("prod", "Prod")]
        );
    }
}
