//! The user's order of the Favorites group (#7977).
//!
//! The group lists the starred saved connections and the starred connections
//! saved on agents. Their order is kept in settings (`favoritesOrder`) as the
//! rows' keys, and moved through the shared `reorder_by_ids` (#7906).

use super::settings::AppSettings;
use crate::utils::reorder::reorder_by_ids;

/// Put the Favorites group in the order of `keys`, the full order the user
/// made. A key the stored order does not hold yet (a favorite starred since)
/// joins it; a stored key `keys` does not name (a favorite the group does not
/// show now) keeps its place after the named ones. Returns whether the stored
/// order changed.
pub fn apply_favorites_order(settings: &mut AppSettings, keys: &[String]) -> bool {
    let before = settings.favorites_order.clone();
    let mut order = before.clone().unwrap_or_default();
    for key in keys {
        if !order.contains(key) {
            order.push(key.clone());
        }
    }
    reorder_by_ids(&mut order, keys, |k| k.as_str());
    let changed = before.as_ref() != Some(&order);
    settings.favorites_order = Some(order);
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn with_order(order: Option<&[&str]>) -> AppSettings {
        AppSettings {
            favorites_order: order.map(keys),
            ..AppSettings::default()
        }
    }

    #[test]
    fn stores_the_first_order() {
        let mut settings = with_order(None);
        let wanted = keys(&["agent:a1:d1", "saved:c1", "saved:c2"]);
        assert!(apply_favorites_order(&mut settings, &wanted));
        assert_eq!(settings.favorites_order, Some(wanted));
    }

    #[test]
    fn applies_a_new_order() {
        let mut settings = with_order(Some(&["saved:c1", "saved:c2", "saved:c3"]));
        assert!(apply_favorites_order(
            &mut settings,
            &keys(&["saved:c3", "saved:c1", "saved:c2"])
        ));
        assert_eq!(
            settings.favorites_order,
            Some(keys(&["saved:c3", "saved:c1", "saved:c2"]))
        );
    }

    #[test]
    fn keeps_keys_it_does_not_name_at_the_end() {
        // `agent:a1:d1` is not shown now (its agent is hidden): it keeps its
        // place after the named ones, and comes back there.
        let mut settings = with_order(Some(&["agent:a1:d1", "saved:c1", "saved:c2"]));
        assert!(apply_favorites_order(
            &mut settings,
            &keys(&["saved:c2", "saved:c1"])
        ));
        assert_eq!(
            settings.favorites_order,
            Some(keys(&["saved:c2", "saved:c1", "agent:a1:d1"]))
        );
    }

    #[test]
    fn adds_a_new_favorite_where_the_order_puts_it() {
        let mut settings = with_order(Some(&["saved:c1", "saved:c2"]));
        assert!(apply_favorites_order(
            &mut settings,
            &keys(&["saved:c2", "saved:new", "saved:c1"])
        ));
        assert_eq!(
            settings.favorites_order,
            Some(keys(&["saved:c2", "saved:new", "saved:c1"]))
        );
    }

    #[test]
    fn reports_an_unchanged_order() {
        let mut settings = with_order(Some(&["saved:c1", "saved:c2"]));
        assert!(!apply_favorites_order(
            &mut settings,
            &keys(&["saved:c1", "saved:c2"])
        ));
    }

    #[test]
    fn the_order_survives_a_save_and_load() {
        let settings = with_order(Some(&["saved:c2", "saved:c1"]));
        let json = serde_json::to_string(&settings).expect("serialize");
        assert!(json.contains("\"favoritesOrder\":[\"saved:c2\",\"saved:c1\"]"));
        let back: AppSettings = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.favorites_order, Some(keys(&["saved:c2", "saved:c1"])));
    }
}
