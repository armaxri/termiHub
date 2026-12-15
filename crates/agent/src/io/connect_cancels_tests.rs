use serde_json::json;

use super::*;

#[test]
fn a_create_is_peeked_by_its_id_text() {
    let numeric =
        r#"{"jsonrpc":"2.0","id":7,"method":"connection.create","params":{"type":"ssh"}}"#;
    assert_eq!(Peeked::of(numeric), Peeked::Create("7".to_string()));
    let text = r#"{"jsonrpc":"2.0","id":"7","method":"connection.create","params":{}}"#;
    assert_eq!(Peeked::of(text), Peeked::Create("\"7\"".to_string()));
}

#[test]
fn shutdown_and_cancel_are_peeked() {
    let shutdown = r#"{"jsonrpc":"2.0","id":3,"method":"agent.shutdown","params":{}}"#;
    assert_eq!(Peeked::of(shutdown), Peeked::Shutdown);
    let cancel = r#"{"jsonrpc":"2.0","id":4,"method":"request.cancel","params":{"id":7}}"#;
    assert_eq!(
        Peeked::of(cancel),
        Peeked::Cancel {
            id: json!(4),
            params: Some(RequestCancelParams { id: json!(7) }),
        }
    );
    let bad = r#"{"jsonrpc":"2.0","id":5,"method":"request.cancel","params":{"request":7}}"#;
    assert_eq!(
        Peeked::of(bad),
        Peeked::Cancel {
            id: json!(5),
            params: None,
        }
    );
}

#[test]
fn other_lines_are_not_peeked() {
    let write = r#"{"jsonrpc":"2.0","id":1,"method":"connection.write","params":{"session_id":"s","data":"aGk="}}"#;
    assert_eq!(Peeked::of(write), Peeked::Other);
    // A create named only inside the params is not a create.
    let mention = r#"{"jsonrpc":"2.0","id":2,"method":"connection.list","params":{"note":"connection.create"}}"#;
    assert_eq!(Peeked::of(mention), Peeked::Other);
    // A notification-shaped create (no id) cannot be answered, so not tracked.
    let no_id = r#"{"jsonrpc":"2.0","method":"connection.create","params":{}}"#;
    assert_eq!(Peeked::of(no_id), Peeked::Other);
    assert_eq!(Peeked::of("not json connection.create"), Peeked::Other);
}

#[test]
fn cancel_fires_only_the_named_create_once() {
    let mut cancels = ConnectCancels::default();
    cancels.register("1".into(), false);
    cancels.register("2".into(), false);

    assert!(cancels.cancel(&json!(1)));
    assert!(cancels.token("1").unwrap().is_cancelled());
    assert!(!cancels.token("2").unwrap().is_cancelled());
    // Already cancelled, unknown, or a string id for a numeric one: no-op.
    assert!(!cancels.cancel(&json!(1)));
    assert!(!cancels.cancel(&json!(9)));
    assert!(!cancels.cancel(&json!("2")));

    cancels.finished("1");
    assert!(cancels.token("1").is_none());
    assert!(
        !cancels.cancel(&json!(1)),
        "a finished create is not in flight"
    );
}

#[test]
fn cancel_all_fires_every_create() {
    let mut cancels = ConnectCancels::default();
    cancels.register("1".into(), false);
    cancels.register("2".into(), false);
    cancels.cancel_all();
    assert!(cancels.token("1").unwrap().is_cancelled());
    assert!(cancels.token("2").unwrap().is_cancelled());
}

#[test]
fn a_create_read_while_closing_starts_cancelled() {
    let mut cancels = ConnectCancels::default();
    cancels.register("1".into(), true);
    assert!(cancels.token("1").unwrap().is_cancelled());
}

#[test]
fn answers_carry_the_cancel_requests_own_id() {
    let mut cancels = ConnectCancels::default();
    cancels.register("7".into(), false);
    let hit: Value =
        serde_json::from_str(&cancels.answer(json!(4), Some(RequestCancelParams { id: json!(7) })))
            .unwrap();
    assert_eq!(
        hit,
        json!({"jsonrpc": "2.0", "id": 4, "result": {"cancelled": true}})
    );
    let late: Value =
        serde_json::from_str(&cancels.answer(json!(5), Some(RequestCancelParams { id: json!(7) })))
            .unwrap();
    assert_eq!(late["result"]["cancelled"], false);
    let invalid: Value = serde_json::from_str(&cancels.answer(json!(6), None)).unwrap();
    assert_eq!(invalid["id"], 6);
    assert_eq!(invalid["error"]["code"], INVALID_PARAMS);
}

#[test]
fn a_service_stop_is_peeked_by_its_instance() {
    let stop =
        r#"{"jsonrpc":"2.0","id":3,"method":"service.stop","params":{"instanceId":"srv-1"}}"#;
    assert_eq!(Peeked::of(stop), Peeked::ServiceStop("srv-1".to_string()));
    let bad = r#"{"jsonrpc":"2.0","id":3,"method":"service.stop","params":{}}"#;
    assert_eq!(Peeked::of(bad), Peeked::Other);
}

/// #7665: jsonrpsee dispatches a create spelled with `\u` escapes or in the
/// positional form; the loop must register it for cancellation too.
#[test]
fn an_escaped_or_positional_create_is_peeked() {
    let escaped = r#"{"jsonrpc":"2.0","id":7,"method":"connection.create","params":{}}"#;
    assert_eq!(Peeked::of(escaped), Peeked::Create("7".to_string()));
    let positional = r#"["2.0",7,"connection.create",{"type":"ssh"}]"#;
    assert_eq!(Peeked::of(positional), Peeked::Create("7".to_string()));
    let cancel = r#"["2.0",4,"request.cancel",{"id":7}]"#;
    assert_eq!(
        Peeked::of(cancel),
        Peeked::Cancel {
            id: json!(4),
            params: Some(RequestCancelParams { id: json!(7) }),
        }
    );
}

/// #7665: a line jsonrpsee refuses is not dispatched, so the loop must not
/// act on it either (a repeated member, a missing `jsonrpc`).
#[test]
fn a_line_jsonrpsee_refuses_is_not_peeked() {
    let repeated = r#"{"jsonrpc":"2.0","id":3,"method":"agent.shutdown","method":"x"}"#;
    assert_eq!(Peeked::of(repeated), Peeked::Other);
    let bare = r#"{"id":3,"method":"agent.shutdown"}"#;
    assert_eq!(Peeked::of(bare), Peeked::Other);
}
