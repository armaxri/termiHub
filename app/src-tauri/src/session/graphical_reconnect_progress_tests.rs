//! What a reconnecting graphical tab is told while the auto-reconnect loop
//! waits (#9388): when the next re-dial comes, why the previous attempt
//! failed, and Retry now, which ends the wait at once. The terminal reconnect
//! strip shows the same.

use super::*;

use crate::utils::errors::IpcErrorCode;

/// The `reconnecting` events emitted after the first `skip` events.
fn reconnecting(h: &Harness, skip: usize) -> Vec<RemoteDesktopStateEvent> {
    h.sink
        .states()
        .into_iter()
        .skip(skip)
        .filter(|e| e.state == GraphicalState::Reconnecting)
        .collect()
}

#[tokio::test(start_paused = true)]
async fn reconnecting_says_when_the_next_attempt_comes_and_why_the_last_failed() {
    let refused = SessionError::classified(ConnectFailureKind::Refused, TYPED_DETAIL);
    let h = open(serde_json::json!({}), vec![Dial::Err(refused), Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    let before = h.sink.states().len();

    h.ctl.drop_stream();
    wait_until("second attempt", || reconnecting(&h, before).len() == 2).await;

    let events = reconnecting(&h, before);
    // The drop's first wait: no attempt has failed yet.
    assert_eq!(events[0].reconnect_attempt, 1);
    assert_eq!(events[0].next_attempt_in_ms, Some(1_000));
    assert_eq!(events[0].message, None);
    assert_eq!(events[0].code, None);
    // The second wait says why the first attempt failed, with its typed code.
    assert_eq!(events[1].reconnect_attempt, 2);
    assert_eq!(events[1].next_attempt_in_ms, Some(2_000));
    assert_eq!(events[1].message.as_deref(), Some(TYPED_DETAIL));
    assert_eq!(events[1].code, Some(IpcErrorCode::Refused));
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_stream_that_closed_before_its_first_frame_is_the_reason_shown() {
    let h = open(serde_json::json!({}), vec![Dial::OkThenClose, Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    let before = h.sink.states().len();

    h.ctl.drop_stream();
    wait_until("second attempt", || reconnecting(&h, before).len() == 2).await;

    let message = reconnecting(&h, before)[1].message.clone();
    assert_eq!(
        message.as_deref(),
        Some("The connection closed before the remote desktop appeared.")
    );
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn retry_now_ends_the_backoff_wait_at_once() {
    let refused = || Dial::Err(SessionError::ConnectionFailed("refused".into()));
    let h = open(
        serde_json::json!({}),
        vec![refused(), refused(), refused(), Dial::Ok],
    )
    .await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;
    let before = h.sink.states().len();

    h.ctl.drop_stream();
    // Attempts 1 and 2 fail after 1 s and 2 s; attempt 3 then waits 4 s.
    wait_until("third wait", || reconnecting(&h, before).len() == 3).await;
    assert_eq!(h.ctl.dials(), 3, "the initial connect plus two re-dials");
    let waiting_since = Instant::now();

    h.mgr.retry_reconnect_now(&h.sid).await.unwrap();
    wait_until("re-dial", || h.ctl.dials() == 4).await;
    assert!(
        waiting_since.elapsed() < Duration::from_millis(500),
        "Retry now re-dials at once, not after the 4 s window: {:?}",
        waiting_since.elapsed()
    );
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn retry_now_outside_a_wait_never_shortens_a_later_one() {
    let refused = || Dial::Err(SessionError::ConnectionFailed("refused".into()));
    let h = open(serde_json::json!({}), vec![refused(), Dial::Ok]).await;
    h.ctl.send_frame().await;
    wait_until("first frame", || h.sink.frames.load(Ordering::SeqCst) == 1).await;

    // Pressed while the session is up: nothing waits, so nothing is kept.
    h.mgr.retry_reconnect_now(&h.sid).await.unwrap();
    let dropped_at = Instant::now();
    h.ctl.drop_stream();
    wait_until("first re-dial", || h.ctl.dials() == 2).await;
    assert!(
        dropped_at.elapsed() >= Duration::from_secs(1),
        "the first window ran its full second: {:?}",
        dropped_at.elapsed()
    );
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn retry_now_for_an_unknown_session_is_an_error() {
    let h = open(serde_json::json!({}), vec![]).await;
    assert!(h.mgr.retry_reconnect_now("no-such-session").await.is_err());
    h.mgr.disconnect(&h.sid, h.sink.clone()).await.unwrap();
}

/// A spent budget rests with the last attempt's typed code (#9886), so the
/// gave-up screen names the cause and offers the same next steps (Ping host,
/// Edit connection) as the reconnecting screen did for that attempt.
#[tokio::test(start_paused = true)]
async fn a_spent_budget_rests_with_the_last_attempts_code() {
    let unreachable = || {
        Dial::Err(SessionError::classified(
            ConnectFailureKind::Unreachable,
            TYPED_DETAIL,
        ))
    };
    let h = open(
        serde_json::json!({}),
        dials(MAX_RECONNECT_ATTEMPTS, unreachable),
    )
    .await;
    h.ctl.drop_stream();
    wait_until("give up", || {
        last_state(&h.sink) == Some(GraphicalState::Disconnected)
    })
    .await;
    let last = h.sink.last().expect("a resting state");
    assert_eq!(last.code, Some(IpcErrorCode::Unreachable));
    let message = last.message.unwrap_or_default();
    assert!(
        message.contains("Reconnect failed after 10 attempts"),
        "{message}"
    );
    assert!(message.contains(TYPED_DETAIL), "{message}");
}
