//! Long-lived services behind a uniform trait.
//!
//! A [`Service`] is a long-lived, stateful thing with a lifecycle —
//! `start` / `stop` / `status` / `subscribe_events` — plus a
//! [`settings_schema`](Service::settings_schema) and
//! [`capabilities`](Service::capabilities), exactly like
//! [`ConnectionType`](crate::connection::ConnectionType). This is the twin of
//! the one-shot [`Tool`](crate::tool::Tool) abstraction: where a tool is
//! *invoked*, a service *runs*.
//!
//! Intended implementors (moved onto the trait in later phases, per the
//! stateless-UI concept #2139): the embedded HTTP/FTP/TFTP servers, SSH
//! tunnels, the HTTP monitor, and system monitors. This module lands the
//! substrate — the trait, a [`ServiceRegistry`] (twin of
//! [`ConnectionTypeRegistry`](crate::connection::ConnectionTypeRegistry)), and a
//! reusable [`EventChannel`] — so those services can be lifted onto it without
//! any behaviour change now.
//!
//! # Architecture
//!
//! The core crate defines only the trait and data types. Concrete services live
//! in the desktop (`src-tauri/`) and agent (`agent/`) crates, which register
//! their factories with a [`ServiceRegistry`] at startup. A service streams
//! status/stats through the core-owned [`EventChannel`] rather than a
//! host-specific emitter, so the same implementation runs on the desktop or an
//! agent.

pub mod registry;

pub use registry::{ServiceFactory, ServiceInfo, ServiceRegistry};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tokio::sync::broadcast;

use crate::connection::SettingsSchema;

/// Default capacity of a service's event broadcast channel.
///
/// A slow subscriber that lags past this many buffered events will observe a
/// [`broadcast::error::RecvError::Lagged`] on its next receive rather than
/// stalling the emitter — status/stats events are advisory, so dropping the
/// oldest is the right trade-off.
const EVENT_CHANNEL_CAPACITY: usize = 256;

/// Lifecycle state of a [`Service`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state", content = "detail")]
pub enum ServiceStatus {
    /// Not running.
    Stopped,
    /// A start is in progress.
    Starting,
    /// Running normally.
    Running,
    /// A stop is in progress.
    Stopping,
    /// Terminated abnormally; carries a human-readable reason.
    Failed(String),
}

/// A status/stats event emitted by a running service.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEvent {
    /// Discriminator for the payload shape, e.g. `"status"`, `"stats"`.
    pub kind: String,
    /// The serialized event body.
    pub payload: Value,
}

impl ServiceEvent {
    /// Build an event, serializing `payload` to JSON (degrading a serialization
    /// failure to `null` rather than panicking).
    pub fn new(kind: impl Into<String>, payload: impl Serialize) -> Self {
        Self {
            kind: kind.into(),
            payload: serde_json::to_value(payload).unwrap_or(Value::Null),
        }
    }
}

/// Receiver end of a service's event stream.
pub type ServiceEventReceiver = broadcast::Receiver<ServiceEvent>;

/// A multi-subscriber event channel a [`Service`] emits status/stats through.
///
/// Services embed one and expose it via
/// [`subscribe_events`](Service::subscribe_events). Emitting with no
/// subscribers is a no-op, so a service may emit freely regardless of whether
/// anyone is listening.
#[derive(Debug, Clone)]
pub struct EventChannel {
    sender: broadcast::Sender<ServiceEvent>,
}

