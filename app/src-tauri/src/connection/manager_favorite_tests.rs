//! Starred connections (#7230): the flag on a saved connection and the starred
//! definition ids on a saved remote agent persist on disk and survive an
//! export → import round trip.

use std::sync::Arc;

use super::*;
use crate::credential::null::NullStore;
use crate::terminal::backend::{ConnectionConfig, RemoteAgentConfig};

fn local(name: &str, favorite: bool) -> SavedConnection {
    SavedConnection {
        id: name.to_string(),
        name: name.to_string(),
        config: ConnectionConfig {
            type_id: "local".to_string(),
            settings: serde_json::json!({"shell": "bash"}),
        },
        folder_id: None,
        terminal_options: None,
        icon: None,
        icon_color: None,
        icon_emoji: None,
        description: None,
        last_used_at: None,
        favorite,
        source_file: None,
        extra: Default::default(),
    }
}

fn agent(id: &str, favorites: &[&str]) -> SavedRemoteAgent {
    SavedRemoteAgent {
        unverified_install: false,
        legacy_service_command: None,
        id: id.to_string(),
        name: format!("Agent {id}"),
        description: None,
        config: RemoteAgentConfig {
            host: "host".to_string(),
            port: 22,
            username: "user".to_string(),
            auth_method: "key".to_string(),
            ..Default::default()
        },
        favorite_connections: favorites.iter().map(|f| f.to_string()).collect(),
        favorite_connection_details: Default::default(),
        agent_settings: Default::default(),
        extra: Default::default(),
    }
}

fn manager(dir: &std::path::Path) -> ConnectionManager {
    ConnectionManager::new_for_test(dir, Arc::new(NullStore)).unwrap()
}

fn favorite_of(mgr: &ConnectionManager, name: &str) -> bool {
    mgr.get_all()
        .unwrap()
        .connections
        .iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("{name} is missing"))
        .favorite
}

#[test]
fn a_starred_connection_stays_starred_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    mgr.save_connection(local("Starred", true)).unwrap();
    mgr.save_connection(local("Plain", false)).unwrap();
    drop(mgr);

    let reloaded = manager(dir.path());
    assert!(favorite_of(&reloaded, "Starred"));
    assert!(!favorite_of(&reloaded, "Plain"));
}

#[test]
fn unstarring_a_connection_removes_the_key_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let id = mgr.save_connection(local("Prod", true)).unwrap();
    let on_disk = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();
    assert!(on_disk.contains("\"favorite\": true"), "{on_disk}");

    let mut unstarred = local("Prod", false);
    unstarred.id = id;
    mgr.save_connection(unstarred).unwrap();
    let on_disk = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();
    assert!(!on_disk.contains("favorite"), "{on_disk}");
    assert!(!favorite_of(&mgr, "Prod"));
}

#[test]
fn starred_agent_definitions_persist_with_the_saved_agent() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    mgr.save_agent(agent("a1", &["def-1", "def-2"])).unwrap();
    mgr.save_agent(agent("a2", &[])).unwrap();
    drop(mgr);

    let reloaded = manager(dir.path());
    let agents = reloaded.get_all().unwrap().agents;
    assert_eq!(agents[0].favorite_connections, vec!["def-1", "def-2"]);
    assert!(agents[1].favorite_connections.is_empty());
    let on_disk = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();
    assert_eq!(
        on_disk.matches("favoriteConnections").count(),
        1,
        "an agent without favorites carries no key: {on_disk}"
    );
}

#[test]
fn favorites_survive_an_export_import_round_trip() {
    let source_dir = tempfile::tempdir().unwrap();
    let source = manager(source_dir.path());
    source.save_connection(local("Starred", true)).unwrap();
    source.save_connection(local("Plain", false)).unwrap();
    source.save_agent(agent("a1", &["def-1"])).unwrap();
    let exported = source.export_encrypted_json(None, None).unwrap();

    let target_dir = tempfile::tempdir().unwrap();
    let target = manager(target_dir.path());
    let result = target.import_encrypted_json(&exported, None).unwrap();
    assert_eq!(result.connections_imported, 2);
    assert_eq!(result.agents_imported, 1);

    assert!(favorite_of(&target, "Starred"));
    assert!(!favorite_of(&target, "Plain"));
    let agents = target.get_all().unwrap().agents;
    assert_eq!(agents[0].favorite_connections, vec!["def-1"]);
}

/// #7237: a starred agent connection's last known look is kept with the saved
/// agent, so the Favorites group can list it after a restart before the agent
/// connects; an agent without any carries no key.
#[test]
fn starred_agent_definition_details_persist_with_the_saved_agent() {
    use crate::connection::config::FavoriteConnectionDetails;

    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let mut starred = agent("a1", &["def-1"]);
    starred.favorite_connection_details.insert(
        "def-1".to_string(),
        FavoriteConnectionDetails {
            name: "Build box".to_string(),
            session_type: "shell".to_string(),
            shell: Some("zsh".to_string()),
            icon: None,
            icon_color: None,
            icon_emoji: Some("🛠".to_string()),
        },
    );
    mgr.save_agent(starred).unwrap();
    mgr.save_agent(agent("a2", &[])).unwrap();
    drop(mgr);

    let reloaded = manager(dir.path());
    let agents = reloaded.get_all().unwrap().agents;
    let details = &agents[0].favorite_connection_details["def-1"];
    assert_eq!(details.name, "Build box");
    assert_eq!(details.shell.as_deref(), Some("zsh"));
    assert_eq!(details.icon_emoji.as_deref(), Some("🛠"));
    assert!(agents[1].favorite_connection_details.is_empty());
    let on_disk = std::fs::read_to_string(dir.path().join("connections.json")).unwrap();
    assert_eq!(
        on_disk.matches("favoriteConnectionDetails").count(),
        1,
        "{on_disk}"
    );
}
