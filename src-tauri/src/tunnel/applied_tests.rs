use serde_json::json;

use super::*;
use crate::connection::id_changes::ConnectionIdChange;
use crate::tunnel::config::TunnelStats;

fn tunnel(port: u16, change: impl FnOnce(&mut serde_json::Value)) -> TunnelConfig {
    let mut value = json!({
        "id": "db", "name": "db", "sshConnectionId": "ssh",
        "tunnelType": {"type": "local", "config": {"localHost": "127.0.0.1",
                       "localPort": port, "remoteHost": "db", "remotePort": 5432}},
    });
    change(&mut value);
    serde_json::from_value(value).unwrap()
}

fn connected() -> TunnelState {
    TunnelState::desktop(
        "db".to_string(),
        TunnelStatus::Connected,
        None,
        TunnelStats::default(),
    )
}

#[test]
fn a_save_with_a_new_port_keeps_the_running_address_and_waits_for_a_restart() {
    let applied = AppliedTunnels::default();
    applied.started(&tunnel(15432, |_| {}));
    let saved = tunnel(15433, |_| {});

    let mut state = connected();
    applied.describe(&saved, &mut state, Some(15432));
    assert_eq!(state.bound_address.as_deref(), Some("127.0.0.1:15432"));
    assert!(state.restart_pending);

    // The restart starts what is saved.
    applied.started(&saved);
    let mut state = connected();
    applied.describe(&saved, &mut state, Some(15433));
    assert_eq!(state.bound_address.as_deref(), Some("127.0.0.1:15433"));
    assert!(!state.restart_pending);
}

#[test]
fn who_can_reach_it_waits_for_a_restart_too() {
    let applied = AppliedTunnels::default();
    applied.started(&tunnel(15432, |_| {}));
    let wide = tunnel(15432, |t| {
        t["tunnelType"]["config"]["localHost"] = json!("0.0.0.0")
    });
    let mut state = connected();
    applied.describe(&wide, &mut state, None);
    assert_eq!(state.bound_address.as_deref(), Some("127.0.0.1:15432"));
    assert!(state.restart_pending);
}

#[test]
fn a_new_name_or_start_option_needs_no_restart() {
    let applied = AppliedTunnels::default();
    applied.started(&tunnel(15432, |_| {}));
    let renamed = tunnel(15432, |t| {
        t["name"] = json!("Database");
        t["description"] = json!("prod");
        t["autoStart"] = json!(true);
        t["reconnectOnDisconnect"] = json!(true);
    });
    let mut state = connected();
    applied.describe(&renamed, &mut state, None);
    assert!(!state.restart_pending);
}

#[test]
fn another_ssh_connection_waits_for_a_restart_but_a_renamed_one_does_not() {
    let applied = AppliedTunnels::default();
    applied.started(&tunnel(15432, |_| {}));
    let moved = tunnel(15432, |t| t["sshConnectionId"] = json!("ssh-2"));
    let mut state = connected();
    applied.describe(&moved, &mut state, None);
    assert!(state.restart_pending);

    // The same connection under its new id (#3596) changes no route.
    applied.follow_connection_id_changes(&ConnectionIdRemap::new(&[ConnectionIdChange::new(
        "ssh", "ssh-2",
    )]));
    let mut state = connected();
    applied.describe(&moved, &mut state, None);
    assert!(!state.restart_pending);
}

#[test]
fn an_agent_keeps_its_own_address_and_only_running_rows_are_described() {
    let applied = AppliedTunnels::default();
    applied.started(&tunnel(15432, |_| {}));
    let saved = tunnel(15433, |_| {});

    let mut state = connected();
    state.bound_address = Some("10.0.0.5:15432".to_string());
    applied.describe(&saved, &mut state, None);
    assert_eq!(state.bound_address.as_deref(), Some("10.0.0.5:15432"));
    assert!(state.restart_pending);

    let mut state = connected();
    state.status = TunnelStatus::Reconnecting;
    applied.describe(&saved, &mut state, None);
    assert!(state.bound_address.is_none());
    assert!(!state.restart_pending);

    // A stopped one says nothing of what it ran with.
    applied.stopped("db");
    let mut state = connected();
    applied.describe(&saved, &mut state, None);
    assert!(state.bound_address.is_none());
    assert!(!state.restart_pending);
}

#[test]
fn a_remote_forward_listens_on_the_ssh_server_side() {
    let remote = tunnel(0, |t| {
        t["tunnelType"] = json!({"type": "remote", "config": {"remoteHost": "0.0.0.0",
            "remotePort": 8080, "localHost": "127.0.0.1", "localPort": 3000}});
    });
    assert_eq!(
        AppliedTunnel::of(&remote).listen_address(None),
        "0.0.0.0:8080"
    );
}

#[test]
fn a_reconnect_says_when_it_took_up_saved_changes() {
    let before = AppliedTunnel::of(&tunnel(15432, |_| {}));
    assert_eq!(before.reconnect_note(&before.clone()), None);
    let port = AppliedTunnel::of(&tunnel(15433, |_| {}));
    assert_eq!(
        before.reconnect_note(&port).as_deref(),
        Some("Reconnected with your saved changes (now on 127.0.0.1:15433).")
    );
    let target = AppliedTunnel::of(&tunnel(15432, |t| {
        t["tunnelType"]["config"]["remoteHost"] = json!("db2")
    }));
    assert_eq!(
        before.reconnect_note(&target).as_deref(),
        Some("Reconnected with your saved changes.")
    );
}
