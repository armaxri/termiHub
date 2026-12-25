//! Closing a panel hands its space and focus to its merge neighbour (#8863).
//!
//! The authoritative twin of `app/src/store/appStore.closePanelNeighbour.test.ts`:
//! `remove_panel` and `close_tab_structure` must focus the panel
//! `merge_target_leaf` names (the one before, else after) when the removed panel
//! held focus, and `remove_leaf` must give it the freed share alone.

use serde_json::Value;

use super::*;
use termihub_core::layout::panel_tree::{get_all_leaves, Direction, LeafPanel, PanelNode, Tab};

fn leaf(id: &str) -> PanelNode {
    let tab = Tab {
        id: format!("t-{id}"),
        session_id: None,
        content_type: "terminal".to_string(),
    };
    PanelNode::Leaf(LeafPanel {
        id: id.to_string(),
        active_tab_id: Some(tab.id.clone()),
        tabs: vec![tab],
    })
}

fn split(id: &str, direction: Direction, children: Vec<PanelNode>, sizes: &[f64]) -> PanelNode {
    PanelNode::Split(SplitContainer {
        id: id.to_string(),
        direction,
        children,
        sizes: Some(sizes.to_vec()),
        last_active_leaf_id: None,
    })
}

/// 60/20/20 row: a | b | c.
fn row() -> PanelNode {
    split(
        "row",
        Direction::Horizontal,
        vec![leaf("a"), leaf("b"), leaf("c")],
        &[60.0, 20.0, 20.0],
    )
}

/// 2×2 grid: rows top (tl | tr) and bottom (bl | br).
fn grid() -> PanelNode {
    split(
        "grid",
        Direction::Vertical,
        vec![
            split(
                "top",
                Direction::Horizontal,
                vec![leaf("tl"), leaf("tr")],
                &[50.0, 50.0],
            ),
            split(
                "bottom",
                Direction::Horizontal,
                vec![leaf("bl"), leaf("br")],
                &[30.0, 70.0],
            ),
        ],
        &[40.0, 60.0],
    )
}

fn seeded(root: PanelNode, active: &str) -> LayoutStore {
    let store = LayoutStore::new();
    store.seed_for_test("C", root, Some(active.to_string()));
    store
}

fn root_of(store: &LayoutStore) -> PanelNode {
    serde_json::from_value(store.snapshot("C")["root"].clone()).expect("root deserializes")
}

fn active_of(store: &LayoutStore) -> Option<String> {
    match store.snapshot("C")["activePanelId"].clone() {
        Value::String(s) => Some(s),
        _ => None,
    }
}

fn root_sizes(store: &LayoutStore) -> Vec<f64> {
    match root_of(store) {
        PanelNode::Split(s) => s.sizes.expect("root split keeps sizes"),
        PanelNode::Leaf(_) => panic!("expected a split root"),
    }
}

fn leaf_ids(store: &LayoutStore) -> Vec<String> {
    get_all_leaves(&root_of(store))
        .iter()
        .map(|l| l.id.clone())
        .collect()
}

#[test]
fn remove_panel_on_a_focused_middle_panel_grows_and_focuses_the_one_before() {
    let store = seeded(row(), "b");
    store.remove_panel("C", None, "b").unwrap();
    assert_eq!(leaf_ids(&store), ["a", "c"]);
    assert_eq!(root_sizes(&store), [80.0, 20.0]);
    assert_eq!(active_of(&store).as_deref(), Some("a"));
}

#[test]
fn remove_panel_on_a_focused_first_panel_grows_and_focuses_the_one_after() {
    let store = seeded(row(), "a");
    store.remove_panel("C", None, "a").unwrap();
    assert_eq!(root_sizes(&store), [80.0, 20.0]);
    assert_eq!(active_of(&store).as_deref(), Some("b"));
}

#[test]
fn remove_panel_on_an_unfocused_panel_keeps_focus() {
    let store = seeded(row(), "c");
    store.remove_panel("C", None, "b").unwrap();
    assert_eq!(root_sizes(&store), [80.0, 20.0]);
    assert_eq!(active_of(&store).as_deref(), Some("c"));
}

#[test]
fn remove_panel_on_a_focused_last_panel_focuses_the_one_before_not_the_first() {
    let store = seeded(row(), "c");
    store.remove_panel("C", None, "c").unwrap();
    assert_eq!(root_sizes(&store), [60.0, 40.0]);
    assert_eq!(active_of(&store).as_deref(), Some("b"));
}

#[test]
fn closing_the_last_tab_of_a_focused_last_panel_does_the_same() {
    let store = seeded(row(), "c");
    store.close_tab_structure("C", None, "t-c").unwrap();
    assert_eq!(leaf_ids(&store), ["a", "b"]);
    assert_eq!(root_sizes(&store), [60.0, 40.0]);
    assert_eq!(active_of(&store).as_deref(), Some("b"));
}

#[test]
fn grid_closing_each_focused_corner_focuses_its_row_neighbour() {
    for (closed, focus, survivors) in [
        ("tl", "tr", ["tr", "bl", "br"]),
        ("tr", "tl", ["tl", "bl", "br"]),
        ("bl", "br", ["tl", "tr", "br"]),
        ("br", "bl", ["tl", "tr", "bl"]),
    ] {
        let store = seeded(grid(), closed);
        store.remove_panel("C", None, closed).unwrap();
        assert_eq!(
            active_of(&store).as_deref(),
            Some(focus),
            "closing {closed}"
        );
        assert_eq!(leaf_ids(&store), survivors, "closing {closed}");
        assert_eq!(root_sizes(&store), [40.0, 60.0], "closing {closed}");
    }
}

#[test]
fn nested_closing_a_focused_panel_beside_a_split_focuses_its_last_focused_leaf() {
    let mut inner = split(
        "inner",
        Direction::Vertical,
        vec![leaf("i1"), leaf("i2")],
        &[50.0, 50.0],
    );
    if let PanelNode::Split(s) = &mut inner {
        s.last_active_leaf_id = Some("i2".to_string());
    }
    let root = split(
        "outer",
        Direction::Horizontal,
        vec![inner, leaf("x"), leaf("y")],
        &[30.0, 30.0, 40.0],
    );
    let store = seeded(root, "x");
    store.close_tab_structure("C", None, "t-x").unwrap();
    assert_eq!(active_of(&store).as_deref(), Some("i2"));
    assert_eq!(root_sizes(&store), [60.0, 40.0]);
    assert_eq!(leaf_ids(&store), ["i1", "i2", "y"]);
}
