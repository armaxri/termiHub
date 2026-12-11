//! termiHub-owned index of the credential keys stored in the OS keychain
//! (#3434, #3844).
//!
//! The native OS credential stores cannot be enumerated portably through the
//! `keyring` crate, so [`OsKeychainStore`](super::OsKeychainStore) keeps its own
//! record of which keys it has written. The index lets a vault export and a
//! store switch find **every** stored credential — including ones whose owner
//! id cannot be derived from saved connections (e.g. the file editor's
//! host-label `sudo_password`).
//!
//! # What the index holds
//!
//! Only key **names** — the canonical `"<owner-id>:<type>"` rendering of a
//! [`CredentialKey`]. Never a secret value: the API accepts keys only, so there
//! is no way to put a value into it. Two sets are kept:
//!
//! - `keys` — keys known to be stored in the keychain;
//! - `candidates` — keys termiHub derived (e.g. agent graphical secrets, whose
//!   owner ids only an agent's listing reveals) but has **not** checked against
//!   the keychain. Recording a candidate never touches the keychain; the
//!   on-demand seed before an export or store switch probes and resolves them.
//!
//! # Persistence
//!
//! `keychain-index.json` in the config directory, written atomically on every
//! change. A missing file is an empty index; a corrupt one is copied to the
//! first free `keychain-index.json.bak[.N]` (#7319), logged and treated as
//! empty (the next on-demand seed rebuilds what can be derived).
//!
//! A file with a format version newer than this build's is never written
//! (#7336): a newer termiHub wrote it and may keep fields this build would
//! drop. The key names in it that this build can still read are used for this
//! run; changes made meanwhile stay in memory and each failed save is
//! reported to the caller.
//!
//! # Drift
//!
//! - An indexed key whose keychain item has gone (deleted outside termiHub) is
//!   pruned when a read finds it missing.
//! - A keychain item that is **not** indexed (written by an older termiHub or
//!   outside the app) cannot be discovered unless its key is derivable: the
//!   on-demand seed before every export and store switch probes every derivable
//!   key namespace, keeping that gap small. It is a documented limitation.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tracing::warn;

use super::types::CredentialKey;
use crate::utils::fs::write_atomic;

/// File name of the index, next to the other config files.
pub const FILE_NAME: &str = "keychain-index.json";

/// Current on-disk format version.
const FORMAT_VERSION: u32 = 1;

/// The store's name in a newer-version refusal.
const STORE_NAME: &str = "keychain index";

/// On-disk shape: a version and the sorted key names.
#[derive(Debug, Default, Serialize, Deserialize)]
struct IndexFile {
    version: u32,
    keys: Vec<String>,
    #[serde(default)]
    candidates: Vec<String>,
}

/// In-memory state: known keys and unchecked candidates.
#[derive(Default)]
struct Sets {
    keys: BTreeSet<String>,
    candidates: BTreeSet<String>,
}

/// The set of credential key names known to be stored in the OS keychain.
pub struct KeychainKeyIndex {
    /// Where the index is persisted; `None` keeps it in memory only.
    path: Option<PathBuf>,
    sets: Mutex<Sets>,
}

impl KeychainKeyIndex {
    /// An index that is never persisted (unit tests, and stores created
    /// without a config directory).
    pub fn in_memory() -> Self {
        Self {
            path: None,
            sets: Mutex::new(Sets::default()),
        }
    }

