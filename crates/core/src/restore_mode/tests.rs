//! Unit tests (mirroring `restoreMode.test.ts`) plus property tests over the
//! session-pruning invariants.

use super::*;
use proptest::prelude::*;
use serde_json::json;

/// Build an [`AppSettings`] from the two fields the decision reads.
fn settings(mode: Option<&str>, legacy: Option<bool>) -> AppSettings {
    AppSettings {
        restore_last_session_mode: mode.map(str::to_string),
        restore_last_session_on_startup: legacy,
    }
}

/// A leaf node from a list of tabs.
fn leaf(tabs: Vec<WorkspaceTabDef>) -> WorkspaceLayoutNode {
    WorkspaceLayoutNode::Leaf(WorkspaceLeafNode {
        tabs,
        active_tab_index: None,
    })
}

/// A single-group session wrapping `layout`.
fn one_group_session(layout: WorkspaceLayoutNode) -> LastSession {
    LastSession {
        version: "1".to_string(),
        tab_groups: vec![WorkspaceTabGroupDef {
            name: "Group".to_string(),
            color: None,
            layout,
            window_id: None,
            active_panel_index: None,
            extra: Default::default(),
        }],
        active_group_index: 0,
        windows: None,
        extra: Default::default(),
    }
}

/// An inline-config tab with an optional title.
fn inline_tab(title: Option<&str>, type_: &str, config: serde_json::Value) -> WorkspaceTabDef {
    WorkspaceTabDef {
        title: title.map(str::to_string),
        inline_config: Some(InlineConfig {
            type_: type_.to_string(),
            config,
        }),
        ..Default::default()
    }
}

// ── resolveRestoreMode ───────────────────────────────────────────────────────

#[test]
fn resolve_returns_explicit_mode_when_set() {
    assert_eq!(
        resolve_restore_mode(&settings(Some("never"), None)),
        RestoreLastSessionMode::Never
    );
    assert_eq!(
        resolve_restore_mode(&settings(Some("ask"), None)),
        RestoreLastSessionMode::Ask
    );
    assert_eq!(
        resolve_restore_mode(&settings(Some("always"), None)),
        RestoreLastSessionMode::Always
    );
}

#[test]
fn resolve_prefers_explicit_over_legacy_boolean() {
    assert_eq!(
        resolve_restore_mode(&settings(Some("always"), Some(false))),
        RestoreLastSessionMode::Always
    );
}

#[test]
fn resolve_migrates_legacy_false_to_never() {
    assert_eq!(
        resolve_restore_mode(&settings(None, Some(false))),
        RestoreLastSessionMode::Never
    );
}

#[test]
fn resolve_defaults_to_ask_when_nothing_set() {
    assert_eq!(
        resolve_restore_mode(&settings(None, None)),
        RestoreLastSessionMode::Ask
    );
}

#[test]
fn resolve_defaults_to_ask_when_legacy_true() {
    assert_eq!(
        resolve_restore_mode(&settings(None, Some(true))),
        RestoreLastSessionMode::Ask
    );
}

#[test]
fn resolve_falls_through_to_ask_for_out_of_range_mode() {
    assert_eq!(
        resolve_restore_mode(&settings(Some("bogus"), None)),
        RestoreLastSessionMode::Ask
    );
}

// ── summarizeLastSession ─────────────────────────────────────────────────────

fn nested_session() -> LastSession {
    one_group_session(WorkspaceLayoutNode::Split(WorkspaceSplitNode {
        direction: SplitDirection::Horizontal,
        children: vec![
            leaf(vec![
                inline_tab(Some("prod-db"), "ssh", json!({ "host": "prod-db" })),
                inline_tab(None, "serial", json!({ "device": "/dev/ttyUSB0" })),
            ]),
            leaf(vec![inline_tab(None, "local", json!({ "shell": "bash" }))]),
        ],
        sizes: None,
    }))
}

#[test]
fn summarize_counts_every_tab_across_nested_leaves() {
    assert_eq!(summarize_last_session(&nested_session(), &[]).tab_count, 3);
}

