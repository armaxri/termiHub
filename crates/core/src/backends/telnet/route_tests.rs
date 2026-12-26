//! The telnet connection's SSH route (#9147): parsing the shared `proxyJump`
//! chain into the SSH server the forward runs on, and refusing a route that
//! cannot be opened instead of dialing the target directly.
//!
//! A real connect through an in-process SSH jump host lives in
//! `crates/core/tests/telnet_jump_host.rs`.

use super::*;
use serde_json::json;

fn hop(host: &str, port: u16, user: &str) -> serde_json::Value {
    json!({ "host": host, "port": port, "username": user, "authMethod": "agent" })
}

#[test]
fn no_jump_hosts_means_a_direct_dial() {
    let settings = json!({ "host": "router.lab", "port": 23 });
    assert!(route::route_ssh_config(&settings).unwrap().is_none());
}

#[test]
fn an_empty_or_null_chain_means_a_direct_dial() {
    for chain in [json!([]), serde_json::Value::Null] {
        let settings = json!({ "host": "router.lab", "proxyJump": chain });
        assert!(
            route::route_ssh_config(&settings).unwrap().is_none(),
            "{settings}"
        );
    }
}

#[test]
fn one_hop_is_the_ssh_server_the_forward_runs_on() {
    let settings = json!({
        "host": "console.lab", "port": 2001,
        "proxyJump": [hop("bastion.corp", 2222, "arne")],
    });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert_eq!(ssh.host, "bastion.corp");
    assert_eq!(ssh.port, 2222);
    assert_eq!(ssh.username, "arne");
    assert_eq!(ssh.auth_method, "agent");
    assert!(ssh.proxy_jump.is_empty());
}

#[test]
fn outer_hops_become_the_innermost_hops_own_chain() {
    let settings = json!({
        "host": "console.lab",
        "proxyJump": [hop("edge.corp", 22, "a"), hop("inner.corp", 22, "b")],
    });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert_eq!(ssh.host, "inner.corp");
    assert_eq!(ssh.username, "b");
    let outer: Vec<&str> = ssh.proxy_jump.iter().map(|h| h.host.as_str()).collect();
    assert_eq!(outer, ["edge.corp"]);
}

#[test]
fn the_legacy_jump_hosts_alias_is_read() {
    let settings = json!({
        "host": "console.lab",
        "jumpHosts": [hop("bastion.corp", 22, "arne")],
    });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert_eq!(ssh.host, "bastion.corp");
}

#[test]
fn a_hop_password_reaches_the_ssh_config() {
    let settings = json!({
        "host": "console.lab",
        "proxyJump": [{ "host": "bastion.corp", "port": 22, "username": "arne",
                         "authMethod": "password", "password": "s3cret" }],
    });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert_eq!(ssh.auth_method, "password");
    assert_eq!(ssh.password.as_deref(), Some("s3cret"));
}

#[test]
fn telnet_auto_login_rows_do_not_leak_into_the_hop() {
    // The telnet `username` / `password` sign in to the telnet server, never
    // to the jump host.
    let settings = json!({
        "host": "console.lab", "username": "admin", "password": "telnet-pw",
        "authMethod": "password",
        "proxyJump": [hop("bastion.corp", 22, "arne")],
    });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert_eq!(ssh.username, "arne");
    assert_eq!(ssh.auth_method, "agent");
    assert_eq!(ssh.password, None);
}

#[test]
fn an_unresolved_saved_connection_hop_parses_with_an_empty_host() {
    // The desktop resolves saved-connection hops before core sees them; one
    // that slipped through parses, and opening the route refuses it.
    let settings = json!({ "host": "console.lab", "proxyJump": [{ "connectionId": "gw" }] });
    let ssh = route::route_ssh_config(&settings).unwrap().expect("route");
    assert!(ssh.host.is_empty());
}

#[test]
fn a_malformed_hop_is_invalid_config() {
    let settings = json!({ "host": "console.lab", "proxyJump": [{ "port": "nope" }] });
    let err = route::route_ssh_config(&settings).unwrap_err();
    assert!(matches!(err, SessionError::InvalidConfig(_)), "{err:?}");
}

/// A route that cannot be opened fails the connect; the telnet server is
/// never dialed directly around the jump hosts.
#[cfg(feature = "ssh")]
#[tokio::test]
async fn an_unresolved_hop_fails_the_connect_without_a_direct_dial() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let port = listener.local_addr().expect("addr").port();
    let mut telnet = Telnet::new();
    let err = telnet
        .connect(json!({
            "host": "127.0.0.1", "port": port,
            "proxyJump": [{ "connectionId": "gw" }],
        }))
        .await
        .expect_err("an unresolved hop must not connect");
    assert!(matches!(err, SessionError::InvalidConfig(_)), "{err:?}");
    assert!(!telnet.is_connected());
    assert!(
        listener.accept().is_err(),
        "the telnet server must not be dialed around the jump host"
    );
}

/// An unreachable jump host fails the connect as a jump-host failure.
#[cfg(feature = "ssh")]
#[tokio::test]
async fn an_unreachable_jump_host_fails_the_connect() {
    let closed = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        l.local_addr().expect("addr").port()
    };
    let mut telnet = Telnet::new();
    let err = telnet
        .connect(json!({
            "host": "console.lab",
            "proxyJump": [hop("127.0.0.1", closed, "arne")],
        }))
        .await
        .expect_err("closed jump host");
    assert!(err.to_string().contains("Jump host"), "{err}");
    assert!(!telnet.is_connected());
}

/// An already-cancelled connect never opens the route.
#[tokio::test]
async fn a_cancelled_connect_does_not_open_the_route() {
    let token = CancellationToken::new();
    token.cancel();
    let mut telnet = Telnet::new();
    let err = telnet
        .connect_cancellable(
            json!({ "host": "console.lab", "proxyJump": [hop("bastion.corp", 22, "arne")] }),
            Some(token),
        )
        .await
        .expect_err("cancelled");
    assert_eq!(
        err.to_string(),
        super::super::connect_cancelled().to_string()
    );
}
