//! The one way a user-ordered list is reordered and stored (#7906).
//!
//! Every sidebar list with a user order (connections, remote agents,
//! automations, workspaces, schedules, network monitors, favorites, and the
//! connections saved on an agent, #7977) is stored in that order. A reorder
//! command sends the full id order the user made; `reorder_by_ids` applies
//! it, on the desktop and on the agent alike.

/// Put `items` in the order of `ids`.
///
/// Ids that name no item are skipped, and items whose id is not in `ids` (one
/// another window added a moment ago, or one the list does not show) keep
/// their relative order after the named ones, so a reorder never drops or
/// duplicates an item. Returns whether the order changed.
pub fn reorder_by_ids<T>(items: &mut Vec<T>, ids: &[String], id_of: impl Fn(&T) -> &str) -> bool {
    let rank = |item: &T| {
        ids.iter()
            .position(|id| id == id_of(item))
            .unwrap_or(ids.len())
    };
    let before: Vec<usize> = items.iter().map(&rank).collect();
    let mut indexed: Vec<(usize, usize, T)> = items
        .drain(..)
        .enumerate()
        .map(|(index, item)| (before[index], index, item))
        .collect();
    // Stable by (rank, original index): unnamed items keep their order at the end.
    indexed.sort_by_key(|(rank, index, _)| (*rank, *index));
    let changed = indexed
        .iter()
        .enumerate()
        .any(|(position, (_, index, _))| position != *index);
    items.extend(indexed.into_iter().map(|(_, _, item)| item));
    changed
}

#[cfg(test)]
mod tests {
    use super::reorder_by_ids;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn order(list: &[&str], wanted: &[&str]) -> (Vec<String>, bool) {
        let mut items = ids(list);
        let changed = reorder_by_ids(&mut items, &ids(wanted), |s| s.as_str());
        (items, changed)
    }

    #[test]
    fn applies_the_given_order() {
        assert_eq!(
            order(&["a", "b", "c"], &["c", "a", "b"]),
            (ids(&["c", "a", "b"]), true)
        );
    }

    #[test]
    fn keeps_unnamed_items_after_the_named_ones_in_their_order() {
        assert_eq!(
            order(&["a", "x", "b", "y"], &["b", "a"]),
            (ids(&["b", "a", "x", "y"]), true)
        );
    }

    #[test]
    fn skips_unknown_ids_and_never_drops_or_duplicates() {
        assert_eq!(
            order(&["a", "b"], &["gone", "b", "b", "a"]),
            (ids(&["b", "a"]), true)
        );
    }

    #[test]
    fn reports_an_unchanged_order() {
        assert_eq!(order(&["a", "b"], &["a", "b"]), (ids(&["a", "b"]), false));
    }
}
