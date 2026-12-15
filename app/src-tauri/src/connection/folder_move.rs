//! Moving a folder in the connection tree (#6839): re-parent it and/or change
//! its place among its siblings.
//!
//! A folder's id is its path (`Parent/Child`), so a re-parent changes the id of
//! the folder and of everything under it; [`apply_folder_move`] recomputes them
//! the way a rename does. Sibling order is the folders' array order (it is also
//! the order of the folder nodes in `connections.json`), so a move places the
//! folder at the requested index among its new siblings.
//!
//! A move is refused — never silently changed — when it would put a folder
//! into itself or one of its subfolders, or next to a sibling with the same
//! name. Refusing a name clash (instead of renaming, as other paths do) keeps a
//! move exactly reversible, which the frontend's Undo relies on.

use anyhow::{bail, Result};

use super::config::{ConnectionFolder, SavedConnection};
use super::manager::recompute_descendant_ids;
use super::tree::compute_folder_id;

/// Where a folder goes: under `parent_id` (`None` = the top level), at `index`
/// among its new siblings (`None` or past the end = last).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderMoveTarget<'a> {
    pub parent_id: Option<&'a str>,
    pub index: Option<usize>,
}

/// Whether `candidate` is `folder_id` or lies anywhere under it.
pub fn is_self_or_descendant(
    folders: &[ConnectionFolder],
    folder_id: &str,
    candidate: &str,
) -> bool {
    let mut current = Some(candidate.to_string());
    // Bounded by the folder count so a corrupt parent cycle cannot loop forever.
    for _ in 0..=folders.len() {
        let Some(id) = current else { return false };
        if id == folder_id {
            return true;
        }
        current = folders
            .iter()
            .find(|f| f.id == id)
            .and_then(|f| f.parent_id.clone());
    }
    false
}

fn display_parent(folders: &[ConnectionFolder], parent_id: Option<&str>) -> String {
    match parent_id.and_then(|id| folders.iter().find(|f| f.id == id)) {
        Some(parent) => format!("in \u{201c}{}\u{201d}", parent.name),
        None => "at the top level".to_string(),
    }
}

/// Move `folder_id` to `target`, recomputing the path-based ids of the folder
/// and its descendants. Returns the folder's id after the move.
///
/// # Errors
///
/// The folder or the target parent does not exist, the target is the folder
/// itself or one of its subfolders, or the target already holds a folder with
/// the same name. Nothing is changed then.
pub fn apply_folder_move(
    folders: &mut Vec<ConnectionFolder>,
    connections: &mut [SavedConnection],
    folder_id: &str,
    target: &FolderMoveTarget<'_>,
) -> Result<String> {
    let Some(from) = folders.iter().position(|f| f.id == folder_id) else {
        bail!("The folder no longer exists");
    };
    let name = folders[from].name.clone();
    if let Some(parent) = target.parent_id {
        if !folders.iter().any(|f| f.id == parent) {
            bail!("The target folder no longer exists");
        }
        if is_self_or_descendant(folders, folder_id, parent) {
            bail!("A folder cannot be moved into itself or one of its subfolders");
        }
    }
    if folders
        .iter()
        .any(|f| f.id != folder_id && f.parent_id.as_deref() == target.parent_id && f.name == name)
    {
        bail!(
            "A folder named \u{201c}{name}\u{201d} already exists {}",
            display_parent(folders, target.parent_id)
        );
    }

    // Re-parent: the folder and everything under it get new path ids.
    let new_id = compute_folder_id(target.parent_id, &name);
    folders[from].parent_id = target.parent_id.map(String::from);
    recompute_descendant_ids(connections, folders, folder_id, &new_id);

    // Place it among its new siblings.
    let moved = folders.remove(from);
    let siblings: Vec<usize> = folders
        .iter()
        .enumerate()
        .filter(|(_, f)| f.parent_id.as_deref() == target.parent_id)
        .map(|(i, _)| i)
        .collect();
    let at = match target.index {
        Some(i) if i < siblings.len() => siblings[i],
        _ => siblings.last().map_or(folders.len(), |last| last + 1),
    };
    folders.insert(at, moved);
    Ok(new_id)
}

#[cfg(test)]
#[path = "folder_move_tests.rs"]
mod tests;
