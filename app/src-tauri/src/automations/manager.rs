//! CRUD for stored automations (#5818, slice 2).

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use termihub_core::util::list_folders;
use termihub_core::util::quote_name::quote_name;

use anyhow::{Context, Result};
use serde_json::Value;
use tauri::{AppHandle, Runtime};

use super::config::{Automation, AutomationFolder, AutomationTrigger, UnknownTrigger};
use super::storage::StoreFile;
use super::store::{AutomationStore, UnreadableAutomation};
use super::trust::{ConfirmedCommand, SaveOrigin, Standing, TrustBook};
use crate::connection::id_changes::ConnectionIdRemap;
use crate::connection::recovery::{RecoveryWarning, RecoveryWarningKind};
use crate::utils::errors::TerminalError;
use crate::utils::reorder::reorder_by_ids;

/// The confirmed commands of one automation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfirmedAutomation {
    pub automation_id: String,
    /// `None` when there is no such automation here.
    pub name: Option<String>,
    pub commands: Vec<ConfirmedCommand>,
}

/// Central automation manager: CRUD for stored automations, persisting
/// through `automations.json`. The boot migration
/// (`super::migrate::run_boot_migration`) runs before this loads.
pub struct AutomationManager {
    store: Mutex<AutomationStore>,
    /// Locked after `store`, never before it.
    trust: Mutex<TrustBook>,
    storage: StoreFile<AutomationStore>,
    recovery_warnings: Mutex<Vec<RecoveryWarning>>,
}

impl AutomationManager {
    /// Initialize from disk, with recovery on corruption.
    pub fn new<R: Runtime>(app_handle: &AppHandle<R>) -> Result<Self> {
        let storage =
            StoreFile::new(app_handle).context("Failed to initialize automation storage")?;
        Self::with_storage(storage)
    }

    /// Initialize from a store file, with recovery on corruption.
    pub fn with_storage(storage: StoreFile<AutomationStore>) -> Result<Self> {
        let result = storage
            .load_with_recovery()
            .context("Failed to load automations")?;
        let mut warnings = result.warnings;
        warnings.extend(result.data.unreadable.iter().map(unreadable_warning));
        let (trust, trust_warnings) = TrustBook::load(storage.dir(), &result.data);
        warnings.extend(trust_warnings);
        let mut data = result.data;
        list_folders::repair_loaded(&mut data.folders, &mut data.automations);
        Ok(Self {
            trust: Mutex::new(trust),
            store: Mutex::new(data),
            storage,
            recovery_warnings: Mutex::new(warnings),
        })
    }

    /// Take ownership of any recovery warnings (only the first call returns them).
    pub fn take_recovery_warnings(&self) -> Vec<RecoveryWarning> {
        self.recovery_warnings
            .lock()
            .map(|mut w| std::mem::take(&mut *w))
            .unwrap_or_default()
    }

    /// Re-point the connection ids of every connection-bound trigger when
    /// saved connections' ids change (#3596). Returns whether anything changed
    /// (and was persisted). `updatedAt` is left alone: following a rename is
    /// not an edit, so the reconcile pass still sees the automation as
    /// unchanged.
    pub fn follow_connection_id_changes(
        &self,
        remap: &ConnectionIdRemap,
    ) -> Result<bool, TerminalError> {
        let mut store = self.lock()?;
        let mut next = store.clone();
        let ids = next
            .automations
            .iter_mut()
            .flat_map(|a| a.triggers.iter_mut())
            .filter_map(|t| t.connection_ids_mut().map(|ids| ids.iter_mut()))
            .flatten();
        let mut changed = remap.apply_all(ids);
        // What this build cannot read must not be left with a dangling id (#6009).
        for trigger in next.automations.iter_mut().flat_map(|a| &mut a.triggers) {
            if let AutomationTrigger::Unknown(UnknownTrigger(raw)) = trigger {
                changed |= remap_raw_connection_ids(raw.get_mut("connectionIds"), remap);
            }
        }
        for entry in &mut next.unreadable {
            let triggers = entry
                .value
                .get_mut("triggers")
                .and_then(Value::as_array_mut);
            for trigger in triggers.into_iter().flatten() {
                changed |= remap_raw_connection_ids(trigger.get_mut("connectionIds"), remap);
            }
        }
        if !changed {
            return Ok(false);
        }
        self.persist(&next)?;
        *store = next;
        Ok(true)
    }

    /// List all stored automations.
    pub fn list(&self) -> Result<Vec<Automation>, TerminalError> {
        Ok(self.lock()?.automations.clone())
    }

    /// Get one automation by id.
    pub fn get(&self, id: &str) -> Result<Automation, TerminalError> {
        self.lock()?
            .automations
            .iter()
            .find(|a| a.id == id)
            .cloned()
            .ok_or_else(|| TerminalError::AutomationError(format!("Automation not found: {id}")))
    }