#[test]
fn summarize_uses_title_override_and_type_labels() {
    let tabs = summarize_last_session(&nested_session(), &[]).tabs;
    assert_eq!(tabs[0].title, "prod-db");
    assert_eq!(tabs[0].type_label, "SSH");
    // No title falls back to the device path with the Serial badge.
    assert_eq!(tabs[1].title, "/dev/ttyUSB0");
    assert_eq!(tabs[1].type_label, "Serial");
    assert_eq!(tabs[2].title, "Local");
    assert_eq!(tabs[2].type_label, "Local");
}

#[test]
fn summarize_derives_a_probe_target_per_tab() {
    let tabs = summarize_last_session(&nested_session(), &[]).tabs;
    assert_eq!(
        tabs[0].target,
        Some(RestoreTabTarget {
            kind: TargetKind::Host,
            host: Some("prod-db".to_string()),
            port: Some(22),
            device: None,
            agent_id: None,
        })
    );
    assert_eq!(
        tabs[1].target,
        Some(RestoreTabTarget {
            kind: TargetKind::Serial,
            host: None,
            port: None,
            device: Some("/dev/ttyUSB0".to_string()),
            agent_id: None,
        })
    );
    assert_eq!(
        tabs[2].target.as_ref().map(|t| t.kind),
        Some(TargetKind::Local)
    );
}

#[test]
fn summarize_uses_the_telnet_default_port() {
    let session = one_group_session(leaf(vec![inline_tab(
        None,
        "telnet",
        json!({ "host": "switch" }),
    )]));
    assert_eq!(
        summarize_last_session(&session, &[]).tabs[0].target,
        Some(RestoreTabTarget {
            kind: TargetKind::Host,
            host: Some("switch".to_string()),
            port: Some(23),
            device: None,
            agent_id: None,
        })
    );
}

#[test]
fn summarize_honours_an_explicit_host_port() {
    let session = one_group_session(leaf(vec![inline_tab(
        None,
        "ssh",
        json!({ "host": "h", "port": 2222 }),
    )]));
    assert_eq!(
        summarize_last_session(&session, &[]).tabs[0]
            .target
            .as_ref()
            .and_then(|t| t.port),
        Some(2222)
    );
}

#[test]
fn summarize_resolves_a_connection_ref_target() {
    let connections = vec![SavedConnection {
        id: "c1".to_string(),
        config: ConnectionConfig {
            type_: "ssh".to_string(),
            config: json!({ "host": "10.0.0.5", "port": 22 }),
        },
    }];
    let session = one_group_session(leaf(vec![WorkspaceTabDef {
        connection_ref: Some("c1".to_string()),
        title: Some("prod".to_string()),
        ..Default::default()
    }]));
    assert_eq!(
        summarize_last_session(&session, &connections).tabs[0].target,
        Some(RestoreTabTarget {
            kind: TargetKind::Host,
            host: Some("10.0.0.5".to_string()),
            port: Some(22),
            device: None,
            agent_id: None,
        })
    );
    // Without the connections the ref cannot resolve → not network-probed.
    assert_eq!(
        summarize_last_session(&session, &[]).tabs[0]
            .target
            .as_ref()
            .map(|t| t.kind),
        Some(TargetKind::Local)
    );
}

#[test]
fn summarize_marks_a_tab_whose_saved_connection_was_deleted_unreachable() {
    // #8957: restored, such a tab is a placeholder, so the dialog lists it
    // unticked with the reason instead of ticked as a local shell.
    let connections = vec![SavedConnection {
        id: "c1".to_string(),
        config: ConnectionConfig {
            type_: "ssh".to_string(),
            config: json!({ "host": "10.0.0.5" }),
        },
    }];
    let session = one_group_session(leaf(vec![
        WorkspaceTabDef {
            connection_ref: Some("gone".to_string()),
            initial_command: Some("make deploy".to_string()),
            ..Default::default()
        },
        WorkspaceTabDef {
            connection_ref: Some("c1".to_string()),
            ..Default::default()
        },
    ]));
    let tabs = summarize_last_session(&session, &connections).tabs;
    assert_eq!(tabs[0].reachability.as_deref(), Some("unreachable"));
    assert_eq!(
        tabs[0].unreachable_reason.as_deref(),
        Some(CONNECTION_DELETED_REASON)
    );
    assert_eq!(tabs[1].reachability, None);
    assert_eq!(tabs[1].unreachable_reason, None);
}

