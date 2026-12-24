//! Editing a saved HTTP monitor in place (#6343).
//!
//! A monitor keeps its id when it is edited, so its recorded check history
//! (keyed by id) and its row stay; only its settings change. One that was
//! running is stopped and started again with the new settings, where its
//! (possibly new) run location says: this computer or an agent.

use super::http_monitor::HttpMonitorConfig;
use super::{host_of, NetworkManager};
use crate::run_location::{Locality, RunLocation};
use crate::utils::errors::TerminalError;
use termihub_core::util::quote_name::quote_name;
use termihub_core::util::service_host::HostChoice;

impl NetworkManager {
    /// Replace the settings of the saved monitor `monitor_id` with `config`
    /// (its own id is ignored), keeping the id and its check history.
    ///
    /// `run_location` is stored with it, as on start (#6039). A monitor that
    /// was running is restarted with the new settings; a stopped one stays
    /// stopped. Restarting refuses a URL another running monitor already
    /// checks. Blocking while it reaches an agent: the command runs it
    /// off the main thread (#6052).
    pub fn update_http_monitor(
        &self,
        monitor_id: &str,
        mut config: HttpMonitorConfig,
        run_location: RunLocation,
    ) -> Result<(), TerminalError> {
        let current = self
            .list_http_monitors()
            .into_iter()
            .find(|state| state.config.id == monitor_id)
            .ok_or_else(|| {
                TerminalError::NotFound(format!(
                    "monitor {monitor_id}",
                    monitor_id = quote_name(&monitor_id)
                ))
            })?;
        let was_running = current.running;
        if was_running {
            let other = self
                .active_monitor_id_for_url(&config.url)
                .filter(|id| id != monitor_id);
            if other.is_some() {
                return Err(TerminalError::NetworkError(format!(
                    "Another monitor already checks {}.",
                    config.url
                )));
            }
        }
        self.run_location
            .resolve(monitor_id, Locality::LocalOrAgent, &run_location)
            .map_err(|e| TerminalError::NetworkError(e.to_string()))?;
        config.id = monitor_id.to_string();
        config.host = host_of(&run_location);

        if was_running {
            self.stop_http_monitor(monitor_id)?;
        }
        self.persist_monitor_config(config.clone())?;
        self.relist_http_monitor(config);
        if was_running {
            self.resume_http_monitor(monitor_id)?;
        }
        self.announce_monitors();
        Ok(())
    }

    /// List the (stopped) monitor of `config` where its host says, replacing
    /// its old entry: on this computer its service takes the new settings in
    /// place (so its event bridge stays); on an agent it is listed there.
    fn relist_http_monitor(&self, config: HttpMonitorConfig) {
        let id = config.id.clone();
        if config.host.choice() == HostChoice::ThisComputer {
            self.agent_monitors.forget(&id);
            if let Ok(mut monitors) = self.http_monitors.lock() {
                if let Some(service) = monitors.get_mut(&id) {
                    service.set_config(config);
                    return;
                }
            }
            self.load_http_monitor_stopped(config);
            return;
        }
        if let Ok(mut monitors) = self.http_monitors.lock() {
            if let Some(mut service) = monitors.remove(&id) {
                service.shutdown();
            }
        }
        self.agent_monitors.clear_refusal(&id);
        self.agent_monitors.list(config);
    }
}

#[cfg(test)]
#[path = "monitor_update_tests.rs"]
mod tests;