    /// Save (add or update) an automation, stamping timestamps.
    ///
    /// On update the original `createdAt` and the legacy provenance are kept;
    /// `updatedAt` is always set to now. Returns the stored automation.
    pub fn save(&self, automation: Automation) -> Result<Automation, TerminalError> {
        self.save_from(automation, SaveOrigin::User)
    }

    /// [`Self::save`] of an automation that came from a file or is a copy (#6019).
    /// Neither overwrites an automation that exists, except an import the user chose
    /// to replace one with ([`SaveOrigin::ImportReplace`], #6224), which must.
    pub fn save_from(
        &self,
        mut automation: Automation,
        origin: SaveOrigin,
    ) -> Result<Automation, TerminalError> {
        if automation.id.trim().is_empty() {
            return Err(TerminalError::AutomationError(
                "An automation needs an id".to_string(),
            ));
        }
        let now = chrono::Utc::now().to_rfc3339();
        let mut store = self.lock()?;
        let mut next = store.clone();
        if next.unreadable.iter().any(|u| u.id == automation.id) {
            return Err(TerminalError::AutomationError(format!(
                "The id {} belongs to an automation that this version of termiHub cannot read",
                automation.id
            )));
        }
        automation.updated_at = now.clone();
        // What a file brings starts nothing by itself (#5818, #6701): its triggers,
        // hotkeys included, are off until the user turns them on, whatever the
        // caller sent. The frontend switches them off too; this is the guarantee.
        // One without triggers has nothing to switch off, as in the frontend.
        if matches!(origin, SaveOrigin::Import | SaveOrigin::ImportReplace)
            && !automation.triggers.is_empty()
        {
            automation.triggers_enabled = false;
        }
        let before = store
            .automations
            .iter()
            .find(|a| a.id == automation.id)
            .cloned();
        match (&before, origin) {
            (Some(_), SaveOrigin::Import | SaveOrigin::CopyOf(_)) => {
                return Err(TerminalError::AutomationError(format!(
                    "An automation with the id {} exists already",
                    automation.id
                )));
            }
            (None, SaveOrigin::ImportReplace) => {
                return Err(TerminalError::AutomationError(format!(
                    "The automation to replace ({}) no longer exists",
                    automation.id
                )));
            }
            _ => {}
        }
        // Only the folder commands move an automation (#7907): an update keeps
        // the stored folder, and a new one keeps its folder only when it exists.
        automation.folder_id = match &before {
            Some(existing) => existing.folder_id.clone(),
            None => automation
                .folder_id
                .take()
                .filter(|id| next.folders.iter().any(|f| f.id == *id)),
        };
        match next.automations.iter_mut().find(|a| a.id == automation.id) {
            // The file's automation takes its place whole (#6224): only the id and
            // when it was first made stay.
            Some(existing) if origin == SaveOrigin::ImportReplace => {
                automation.created_at = existing.created_at.clone();
                *existing = automation.clone();
            }
            Some(existing) => {
                automation.created_at = existing.created_at.clone();
                if automation.legacy.is_none() {
                    automation.legacy = existing.legacy.clone();
                }
                // Nothing in this build can remove a field it does not know, so one
                // that a caller did not send back was lost on the way (#6009).
                for (key, value) in &existing.extra {
                    if !automation.extra.contains_key(key) {
                        automation.extra.insert(key.clone(), value.clone());
                    }
                }
                *existing = automation.clone();
            }
            None => {
                if automation.created_at.is_empty() {
                    automation.created_at = now;
                }
                next.automations.push(automation.clone());
            }
        }
        self.persist(&next)?;
        self.lock_trust()?
            .saved(&automation, before.as_ref(), origin, &store);
        *store = next;
        Ok(automation)
    }

