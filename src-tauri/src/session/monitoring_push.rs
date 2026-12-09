//! The session-monitoring push loop: forwards one monitoring subscription's
//! stats samples and status transitions to the caller's fold callbacks.
//!
//! Split out of [`monitoring_controller`](super::monitoring_controller) so the
//! loop is unit-testable without a Tauri app: the controller passes callbacks
//! that fold into the shared `SystemMonitorStore`.

use termihub_core::monitoring::{
    MonitorStatusReceiver, MonitorStatusUpdate, MonitoringSubscription, SystemStats,
};

/// Receive from an optional status receiver for use inside `tokio::select!`.
///
/// When the receiver is `None`, the future never resolves (`pending`), so the
/// select arm is inert and the other arm drives the loop. This lets the status
/// arm be disabled after its channel closes without spinning on repeated
/// `None`s.
async fn recv_optional(rx: &mut Option<MonitorStatusReceiver>) -> Option<MonitorStatusUpdate> {
    match rx.as_mut() {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

/// Forward `subscription` until its stats channel closes (the collector loop
/// ended): each sample goes to `on_stats`, each status transition to
/// `on_status`. Status updates already queued when stats close are folded
/// before returning, so the collector's final status is never lost (#7032).
pub(super) async fn forward_subscription(
    subscription: MonitoringSubscription,
    mut on_stats: impl FnMut(SystemStats),
    mut on_status: impl FnMut(MonitorStatusUpdate),
) {
    let mut stats_rx = subscription.stats;
    // `Option` so a closed status channel stops being polled instead of
    // spinning the select loop hot on repeated `None` (the agent path
    // sends a single `Live` then drops its status sender).
    let mut status_rx = Some(subscription.status);
    loop {
        tokio::select! {
            stats = stats_rx.recv() => {
                match stats {
                    Some(stats) => on_stats(stats),
                    // Stats channel closed: the collector loop ended. It sends
                    // its last status (e.g. Offline/unsupported) before it
                    // closes stats, and `select!` may pick this arm first:
                    // fold what is queued, or the status bar waits forever
                    // (#7032).
                    None => {
                        if let Some(rx) = status_rx.as_mut() {
                            while let Ok(update) = rx.try_recv() {
                                on_status(update);
                            }
                        }
                        break;
                    }
                }
            }
            status = recv_optional(&mut status_rx) => {
                match status {
                    Some(update) => on_status(update),
                    // Status channel closed: stop polling it, keep
                    // forwarding stats. Only a closed stats channel ends
                    // the task.
                    None => status_rx = None,
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "monitoring_push_tests.rs"]
mod tests;
