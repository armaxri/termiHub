//! Folders of a user-ordered list (#9278): the stored half of the one folder
//! tree the sidebar draws for SSH tunnels and file servers, and the folder
//! rules of the Automations list (#9311).
//!
//! The folders behave like connection and automation folders: they nest, keep
//! the user's sibling order (the order of the stored list) and remember whether
//! they are open. An entry names its folder in `folderId`; one without a folder,
//! or whose folder is gone, is at the top level, so it never hides.
//!
//! These are pure functions over a folder list and the list's entries; the
//! owning manager persists the result.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

/// A folder of a user-ordered list: the shape every foldered list shares, so
/// all of them render through the one folder tree. Sibling order is the order
/// of the stored list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct ListFolder {
    /// Unique folder identifier.
    pub id: String,
    /// The folder's name, unique among its siblings.
    pub name: String,
    /// The folder it is in; `null` at the top level.
    #[serde(default)]
    pub parent_id: Option<String>,
    /// Whether the folder shows its contents (the remembered collapse state).
    #[serde(default = "default_expanded")]
    pub is_expanded: bool,
    /// Keys this build does not know, kept verbatim.
    #[serde(flatten, default)]
    #[cfg_attr(test, ts(skip))]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

fn default_expanded() -> bool {
    true
}

/// An entry of a foldered list: it has an id and names its folder.
pub trait FolderedEntry {
    /// The entry's stable id.
    fn foldered_id(&self) -> &str;
    /// The folder the entry is in; `None` at the top level.
    fn folder_id(&self) -> Option<&str>;
    /// Put the entry into a folder (`None` = the top level).
    fn set_folder_id(&mut self, folder_id: Option<String>);
}

