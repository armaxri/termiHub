//! What a running tunnel was started with (#6774).
//!
//! A save while a tunnel runs applies when it restarts: the listener keeps the
//! port and the route it was started with. The row must show what runs, not
//! what is saved, and say when the two differ. A reconnect reads the saved
//! config again, so it is also where waiting changes apply by themselves; it
//! says so in the tunnel's Activity.

use std::collections::HashMap;
use std::sync::Mutex;

use termihub_core::util::service_host::listen_address;

use super::config::{TunnelConfig, TunnelState, TunnelStatus, TunnelType};
use crate::connection::id_changes::ConnectionIdRemap;

/// The part of a tunnel's config that its running forward uses.
#[derive(Debug, Clone, PartialEq)]
pub struct AppliedTunnel {
    tunnel_type: TunnelType,
    ssh_connection_id: String,
}

impl AppliedTunnel {
    /// What `config` starts.
    pub fn of(config: &TunnelConfig) -> Self {
        Self {
            tunnel_type: config.tunnel_type.clone(),
            ssh_connection_id: config.ssh_connection_id.clone(),
        }
    }

    /// Whether `saved` would forward otherwise: it applies when it restarts.
    /// Its name, description and start options do not count.
    pub fn differs_from(&self, saved: &TunnelConfig) -> bool {
        *self != Self::of(saved)
    }

    /// Where it listens: on this computer (or its agent) for `-L`/`-D`, on the
    /// SSH server for `-R`. `bound_port` is the port the listener really bound
    /// when it is known (the OS picks one for port `0`).
    pub fn listen_address(&self, bound_port: Option<u16>) -> String {
        let (host, port) = match &self.tunnel_type {
            TunnelType::Local(c) => (&c.local_host, c.local_port),
            TunnelType::Dynamic(c) => (&c.local_host, c.local_port),
            TunnelType::Remote(c) => (&c.remote_host, c.remote_port),
        };
        listen_address(host, bound_port.unwrap_or(port))
    }

    /// The Activity line of a reconnect that took up the changes saved since
    /// `self`, as `now`; `None` when nothing changed.
    pub fn reconnect_note(&self, now: &AppliedTunnel) -> Option<String> {
        if self == now {
            return None;
        }
        let address = now.listen_address(None);
        Some(if self.listen_address(None) == address {
            "Reconnected with your saved changes.".to_string()
        } else {
            format!("Reconnected with your saved changes (now on {address}).")
        })
    }
}

/// What each running tunnel was started with, by tunnel id. Kept from a start
/// until the tunnel stops, across its reconnects.
#[derive(Default)]
pub struct AppliedTunnels {
    inner: Mutex<HashMap<String, AppliedTunnel>>,
}

impl AppliedTunnels {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, AppliedTunnel>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `config` runs now. Returns what ran before, if anything.
    pub fn started(&self, config: &TunnelConfig) -> Option<AppliedTunnel> {
        self.lock()
            .insert(config.id.clone(), AppliedTunnel::of(config))
    }

    /// `tunnel_id` no longer runs.
    pub fn stopped(&self, tunnel_id: &str) {
        self.lock().remove(tunnel_id);
    }

    /// What `tunnel_id` runs with, if it was started by this app run.
    pub fn get(&self, tunnel_id: &str) -> Option<AppliedTunnel> {
        self.lock().get(tunnel_id).cloned()
    }

    /// Follow renamed SSH connections (#3596): a rename changes no route.
    pub fn follow_connection_id_changes(&self, remap: &ConnectionIdRemap) {
        remap.apply_all(
            self.lock()
                .values_mut()
                .map(|applied| &mut applied.ssh_connection_id),
        );
    }

    /// Fill in what `state` of saved `config` runs with (#6774): where it
    /// listens, when no agent said so, and whether saved changes wait for a
    /// restart. `bound_port` is what a forwarder on this computer bound.
    pub fn describe(
        &self,
        config: &TunnelConfig,
        state: &mut TunnelState,
        bound_port: Option<u16>,
    ) {
        if state.status != TunnelStatus::Connected {
            return;
        }
        let Some(applied) = self.get(&config.id) else {
            return;
        };
        if state.bound_address.is_none() {
            state.bound_address = Some(applied.listen_address(bound_port));
        }
        state.restart_pending = applied.differs_from(config);
    }
}

#[cfg(test)]
#[path = "applied_tests.rs"]
mod tests;