#[test]
fn summarize_derives_an_agent_target() {
    let session = one_group_session(leaf(vec![WorkspaceTabDef {
        agent_ref: Some(AgentRef {
            agent_id: "a1".to_string(),
            definition_id: "d1".to_string(),
        }),
        ..Default::default()
    }]));
    assert_eq!(
        summarize_last_session(&session, &[]).tabs[0].target,
        Some(RestoreTabTarget {
            kind: TargetKind::Agent,
            host: None,
            port: None,
            device: None,
            agent_id: Some("a1".to_string()),
        })
    );
    assert_eq!(
        summarize_last_session(&session, &[]).tabs[0].type_label,
        "Agent"
    );
}

#[test]
fn summarize_marks_only_background_sessions_as_reattaching() {
    let agent = |definition_id: &str, background_session: bool| WorkspaceTabDef {
        agent_ref: Some(AgentRef {
            agent_id: "a1".to_string(),
            definition_id: definition_id.to_string(),
        }),
        background_session,
        ..Default::default()
    };
    let session = one_group_session(leaf(vec![agent("d1", true), agent("d2", false)]));
    let tabs = summarize_last_session(&session, &[]).tabs;
    assert!(tabs[0].reattaches);
    assert!(!tabs[1].reattaches);
    // Saved and reported only when true.
    let json = serde_json::to_value(&tabs[1]).expect("serialize tab info");
    assert!(json.get("reattaches").is_none());
}

#[test]
fn background_session_flag_is_flat_and_optional() {
    // An older file has no flag and loads unchanged.
    let old: WorkspaceTabDef =
        serde_json::from_value(json!({ "agentRef": { "agentId": "a1", "definitionId": "d1" } }))
            .expect("old tab");
    assert!(!old.background_session);
    assert!(old.extra.is_empty());
    assert!(serde_json::to_value(&old)
        .expect("serialize")
        .get("backgroundSession")
        .is_none());

    let new: WorkspaceTabDef = serde_json::from_value(json!({
        "agentRef": { "agentId": "a1", "definitionId": "d1" },
        "backgroundSession": true
    }))
    .expect("new tab");
    assert!(new.background_session);
    assert!(new.extra.is_empty());
    assert_eq!(
        serde_json::to_value(&new).expect("serialize")["backgroundSession"],
        json!(true)
    );
}

#[test]
fn summarize_reports_zero_tabs_for_empty_session() {
    let session = one_group_session(leaf(vec![]));
    let prompt = summarize_last_session(&session, &[]);
    assert_eq!(prompt.tab_count, 0);
    assert!(prompt.tabs.is_empty());
}

// ── filterSessionBySelection ─────────────────────────────────────────────────

fn filter_fixture_session() -> LastSession {
    one_group_session(WorkspaceLayoutNode::Split(WorkspaceSplitNode {
        direction: SplitDirection::Horizontal,
        sizes: Some(vec![60.0, 40.0]),
        children: vec![
            leaf(vec![
                inline_tab(Some("ssh"), "ssh", json!({ "host": "h" })),
                inline_tab(Some("serial"), "serial", json!({ "device": "/dev/x" })),
            ]),
            leaf(vec![inline_tab(Some("local"), "local", json!({}))]),
        ],
    }))
}

fn set(indices: &[i64]) -> HashSet<i64> {
    indices.iter().copied().collect()
}

