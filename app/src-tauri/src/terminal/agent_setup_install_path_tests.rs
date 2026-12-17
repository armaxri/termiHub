//! The setup wizard stores the Windows install path it resolved as the
//! agent's `agentPath`, and the agents region carries it (#5522).

use std::sync::Arc;

use tauri::test::MockRuntime;
use tauri::{App, Manager};

use super::*;
use crate::agents_projection::store::AgentsStore;
use crate::connection::config::SavedRemoteAgent;
use crate::connection::manager::ConnectionManager;

const ENCODED: &str = "C:/Users/me/AppData/Local/termiHub/agent/termihub-agent.exe";

fn app_with_agent() -> (tempfile::TempDir, App<MockRuntime>, Arc<AgentsStore>) {
    let dir = tempfile::tempdir().unwrap();
    let manager =
        ConnectionManager::new_for_test(dir.path(), Arc::new(crate::credential::NullStore))
            .unwrap();
    let agent: SavedRemoteAgent = serde_json::from_value(serde_json::json!({
        "id": "a1",
        "name": "Win",
        "config": { "host": "win", "port": 22, "username": "u" },
    }))
    .unwrap();
    manager.save_agent(agent).unwrap();
    let app = tauri::test::mock_app();
    app.manage(manager);
    let agents = Arc::new(AgentsStore::new());
    app.manage(agents.clone());
    (dir, app, agents)
}

fn stored_agent_path(app: &App<MockRuntime>) -> Option<String> {
    let view = app
        .state::<ConnectionManager>()
        .load_unified_view()
        .unwrap();
    view.agents
        .into_iter()
        .find(|a| a.id == "a1")
        .and_then(|a| a.config.agent_path)
}

#[test]
fn a_resolved_setup_path_is_saved_and_reaches_the_agents_region() {
    let (_dir, app, agents) = app_with_agent();
    record_setup_install_path(app.handle(), "a1", Ok(ENCODED.to_string()));

    assert_eq!(stored_agent_path(&app).as_deref(), Some(ENCODED));
    let region = agents.get("a1").expect("folded into the region");
    assert_eq!(region.config["agentPath"], serde_json::json!(ENCODED));
}

#[test]
fn the_saved_setup_path_is_what_the_next_connect_runs() {
    let (_dir, app, _agents) = app_with_agent();
    record_setup_install_path(app.handle(), "a1", Ok(ENCODED.to_string()));
    let view = app
        .state::<ConnectionManager>()
        .load_unified_view()
        .unwrap();
    let config = &view.agents[0].config;
    assert_eq!(config.agent_exec_command(), format!("{ENCODED} --stdio"));
}

#[test]
fn an_unresolvable_setup_path_keeps_the_stored_path() {
    let (_dir, app, _agents) = app_with_agent();
    record_setup_install_path(
        app.handle(),
        "a1",
        Err(TerminalError::RemoteError("no usable path".to_string())),
    );
    assert_eq!(stored_agent_path(&app), None);
}

// ── POSIX setup wizard (#5532) ──────────────────────────────────────────

#[test]
fn a_custom_posix_setup_path_is_saved_and_reaches_the_agents_region() {
    let (_dir, app, agents) = app_with_agent();
    crate::commands::connection::record_setup_agent_path(app.handle(), "a1", "/opt/termihub-agent");

    assert_eq!(
        stored_agent_path(&app).as_deref(),
        Some("/opt/termihub-agent")
    );
    let region = agents.get("a1").expect("folded into the region");
    assert_eq!(
        region.config["agentPath"],
        serde_json::json!("/opt/termihub-agent")
    );
    let view = app
        .state::<ConnectionManager>()
        .load_unified_view()
        .unwrap();
    assert_eq!(
        view.agents[0].config.agent_exec_command(),
        "/opt/termihub-agent --stdio"
    );
}