impl EventChannel {
    /// Create a channel with the default capacity.
    pub fn new() -> Self {
        let (sender, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        Self { sender }
    }

    /// Emit an event to all current subscribers. No-op when there are none.
    pub fn emit(&self, event: ServiceEvent) {
        let _ = self.sender.send(event);
    }

    /// Subscribe to the event stream. Each call yields an independent receiver.
    pub fn subscribe(&self) -> ServiceEventReceiver {
        self.sender.subscribe()
    }

    /// Current number of active subscribers.
    pub fn subscriber_count(&self) -> usize {
        self.sender.receiver_count()
    }
}

impl Default for EventChannel {
    fn default() -> Self {
        Self::new()
    }
}

/// Drain a [`broadcast::Receiver`] to completion, invoking `on_event` for each
/// value received in order.
///
/// This centralizes the `Lagged`/`Closed` contract that every service event
/// bridge shares (DUP-021), so consumers no longer hand-roll the drain loop:
///
/// - **`Lagged`** — the receiver fell behind and the channel dropped the oldest
///   buffered values. Service status/stats events are advisory (see
///   `EVENT_CHANNEL_CAPACITY`), so the drain silently skips the gap and keeps
///   going; the lag count is not surfaced.
/// - **`Closed`** — all senders have been dropped, so no further value can
///   arrive and the drain terminates.
///
/// `on_event` runs synchronously for each value. The returned future resolves
/// only once the channel closes, so callers typically drive it from a spawned
/// task.
pub async fn drain_broadcast<T, F>(mut rx: broadcast::Receiver<T>, mut on_event: F)
where
    T: Clone,
    F: FnMut(T),
{
    use broadcast::error::RecvError;
    loop {
        match rx.recv().await {
            Ok(event) => on_event(event),
            // Advisory events: a lagging drain drops the oldest and keeps going.
            Err(RecvError::Lagged(_)) => continue,
            // All senders dropped — nothing more to receive.
            Err(RecvError::Closed) => break,
        }
    }
}

/// Capabilities declared by a service, for UI discovery and run-location routing.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceCapabilities {
    /// Whether the service takes configuration (a non-empty settings schema).
    pub configurable: bool,
    /// Whether the service emits events on its [`EventChannel`].
    pub emits_events: bool,
    /// Whether this service is permanently desktop-only and must never be
    /// offered an agent run-location.
    ///
    /// The permanent desktop-host set (per the stateless-UI concept's Open
    /// Design Decision #4): credentials/keychain, spawn rendezvous, local file
    /// watch, and OS-window management. The desktop run-location selector omits
    /// the "agent" option for any service that sets this.
    pub desktop_only: bool,
}

/// A long-lived, stateful service with a start/stop lifecycle.
///
/// # Lifecycle
///
/// 1. Create via [`ServiceRegistry::create`]
/// 2. Read metadata: [`service_id`](Self::service_id),
///    [`display_name`](Self::display_name),
///    [`settings_schema`](Self::settings_schema),
///    [`capabilities`](Self::capabilities)
/// 3. [`start`](Self::start) with a config JSON value
/// 4. Observe: [`status`](Self::status),
///    [`subscribe_events`](Self::subscribe_events)
/// 5. [`stop`](Self::stop)
#[async_trait]
pub trait Service: Send {
    /// Machine-readable identifier (e.g. `"http_server"`).
    fn service_id(&self) -> &str;

    /// Human-readable display name (e.g. `"HTTP server"`).
    fn display_name(&self) -> &str;

    /// Settings schema for dynamic UI form generation.
    fn settings_schema(&self) -> SettingsSchema;

    /// Capabilities of this service.
    fn capabilities(&self) -> ServiceCapabilities;

    /// Start the service using the provided config JSON.
    async fn start(&mut self, config: Value) -> Result<(), ServiceError>;

    /// Stop the service and release its resources.
    async fn stop(&mut self) -> Result<(), ServiceError>;

    /// Pause the service **in place**, suspending its work while keeping the
    /// instance alive so [`resume`](Self::resume) is instant and no re-listing
    /// is needed.
    ///
    /// The default is a no-op success, for services that have no pause concept
    /// (e.g. the embedded HTTP/FTP/TFTP servers, which are only ever
    /// started/stopped). A service like the HTTP monitor overrides it to suspend
    /// its poll loop's body without tearing the loop down.
    async fn pause(&mut self) -> Result<(), ServiceError> {
        Ok(())
    }

    /// Resume a service paused with [`pause`](Self::pause), in place. The default
    /// is a no-op success (see [`pause`](Self::pause)).
    async fn resume(&mut self) -> Result<(), ServiceError> {
        Ok(())
    }

    /// Current lifecycle state.
    fn status(&self) -> ServiceStatus;

    /// Subscribe to the service's status/stats event stream.
    fn subscribe_events(&self) -> ServiceEventReceiver;

    /// Read the service's access log (entries newer than `since`) plus its
    /// detailed statistics (PROD-034/036). `None` for a service that keeps no
    /// access log — the default; the embedded HTTP/FTP/TFTP servers override
    /// it. Lets a host that holds services as `dyn Service` (the agent, #3453)
    /// reach the log without downcasting.
    #[cfg(feature = "embedded-servers")]
    fn access_activity(
        &self,
        _since: Option<u64>,
    ) -> Option<crate::embedded_servers::activity::ActivitySnapshot> {
        None
    }

    /// Clear the service's access log and its counters. Returns whether the
    /// service keeps a log at all (`false` by default, see
    /// [`access_activity`](Self::access_activity)).
    #[cfg(feature = "embedded-servers")]
    fn clear_access_activity(&self) -> bool {
        false
    }

