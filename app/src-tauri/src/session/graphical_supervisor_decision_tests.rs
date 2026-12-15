//! The supervisor's retry classification for failures that wait on the user
//! (#6756): a certificate rejected in the trust prompt during auto-reconnect
//! (`host_key_untrusted`), or a server asking for input nobody typed
//! (`interaction_required`), ends auto-reconnect at once. The session rests in
//! `ConnectFailed` with the typed code, which the overlay renders as the
//! Review certificate screen — the same screen as on a first connect, and the
//! RDP twin of a rejected SSH host key (#5185).

use super::*;

use crate::utils::errors::IpcErrorCode;

/// The resting `ConnectFailed` with `code` after exactly one re-dial.
async fn assert_stops_after_one_redial(h: &Harness, code: IpcErrorCode) {
    wait_until("connect failed", || {
        last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 2, "one re-dial for the drop, none after");
    assert_eq!(
        h.sink.tail(3),
        vec![
            (GraphicalState::Reconnecting, 1),
            (GraphicalState::ConnectFailed, 1),
        ]
    );
    let last = h.sink.last().expect("a resting state");
    assert_eq!(last.code, Some(code));
    assert_eq!(last.message.as_deref(), Some(TYPED_DETAIL));
}

#[tokio::test(start_paused = true)]
async fn certificate_rejected_on_async_redial_stops_auto_reconnect() {
    // The RDP shape: the re-dial's `connect()` returns, then the user rejects
    // the changed certificate and the sidecar ends with the typed kind.
    let rejected = || Dial::OkThenFail(Fatal::Typed(ConnectFailureKind::HostKeyUntrusted));
    let h = open(serde_json::json!({}), dials(3, rejected)).await;
    h.ctl.drop_stream();
    assert_stops_after_one_redial(&h, IpcErrorCode::HostKeyUntrusted).await;
}

#[tokio::test(start_paused = true)]
async fn certificate_rejected_on_sync_redial_stops_auto_reconnect() {
    // A backend that reports the rejection from `connect()` itself.
    let rejected = || {
        Dial::Err(SessionError::classified(
            ConnectFailureKind::HostKeyUntrusted,
            TYPED_DETAIL,
        ))
    };
    let h = open(serde_json::json!({}), dials(3, rejected)).await;
    h.ctl.drop_stream();
    assert_stops_after_one_redial(&h, IpcErrorCode::HostKeyUntrusted).await;
}

#[tokio::test(start_paused = true)]
async fn interaction_required_on_redial_stops_auto_reconnect() {
    let asks = || Dial::OkThenFail(Fatal::Typed(ConnectFailureKind::InteractionRequired));
    let h = open(serde_json::json!({}), dials(3, asks)).await;
    h.ctl.drop_stream();
    assert_stops_after_one_redial(&h, IpcErrorCode::InteractionRequired).await;
}

#[tokio::test(start_paused = true)]
async fn certificate_rejected_on_first_connect_rests_with_its_code() {
    // Unchanged: the first connect already rested on the review screen.
    let h = open_first(
        serde_json::json!({}),
        Dial::OkThenFail(Fatal::Typed(ConnectFailureKind::HostKeyUntrusted)),
        Vec::new(),
    )
    .await;
    wait_until("connect failed", || {
        last_state(&h.sink) == Some(GraphicalState::ConnectFailed)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), 1);
    assert_eq!(
        h.sink.last().and_then(|e| e.code),
        Some(IpcErrorCode::HostKeyUntrusted)
    );
}

#[tokio::test(start_paused = true)]
async fn typed_network_failure_on_redial_is_still_retried() {
    // Only user-decision kinds stop the loop: a refused port keeps using the
    // retry budget.
    let refused = || Dial::OkThenFail(Fatal::Typed(ConnectFailureKind::Refused));
    let h = open(
        serde_json::json!({}),
        dials(MAX_RECONNECT_ATTEMPTS, refused),
    )
    .await;
    h.ctl.drop_stream();
    wait_until("give up", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    idle().await;
    assert_eq!(h.ctl.dials(), MAX_RECONNECT_ATTEMPTS + 1);
    assert_eq!(h.sink.tail(3), exhausted_tail());
}