/// Check a whole folder list before it is stored: every folder has an id and
/// a name, ids are unique, each parent exists, no folder is inside itself and
/// no two siblings share a name. The error says what is wrong, in words.
pub fn validate_folders(folders: &[ListFolder]) -> Result<(), String> {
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

/// Store `next` as the list's folders. An entry whose folder is no longer
/// among them moves to the top level.
pub fn replace_folders<E: FolderedEntry>(
    folders: &mut Vec<ListFolder>,
    entries: &mut [E],
    next: Vec<ListFolder>,
) -> Result<(), String> {
    validate_folders(&next)?;
    *folders = next;
    clear_dangling_folder_ids(folders, entries);
    Ok(())
}

/// Delete a folder and keep what is in it: its entries and subfolders move to
/// the folder's parent. An unknown folder id is an error.
pub fn delete_folder<E: FolderedEntry>(
    folders: &mut Vec<ListFolder>,
    entries: &mut [E],
    folder_id: &str,
) -> Result<(), String> {
    let Some(index) = folders.iter().position(|f| f.id == folder_id) else {
        return Err(format!("Folder not found: {folder_id}"));
    };
    let parent = folders[index].parent_id.clone();
    folders.remove(index);
    for folder in folders.iter_mut() {
        if folder.parent_id.as_deref() == Some(folder_id) {
            folder.parent_id = parent.clone();
        }
    }
    for entry in entries.iter_mut() {
        if entry.folder_id() == Some(folder_id) {
            entry.set_folder_id(parent.clone());
        }
    }
    // Two folders of the same name now side by side: the moved one is renamed,
    // so nothing is lost and the names stay apart.
    dedupe_sibling_names(folders);
    Ok(())
}

/// Put the entries with these ids into `folder_id` (`None` = the top level).
/// Unknown entry ids are skipped; an unknown folder is an error. Returns
/// whether anything moved.
pub fn move_to_folder<E: FolderedEntry>(
    folders: &[ListFolder],
    entries: &mut [E],
    ids: &[String],
    folder_id: Option<&str>,
) -> Result<bool, String> {
    if let Some(folder) = folder_id {
        if !folders.iter().any(|f| f.id == folder) {
            return Err(format!("Folder not found: {folder}"));
        }
    }
    let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let mut changed = false;
    for entry in entries.iter_mut() {
        if wanted.contains(entry.foldered_id()) && entry.folder_id() != folder_id {
            entry.set_folder_id(folder_id.map(str::to_string));
            changed = true;
        }
    }
    Ok(changed)
}

/// An entry whose folder does not exist (a hand-edited file, or a folder
/// deleted meanwhile) is at the top level. Returns whether one changed.
pub fn clear_dangling_folder_ids<E: FolderedEntry>(
    folders: &[ListFolder],
    entries: &mut [E],
) -> bool {
    let known: HashSet<&str> = folders.iter().map(|f| f.id.as_str()).collect();
    let mut changed = false;
    for entry in entries.iter_mut() {
        if entry.folder_id().is_some_and(|id| !known.contains(id)) {
            entry.set_folder_id(None);
            changed = true;
        }
    }
    changed
}

/// Make a loaded folder list usable whatever a hand-edited file holds: when
/// it fails [`validate_folders`], every folder moves to the top level and
/// twin names are told apart, so no folder is lost or loops. Then every
/// entry whose folder is gone is at the top level.
pub fn repair_loaded<E: FolderedEntry>(folders: &mut Vec<ListFolder>, entries: &mut [E]) {
    if validate_folders(folders).is_err() {
        let mut ids = HashSet::new();
        folders.retain(|f| {
            !f.id.trim().is_empty() && !f.name.trim().is_empty() && ids.insert(f.id.clone())
        });
        for folder in folders.iter_mut() {
            folder.parent_id = None;
        }
        dedupe_sibling_names(folders);
    }
    clear_dangling_folder_ids(folders, entries);
}

/// The names of the folders from the top level down to `folder_id` (#9419):
/// where an entry sits, in words a file carries to another machine. Empty
/// for the top level or an unknown folder; a looping parent chain stops.
pub fn folder_path(folders: &[ListFolder], folder_id: Option<&str>) -> Vec<String> {
    let mut path = Vec::new();
    let mut current = folder_id;
    for _ in 0..folders.len() {
        let Some(id) = current else { break };
        let Some(folder) = folders.iter().find(|f| f.id == id) else {
            break;
        };
        path.push(folder.name.clone());
        current = folder.parent_id.as_deref();
    }
    path.reverse();
    path
}

/// The folder at `path` (names from the top level down), made where missing
/// (#9419): an import puts an entry back into the folder it had. Each missing
/// folder takes an id from `new_id` and opens. `None` for an empty path (the
/// top level) or a blank name in it.
pub fn ensure_folder_path(
    folders: &mut Vec<ListFolder>,
    path: &[String],
    mut new_id: impl FnMut() -> String,
) -> Option<String> {
    let mut parent: Option<String> = None;
    for name in path {
        let name = name.trim();
        if name.is_empty() {
            return None;
        }
        let found = folders
            .iter()
            .find(|f| f.parent_id == parent && f.name == name)
            .map(|f| f.id.clone());
        let id = found.unwrap_or_else(|| {
            let id = new_id();
            folders.push(ListFolder {
                id: id.clone(),
                name: name.to_string(),
                parent_id: parent.clone(),
                is_expanded: true,
                extra: serde_json::Map::new(),
            });
            id
        });
        parent = Some(id);
    }
    parent
}

/// Rename the later of two same-named sibling folders to `Name (1)`, `Name (2)`….
fn dedupe_sibling_names(folders: &mut [ListFolder]) {
    let mut seen: HashSet<(Option<String>, String)> = HashSet::new();
    for folder in folders.iter_mut() {
        let parent = folder.parent_id.clone();
        let base = folder.name.clone();
        let mut name = base.clone();
        let mut n = 1;
        while seen.contains(&(parent.clone(), name.clone())) {
            name = format!("{base} ({n})");
            n += 1;
        }
        folder.name = name.clone();
        seen.insert((parent, name));
    }
}

#[cfg(test)]
#[path = "list_folders_tests.rs"]
mod tests;
