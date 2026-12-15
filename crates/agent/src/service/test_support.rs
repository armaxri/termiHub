//! A service whose start blocks until the test lets it finish (#7429).
//!
//! The real services start in milliseconds, so the registry's handling of a
//! slow start (a port forward waiting on an unreachable target's connect
//! timeout) cannot be shown with them. [`GatedService`] parks in `start` until
//! [`GateProbe::release`] fires and counts its starts and stops, so a test can
//! hold a start in flight for as long as it likes.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::Value;
use termihub_core::connection::SettingsSchema;
use termihub_core::service::{
    EventChannel, Service, ServiceCapabilities, ServiceError, ServiceEventReceiver,
    ServiceRegistry, ServiceStatus,
};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use super::AgentServiceRegistry;

/// Service type id of [`GatedService`].
pub(crate) const GATED_SERVICE_ID: &str = "gated_test_service";

/// Shared between a test and every [`GatedService`] its registry creates.
#[derive(Default)]
pub(crate) struct GateProbe {
    /// Fired by the test to let every parked `start` finish.
    release: CancellationToken,
    /// Notified each time a `start` begins parking.
    entered: Notify,
    starts: AtomicUsize,
    stops: AtomicUsize,
}

impl GateProbe {
    /// Let every parked and future `start` finish.
    pub(crate) fn release(&self) {
        self.release.cancel();
    }

    /// Wait until a `start` is parked in the gate.
    pub(crate) async fn wait_entered(&self) {
        self.entered.notified().await;
    }

    /// Number of `start` calls so far.
    pub(crate) fn starts(&self) -> usize {
        self.starts.load(Ordering::SeqCst)
    }

    /// Number of `stop` calls so far.
    pub(crate) fn stops(&self) -> usize {
        self.stops.load(Ordering::SeqCst)
    }
}

/// A service whose `start` parks until its [`GateProbe`] is released.
struct GatedService {
    probe: Arc<GateProbe>,
    status: ServiceStatus,
    events: EventChannel,
}

#[async_trait]
impl Service for GatedService {
    fn service_id(&self) -> &str {
        GATED_SERVICE_ID
    }
    fn display_name(&self) -> &str {
        "Gated test service"
    }
    fn settings_schema(&self) -> SettingsSchema {
        SettingsSchema { groups: vec![] }
    }
    fn capabilities(&self) -> ServiceCapabilities {
        ServiceCapabilities {
            configurable: false,
            emits_events: false,
            desktop_only: false,
        }
    }
    async fn start(&mut self, _config: Value) -> Result<(), ServiceError> {
        self.probe.starts.fetch_add(1, Ordering::SeqCst);
        self.status = ServiceStatus::Starting;
        self.probe.entered.notify_one();
        self.probe.release.cancelled().await;
        self.status = ServiceStatus::Running;
        Ok(())
    }
    async fn stop(&mut self) -> Result<(), ServiceError> {
        self.probe.stops.fetch_add(1, Ordering::SeqCst);
        self.status = ServiceStatus::Stopped;
        Ok(())
    }
    fn status(&self) -> ServiceStatus {
        self.status.clone()
    }
    fn subscribe_events(&self) -> ServiceEventReceiver {
        self.events.subscribe()
    }
}

/// A registry hosting the built-in services plus [`GatedService`], and the
/// probe that drives the gated starts.
pub(crate) fn gated_registry() -> (AgentServiceRegistry, Arc<GateProbe>) {
    let probe = Arc::new(GateProbe::default());
    let mut factories = termihub_core::embedded_servers::build_service_registry();
    register_gated(&mut factories, &probe);
    (AgentServiceRegistry::new(factories), probe)
}

fn register_gated(factories: &mut ServiceRegistry, probe: &Arc<GateProbe>) {
    let probe = Arc::clone(probe);
    factories.register(
        GATED_SERVICE_ID,
        "Gated test service",
        "clock",
        Box::new(move || {
            Box::new(GatedService {
                probe: Arc::clone(&probe),
                status: ServiceStatus::Stopped,
                events: EventChannel::new(),
            })
        }),
    );
}