fn collect_titles(session: &LastSession) -> Vec<String> {
    session
        .tab_groups
        .iter()
        .flat_map(|g| get_workspace_leaves(&g.layout))
        .flat_map(|l| l.tabs.iter().filter_map(|t| t.title.clone()))
        .collect()
}

fn count_tabs(node: &WorkspaceLayoutNode) -> usize {
    match node {
        WorkspaceLayoutNode::Leaf(l) => l.tabs.len(),
        WorkspaceLayoutNode::Split(s) => s.children.iter().map(count_tabs).sum(),
    }
}

#[test]
fn filter_keeps_only_selected_tabs() {
    let filtered = filter_session_by_selection(&filter_fixture_session(), &set(&[0, 2]));
    assert_eq!(collect_titles(&filtered), vec!["ssh", "local"]);
}

#[test]
fn filter_collapses_a_split_whose_sibling_empties() {
    // Deselect the local tab (index 2) → second leaf empties, the split
    // collapses to the first leaf.
    let filtered = filter_session_by_selection(&filter_fixture_session(), &set(&[0, 1]));
    let layout = &filtered.tab_groups[0].layout;
    assert!(matches!(layout, WorkspaceLayoutNode::Leaf(_)));
    assert_eq!(count_tabs(layout), 2);
}

#[test]
fn filter_drops_a_group_whose_every_tab_was_deselected() {
    let two_groups = LastSession {
        version: "1".to_string(),
        active_group_index: 1,
        windows: None,
        extra: Default::default(),
        tab_groups: vec![
            WorkspaceTabGroupDef {
                name: "A".to_string(),
                color: None,
                window_id: None,
                active_panel_index: None,
                extra: Default::default(),
                layout: leaf(vec![WorkspaceTabDef {
                    title: Some("a".to_string()),
                    ..Default::default()
                }]),
            },
            WorkspaceTabGroupDef {
                name: "B".to_string(),
                color: None,
                window_id: None,
                active_panel_index: None,
                extra: Default::default(),
                layout: leaf(vec![WorkspaceTabDef {
                    title: Some("b".to_string()),
                    ..Default::default()
                }]),
            },
        ],
    };
    // Keep only tab 0 (group A) → group B is removed, active remaps to A.
    let filtered = filter_session_by_selection(&two_groups, &set(&[0]));
    assert_eq!(
        filtered
            .tab_groups
            .iter()
            .map(|g| g.name.clone())
            .collect::<Vec<_>>(),
        vec!["A"]
    );
    assert_eq!(filtered.active_group_index, 0);
}

#[test]
fn filter_yields_no_groups_when_nothing_selected() {
    let filtered = filter_session_by_selection(&filter_fixture_session(), &HashSet::new());
    assert!(filtered.tab_groups.is_empty());
}

#[test]
fn filter_redistributes_sizes_when_a_child_is_dropped() {
    // A three-way split; drop the middle child by deselecting its only tab.
    let session = one_group_session(WorkspaceLayoutNode::Split(WorkspaceSplitNode {
        direction: SplitDirection::Vertical,
        sizes: Some(vec![50.0, 30.0, 20.0]),
        children: vec![
            leaf(vec![WorkspaceTabDef::default()]),
            leaf(vec![WorkspaceTabDef::default()]),
            leaf(vec![WorkspaceTabDef::default()]),
        ],
    }));
    // Keep tabs 0 and 2 (drop index 1, the middle leaf).
    let filtered = filter_session_by_selection(&session, &set(&[0, 2]));
    match &filtered.tab_groups[0].layout {
        WorkspaceLayoutNode::Split(s) => {
            // 50 and 20 renormalize to 100: 50/70*100, 20/70*100.
            let sizes = s.sizes.as_ref().expect("sizes preserved");
            assert!((sizes[0] - 50.0 / 70.0 * 100.0).abs() < 1e-9);
            assert!((sizes[1] - 20.0 / 70.0 * 100.0).abs() < 1e-9);
        }
        _ => panic!("expected a two-child split"),
    }
}