    /// Load the index persisted at `path`. A missing file is an empty index;
    /// an unreadable or corrupt one is logged and treated as empty. Entries
    /// that do not parse as a [`CredentialKey`] are dropped.
    ///
    /// A file written by a newer format version is left exactly as it is, now
    /// and by every later change (#7336); the key names still readable in it
    /// are loaded.
    pub fn load(path: PathBuf) -> Self {
        let sets = match read_sets(&path) {
            Ok(Loaded::Current(sets)) => sets,
            Ok(Loaded::Newer { sets, found }) => {
                warn!(
                    path = %path.display(),
                    found,
                    supported = FORMAT_VERSION,
                    "The OS keychain key index was written by a newer termiHub; \
                     it is read but will not be changed"
                );
                sets
            }
            Err(e) => {
                // Keep the unreadable file (#7319): the empty index is saved
                // over it at the next change, and until then it is the only
                // record of which keychain entries are termiHub's.
                let backup = termihub_core::util::persist::backup_corrupt_file(&path);
                warn!(
                    path = %path.display(),
                    error = %e,
                    backup = ?backup.as_ref().ok(),
                    "Could not read the OS keychain key index; starting from an empty index"
                );
                Sets::default()
            }
        };
        Self {
            path: Some(path),
            sets: Mutex::new(sets),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Sets> {
        self.sets.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether `key` is indexed.
    pub fn contains(&self, key: &CredentialKey) -> bool {
        self.lock().keys.contains(&key.to_string())
    }

    /// Every indexed key, sorted by name.
    pub fn keys(&self) -> Vec<CredentialKey> {
        parse_all(&self.lock().keys)
    }

    /// Every unchecked candidate key, sorted by name.
    pub fn candidates(&self) -> Vec<CredentialKey> {
        parse_all(&self.lock().candidates)
    }

    /// Record `keys` as candidates to probe on the next on-demand seed. Keys
    /// already indexed are skipped. Never touches the keychain.
    pub fn add_candidates(&self, keys: &[CredentialKey]) -> Result<()> {
        let mut guard = self.lock();
        let mut changed = false;
        for key in keys {
            let name = key.to_string();
            if !guard.keys.contains(&name) {
                changed |= guard.candidates.insert(name);
            }
        }
        if changed {
            self.persist(&guard)?;
        }
        Ok(())
    }

    /// Drop `keys` from the candidates (a probe resolved them as absent).
    pub fn remove_candidates(&self, keys: &[CredentialKey]) -> Result<()> {
        let mut guard = self.lock();
        let mut changed = false;
        for key in keys {
            changed |= guard.candidates.remove(&key.to_string());
        }
        if changed {
            self.persist(&guard)?;
        }
        Ok(())
    }

    /// Add `keys` to the index (resolving any matching candidates) and
    /// persist it when anything changed.
    ///
    /// The in-memory index keeps the keys even when persisting fails, so the
    /// next successful write records them.
    pub fn insert_many(&self, keys: &[CredentialKey]) -> Result<()> {
        let mut guard = self.lock();
        let mut changed = false;
        for key in keys {
            let name = key.to_string();
            changed |= guard.candidates.remove(&name);
            changed |= guard.keys.insert(name);
        }
        if changed {
            self.persist(&guard)?;
        }
        Ok(())
    }

    /// Add one key (see [`Self::insert_many`]).
    pub fn insert(&self, key: &CredentialKey) -> Result<()> {
        self.insert_many(std::slice::from_ref(key))
    }

    /// Remove `keys` from the index and persist it when anything changed.
    ///
    /// Callers must only remove a key once its keychain item is gone.
    pub fn remove_many(&self, keys: &[CredentialKey]) -> Result<()> {
        let mut guard = self.lock();
        let mut changed = false;
        for key in keys {
            let name = key.to_string();
            changed |= guard.keys.remove(&name);
            changed |= guard.candidates.remove(&name);
        }
        if changed {
            self.persist(&guard)?;
        }
        Ok(())
    }

    /// Remove one key (see [`Self::remove_many`]).
    pub fn remove(&self, key: &CredentialKey) -> Result<()> {
        self.remove_many(std::slice::from_ref(key))
    }

    fn persist(&self, sets: &Sets) -> Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        // Re-read on every save: a newer build may have written the file
        // after this index was loaded.
        termihub_core::util::persist::guard_not_newer(path, STORE_NAME, FORMAT_VERSION)
            .context("The OS keychain key index was not saved")?;
        let file = IndexFile {
            version: FORMAT_VERSION,
            keys: sets.keys.iter().cloned().collect(),
            candidates: sets.candidates.iter().cloned().collect(),
        };
        let json = serde_json::to_string_pretty(&file)
            .context("Failed to serialize the OS keychain key index")?;
        write_atomic(path, &json).with_context(|| {
            format!(
                "Failed to write the OS keychain key index to {}",
                path.display()
            )
        })
    }
}

fn parse_all(names: &BTreeSet<String>) -> Vec<CredentialKey> {
    names
        .iter()
        .filter_map(|k| CredentialKey::from_map_key(k))
        .collect()
}

fn valid_names(names: Vec<String>) -> BTreeSet<String> {
    names
        .into_iter()
        .filter(|k| CredentialKey::from_map_key(k).is_some())
        .collect()
}

/// What [`read_sets`] found in the index file.
enum Loaded {
    /// A file of this build's format version or an older one (or no file).
    Current(Sets),
    /// A file of a newer format version, which must not be written. `sets`
    /// holds the key names this build could still read from it.
    Newer { sets: Sets, found: u32 },
}

/// Read and validate the key names in the index file at `path`.
fn read_sets(path: &Path) -> Result<Loaded> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Loaded::Current(Sets::default()))
        }
        Err(e) => return Err(e).context("Failed to read the index file"),
    };
    let value: serde_json::Value =
        serde_json::from_str(&text).context("The index file is not valid")?;
    // Checked before the shape: a newer file this build cannot deserialize is
    // still a newer file, not a corrupt one to back up and replace.
    let newer =
        termihub_core::util::persist::read_version(&value).filter(|found| *found > FORMAT_VERSION);
    if let Some(found) = newer {
        let names = |field: &str| -> Vec<String> {
            value
                .get(field)
                .and_then(serde_json::Value::as_array)
                .map(|names| {
                    names
                        .iter()
                        .filter_map(|n| n.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        };
        let sets = sets_of(names("keys"), names("candidates"));
        return Ok(Loaded::Newer { sets, found });
    }
    let file: IndexFile = serde_json::from_value(value).context("The index file is not valid")?;
    Ok(Loaded::Current(sets_of(file.keys, file.candidates)))
}

/// The valid names of `keys` and of the `candidates` that are not keys.
fn sets_of(keys: Vec<String>, candidates: Vec<String>) -> Sets {
    let keys = valid_names(keys);
    let candidates = valid_names(candidates)
        .into_iter()
        .filter(|c| !keys.contains(c))
        .collect();
    Sets { keys, candidates }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credential::types::CredentialType;

    fn key(id: &str, t: CredentialType) -> CredentialKey {
        CredentialKey::new(id, t)
    }

    #[test]
    fn missing_file_is_an_empty_index() {
        let dir = tempfile::tempdir().unwrap();
        let index = KeychainKeyIndex::load(dir.path().join(FILE_NAME));
        assert!(index.keys().is_empty());
    }

    #[test]
    fn insert_and_remove_persist_across_reload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let index = KeychainKeyIndex::load(path.clone());
        let a = key("conn-a", CredentialType::Password);
        let b = key("host.example", CredentialType::SudoPassword);
        index.insert(&a).unwrap();
        index.insert(&b).unwrap();

        let reloaded = KeychainKeyIndex::load(path.clone());
        assert_eq!(reloaded.keys(), vec![a.clone(), b.clone()]);

        reloaded.remove(&a).unwrap();
        let again = KeychainKeyIndex::load(path);
        assert_eq!(again.keys(), vec![b]);
    }

    #[test]
    fn corrupt_file_is_treated_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        std::fs::write(&path, "{ not json").unwrap();
        let index = KeychainKeyIndex::load(path.clone());
        assert!(index.keys().is_empty());
        // #7319: the unreadable index is kept beside it before the empty one
        // can be saved over it.
        assert_eq!(
            std::fs::read_to_string(dir.path().join(format!("{FILE_NAME}.bak"))).unwrap(),
            "{ not json"
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
    }

    #[test]
    fn unparsable_entries_are_dropped_on_load() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        std::fs::write(
            &path,
            r#"{"version":1,"keys":["conn-a:password","garbage","conn-b:nope"]}"#,
        )
        .unwrap();
        let index = KeychainKeyIndex::load(path);
        assert_eq!(index.keys(), vec![key("conn-a", CredentialType::Password)]);
    }

    #[test]
    fn owner_ids_with_colons_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let graphical = key("agent-graphical:agent-1:def-9", CredentialType::Password);
        KeychainKeyIndex::load(path.clone())
            .insert(&graphical)
            .unwrap();
        assert_eq!(KeychainKeyIndex::load(path).keys(), vec![graphical]);
    }

    #[test]
    fn file_holds_only_key_names() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let index = KeychainKeyIndex::load(path.clone());
        index
            .insert(&key("conn-a", CredentialType::Password))
            .unwrap();

        let value: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let obj = value.as_object().unwrap();
        let mut fields: Vec<&str> = obj.keys().map(String::as_str).collect();
        fields.sort_unstable();
        assert_eq!(fields, vec!["candidates", "keys", "version"]);
        assert_eq!(obj["keys"], serde_json::json!(["conn-a:password"]));
    }

    #[test]
    fn candidates_persist_and_resolve() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let index = KeychainKeyIndex::load(path.clone());
        let known = key("conn-a", CredentialType::Password);
        let found = key("agent-graphical:a:d1", CredentialType::Password);
        let absent = key("agent-graphical:a:d2", CredentialType::Password);
        index.insert(&known).unwrap();
        index
            .add_candidates(&[known.clone(), found.clone(), absent.clone()])
            .unwrap();
        // An already indexed key is not a candidate.
        let reloaded = KeychainKeyIndex::load(path.clone());
        assert_eq!(reloaded.candidates(), vec![found.clone(), absent.clone()]);

        reloaded.insert(&found).unwrap();
        reloaded.remove_candidates(&[absent]).unwrap();
        let again = KeychainKeyIndex::load(path);
        assert!(again.candidates().is_empty());
        assert_eq!(again.keys(), vec![found, known]);
    }

    /// #7336: a file from a newer format version is read where possible and
    /// never written — not at load, not by a later change.
    #[test]
    fn newer_version_file_is_read_but_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let newer = r#"{"version":2,"keys":["conn-a:password"],"candidates":[],"owners":{"conn-a:password":"main"}}"#;
        std::fs::write(&path, newer).unwrap();

        let index = KeychainKeyIndex::load(path.clone());
        let a = key("conn-a", CredentialType::Password);
        assert_eq!(index.keys(), vec![a], "the readable key names are used");

        let b = key("conn-b", CredentialType::Password);
        let saved = index.insert(&b);
        assert!(saved.is_err(), "the save is refused and reported");
        assert!(index.contains(&b), "the key is kept for this run");

        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            newer,
            "the newer file is byte-for-byte intact"
        );
        assert!(
            !dir.path().join(format!("{FILE_NAME}.bak")).exists(),
            "a newer file is not corrupt: no backup is made"
        );
    }

    /// A newer file whose shape this build cannot read is still a newer file:
    /// it loads as empty and is neither backed up as corrupt nor overwritten.
    #[test]
    fn newer_version_file_with_unknown_shape_is_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let newer = r#"{"version":"3","keys":{"conn-a:password":{"since":1}}}"#;
        std::fs::write(&path, newer).unwrap();

        let index = KeychainKeyIndex::load(path.clone());
        assert!(index.keys().is_empty());
        assert!(index
            .insert(&key("conn-a", CredentialType::Password))
            .is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
        assert!(!dir.path().join(format!("{FILE_NAME}.bak")).exists());
    }

    /// The gate re-reads the file at every save, so a file a newer build wrote
    /// after this index was loaded is protected too.
    #[test]
    fn file_turned_newer_after_load_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let index = KeychainKeyIndex::load(path.clone());
        index
            .insert(&key("conn-a", CredentialType::Password))
            .unwrap();

        let newer = r#"{"version":2,"keys":["conn-z:password"]}"#;
        std::fs::write(&path, newer).unwrap();
        assert!(index
            .insert(&key("conn-b", CredentialType::Password))
            .is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn in_memory_index_writes_nothing() {
        let index = KeychainKeyIndex::in_memory();
        index
            .insert(&key("conn-a", CredentialType::Password))
            .unwrap();
        assert_eq!(index.keys().len(), 1);
    }
}