    /// Put the automations in the order of `ids`, the order the user gave
    /// them in the sidebar (#7906), and persist it. Unnamed automations keep
    /// their order after the named ones; see `reorder_by_ids`.
    pub fn reorder(&self, ids: &[String]) -> Result<(), TerminalError> {
        let mut store = self.lock()?;
        let mut next = store.clone();
        if !reorder_by_ids(&mut next.automations, ids, |a| a.id.as_str()) {
            return Ok(());
        }
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    /// The Automations list's folders (#7907), in sibling order.
    pub fn folders(&self) -> Result<Vec<AutomationFolder>, TerminalError> {
        Ok(self.lock()?.folders.clone())
    }

    /// Store the whole folder list (#7907): created, renamed, moved, sorted or
    /// opened and closed folders. A list that does not hold together is refused
    /// with the reason; an automation whose folder is no longer in it moves to
    /// the top level.
    pub fn save_folders(&self, list: Vec<AutomationFolder>) -> Result<(), TerminalError> {
        self.update(|next| {
            list_folders::replace_folders(&mut next.folders, &mut next.automations, list)
                .map(|()| true)
        })
    }

    /// Delete a folder; what is in it moves to its parent (#7907).
    pub fn delete_folder(&self, folder_id: &str) -> Result<(), TerminalError> {
        self.update(|next| {
            list_folders::delete_folder(&mut next.folders, &mut next.automations, folder_id)
                .map(|()| true)
        })
    }

    /// Put automations into a folder (`None` = the top level) (#7907).
    pub fn move_to_folder(
        &self,
        ids: &[String],
        folder_id: Option<&str>,
    ) -> Result<(), TerminalError> {
        self.update(|next| {
            list_folders::move_to_folder(&next.folders, &mut next.automations, ids, folder_id)
        })
    }

    /// Apply `change` to a copy of the store and persist it when it says it
    /// changed something; the store is unchanged when it fails.
    fn update(
        &self,
        change: impl FnOnce(&mut AutomationStore) -> Result<bool, String>,
    ) -> Result<(), TerminalError> {
        let mut store = self.lock()?;
        let mut next = store.clone();
        if !change(&mut next).map_err(TerminalError::AutomationError)? {
            return Ok(());
        }
        self.persist(&next)?;
        *store = next;
        Ok(())
    }

    /// Delete an automation by id.
    pub fn delete(&self, id: &str) -> Result<(), TerminalError> {
        let mut store = self.lock()?;
        let mut next = store.clone();
        next.automations.retain(|a| a.id != id);
        if next.automations.len() == store.automations.len() {
            return Err(TerminalError::AutomationError(format!(
                "Automation not found: {id}"
            )));
        }
        self.persist(&next)?;
        let mut trust = self.lock_trust()?;
        for deleted in store.automations.iter().filter(|a| a.id == id) {
            trust.deleted(deleted);
        }
        *store = next;
        Ok(())
    }

    /// Whether the automations behind a command may run it (#6019).
    pub fn standing(
        &self,
        chain: &[String],
        program: &str,
        args: &[String],
        path: &Path,
    ) -> Standing {
        match (self.lock(), self.lock_trust()) {
            (Ok(store), Ok(trust)) => trust.standing(&store, chain, program, args, path),
            _ => Standing::Unknown,
        }
    }

    /// Remember the user's confirmation of a command (#6019).
    pub fn confirm_command(
        &self,
        chain: &[String],
        program: &str,
        args: &[String],
        path: &Path,
    ) -> Result<(), TerminalError> {
        let store = self.lock()?;
        self.lock_trust()?
            .confirm(&store, chain, program, args, path)
            .map_err(TerminalError::AutomationError)
    }

    /// The confirmed commands, per automation that is not the user's own (#6057).
    pub fn confirmed_commands(&self) -> Result<Vec<ConfirmedAutomation>, TerminalError> {
        let store = self.lock()?;
        let trust = self.lock_trust()?;
        Ok(trust
            .confirmed()
            .iter()
            .map(|(id, commands)| ConfirmedAutomation {
                automation_id: id.clone(),
                name: store
                    .automations
                    .iter()
                    .find(|a| a.id == *id)
                    .map(|a| a.name.clone()),
                commands: commands.clone(),
            })
            .collect())
    }

    /// Take confirmations back (#6057): see [`TrustBook::revoke`].
    pub fn revoke_confirmed(
        &self,
        id: Option<&str>,
        key: Option<&str>,
    ) -> Result<(), TerminalError> {
        self.lock_trust()?
            .revoke(id, key)
            .map_err(TerminalError::AutomationError)
    }

    fn lock_trust(&self) -> Result<MutexGuard<'_, TrustBook>, TerminalError> {
        self.trust
            .lock()
            .map_err(|e| TerminalError::AutomationError(e.to_string()))
    }

    fn lock(&self) -> Result<MutexGuard<'_, AutomationStore>, TerminalError> {
        self.store
            .lock()
            .map_err(|e| TerminalError::AutomationError(e.to_string()))
    }

    fn persist(&self, store: &AutomationStore) -> Result<(), TerminalError> {
        self.storage
            .save(store)
            .map_err(|e| TerminalError::AutomationError(e.to_string()))
    }
}

/// Re-point the saved-connection ids in a raw `connectionIds` list.
fn remap_raw_connection_ids(ids: Option<&mut Value>, remap: &ConnectionIdRemap) -> bool {
    let strings = ids
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(|v| match v {
            Value::String(id) => Some(id),
            _ => None,
        });
    remap.apply_all(strings)
}

/// Reports an automation that is kept but cannot be used here.
fn unreadable_warning(entry: &UnreadableAutomation) -> RecoveryWarning {
    RecoveryWarning {
        kind: RecoveryWarningKind::Recovered,
        backup_path: None,
        file_name: AutomationStore::FILE_NAME.to_string(),
        message: format!(
            "The automation {} cannot be read by this version of termiHub. It is kept \
             unchanged, but is not shown and does not run. It may come from a newer version.",
            quote_name(&entry.name())
        ),
        details: Some(entry.error.clone()),
    }
}
