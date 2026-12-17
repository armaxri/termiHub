//! Tests for clearing the unverified-agent mark after verified updates (#7810).

use serde_json::json;

use super::*;

fn deployed(success: bool) -> AgentDeployResult {
    AgentDeployResult::Deployed {
        success,
        installed_version: None,
        installed_path: None,
        legacy_service_command: None,
    }
}

fn coordinated(applied: bool) -> AgentDeployResult {
    AgentDeployResult::Coordinated {
        applied,
        active_sessions: 0,
        notified_clients: 0,
        all_acked: true,
        remaining_clients: Vec::new(),
    }
}

// ── update_trust ────────────────────────────────────────────────────────

#[test]
fn a_verified_update_that_installed_right_away_clears_the_mark() {
    assert_eq!(
        update_trust(&deployed(true), true, "0.9.0"),
        UpdateTrust::Clear
    );
    assert_eq!(
        update_trust(&coordinated(true), true, "0.9.0"),
        UpdateTrust::Clear
    );
}

#[test]
fn a_verified_deferred_update_clears_the_mark_once_it_runs() {
    assert_eq!(
        update_trust(&coordinated(false), true, "0.9.0"),
        UpdateTrust::ClearOnceRunning("0.9.0".to_string())
    );
}

#[test]
fn an_unsigned_dev_update_keeps_the_mark() {
    for result in [deployed(true), coordinated(true), coordinated(false)] {
        assert_eq!(
            update_trust(&result, false, "0.9.0"),
            UpdateTrust::Keep,
            "{result:?}"
        );
    }
}

#[test]
fn an_update_that_installed_nothing_keeps_the_mark() {
    assert_eq!(
        update_trust(&deployed(false), true, "0.9.0"),
        UpdateTrust::Keep
    );
    assert_eq!(
        update_trust(
            &AgentDeployResult::OtherHostsConnected { hosts: Vec::new() },
            true,
            "0.9.0"
        ),
        UpdateTrust::Keep
    );
}

#[test]
fn only_an_update_that_installed_a_running_agent_replaces_it() {
    assert!(update_replaced_agent(&deployed(true)));
    assert!(update_replaced_agent(&coordinated(true)));
    assert!(!update_replaced_agent(&deployed(false)));
    assert!(!update_replaced_agent(&coordinated(false)));
    assert!(!update_replaced_agent(
        &AgentDeployResult::OtherHostsConnected { hosts: Vec::new() }
    ));
}

// ── agent.update_available ──────────────────────────────────────────────

#[test]
fn a_staged_self_update_names_its_version() {
    let params = json!({
        "currentVersion": "0.8.0",
        "availableVersion": "0.9.0",
        "staged": true,
    });
    assert_eq!(
        staged_self_update_version(&params).as_deref(),
        Some("0.9.0")
    );
}

#[test]
fn a_self_update_only_found_or_malformed_is_not_staged() {
    let found = json!({
        "currentVersion": "0.8.0",
        "availableVersion": "0.9.0",
        "staged": false,
    });
    assert_eq!(staged_self_update_version(&found), None);
    assert_eq!(staged_self_update_version(&json!({ "staged": true })), None);
}

// ── PendingVerifiedUpdates ──────────────────────────────────────────────

#[test]
fn the_agent_running_the_staged_version_applied_it_once() {
    let pending = PendingVerifiedUpdates::default();
    pending.expect("agent-1", "0.9.0");

    assert!(
        !pending.take_if_applied("agent-2", "0.9.0"),
        "another agent"
    );
    assert!(
        !pending.take_if_applied("agent-1", "0.8.0"),
        "the old agent still runs"
    );
    assert!(pending.take_if_applied("agent-1", "0.9.0"));
    assert!(
        !pending.take_if_applied("agent-1", "0.9.0"),
        "a match is consumed"
    );
}

#[test]
fn versions_match_across_tags_and_annotations() {
    let pending = PendingVerifiedUpdates::default();
    pending.expect("agent-1", "v0.9.0");
    assert!(pending.take_if_applied("agent-1", " 0.9.0 (branch: main)"));
}

#[test]
fn a_later_install_forgets_the_pending_update() {
    let pending = PendingVerifiedUpdates::default();
    pending.expect("agent-1", "0.9.0");
    pending.forget("agent-1");
    assert!(!pending.take_if_applied("agent-1", "0.9.0"));
}

#[test]
fn a_newer_staged_update_replaces_the_pending_one() {
    let pending = PendingVerifiedUpdates::default();
    pending.expect("agent-1", "0.9.0");
    pending.expect("agent-1", "0.10.0");
    assert!(!pending.take_if_applied("agent-1", "0.9.0"));
    assert!(pending.take_if_applied("agent-1", "0.10.0"));
}
