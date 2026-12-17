//! Remote agents' "Save credentials" has the connections' meaning (#6977):
//! unticking removes the stored secret, a prompt-saved secret turns the flag
//! on, and agents holding a secret without the flag are migrated to have it.

use std::path::Path;
use std::sync::Arc;

use super::*;
use crate::connection::recording_credential_store::RecordingStore;
use crate::terminal::backend::RemoteAgentConfig;

const SECRET: &str = "agent-s3cret-never-logged";
const AUTH_METHODS: [&str; 2] = ["password", "key"];

fn manager(dir: &Path, store: &Arc<RecordingStore>) -> ConnectionManager {
    ConnectionManager::new_for_test(dir, store.clone()).unwrap()
}

fn agent(id: &str, auth: &str, save: Option<bool>) -> SavedRemoteAgent {
    SavedRemoteAgent {
        unverified_install: false,
        legacy_service_command: None,
        favorite_connections: Vec::new(),
        favorite_connection_details: Default::default(),
        description: None,
        extra: Default::default(),
        id: id.to_string(),
        name: format!("Agent {id}"),
        config: RemoteAgentConfig {
            host: "h".to_string(),
            port: 22,
            username: "u".to_string(),
            auth_method: auth.to_string(),
            save_password: save,
            ..Default::default()
        },
        agent_settings: Default::default(),
    }
}

fn secret_type(auth: &str) -> CredentialType {
    if auth == "key" {
        CredentialType::KeyPassphrase
    } else {
        CredentialType::Password
    }
}

fn stored_flag(mgr: &ConnectionManager, id: &str) -> Option<bool> {
    mgr.get_all()
        .unwrap()
        .agents
        .iter()
        .find(|a| a.id == id)
        .and_then(|a| a.config.save_password)
}

/// Save agent `id` with the flag on and a typed secret.
fn save_with_secret(mgr: &ConnectionManager, id: &str, auth: &str) {
    let mut a = agent(id, auth, Some(true));
    a.config.password = Some(SECRET.to_string());
    mgr.save_agent(a).unwrap();
}

// ── unticking forgets ───────────────────────────────────────────────────────

#[test]
fn unticking_save_removes_the_agents_stored_secret_for_every_auth_method() {
    for auth in AUTH_METHODS {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let mgr = manager(dir.path(), &store);
        save_with_secret(&mgr, "agent-1", auth);
        assert_eq!(
            store.value("agent-1", secret_type(auth)).as_deref(),
            Some(SECRET),
            "{auth}"
        );

        mgr.save_agent(agent("agent-1", auth, Some(false))).unwrap();

        assert_eq!(store.value("agent-1", CredentialType::Password), None);
        assert_eq!(store.value("agent-1", CredentialType::KeyPassphrase), None);
        assert_eq!(stored_flag(&mgr, "agent-1"), Some(false), "{auth}");
    }
}

#[test]
fn saving_an_agent_with_the_flag_on_or_absent_keeps_its_secret() {
    for next in [Some(true), None] {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let mgr = manager(dir.path(), &store);
        save_with_secret(&mgr, "agent-1", "password");

        mgr.save_agent(agent("agent-1", "password", next)).unwrap();

        assert_eq!(
            store.value("agent-1", CredentialType::Password).as_deref(),
            Some(SECRET),
            "{next:?}"
        );
    }
}

#[test]
fn an_agent_that_never_had_the_flag_removes_nothing_on_save() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::with(&[(
        "agent-1",
        CredentialType::Password,
        SECRET,
    )]));
    let mgr = manager(dir.path(), &store);
    mgr.save_agent(agent("agent-1", "password", None)).unwrap();

    mgr.save_agent(agent("agent-1", "password", Some(false)))
        .unwrap();

    assert!(!store.calls().iter().any(|c| c.starts_with("remove")));
}