#[test]
fn the_setup_script_refuses_to_replace_a_file_that_is_not_an_agent() {
    let script = generate_setup_script("/opt/termihub-agent", "/tmp/up/termihub-agent");
    let guard = script
        .find("Never replace a file that is not a termiHub agent")
        .expect("the guard is in the script");
    let mv = script
        .find("$SUDO mv -f \"$NEW\" \"$TARGET\"")
        .expect("the install move");
    assert!(
        guard < mv,
        "the guard runs before the binary is moved into place"
    );
    assert!(script.contains(r#""termihub-agent "*)"#));
}

#[test]
fn a_failed_posix_setup_keeps_the_stored_path() {
    // 0 installed the agent; a shell that is still open may yet. 11 was "only
    // the service failed" until the service option was removed (#7662).
    for end in [ShellEnd::Exited(0), ShellEnd::StillOpen] {
        assert!(installs_agent(end), "{end:?}");
    }
    for code in [
        1,
        2,
        11,
        127,
        129,
        crate::terminal::agent_setup_posix::EXIT_PREVIOUS_KEPT,
    ] {
        assert!(!installs_agent(ShellEnd::Exited(code)), "{code}");
    }
    // A lost link or a closed tab hangs up on the script, which then puts the
    // previous agent back.
    assert!(!installs_agent(ShellEnd::NoStatus));
}

/// Live product run (#5518): the row offered Connect when the POSIX setup script
/// had only started, before its path was stored, so a connect then read
/// "Agent not installed". The setup now says it is done only once its shell has
/// ended and the path is stored; until then it is "sent", which keeps the row
/// "Installing…".
#[test]
fn a_posix_setup_is_done_only_after_its_path_is_stored() {
    let (_dir, app, _agents) = app_with_agent();
    let (step, _) = finish_posix_setup(
        app.handle(),
        "a1",
        "/opt/termihub-agent",
        BinaryTrust::Verified,
        ShellEnd::Exited(0),
    );
    assert_eq!(step, "done");
    assert_eq!(
        stored_agent_path(&app).as_deref(),
        Some("/opt/termihub-agent")
    );
    assert_eq!(
        POSIX_SETUP_STARTED_STEP, "sent",
        "the start does not claim an install"
    );
}

#[test]
fn a_posix_setup_that_did_not_install_ends_without_claiming_it() {
    for end in [ShellEnd::Exited(1), ShellEnd::NoStatus] {
        let (_dir, app, _agents) = app_with_agent();
        let (step, message) = finish_posix_setup(
            app.handle(),
            "a1",
            "/opt/termihub-agent",
            BinaryTrust::Unverified,
            end,
        );
        assert_eq!(step, "ended", "{end:?}");
        assert!(!message.is_empty());
        assert_eq!(stored_agent_path(&app), None, "{end:?}");
        assert!(
            !stored_unverified(&app),
            "a failed setup marks nothing: {end:?}"
        );
    }
}

// ── Unverified agent badge (#7776) ──────────────────────────────────────

fn stored_unverified(app: &App<MockRuntime>) -> bool {
    app.state::<ConnectionManager>()
        .load_unified_view()
        .unwrap()
        .agents
        .into_iter()
        .find(|a| a.id == "a1")
        .is_some_and(|a| a.unverified_install)
}

#[test]
fn an_unverified_install_marks_the_agent_and_reaches_the_region() {
    let (_dir, app, agents) = app_with_agent();
    finish_posix_setup(
        app.handle(),
        "a1",
        "/opt/termihub-agent",
        BinaryTrust::Unverified,
        ShellEnd::Exited(0),
    );
    assert!(stored_unverified(&app));
    assert!(agents.get("a1").expect("in the region").unverified_install);
}

#[test]
fn a_verified_install_clears_the_mark() {
    let (_dir, app, agents) = app_with_agent();
    record_install_trust(app.handle(), "a1", BinaryTrust::Unverified);
    assert!(stored_unverified(&app));
    finish_posix_setup(
        app.handle(),
        "a1",
        "/opt/termihub-agent",
        BinaryTrust::Verified,
        ShellEnd::Exited(0),
    );
    assert!(!stored_unverified(&app));
    assert!(!agents.get("a1").unwrap().unverified_install);
}

#[test]
fn saving_the_agent_from_the_editor_keeps_the_mark() {
    let (_dir, app, _agents) = app_with_agent();
    record_install_trust(app.handle(), "a1", BinaryTrust::Unverified);
    let manager = app.state::<ConnectionManager>();
    let mut agent = manager.load_unified_view().unwrap().agents.remove(0);
    // The frontend never owns the mark: a save that drops it keeps it.
    agent.unverified_install = false;
    agent.name = "Renamed".to_string();
    manager.save_agent(agent).unwrap();
    assert!(stored_unverified(&app));
}

// ── Leftover root service strip (#7858) ─────────────────────────────────

fn stored_legacy_service(app: &App<MockRuntime>) -> Option<String> {
    app.state::<ConnectionManager>()
        .load_unified_view()
        .unwrap()
        .agents
        .into_iter()
        .find(|a| a.id == "a1")
        .and_then(|a| a.legacy_service_command)
}

#[test]
fn a_leftover_root_service_is_stored_and_reaches_the_region_until_it_is_gone() {
    let (_dir, app, agents) = app_with_agent();
    let record = crate::commands::connection::record_agent_legacy_service;
    record(app.handle(), "a1", Some("rm it".to_string()));
    assert_eq!(stored_legacy_service(&app).as_deref(), Some("rm it"));
    let region = agents.get("a1").expect("in the region");
    assert_eq!(region.legacy_service_command.as_deref(), Some("rm it"));

    record(app.handle(), "a1", None);
    assert_eq!(stored_legacy_service(&app), None);
    assert_eq!(agents.get("a1").unwrap().legacy_service_command, None);
}

#[test]
fn saving_the_agent_from_the_editor_keeps_the_leftover_service() {
    let (_dir, app, _agents) = app_with_agent();
    crate::commands::connection::record_agent_legacy_service(
        app.handle(),
        "a1",
        Some("rm it".to_string()),
    );
    let manager = app.state::<ConnectionManager>();
    let mut agent = manager.load_unified_view().unwrap().agents.remove(0);
    // The frontend never owns it: a save that drops it keeps it.
    agent.legacy_service_command = None;
    agent.name = "Renamed".to_string();
    manager.save_agent(agent).unwrap();
    assert_eq!(stored_legacy_service(&app).as_deref(), Some("rm it"));
}
