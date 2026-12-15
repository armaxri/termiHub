//! Tests for editing a saved HTTP monitor in place (#6343).

use super::super::http_monitor::{HttpMonitorConfig, HttpMonitorService};
use super::super::NetworkManager;
use crate::run_location::RunLocation;
use crate::utils::errors::TerminalError;

/// A port nothing listens on, so a restarted loop does no real network work.
const CLOSED: &str = "http://127.0.0.1:9/";

fn manager(dir: &std::path::Path) -> NetworkManager {
    let mut mgr = NetworkManager::new();
    mgr.config_dir = dir.to_path_buf();
    mgr
}

fn config(url: &str) -> HttpMonitorConfig {
    HttpMonitorConfig::new(url.into(), 60_000, "GET".into(), 200, 5_000)
}

/// List `config` on this computer, saved, running or stopped.
fn saved(mgr: &NetworkManager, config: HttpMonitorConfig, running: bool) -> String {
    let id = config.id.clone();
    mgr.persist_monitor_config(config.clone()).expect("persist");
    let service = if running {
        HttpMonitorService::test_running(config)
    } else {
        HttpMonitorService::stopped_with(config)
    };
    mgr.http_monitors
        .lock()
        .expect("lock")
        .insert(id.clone(), service);
    id
}

fn edited(name: &str) -> HttpMonitorConfig {
    let mut c = config(&format!("{CLOSED}{name}"));
    c.name = Some(name.into());
    c.description = Some("Edited".into());
    c.interval_ms = 120_000;
    c
}

#[test]
fn edits_a_stopped_monitor_keeping_its_id_and_leaving_it_stopped() {
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let id = saved(&mgr, config("https://old.example/"), false);

    mgr.update_http_monitor(&id, edited("shop"), RunLocation::ThisComputer)
        .expect("update");

    let listed = mgr.list_http_monitors();
    assert_eq!(listed.len(), 1, "edited in place, not added");
    let state = &listed[0];
    assert_eq!(state.config.id, id, "the id (and so its history) stays");
    assert_eq!(state.config.url, format!("{CLOSED}shop"));
    assert_eq!(state.config.name.as_deref(), Some("shop"));
    assert_eq!(state.config.interval_ms, 120_000);
    assert!(!state.running, "a stopped monitor stays stopped");

    let stored = mgr.load_persisted_monitor_configs();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].id, id);
    assert_eq!(stored[0].url, format!("{CLOSED}shop"));
}

#[test]
fn restarts_a_running_monitor_with_the_new_settings() {
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let id = saved(&mgr, config("https://old.example/"), true);

    mgr.update_http_monitor(&id, edited("api"), RunLocation::ThisComputer)
        .expect("update");

    let state = mgr
        .list_http_monitors()
        .into_iter()
        .find(|s| s.config.id == id)
        .expect("listed");
    assert!(state.running, "a running monitor runs again after the edit");
    assert_eq!(state.config.url, format!("{CLOSED}api"));
    mgr.stop_http_monitor(&id).expect("stop");
}

#[test]
fn refuses_a_url_another_running_monitor_checks() {
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let other = config(&format!("{CLOSED}taken"));
    saved(&mgr, other, true);
    let id = saved(&mgr, config("https://mine.example/"), true);

    let err = mgr
        .update_http_monitor(&id, edited("taken"), RunLocation::ThisComputer)
        .expect_err("a second loop on one URL is refused");
    assert!(matches!(err, TerminalError::NetworkError(_)), "{err:?}");
    let state = mgr
        .list_http_monitors()
        .into_iter()
        .find(|s| s.config.id == id)
        .expect("listed");
    assert_eq!(state.config.url, "https://mine.example/", "nothing changed");
    assert!(state.running, "and it still runs");
}

#[test]
fn an_unknown_monitor_is_not_found() {
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let err = mgr
        .update_http_monitor("nope", edited("x"), RunLocation::ThisComputer)
        .expect_err("unknown id");
    assert!(matches!(err, TerminalError::NotFound(_)), "{err:?}");
    assert!(mgr.load_persisted_monitor_configs().is_empty());
}

#[test]
fn moving_a_stopped_monitor_to_an_agent_lists_it_there() {
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let id = saved(&mgr, config("https://old.example/"), false);

    mgr.update_http_monitor(&id, edited("lab"), RunLocation::Agent("agent-lab".into()))
        .expect("update");

    let listed = mgr.list_http_monitors();
    assert_eq!(listed.len(), 1, "listed once, on its agent");
    assert_eq!(listed[0].config.id, id);
    assert!(
        mgr.agent_monitors.has(&id),
        "listed as a monitor on an agent"
    );
    assert!(!mgr.http_monitors.lock().expect("lock").contains_key(&id));
    assert_eq!(
        mgr.load_persisted_monitor_configs()[0].host,
        super::super::host_of(&RunLocation::Agent("agent-lab".into()))
    );

    // And back to this computer.
    mgr.update_http_monitor(&id, edited("lab"), RunLocation::ThisComputer)
        .expect("update back");
    assert!(!mgr.agent_monitors.has(&id));
    assert!(mgr.http_monitors.lock().expect("lock").contains_key(&id));
    assert_eq!(mgr.list_http_monitors().len(), 1);
}

#[test]
fn sets_up_again_one_whose_machine_cannot_be_read_under_the_same_id() {
    // #6347: "Set up again" edits it in place, so its id (and history) stay.
    let dir = tempfile::TempDir::new().expect("tempdir");
    let mgr = manager(dir.path());
    let mut broken = config("https://cloud.example/");
    broken.host = serde_json::from_value(serde_json::json!({ "kind": "cluster" })).expect("host");
    let id = broken.id.clone();
    mgr.persist_monitor_config(broken.clone()).expect("persist");
    mgr.load_http_monitor_stopped(broken);
    assert!(
        mgr.agent_monitors.has(&id),
        "an unreadable one is listed off this computer"
    );

    mgr.update_http_monitor(&id, edited("cloud"), RunLocation::ThisComputer)
        .expect("set up again");

    let listed = mgr.list_http_monitors();
    assert_eq!(listed.len(), 1, "replaced in place, not added");
    assert_eq!(listed[0].config.id, id);
    assert!(
        listed[0].reason.is_none(),
        "no longer says it cannot be read"
    );
    assert!(!mgr.agent_monitors.has(&id));
    mgr.resume_http_monitor(&id).expect("start it here");
    assert!(mgr.list_http_monitors()[0].running);
    mgr.stop_http_monitor(&id).expect("stop");
}