#[test]
fn unticking_an_agent_while_the_store_cannot_remove_fails_and_keeps_the_flag() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    save_with_secret(&mgr, "agent-1", "password");
    let locked = Arc::new(RecordingStore {
        fail_removes: true,
        ..Default::default()
    });
    *locked.values.lock().unwrap() = store.snapshot();
    let mgr = manager(dir.path(), &locked);

    assert!(mgr
        .save_agent(agent("agent-1", "password", Some(false)))
        .is_err());

    assert_eq!(stored_flag(&mgr, "agent-1"), Some(true));
    assert_eq!(
        locked.value("agent-1", CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

#[test]
fn unticking_an_agent_with_a_shared_credential_leaves_the_store_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    save_with_secret(&mgr, "agent-1", "password");

    let mut shared = agent("agent-1", "password", Some(false));
    shared.config.credential_ref = Some("shared-1".to_string());
    mgr.save_agent(shared).unwrap();

    assert_eq!(
        store.value("agent-1", CredentialType::Password).as_deref(),
        Some(SECRET)
    );
}

// ── a prompt-saved secret turns the flag on ─────────────────────────────────

#[test]
fn mark_secret_saved_turns_an_agents_flag_on_for_every_auth_method_and_prior_flag() {
    for auth in AUTH_METHODS {
        for prior in [None, Some(false)] {
            let dir = tempfile::tempdir().unwrap();
            let store = Arc::new(RecordingStore::default());
            let mgr = manager(dir.path(), &store);
            mgr.save_agent(agent("agent-1", auth, prior)).unwrap();

            assert!(
                mgr.mark_secret_saved("agent-1", None).unwrap(),
                "{auth} {prior:?}"
            );

            assert_eq!(stored_flag(&mgr, "agent-1"), Some(true), "{auth}");
        }
    }
}

#[test]
fn mark_secret_saved_leaves_flagged_shared_and_external_scoped_agents_alone() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    mgr.save_agent(agent("flagged", "key", Some(true))).unwrap();
    let mut shared = agent("shared", "password", Some(false));
    shared.config.credential_ref = Some("shared-1".to_string());
    mgr.save_agent(shared).unwrap();
    mgr.save_agent(agent("plain", "password", Some(false)))
        .unwrap();

    assert!(!mgr.mark_secret_saved("flagged", None).unwrap());
    assert!(!mgr.mark_secret_saved("shared", None).unwrap());
    // Agents live in the main store only.
    assert!(!mgr
        .mark_secret_saved("plain", Some("/x/team.json"))
        .unwrap());
    assert_eq!(stored_flag(&mgr, "shared"), Some(false));
    assert_eq!(stored_flag(&mgr, "plain"), Some(false));
}

// ── one-time migration ──────────────────────────────────────────────────────

#[test]
fn migration_flags_agents_holding_a_secret_for_every_auth_method() {
    for auth in AUTH_METHODS {
        for prior in [None, Some(false)] {
            let dir = tempfile::tempdir().unwrap();
            let store = Arc::new(RecordingStore::default());
            let mgr = manager(dir.path(), &store);
            mgr.save_agent(agent("with", auth, prior)).unwrap();
            mgr.save_agent(agent("without", auth, prior)).unwrap();
            store
                .set(&CredentialKey::new("with", secret_type(auth)), SECRET)
                .unwrap();

            assert!(mgr.migrate_save_password_flags(), "{auth} {prior:?}");

            assert_eq!(stored_flag(&mgr, "with"), Some(true), "{auth}");
            assert_eq!(stored_flag(&mgr, "without"), prior, "{auth}");
            assert!(!mgr.migrate_save_password_flags());
        }
    }
}

#[test]
fn migration_waits_for_a_locked_store_and_skips_shared_agents() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    mgr.save_agent(agent("plain", "password", Some(false)))
        .unwrap();
    let mut shared = agent("shared", "password", Some(false));
    shared.config.credential_ref = Some("shared-1".to_string());
    mgr.save_agent(shared).unwrap();
    for id in ["plain", "shared"] {
        store
            .set(&CredentialKey::new(id, CredentialType::Password), SECRET)
            .unwrap();
    }
    store
        .locked
        .store(true, std::sync::atomic::Ordering::SeqCst);

    assert!(!mgr.migrate_save_password_flags());
    assert_eq!(stored_flag(&mgr, "plain"), Some(false));

    store
        .locked
        .store(false, std::sync::atomic::Ordering::SeqCst);
    assert!(mgr.migrate_save_password_flags());
    assert_eq!(stored_flag(&mgr, "plain"), Some(true));
    assert_eq!(stored_flag(&mgr, "shared"), Some(false));
}

#[test]
fn migration_leaves_the_agents_secret_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(RecordingStore::default());
    let mgr = manager(dir.path(), &store);
    mgr.save_agent(agent("agent-1", "password", None)).unwrap();
    store
        .set(
            &CredentialKey::new("agent-1", CredentialType::Password),
            SECRET,
        )
        .unwrap();

    assert!(mgr.migrate_save_password_flags());

    // The secret itself is untouched; only the flag changed.
    assert_eq!(
        store.value("agent-1", CredentialType::Password).as_deref(),
        Some(SECRET)
    );
    assert!(!store.calls().iter().any(|c| c.starts_with("remove")));
}
