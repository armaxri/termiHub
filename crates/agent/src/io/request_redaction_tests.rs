use super::*;

const RESPOND: &str = SSH_KEYBOARD_INTERACTIVE_RESPOND;

#[test]
fn a_plain_respond_and_update_are_recognised() {
    let respond = format!(r#"{{"jsonrpc":"2.0","id":7,"method":"{RESPOND}","params":{{}}}}"#);
    assert!(is_secret_bearing_request(&respond));
    assert!(carries_update_auth_token(
        r#"{"jsonrpc":"2.0","id":1,"method":"agent.request_update","params":{}}"#
    ));
    assert!(!is_secret_bearing_request(
        r#"{"jsonrpc":"2.0","id":1,"method":"connection.list"}"#
    ));
    assert!(!is_secret_bearing_request("not json"));
    assert!(!is_secret_bearing_request(r#"{"method":7}"#));
}

/// #7665: jsonrpsee dispatches the positional form of the envelope; the
/// check read its first element ("2.0") as the method, so the answers were
/// logged and the respond waited behind the create it answers.
#[test]
fn a_positional_respond_is_secret_bearing() {
    let respond = format!(r#"["2.0",7,"{RESPOND}",{{"requestId":"r","responses":["123456"]}}]"#);
    assert!(is_secret_bearing_request(&respond));
    assert!(carries_update_auth_token(
        r#"["2.0",1,"agent.request_update",{"authToken":"t"}]"#
    ));
}

/// #7665: a repeated `method` member made the derived struct refuse the line,
/// so it was logged in full, answers included.
#[test]
fn a_repeated_method_member_is_still_redacted() {
    let respond = format!(
        r#"{{"jsonrpc":"2.0","id":7,"method":"{RESPOND}","method":"x","params":{{"responses":["1"]}}}}"#
    );
    assert!(is_secret_bearing_request(&respond));
    let last = format!(r#"{{"method":"x","method":"{RESPOND}"}}"#);
    assert!(is_secret_bearing_request(&last));
    assert!(carries_update_auth_token(
        r#"{"method":{"a":1},"method":"agent.cancel_deferred_update"}"#
    ));
}

#[test]
fn an_escaped_method_is_recognised() {
    let respond = r#"{"jsonrpc":"2.0","id":7,"method":"ssh.keyboard_interactive.respond"}"#;
    assert!(is_secret_bearing_request(respond));
}
