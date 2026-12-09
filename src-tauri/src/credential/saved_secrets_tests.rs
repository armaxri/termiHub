//! Tests of the names-only saved-secret listing (#6965), on a recording mock
//! store: every check also asserts that no value was read.

use std::collections::HashMap;

use super::*;
use crate::connection::recording_credential_store::RecordingStore;

/// No call on `store` read a value (`get`).
fn assert_no_value_read(store: &RecordingStore) {
    let gets: Vec<String> = store
        .calls()
        .into_iter()
        .filter(|c| c.starts_with("get "))
        .collect();
    assert!(gets.is_empty(), "values were read: {gets:?}");
}

fn sample_store() -> RecordingStore {
    RecordingStore::with(&[
        ("conn-a", CredentialType::Password, "pw-a"),
        ("conn-b", CredentialType::KeyPassphrase, "pp-b"),
        ("conn-b", CredentialType::FieldSecrets, "{}"),
        ("ext:scope-1:conn-c", CredentialType::Password, "pw-c"),
        (
            "named-credential:bastion",
            CredentialType::Password,
            "shared",
        ),
        ("deleted-conn", CredentialType::SudoPassword, "sudo"),
    ])
}

#[test]
fn stored_connection_secrets_reports_password_and_passphrase_by_name_only() {
    let store = sample_store();
    assert_eq!(
        stored_connection_secrets(&store, "conn-a").unwrap(),
        StoredConnectionSecrets {
            password: true,
            key_passphrase: false
        }
    );
    assert_eq!(
        stored_connection_secrets(&store, "conn-b").unwrap(),
        StoredConnectionSecrets {
            password: false,
            key_passphrase: true
        }
    );
    assert_eq!(
        stored_connection_secrets(&store, "nobody").unwrap(),
        StoredConnectionSecrets::default()
    );
    assert_no_value_read(&store);
}

#[test]
fn stored_connection_secrets_fails_when_the_store_cannot_list() {
    struct Locked;
    impl CredentialStore for Locked {
        fn get(&self, _: &CredentialKey) -> Result<Option<String>> {
            panic!("must not read a value")
        }
        fn set(&self, _: &CredentialKey, _: &str) -> Result<()> {
            unreachable!()
        }
        fn remove(&self, _: &CredentialKey) -> Result<()> {
            unreachable!()
        }
        fn remove_all_for_connection(&self, _: &str) -> Result<()> {
            unreachable!()
        }
        fn list_keys(&self) -> Result<Vec<CredentialKey>> {
            anyhow::bail!("store is locked")
        }
        fn status(&self) -> crate::credential::CredentialStoreStatus {
            crate::credential::CredentialStoreStatus::Locked
        }
    }
    assert!(stored_connection_secrets(&Locked, "conn-a").is_err());
    assert!(saved_secret_owners(&Locked, &HashMap::new()).is_err());
}

#[test]
fn clear_connection_secrets_removes_only_the_chosen_ones() {
    let store = RecordingStore::with(&[
        ("conn-a", CredentialType::Password, "pw"),
        ("conn-a", CredentialType::KeyPassphrase, "pp"),
        ("conn-a", CredentialType::FieldSecrets, "{}"),
    ]);
    clear_connection_secrets(
        &store,
        "conn-a",
        StoredConnectionSecrets {
            password: true,
            key_passphrase: false,
        },
    )
    .unwrap();
    assert_eq!(store.value("conn-a", CredentialType::Password), None);
    assert!(store
        .value("conn-a", CredentialType::KeyPassphrase)
        .is_some());
    assert!(store
        .value("conn-a", CredentialType::FieldSecrets)
        .is_some());
    assert_no_value_read(&store);
}

#[test]
fn clear_connection_secrets_reports_a_refused_removal() {
    let store = RecordingStore {
        fail_removes: true,
        ..RecordingStore::with(&[("conn-a", CredentialType::Password, "pw")])
    };
    let err = clear_connection_secrets(
        &store,
        "conn-a",
        StoredConnectionSecrets {
            password: true,
            key_passphrase: false,
        },
    )
    .unwrap_err();
    assert!(format!("{err:#}").contains("unlock the credential store"));
}

#[test]
fn saved_secret_owners_groups_kinds_names_owners_and_skips_shared_credentials() {
    let store = sample_store();
    let names = HashMap::from([
        ("conn-a".to_string(), "Web".to_string()),
        ("conn-b".to_string(), "bastion box".to_string()),
        (
            "ext:scope-1:conn-c".to_string(),
            "Db (team.json)".to_string(),
        ),
    ]);
    let owners = saved_secret_owners(&store, &names).unwrap();
    let summary: Vec<(String, Option<String>, Vec<SavedSecretKind>)> = owners
        .into_iter()
        .map(|o| (o.owner_id, o.name, o.kinds))
        .collect();
    assert_eq!(
        summary,
        vec![
            (
                "conn-b".to_string(),
                Some("bastion box".to_string()),
                vec![SavedSecretKind::KeyPassphrase, SavedSecretKind::Field]
            ),
            (
                "ext:scope-1:conn-c".to_string(),
                Some("Db (team.json)".to_string()),
                vec![SavedSecretKind::Password]
            ),
            (
                "conn-a".to_string(),
                Some("Web".to_string()),
                vec![SavedSecretKind::Password]
            ),
            (
                "deleted-conn".to_string(),
                None,
                vec![SavedSecretKind::SudoPassword]
            ),
        ]
    );
    assert_no_value_read(&store);
}

#[test]
fn forget_saved_secrets_removes_every_listed_secret_of_one_owner() {
    let store = sample_store();
    assert_eq!(forget_saved_secrets(&store, "conn-b").unwrap(), 2);
    assert_eq!(store.value("conn-b", CredentialType::KeyPassphrase), None);
    assert_eq!(store.value("conn-b", CredentialType::FieldSecrets), None);
    assert!(store.value("conn-a", CredentialType::Password).is_some());
    assert_eq!(forget_saved_secrets(&store, "nobody").unwrap(), 0);
    assert_no_value_read(&store);
}

#[test]
fn forget_saved_secrets_refuses_a_shared_credential() {
    let store = sample_store();
    assert!(forget_saved_secrets(&store, "named-credential:bastion").is_err());
    assert!(store
        .value("named-credential:bastion", CredentialType::Password)
        .is_some());
}
