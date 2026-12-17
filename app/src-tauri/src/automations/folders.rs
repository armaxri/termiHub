//! Folders of the Automations list (#7907).
//!
//! The list's folders behave like connection folders: they nest, keep the
//! user's sibling order (the order of the stored list) and remember whether
//! they are open. An automation names its folder in `folderId`; one without a
//! folder, or whose folder is gone, is at the top level.
//!
//! These are pure functions on [`AutomationStore`]; the manager persists the
//! result.

use std::collections::{HashMap, HashSet};

use super::config::AutomationFolder;
use super::store::AutomationStore;

/// Check a whole folder list before it is stored: every folder has an id and
/// a name, ids are unique, each parent exists, no folder is inside itself and
/// no two siblings share a name. The error says what is wrong, in words.
pub fn validate_folders(folders: &[AutomationFolder]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for folder in folders {
        if folder.id.trim().is_empty() {
            return Err("A folder needs an id".to_string());
        }
        if folder.name.trim().is_empty() {
            return Err("A folder needs a name".to_string());
        }
        if !ids.insert(folder.id.as_str()) {
            return Err(format!("Two folders have the id {}", folder.id));
        }
    }
    let parent_of: HashMap<&str, Option<&str>> = folders
        .iter()
        .map(|f| (f.id.as_str(), f.parent_id.as_deref()))
        .collect();
    for folder in folders {
        if let Some(parent) = folder.parent_id.as_deref() {
            if !parent_of.contains_key(parent) {
                return Err(format!(
                    "The folder “{}” is in a folder that does not exist",
                    folder.name
                ));
            }
        }
        // Walk up: a cycle comes back to the folder (bounded by the count).
        let mut current = folder.parent_id.as_deref();
        for _ in 0..=folders.len() {
            match current {
                Some(id) if id == folder.id => {
                    return Err(format!(
                        "The folder “{}” cannot be inside itself",
                        folder.name
                    ));
                }
                Some(id) => current = parent_of.get(id).copied().flatten(),
                None => break,
            }
        }
    }
    let mut names = HashSet::new();
    for folder in folders {
        if !names.insert((folder.parent_id.as_deref(), folder.name.as_str())) {
            return Err(format!(
                "Two folders in the same place are named “{}”",
                folder.name
            ));
        }
    }
    Ok(())
}

/// Store `folders` as the list's folders. An automation whose folder is no
/// longer among them moves to the top level, so none is ever hidden.
pub fn replace_folders(
    store: &mut AutomationStore,
    folders: Vec<AutomationFolder>,
) -> Result<(), String> {
    validate_folders(&folders)?;
    store.folders = folders;
    clear_dangling_folder_ids(store);
    Ok(())
}

/// Delete a folder and keep what is in it: its automations and subfolders
/// move to the folder's parent, the way a connection folder's do. Unknown
/// folder ids are an error.
pub fn delete_folder(store: &mut AutomationStore, folder_id: &str) -> Result<(), String> {
    let Some(index) = store.folders.iter().position(|f| f.id == folder_id) else {
        return Err(format!("Folder not found: {folder_id}"));
    };
    let parent = store.folders[index].parent_id.clone();
    store.folders.remove(index);
    for folder in &mut store.folders {
        if folder.parent_id.as_deref() == Some(folder_id) {
            folder.parent_id = parent.clone();
        }
    }
    for automation in &mut store.automations {
        if automation.folder_id.as_deref() == Some(folder_id) {
            automation.folder_id = parent.clone();
        }
    }
    // Two folders of the same name now side by side: the moved one is renamed
    // as a new folder would be, so nothing is lost and the names stay apart.
    dedupe_sibling_names(&mut store.folders);
    Ok(())
}

/// Put the automations with these ids into `folder_id` (`None` = the top
/// level). Unknown automation ids are skipped; an unknown folder is an error.
pub fn move_to_folder(
    store: &mut AutomationStore,
    ids: &[String],
    folder_id: Option<&str>,
) -> Result<bool, String> {
    if let Some(folder) = folder_id {
        if !store.folders.iter().any(|f| f.id == folder) {
            return Err(format!("Folder not found: {folder}"));
        }
    }
    let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let mut changed = false;
    for automation in &mut store.automations {
        if wanted.contains(automation.id.as_str())
            && automation.folder_id.as_deref() != folder_id
        {
            automation.folder_id = folder_id.map(str::to_string);
            changed = true;
        }
    }
    Ok(changed)
}

/// An automation whose folder does not exist (a hand-edited file, or one an
/// older build wrote) is at the top level.
pub fn clear_dangling_folder_ids(store: &mut AutomationStore) -> bool {
    let known: HashSet<&str> = store.folders.iter().map(|f| f.id.as_str()).collect();
    let mut changed = false;
    for automation in &mut store.automations {
        if automation
            .folder_id
            .as_deref()
            .is_some_and(|id| !known.contains(id))
        {
            automation.folder_id = None;
            changed = true;
        }
    }
    changed
}

/// Make a loaded folder list usable whatever a hand-edited file holds: when
/// it fails [`validate_folders`], every folder moves to the top level and
/// twin names are told apart, so no folder is lost or loops. Then every
/// automation whose folder is gone is at the top level.
pub fn repair_loaded(store: &mut AutomationStore) {
    if validate_folders(&store.folders).is_err() {
        let mut ids = HashSet::new();
        store.folders.retain(|f| {
            !f.id.trim().is_empty() && !f.name.trim().is_empty() && ids.insert(f.id.clone())
        });
        for folder in &mut store.folders {
            folder.parent_id = None;
        }
        dedupe_sibling_names(&mut store.folders);
    }
    clear_dangling_folder_ids(store);
}

/// Rename the later of two same-named sibling folders to `Name (1)`, `Name (2)`….
fn dedupe_sibling_names(folders: &mut [AutomationFolder]) {
    let mut seen: HashSet<(Option<String>, String)> = HashSet::new();
    for i in 0..folders.len() {
        let parent = folders[i].parent_id.clone();
        let base = folders[i].name.clone();
        let mut name = base.clone();
        let mut n = 1;
        while seen.contains(&(parent.clone(), name.clone())) {
            name = format!("{base} ({n})");
            n += 1;
        }
        folders[i].name = name.clone();
        seen.insert((parent, name));
    }
}