// ── getWorkspaceLeaves ───────────────────────────────────────────────────────

#[test]
fn get_workspace_leaves_walks_depth_first() {
    let tree = WorkspaceLayoutNode::Split(WorkspaceSplitNode {
        direction: SplitDirection::Horizontal,
        sizes: None,
        children: vec![
            leaf(vec![inline_tab(Some("a"), "local", json!({}))]),
            WorkspaceLayoutNode::Split(WorkspaceSplitNode {
                direction: SplitDirection::Vertical,
                sizes: None,
                children: vec![
                    leaf(vec![inline_tab(Some("b"), "local", json!({}))]),
                    leaf(vec![inline_tab(Some("c"), "local", json!({}))]),
                ],
            }),
        ],
    });
    let leaves = get_workspace_leaves(&tree);
    assert_eq!(leaves.len(), 3);
    let titles: Vec<_> = leaves
        .iter()
        .flat_map(|l| l.tabs.iter().filter_map(|t| t.title.as_deref()))
        .collect();
    assert_eq!(titles, vec!["a", "b", "c"]);
}

#[test]
fn get_workspace_leaves_on_a_single_leaf() {
    let tree = leaf(vec![WorkspaceTabDef::default()]);
    assert_eq!(get_workspace_leaves(&tree).len(), 1);
}

// ── Property tests ───────────────────────────────────────────────────────────

/// Assert no leaf is empty and no split has fewer than two children — the
/// structural invariants [`filter_session_by_selection`] must uphold.
fn assert_well_formed(node: &WorkspaceLayoutNode) -> Result<(), TestCaseError> {
    match node {
        WorkspaceLayoutNode::Leaf(l) => {
            prop_assert!(!l.tabs.is_empty(), "kept leaf must be non-empty");
        }
        WorkspaceLayoutNode::Split(s) => {
            prop_assert!(s.children.len() >= 2, "split must keep >= 2 children");
            for child in &s.children {
                assert_well_formed(child)?;
            }
        }
    }
    Ok(())
}

fn arb_tab() -> impl Strategy<Value = WorkspaceTabDef> {
    prop::option::of("[a-z]{1,4}").prop_map(|title| WorkspaceTabDef {
        title,
        ..Default::default()
    })
}

fn arb_layout() -> impl Strategy<Value = WorkspaceLayoutNode> {
    let leaf = prop::collection::vec(arb_tab(), 0..4).prop_map(|tabs| {
        WorkspaceLayoutNode::Leaf(WorkspaceLeafNode {
            tabs,
            active_tab_index: None,
        })
    });
    leaf.prop_recursive(3, 24, 4, |inner| {
        (
            prop::sample::select(vec![SplitDirection::Horizontal, SplitDirection::Vertical]),
            prop::collection::vec(inner, 1..4),
        )
            .prop_map(|(direction, children)| {
                WorkspaceLayoutNode::Split(WorkspaceSplitNode {
                    direction,
                    children,
                    sizes: None,
                })
            })
    })
}

