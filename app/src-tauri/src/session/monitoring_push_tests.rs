//! Tests for the monitoring push loop (#7032).

use super::forward_subscription;
use termihub_core::monitoring::{
    MonitorStatus, MonitorStatusReason, MonitorStatusUpdate, MonitoringSubscription,
};

/// A collector that ends on its own sends its last status, then closes its
/// stats channel — as the SSH loop does on an unsupported host: `Offline`
/// with reason `Unsupported`, then `break`. Both channels are ready when the
/// push loop next polls, and that last status must still reach the store;
/// dropped, the status bar showed "Waiting for stats…" forever (#7032).
///
/// `tokio::select!` picks a ready branch at random, so one round would catch
/// the bug only about half the time: run many rounds.
#[tokio::test]
async fn the_final_status_is_folded_even_when_stats_close_with_it() {
    for round in 0..64 {
        let (stats_tx, stats_rx) = tokio::sync::mpsc::channel(4);
        let (status_tx, status_rx) = tokio::sync::mpsc::channel(4);
        let last = MonitorStatusUpdate::with_reason(
            MonitorStatus::Offline,
            Some(MonitorStatusReason::Unsupported),
        );
        status_tx.send(last).await.expect("send status");
        drop(stats_tx);

        let mut folded = Vec::new();
        forward_subscription(
            MonitoringSubscription {
                stats: stats_rx,
                status: status_rx,
            },
            |_| {},
            |update| folded.push(update),
        )
        .await;
        drop(status_tx);

        assert_eq!(
            folded,
            vec![last],
            "round {round}: the final status was lost"
        );
    }
}
