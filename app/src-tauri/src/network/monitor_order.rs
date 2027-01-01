//! The user's order of the HTTP monitors (#7977).
//!
//! The monitors are listed from two maps (this computer's and the agents'),
//! whose order is random. Their configs are persisted in `http-monitors.json`
//! in a stable order, so that order is the user's order: a new monitor is
//! appended, a reorder rewrites the file in the order the user made (through
//! the shared `reorder_by_ids`, #7906), and the list is sorted by it.

use super::http_monitor::{HttpMonitorConfig, HttpMonitorState};
use super::{http_monitor_storage, NetworkManager};
use crate::utils::errors::TerminalError;
use crate::utils::reorder::reorder_by_ids;

impl NetworkManager {
    /// Persist `configs` and remember their order as the list's order.
    pub(super) fn save_monitor_configs(
        &self,
        configs: &[HttpMonitorConfig],
    ) -> Result<(), TerminalError> {
        http_monitor_storage::save_http_monitors(&self.config_dir, configs)
            .map_err(|e| TerminalError::InternalError(e.to_string()))?;
        self.remember_monitor_order(configs);
        Ok(())
    }

    /// Remember the order of the persisted `configs` as the list's order.
    pub(super) fn remember_monitor_order(&self, configs: &[HttpMonitorConfig]) {
        if let Ok(mut order) = self.monitor_order.lock() {
            *order = configs.iter().map(|c| c.id.clone()).collect();
        }
        self.remember_monitor_folders(configs);
    }

    /// Sort `states` in the user's order. A monitor that is not persisted
    /// (none should be) goes after the others, by id, so the order is stable.
    pub(super) fn sort_in_monitor_order(&self, states: &mut [HttpMonitorState]) {
        let order = self
            .monitor_order
            .lock()
            .map(|o| o.clone())
            .unwrap_or_default();
        states.sort_by(|a, b| {
            let rank = |s: &HttpMonitorState| {
                order
                    .iter()
                    .position(|id| *id == s.config.id)
                    .unwrap_or(order.len())
            };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| a.config.id.cmp(&b.config.id))
        });
    }

    /// Put the monitors in the given id order, the user's order in the
    /// sidebar (#7977), and persist it. Unknown ids are skipped; a monitor the
    /// order does not name keeps its place after the named ones.
    pub fn reorder_http_monitors(&self, ids: &[String]) -> Result<(), TerminalError> {
        {
            let _writing = self.lock_monitor_store();
            let mut configs = self.load_persisted_monitor_configs();
            if !reorder_by_ids(&mut configs, ids, |c| c.id.as_str()) {
                return Ok(());
            }
            self.save_monitor_configs(&configs)?;
        }
        self.announce_monitors();
        Ok(())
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

    fn listed(mgr: &NetworkManager) -> Vec<String> {
        mgr.list_http_monitors()
            .into_iter()
            .map(|s| s.config.id)
            .collect()
    }

    #[test]
    fn lists_the_monitors_in_the_order_they_were_added() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let ids: Vec<String> = (0..5)
            .map(|i| add(&mgr, &format!("https://example.com/{i}")))
            .collect();
        assert_eq!(listed(&mgr), ids);
    }

    #[test]
    fn reorder_lists_and_persists_the_new_order() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        let b = add(&mgr, "https://b.example.com");
        let c = add(&mgr, "https://c.example.com");

        mgr.reorder_http_monitors(&[c.clone(), a.clone(), b.clone()])
            .expect("reorder");

        assert_eq!(listed(&mgr), vec![c.clone(), a.clone(), b.clone()]);
        // It survives a restart: the file holds the new order.
        let stored: Vec<String> = http_monitor_storage::load_http_monitors(dir.path())
            .expect("load")
            .into_iter()
            .map(|c| c.id)
            .collect();
        assert_eq!(stored, vec![c, a, b]);
    }

    #[test]
    fn reorder_skips_unknown_ids_and_keeps_unnamed_monitors_at_the_end() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        let b = add(&mgr, "https://b.example.com");
        let c = add(&mgr, "https://c.example.com");

        mgr.reorder_http_monitors(&["gone".to_string(), c.clone()])
            .expect("reorder");

        assert_eq!(listed(&mgr), vec![c, a, b]);
    }

    #[test]
    fn a_new_monitor_goes_after_a_reordered_list() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        let b = add(&mgr, "https://b.example.com");
        mgr.reorder_http_monitors(&[b.clone(), a.clone()])
            .expect("reorder");

        let c = add(&mgr, "https://c.example.com");

        assert_eq!(listed(&mgr), vec![b, a, c]);
    }

    #[test]
    fn the_order_is_read_back_on_launch() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let mgr = manager_in(dir.path());
        let a = add(&mgr, "https://a.example.com");
        let b = add(&mgr, "https://b.example.com");
        mgr.reorder_http_monitors(&[b.clone(), a.clone()])
            .expect("reorder");

        let reopened = manager_in(dir.path());
        let configs = http_monitor_storage::load_http_monitors(dir.path()).expect("load");
        reopened.remember_monitor_order(&configs);
        for config in configs {
            reopened.load_http_monitor_stopped(config);
        }

        assert_eq!(listed(&reopened), vec![b, a]);
    }
}