proptest! {
    /// Filtering keeps exactly the selected tabs and always yields a well-formed
    /// tree (no empty leaves, no under-filled splits).
    #[test]
    fn prop_filter_keeps_exactly_selected(layout in arb_layout(), picks in prop::collection::vec(any::<bool>(), 0..48)) {
        let session = one_group_session(layout.clone());
        let total = count_tabs(&layout);
        let selected: HashSet<i64> = (0..total as i64)
            .filter(|i| *picks.get(*i as usize).unwrap_or(&false))
            .collect();
        let expected = selected.len();

        let out = filter_session_by_selection(&session, &selected);
        let got: usize = out.tab_groups.iter().map(|g| count_tabs(&g.layout)).sum();
        prop_assert_eq!(got, expected);

        for g in &out.tab_groups {
            assert_well_formed(&g.layout)?;
        }
        // A group survives iff it retained at least one tab.
        prop_assert_eq!(out.tab_groups.is_empty(), expected == 0);
    }

    /// The active-group index always points at a surviving group (or 0 when none).
    #[test]
    fn prop_active_index_stays_in_range(layout in arb_layout(), picks in prop::collection::vec(any::<bool>(), 0..48)) {
        let session = one_group_session(layout.clone());
        let total = count_tabs(&layout);
        let selected: HashSet<i64> = (0..total as i64)
            .filter(|i| *picks.get(*i as usize).unwrap_or(&false))
            .collect();
        let out = filter_session_by_selection(&session, &selected);
        if out.tab_groups.is_empty() {
            prop_assert_eq!(out.active_group_index, 0);
        } else {
            prop_assert!(out.active_group_index >= 0);
            prop_assert!((out.active_group_index as usize) < out.tab_groups.len());
        }
    }

    /// The summary reports one tab per leaf-tab and its count matches the tree.
    #[test]
    fn prop_summary_counts_all_tabs(layout in arb_layout()) {
        let session = one_group_session(layout.clone());
        let prompt = summarize_last_session(&session, &[]);
        prop_assert_eq!(prompt.tab_count, count_tabs(&layout));
        prop_assert_eq!(prompt.tabs.len(), count_tabs(&layout));
    }
}

// ── #7057: every tab kind, the shown tab / panel, window geometry ────────────

/// A stored session in the shape the frontend writes since #7057: a colored
/// RDP tab, a saved-file editor tab, the shown tab and panel, and windows
/// with geometry.
fn session_7057() -> LastSession {
    serde_json::from_value(json!({
        "version": "1",
        "activeGroupIndex": 0,
        "activeWorkspaceId": "ws-1",
        "windows": [{ "id": "main", "geometry": { "x": 10, "y": 20, "width": 900, "height": 700 } }],
        "tabGroups": [{
            "name": "G",
            "active": true,
            "activePanelIndex": 1,
            "layout": {
                "type": "split",
                "direction": "horizontal",
                "children": [
                    { "type": "leaf", "tabs": [{ "title": "shell" }] },
                    {
                        "type": "leaf",
                        "activeTabIndex": 2,
                        "tabs": [
                            { "kind": "editor", "title": "a.txt", "editor": { "filePath": "/tmp/a.txt" } },
                            { "kind": "network-tool", "title": "Ping", "networkTool": { "tool": "ping" } },
                            {
                                "kind": "remote-desktop",
                                "color": "#ff0000",
                                "inlineConfig": { "type": "rdp", "config": { "host": "h" } }
                            }
                        ]
                    }
                ]
            }
        }]
    }))
    .expect("a #7057 session parses")
}

#[test]
fn a_full_selection_keeps_every_new_field() {
    let session = session_7057();
    let all = set(&[0, 1, 2, 3]);
    let filtered = filter_session_by_selection(&session, &all);
    assert_eq!(
        serde_json::to_value(&filtered).unwrap(),
        serde_json::to_value(&session).unwrap()
    );
    let json = serde_json::to_value(&filtered).unwrap();
    assert_eq!(json["activeWorkspaceId"], "ws-1");
    assert_eq!(json["windows"][0]["geometry"]["width"], 900);
    assert_eq!(json["tabGroups"][0]["active"], true);
    let tabs = &json["tabGroups"][0]["layout"]["children"][1]["tabs"];
    assert_eq!(tabs[0]["editor"]["filePath"], "/tmp/a.txt");
    assert_eq!(tabs[2]["color"], "#ff0000");
}

#[test]
fn a_partial_selection_remaps_the_shown_tab_and_panel() {
    // Drop the shell (panel 0) and the editor: the right panel becomes panel 0
    // and the RDP tab, shown before, is still shown at its new index.
    let filtered = filter_session_by_selection(&session_7057(), &set(&[2, 3]));
    let group = &filtered.tab_groups[0];
    assert_eq!(group.active_panel_index, Some(0));
    let WorkspaceLayoutNode::Leaf(leaf) = &group.layout else {
        panic!("the split collapses to the surviving leaf");
    };
    assert_eq!(leaf.tabs.len(), 2);
    assert_eq!(leaf.active_tab_index, Some(1));
}

