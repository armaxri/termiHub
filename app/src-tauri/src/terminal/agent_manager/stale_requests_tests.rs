//! Which queued agent requests are dropped or refused (#7318).

use tokio::sync::oneshot;

use termihub_core::protocol::methods::{
    CONNECTION_ATTACH, CONNECTION_CREATE, CONNECTION_FILES_LIST, CONNECTION_FILES_WRITE_RANGE,
    CONNECTION_RESIZE,
};

use super::*;
use crate::utils::errors::IpcErrorCode;

#[test]
fn a_caller_that_still_waits_has_not_given_up() {
    let (tx, _rx) = oneshot::channel::<()>();
    assert!(!caller_gave_up(&tx));
}

#[test]
fn a_caller_that_dropped_its_receiver_gave_up() {
    let (tx, rx) = oneshot::channel::<()>();
    drop(rx);
    assert!(caller_gave_up(&tx));
}

#[test]
fn changes_a_user_asks_for_are_refused_while_reconnecting() {
    for method in [
        CONNECTION_FILES_DELETE,
        CONNECTION_FILES_RENAME,
        CONNECTION_FILES_MKDIR,
        CONNECTION_PROCESSES_KILL,
        CONNECTIONS_CREATE,
        CONNECTIONS_UPDATE,
        CONNECTIONS_DELETE,
        CONNECTIONS_FOLDERS_DELETE,
    ] {
        assert!(refused_while_reconnecting(method), "{method}");
    }
}

/// Reads may wait, and so must what a reconnect itself sends: a tab's
/// re-attach or new session, a resize, and an upload resuming a checkpoint.
#[test]
fn reads_and_the_reconnects_own_requests_may_queue() {
    for method in [
        CONNECTION_FILES_LIST,
        CONNECTION_CREATE,
        CONNECTION_ATTACH,
        CONNECTION_RESIZE,
        CONNECTION_FILES_WRITE_RANGE,
    ] {
        assert!(!refused_while_reconnecting(method), "{method}");
    }
}

#[test]
fn the_refusal_is_a_transport_loss_that_says_what_to_do() {
    let err = reconnecting_error();
    assert_eq!(err.code(), IpcErrorCode::AgentTransportClosed);
    let text = err.to_string();
    assert!(text.contains("reconnecting"), "{text}");
    assert!(text.contains("was not sent"), "{text}");
}