    /// The address the service's listening socket actually bound, when it
    /// hosts one and can observe it (`None` by default).
    ///
    /// Lets a host holding the service as `dyn Service` learn the OS-assigned
    /// port of a server started on port `0`, instead of reserving a port by
    /// binding and dropping it first — a race under a parallel test suite
    /// (#3533).
    fn local_addr(&self) -> Option<std::net::SocketAddr> {
        None
    }
}

/// Errors from a [`Service`] lifecycle operation.
#[derive(Error, Debug)]
pub enum ServiceError {
    /// The config JSON was invalid for this service.
    #[error("Invalid service configuration: {0}")]
    InvalidConfig(String),

    /// The service failed to start.
    #[error("Service failed to start: {0}")]
    StartFailed(String),

    /// The service failed to stop cleanly.
    #[error("Service failed to stop: {0}")]
    StopFailed(String),

    /// No service with the requested id is registered.
    #[error("Unknown service: {0}")]
    Unknown(String),

    /// The start was cancelled before it completed, by a stop or by a newer
    /// start of the same instance (#7429). Nothing runs because of it.
    #[error("Service start cancelled: {0}")]
    Cancelled(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn _assert_object_safe(_: &dyn Service) {}
    fn _assert_send<T: Send>() {}

    #[test]
    fn service_is_send() {
        _assert_send::<Box<dyn Service>>();
    }

    #[test]
    fn service_status_serde_roundtrip() {
        let running = serde_json::to_value(ServiceStatus::Running).unwrap();
        assert_eq!(running["state"], "running");
        let failed = serde_json::to_value(ServiceStatus::Failed("boom".into())).unwrap();
        assert_eq!(failed["state"], "failed");
        assert_eq!(failed["detail"], "boom");

        let back: ServiceStatus = serde_json::from_value(failed).unwrap();
        assert_eq!(back, ServiceStatus::Failed("boom".into()));
    }

    #[tokio::test]
    async fn event_channel_delivers_to_subscribers() {
        let channel = EventChannel::new();
        // Emitting with no subscribers is a no-op.
        assert_eq!(channel.subscriber_count(), 0);
        channel.emit(ServiceEvent::new(
            "status",
            serde_json::json!({ "up": true }),
        ));

        let mut rx = channel.subscribe();
        assert_eq!(channel.subscriber_count(), 1);
        channel.emit(ServiceEvent::new(
            "stats",
            serde_json::json!({ "requests": 5 }),
        ));

        let event = rx.recv().await.expect("event must arrive");
        assert_eq!(event.kind, "stats");
        assert_eq!(event.payload["requests"], 5);
    }

    #[tokio::test]
    async fn drain_broadcast_forwards_events_in_order() {
        let (tx, rx) = broadcast::channel::<u32>(8);
        tx.send(1).unwrap();
        tx.send(2).unwrap();
        tx.send(3).unwrap();
        drop(tx); // closing lets the drain terminate after the buffered values.

        let mut received = Vec::new();
        drain_broadcast(rx, |v| received.push(v)).await;
        assert_eq!(received, vec![1, 2, 3]);
    }

    #[tokio::test]
    async fn drain_broadcast_skips_lagged_and_continues() {
        // Capacity 2 with 5 values queued forces the receiver to lag: its next
        // recv sees `Lagged(3)`, then the 2 retained values (3, 4) survive.
        let (tx, rx) = broadcast::channel::<u32>(2);
        for i in 0..5 {
            let _ = tx.send(i);
        }
        drop(tx); // buffered survivors still drain, then Closed terminates.

        let mut received = Vec::new();
        drain_broadcast(rx, |v| received.push(v)).await;
        // 0,1,2 were dropped (surfaced as Lagged and skipped); the drain kept going.
        assert_eq!(received, vec![3, 4]);
    }

    #[tokio::test]
    async fn drain_broadcast_terminates_on_close() {
        let (tx, rx) = broadcast::channel::<u32>(4);
        drop(tx); // no senders left -> Closed on first recv.

        let mut count = 0usize;
        drain_broadcast(rx, |_v| count += 1).await;
        assert_eq!(count, 0, "closed channel yields no events and terminates");
    }

    #[test]
    fn service_capabilities_camel_case() {
        let caps = ServiceCapabilities {
            configurable: true,
            emits_events: true,
            desktop_only: false,
        };
        let json = serde_json::to_value(&caps).unwrap();
        assert!(json.as_object().unwrap().contains_key("emitsEvents"));
        assert!(json.as_object().unwrap().contains_key("desktopOnly"));
    }
}