#[test]
fn a_pruned_shown_tab_or_panel_is_forgotten() {
    // Keep only the shell: the focused panel and its shown tab are gone.
    let filtered = filter_session_by_selection(&session_7057(), &set(&[0]));
    assert_eq!(filtered.tab_groups[0].active_panel_index, None);
    let WorkspaceLayoutNode::Leaf(leaf) = &filtered.tab_groups[0].layout else {
        panic!("leaf expected");
    };
    assert_eq!(leaf.active_tab_index, None);
}

#[test]
fn new_tab_kinds_are_labelled_and_not_probed() {
    let prompt = summarize_last_session(&session_7057(), &[]);
    let labels: Vec<&str> = prompt.tabs.iter().map(|t| t.type_label.as_str()).collect();
    assert_eq!(labels, vec!["Terminal", "Editor", "Network tool", "RDP"]);
    assert_eq!(prompt.tabs[1].title, "a.txt");
    for tab in &prompt.tabs[1..3] {
        assert_eq!(tab.target.as_ref().map(|t| t.kind), Some(TargetKind::Local));
    }
}

#[test]
fn an_old_session_has_no_new_fields() {
    let old: LastSession = serde_json::from_value(json!({
        "version": "1",
        "activeGroupIndex": 0,
        "tabGroups": [{ "name": "G", "layout": { "type": "leaf", "tabs": [{ "title": "t" }] } }]
    }))
    .unwrap();
    let group = &old.tab_groups[0];
    assert_eq!(group.active_panel_index, None);
    assert!(group.extra.is_empty());
    let WorkspaceLayoutNode::Leaf(leaf) = &group.layout else {
        panic!("leaf expected");
    };
    assert_eq!(leaf.active_tab_index, None);
    assert_eq!(leaf.tabs[0].kind, None);
    assert_eq!(
        serde_json::to_value(&old).unwrap()["tabGroups"][0],
        json!({ "name": "G", "layout": { "type": "leaf", "tabs": [{ "title": "t" }] } })
    );
}

#[test]
fn a_remote_editor_is_probed_like_its_connection() {
    // #7070: a remote file's editor reopens once its saved connection is up.
    let connections = vec![SavedConnection {
        id: "c1".to_string(),
        config: ConnectionConfig {
            type_: "ssh".to_string(),
            config: json!({ "host": "10.0.0.5", "port": 22 }),
        },
    }];
    let tab: WorkspaceTabDef = serde_json::from_value(json!({
        "kind": "editor",
        "title": "app.conf",
        "connectionRef": "c1",
        "editor": { "filePath": "/etc/app.conf", "remote": true }
    }))
    .unwrap();
    let session = one_group_session(leaf(vec![tab]));
    let prompt = summarize_last_session(&session, &connections);
    assert_eq!(prompt.tabs[0].type_label, "Editor");
    assert_eq!(
        prompt.tabs[0].target.as_ref().and_then(|t| t.host.clone()),
        Some("10.0.0.5".to_string())
    );
    // The reference and the path survive a partial restore untouched.
    let json = serde_json::to_value(&session.tab_groups[0].layout).unwrap();
    assert_eq!(json["tabs"][0]["connectionRef"], "c1");
    assert_eq!(json["tabs"][0]["editor"]["filePath"], "/etc/app.conf");
}

/// A three-window session (#8684): main holds tabs 0–1, `win-1` holds tab 2,
/// `win-2` holds tabs 3–4 and had focus, and `win-3` was saved empty.
fn multi_window_session() -> LastSession {
    let tab = |t: &str| json!({ "title": t });
    serde_json::from_value(json!({
        "version": "1",
        "activeGroupIndex": 0,
        "windows": [
            { "id": "main", "geometry": { "x": 0, "y": 0, "width": 800, "height": 600 } },
            { "id": "win-1" },
            { "id": "win-2", "focused": true },
            { "id": "win-3" }
        ],
        "tabGroups": [
            { "name": "M", "layout": { "type": "leaf", "tabs": [tab("m0"), tab("m1")] } },
            { "name": "A", "windowId": "win-1", "layout": { "type": "leaf", "tabs": [tab("a0")] } },
            {
                "name": "B",
                "windowId": "win-2",
                "layout": { "type": "leaf", "tabs": [tab("b0"), tab("b1")] }
            }
        ]
    }))
    .expect("a multi-window session parses")
}

fn window_ids(session: &LastSession) -> Vec<String> {
    session
        .windows
        .as_ref()
        .map(|ws| ws.iter().map(|w| w.id.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn summarize_reports_each_tabs_window() {
    let prompt = summarize_last_session(&multi_window_session(), &[]);
    let windows: Vec<Option<&str>> = prompt.tabs.iter().map(|t| t.window_id.as_deref()).collect();
    assert_eq!(
        windows,
        vec![None, None, Some("win-1"), Some("win-2"), Some("win-2")]
    );
    // The main window's tabs carry no window id on the wire.
    let json = serde_json::to_value(&prompt).unwrap();
    assert!(json["tabs"][0].get("windowId").is_none());
    assert_eq!(json["tabs"][2]["windowId"], "win-1");
}

#[test]
fn filter_drops_a_window_whose_every_tab_was_unticked() {
    // win-1's only tab (2) is unticked; win-3 was empty but the user changed
    // something, so it goes too.
    let filtered = filter_session_by_selection(&multi_window_session(), &set(&[0, 1, 3, 4]));
    assert_eq!(window_ids(&filtered), vec!["main", "win-2"]);
    assert_eq!(collect_titles(&filtered), vec!["m0", "m1", "b0", "b1"]);
}

#[test]
fn filter_keeps_the_main_window_even_when_its_tabs_are_unticked() {
    let filtered = filter_session_by_selection(&multi_window_session(), &set(&[2]));
    assert_eq!(window_ids(&filtered), vec!["main", "win-1"]);
    // The main window keeps its geometry.
    let json = serde_json::to_value(&filtered).unwrap();
    assert_eq!(json["windows"][0]["geometry"]["width"], 800);
}

#[test]
fn filter_keeps_a_window_saved_empty_when_nothing_changed() {
    let session = multi_window_session();
    let filtered = filter_session_by_selection(&session, &set(&[0, 1, 2, 3, 4]));
    assert_eq!(
        window_ids(&filtered),
        vec!["main", "win-1", "win-2", "win-3"]
    );
    assert_eq!(
        serde_json::to_value(&filtered).unwrap(),
        serde_json::to_value(&session).unwrap()
    );
}

#[test]
fn filter_keeps_the_focused_flag_on_a_surviving_window() {
    let filtered = filter_session_by_selection(&multi_window_session(), &set(&[0, 3]));
    let json = serde_json::to_value(&filtered).unwrap();
    assert_eq!(json["windows"][1]["id"], "win-2");
    assert_eq!(json["windows"][1]["focused"], true);
}

#[test]
fn a_session_without_the_focused_field_still_loads() {
    // Saved before #8684: windows carry no `focused` field.
    let old: LastSession = serde_json::from_value(json!({
        "version": "1",
        "activeGroupIndex": 0,
        "windows": [{ "id": "main" }, { "id": "win-1" }],
        "tabGroups": [
            { "name": "M", "layout": { "type": "leaf", "tabs": [{ "title": "m" }] } },
            { "name": "A", "windowId": "win-1", "layout": { "type": "leaf", "tabs": [{ "title": "a" }] } }
        ]
    }))
    .unwrap();
    let filtered = filter_session_by_selection(&old, &set(&[0, 1]));
    assert_eq!(window_ids(&filtered), vec!["main", "win-1"]);
    let json = serde_json::to_value(&filtered).unwrap();
    assert!(json["windows"][1].get("focused").is_none());
}
