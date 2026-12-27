use serde::{Deserialize, Serialize};
use termihub_core::util::list_folders::{FolderedEntry, ListFolder};

use super::settings::WorkspaceSettings;
use crate::connection::id_changes::ConnectionIdRemap;

/// Reference to a remote agent connection definition.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AgentRef {
    /// The remote agent's ID.
    pub agent_id: String,
    /// The definition ID on that agent.
    pub definition_id: String,
}

/// A tab definition within a workspace leaf panel.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTabDef {
    /// Reference to a saved connection by ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection_ref: Option<String>,
    /// Inline connection config as fallback when no saved connection is referenced.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(optional, type = "{ type: string; config: Record<string, unknown> }")
    )]
    pub inline_config: Option<serde_json::Value>,
    /// Reference to a remote agent definition.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agent_ref: Option<AgentRef>,
    /// Optional title override for the tab.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub title: Option<String>,
    /// Optional command to run after the session connects.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub initial_command: Option<String>,
    /// An imported command that has not been confirmed on this machine yet
    /// (#4434). It is shown on the tab and in the workspace editor but never
    /// typed into the session automatically: the frontend promotes it to
    /// [`Self::initial_command`] only once its exact text is on the
    /// machine-local confirmation list (`AppSettings.workspaceImportAllowlist`).
    /// Every import moves `initial_command` here, so an imported file can never
    /// decide on its own what runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub pending_initial_command: Option<String>,
    /// Set on import when the tab carries an [`Self::inline_config`] (#4434).
    /// The tab does not connect until the user confirms that exact connection
    /// config on this machine. Always re-set by an import, whatever the file
    /// says, so it only ever makes a tab more restricted.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub inline_config_unconfirmed: bool,
    /// What the tab shows when it is not a terminal (#7057). Absent for a
    /// terminal tab, which is every tab an older version saved. A graphical
    /// (`remote-desktop`) or `file-browser` tab names its connection through
    /// [`Self::connection_ref`] / [`Self::inline_config`] like a terminal;
    /// the other kinds carry their reference in the field of the same name.
    /// A kind this version does not know is skipped on restore and named in
    /// the restore notice, never opened as a terminal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        test,
        ts(
            optional,
            type = "\"remote-desktop\" | \"file-browser\" | \"editor\" | \"network-tool\" | \"transfer-view\" | (string & {})"
        )
    )]
    pub kind: Option<String>,
    /// The tab's accent color set with "Set color…" (#7057), e.g. `"#ff6b6b"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub color: Option<String>,
    /// The tab was pinned with "Pin tab" (#7060): it is restored pinned, first
    /// in its panel. Absent (false) on every tab an older version saved.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub pinned: bool,
    /// The file an `editor` tab shows (#7057). Never its content: the tab
    /// reopens the file from disk.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub editor: Option<WorkspaceEditorTabDef>,
    /// The tool a `network-tool` tab shows and its prefilled target (#7057).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub network_tool: Option<WorkspaceNetworkToolDef>,
    /// The start directories of a `transfer-view` tab (#7057). Its remote
    /// pane is saved through the tab's `connectionRef` (#7071): the restored
    /// view pairs with a connected session of that connection once one is up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub transfer_view: Option<WorkspaceTransferViewDef>,
    /// The tab was attached to a background session (#7081): one on a remote
    /// agent that keeps running when termiHub quits, so reopening the tab
    /// reattaches to it. The reopen prompt marks such tabs. Saved only when
    /// true, so older files and every other tab load unchanged.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub background_session: bool,
}

/// The file an `editor` workspace tab reopens (#7057).
///
/// A saved local file comes back from its path. A file on a remote session
/// (#7070) keeps its remote path with `remote` set, and the tab's
/// `connectionRef` names the saved connection it belongs to: the tab comes
/// back waiting and loads the file once a session of that connection is
/// connected. An unsaved buffer, or a remote file of a connection that is not
/// saved, is recorded without a path so the restore notice can name it. File
/// content is never written to the workspace.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEditorTabDef {
    /// Path of the saved file: a local path, or the remote path when `remote`
    /// is set. Absent for a tab that cannot be reopened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub file_path: Option<String>,
    /// The file is on a remote session. With a path and the tab's
    /// `connectionRef` it reopens once that connection is up (#7070); without
    /// them it is named in the restore notice instead.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub remote: bool,
    /// The tab held an unsaved buffer, so the tab is not reopened.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub unsaved: bool,
}

/// The tool a `network-tool` workspace tab reopens (#7057). Results and typed
/// input are not kept, only what the tab was opened with.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceNetworkToolDef {
    /// The tool, e.g. `"ping"` or `"port-scanner"`.
    pub tool: String,
    /// The host the tool was prefilled with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub prefill_host: Option<String>,
    /// The ports the port scanner was prefilled with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub prefill_ports: Option<String>,
    /// The saved connection the tool was opened for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection_id: Option<String>,
    /// The agent the tab's tool runs on (#7071), when the tab has a run
    /// location of its own on an agent. Absent: the tool's shared "Run on"
    /// choice. A restore never moves such a tab to this computer: when the
    /// agent is gone the tab is named in the restore notice instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub run_agent_id: Option<String>,
}

/// The start directories of a `transfer-view` workspace tab (#7057). The
/// remote pane's saved connection is the tab's `connectionRef` (#7071).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTransferViewDef {
    /// The directory the local pane starts in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub local_path: Option<String>,
    /// The directory the remote pane starts in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub remote_path: Option<String>,
}

/// Recursive layout tree for a workspace.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WorkspaceLayoutNode {
    /// A leaf panel containing one or more tabs.
    Leaf {
        tabs: Vec<WorkspaceTabDef>,
        /// Index into `tabs` of the tab that was showing (#7057). Absent on
        /// older saves; the first tab is shown then.
        #[serde(
            default,
            rename = "activeTabIndex",
            skip_serializing_if = "Option::is_none"
        )]
        #[cfg_attr(test, ts(optional))]
        active_tab_index: Option<usize>,
    },
    /// A split container with child panels.
    Split {
        direction: SplitDirection,
        children: Vec<WorkspaceLayoutNode>,
        /// Optional percentage sizes for each child (must sum to 100, length must match children).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        sizes: Option<Vec<f64>>,
    },
}

impl WorkspaceLayoutNode {
    /// Re-point every tab's saved-connection reference (`connectionRef`) along
    /// `remap` (#3596). Returns whether any reference changed.
    pub fn follow_connection_id_changes(&mut self, remap: &ConnectionIdRemap) -> bool {
        match self {
            WorkspaceLayoutNode::Leaf { tabs, .. } => remap.apply_all(
                tabs.iter_mut()
                    .filter_map(|tab| tab.connection_ref.as_mut()),
            ),
            WorkspaceLayoutNode::Split { children, .. } => {
                children.iter_mut().fold(false, |changed, child| {
                    child.follow_connection_id_changes(remap) | changed
                })
            }
        }
    }
}

/// [`WorkspaceLayoutNode::follow_connection_id_changes`] over every tab group's
/// layout; returns whether any reference changed.
pub fn follow_connection_id_changes_in_groups(
    groups: &mut [WorkspaceTabGroupDef],
    remap: &ConnectionIdRemap,
) -> bool {
    groups.iter_mut().fold(false, |changed, group| {
        group.layout.follow_connection_id_changes(remap) | changed
    })
}

/// Split direction for layout containers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum SplitDirection {
    Horizontal,
    Vertical,
}

/// Definition of a single tab group within a workspace.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTabGroupDef {
    /// Display name for this tab group.
    pub name: String,
    /// Optional accent dot color (e.g. "#ff6b6b").
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub color: Option<String>,
    /// The panel layout tree for this group.
    pub layout: WorkspaceLayoutNode,
    /// Logical id of the native window this group belongs to (multi-window
    /// persistence, #1905), referencing a [`WorkspaceWindowDef::id`]. Omitted for
    /// the primary window and for legacy single-window saves; an absent value
    /// restores into the main window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub window_id: Option<String>,
    /// This group was the one shown in its window (#7057). At most one group
    /// per window carries it; absent on older saves, which show the first
    /// group (or the last session's `activeGroupIndex`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub active: bool,
    /// Depth-first index of the leaf panel that had focus in this group
    /// (#7057). Absent on older saves; the first panel gets focus then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub active_panel_index: Option<usize>,
}

/// A native window recorded in a saved layout (multi-window persistence, #1905).
///
/// Windows are identified by a **logical** id referenced from
/// [`WorkspaceTabGroupDef::window_id`]; the primary window uses the `"main"`
/// sentinel. The id is a grouping key, not a runtime window label — restore
/// recreates the secondary windows and maps each logical id onto a freshly
/// allocated `win-N`. Recorded explicitly (rather than inferred from the groups)
/// so an **empty** window — one holding zero tab groups — still survives a
/// save/restore round trip. Legacy single-window saves omit the window
/// dimension entirely.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWindowDef {
    /// Logical window id referenced by tab groups. `"main"` is the primary window.
    pub id: String,
    /// Where the window was and how big it was (#7057). Absent on older saves
    /// and when the geometry could not be read; the OS places the window then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub geometry: Option<WorkspaceWindowGeometry>,
    /// This window had focus when the layout was saved (#8684), so a restore
    /// focuses it again once every window is open. Written only when true;
    /// older saves carry no window with it set, and the restore then focuses
    /// the main window.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub focused: bool,
}

/// A window's saved position and size (#7057), in **physical** screen pixels:
/// the outer top-left corner and the inner (content) size. Restore clamps it
/// onto a monitor that is still connected.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWindowGeometry {
    /// Left edge of the window frame.
    pub x: i32,
    /// Top edge of the window frame.
    pub y: i32,
    /// Width of the window content.
    pub width: u32,
    /// Height of the window content.
    pub height: u32,
    /// The window was maximized; it is maximized again on the monitor that
    /// holds the saved rect. The rect is then the one the window had before it
    /// was maximized (#7329), so un-maximizing gives that size back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub maximized: bool,
}

/// A complete workspace definition.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDefinition {
    /// Unique workspace identifier.
    pub id: String,
    /// User-friendly name for this workspace.
    pub name: String,
    /// Optional description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The tab groups in this workspace (always at least one).
    pub tab_groups: Vec<WorkspaceTabGroupDef>,
    /// The set of windows this layout spans, in restore order (multi-window
    /// persistence, #1905). Absent/empty on legacy single-window saves, which
    /// restore entirely into the main window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub windows: Option<Vec<WorkspaceWindowDef>>,
    /// Per-workspace settings overrides: theme, terminal font, and
    /// defaults for new local shells. Absent → the workspace inherits every
    /// global setting. Added in schema v2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub settings: Option<WorkspaceSettings>,
    /// The folder of the Workspaces list it is in (#9419); absent at the top
    /// level. Only the folder intents move it: saving an existing workspace
    /// keeps the stored one. Added in schema v3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub folder_id: Option<String>,
}

impl FolderedEntry for WorkspaceDefinition {
    fn foldered_id(&self) -> &str {
        &self.id
    }
    fn folder_id(&self) -> Option<&str> {
        self.folder_id.as_deref()
    }
    fn set_folder_id(&mut self, folder_id: Option<String>) {
        self.folder_id = folder_id;
    }
}

/// Summary of a workspace for list display (without full layout details).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSummary {
    /// Unique workspace identifier.
    pub id: String,
    /// User-friendly name.
    pub name: String,
    /// Optional description.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// Total number of tabs across all groups.
    pub connection_count: usize,
    /// Number of tab groups (omitted when 1 for clean display).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub group_count: Option<usize>,
    /// The saved connection ids its tabs open, each once, in layout order
    /// (#8957), so deleting a connection can name the workspaces that use it.
    /// Omitted when no tab references a saved connection.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub connection_refs: Vec<String>,
    /// The folder of the Workspaces list it is in (#9419); absent at the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub folder_id: Option<String>,
}

impl WorkspaceDefinition {
    /// Create a summary for list display.
    pub fn to_summary(&self) -> WorkspaceSummary {
        let total_tabs: usize = self.tab_groups.iter().map(|g| count_tabs(&g.layout)).sum();
        let group_count = self.tab_groups.len();
        WorkspaceSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            description: self.description.clone(),
            connection_count: total_tabs,
            group_count: if group_count > 1 {
                Some(group_count)
            } else {
                None
            },
            connection_refs: self.connection_refs(),
            folder_id: self.folder_id.clone(),
        }
    }

    /// The saved connection ids the workspace's tabs reference, each once, in
    /// layout order (#8957).
    pub fn connection_refs(&self) -> Vec<String> {
        let mut refs: Vec<String> = Vec::new();
        for group in &self.tab_groups {
            collect_connection_refs(&group.layout, &mut refs);
        }
        refs
    }
}

/// Append each saved connection id `node`'s tabs reference that `refs` lacks.
fn collect_connection_refs(node: &WorkspaceLayoutNode, refs: &mut Vec<String>) {
    match node {
        WorkspaceLayoutNode::Leaf { tabs, .. } => {
            for id in tabs.iter().filter_map(|t| t.connection_ref.as_ref()) {
                if !refs.contains(id) {
                    refs.push(id.clone());
                }
            }
        }
        WorkspaceLayoutNode::Split { children, .. } => {
            for child in children {
                collect_connection_refs(child, refs);
            }
        }
    }
}

/// Count the total number of tabs in a layout tree.
pub fn count_tabs(node: &WorkspaceLayoutNode) -> usize {
    match node {
        WorkspaceLayoutNode::Leaf { tabs, .. } => tabs.len(),
        WorkspaceLayoutNode::Split { children, .. } => children.iter().map(count_tabs).sum(),
    }
}

/// Top-level schema for the workspaces JSON file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceStore {
    pub version: String,
    pub workspaces: Vec<WorkspaceDefinition>,
    /// The folders of the Workspaces list (#9419), in sibling order. A file
    /// from before folders has none: every workspace is at the top level.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<ListFolder>,
    /// Unknown top-level keys, captured verbatim so an older app preserves
    /// fields a newer version added rather than dropping them on save.
    #[serde(flatten, default)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl crate::utils::migrate::VersionedStore for WorkspaceStore {
    const STORE_NAME: &'static str = "workspaces.json";
    /// v2 adds the optional per-workspace `settings` overrides. The
    /// v1 → v2 step is additive (a v1 record simply has no overrides), but the
    /// bump is what makes the change downgrade-safe: an older build refuses to
    /// overwrite a v2 file instead of silently dropping every
    /// workspace's `settings` on its next save.
    ///
    /// v3 adds the Workspaces list's folders (#9419): the top-level `folders`
    /// and each workspace's `folderId`. The v2 → v3 step changes no data: a
    /// v2 workspace has no folder, so it stays at the top level. The bump keeps
    /// a v2 build from saving over a v3 file, which would drop every
    /// workspace's folder.
    const CURRENT_VERSION: u32 = 3;

    fn migrate(
        mut value: serde_json::Value,
        from_version: u32,
    ) -> anyhow::Result<serde_json::Value> {
        if from_version < Self::CURRENT_VERSION {
            if let Some(obj) = value.as_object_mut() {
                obj.insert(
                    "version".to_string(),
                    serde_json::json!(Self::CURRENT_VERSION.to_string()),
                );
            }
        }
        Ok(value)
    }

    /// Per-entry salvage: drop only the individually-corrupt workspace
    /// definitions instead of resetting every saved workspace.
    fn salvage(value: serde_json::Value, file_name: &str) -> crate::utils::migrate::Salvage<Self> {
        crate::utils::migrate::salvage_list_store::<Self, WorkspaceDefinition>(
            value,
            file_name,
            "workspaces",
        )
    }
}

/// Export format for portable workspace definitions.
/// Connection IDs are replaced with connection names for portability.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceExportData {
    pub version: String,
    pub workspaces: Vec<WorkspaceExportEntry>,
}

/// A single workspace entry in the export format (no internal ID).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceExportEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub tab_groups: Vec<WorkspaceTabGroupDef>,
    /// The set of windows this layout spans (multi-window persistence, #1905).
    /// Window ids are logical (`"main"`/synthetic) and portable across machines.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows: Option<Vec<WorkspaceWindowDef>>,
    /// Per-workspace settings overrides; portable as-is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<WorkspaceSettings>,
    /// The names of the folders it is in, from the top level down (#9419);
    /// empty at the top level. An import makes the folders that are missing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder_path: Vec<String>,
}

/// One imported tab that carries something the import file decides on its own
/// (#4434): a command typed into the session after it connects, or an inline
/// connection config. Listed in the import result so the import
/// notice can show the user exactly what the file wants to run.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct UntrustedImportedTab {
    /// Id of the workspace the tab belongs to, as stored here (#8984): what
    /// the import notice's Review opens, since a name can repeat.
    pub workspace_id: String,
    /// Name of the workspace the tab belongs to.
    pub workspace_name: String,
    /// The tab's title override, when it has one.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_title: Option<String>,
    /// The tab's imported `initialCommand`, verbatim.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// The inline connection config's type (for example `local` or `ssh`).
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_type: Option<String>,
    /// Where the inline config connects: `user@host:port`, a shell, a WSL
    /// distribution, a serial port or a container image.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_target: Option<String>,
    /// A command embedded in the inline config itself (`config.initialCommand`),
    /// which the backend also types into the session after it starts.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_command: Option<String>,
    /// Whether opening the inline config starts a program on this machine (a
    /// local shell, WSL, a container, or an unknown/plugin type).
    pub spawns_local_process: bool,
}

/// Outcome of exporting workspaces as portable JSON (#3625).
///
/// Carries the exported JSON plus any non-fatal warnings — a tab bound to a
/// connection id that several connection files hold (the main store and an
/// external file, or two external files) is exported by its raw id without a
/// portable name, and the warning tells the user which tab and which files.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceExportResult {
    /// The portable export JSON (file format unchanged).
    pub json: String,
    /// Human-readable, non-blocking warnings raised during the export.
    pub warnings: Vec<String>,
}

/// Outcome of importing workspaces from portable JSON.
///
/// Carries the number of workspaces actually imported plus any non-fatal
/// warnings surfaced during the import — most notably dangling connection
/// references, where a workspace tab points at a connection that no
/// longer resolves. The tab is kept regardless; the warning lets the UI tell the
/// user the imported workspace is partially broken instead of failing silently.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceImportResult {
    /// Number of workspaces added to the store (duplicates by name are skipped).
    pub imported_count: usize,
    /// Human-readable, non-blocking warnings raised during the import.
    pub warnings: Vec<String>,
    /// Tabs of the imported workspaces that carry a command or an inline
    /// connection config, which now wait for confirmation on this machine
    /// before they run or connect (#4434).
    pub untrusted_tabs: Vec<UntrustedImportedTab>,
    /// What happened to each workspace of the file, in file order (#8954):
    /// imported, replaced, kept beside a same-name one under a new name, or
    /// skipped because the name is taken. A dry run fills it without changing
    /// anything, for the import preview.
    #[serde(default)]
    pub entries: Vec<WorkspaceImportEntry>,
}

/// How to import one workspace of a file (#8954), chosen in the import preview.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceImportChoice {
    /// Import it, unless a workspace with its name is already here: then it is
    /// skipped and reported as a clash.
    #[default]
    Import,
    /// Leave it out.
    Skip,
    /// Overwrite the same-name workspace here, keeping its id.
    Replace,
    /// Import it beside the same-name workspace, as "Name (2)".
    KeepBoth,
}

/// Options of a workspace import (#8954). Absent, the import behaves as
/// before: everything is imported except names already taken.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceImportOptions {
    /// Work out what would happen without changing anything (the preview).
    #[serde(default)]
    pub dry_run: bool,
    /// One choice per workspace of the file, by position. Missing entries
    /// mean [`WorkspaceImportChoice::Import`].
    #[serde(default)]
    pub choices: Vec<WorkspaceImportChoice>,
}

/// What an import did with one workspace of the file (#8954).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceImportOutcome {
    /// Added under its own name.
    Imported,
    /// Overwrote the same-name workspace here.
    Replaced,
    /// Added beside the same-name workspace under a new name.
    Renamed,
    /// Not imported.
    Skipped,
}

/// One workspace of an import file and what the import did with it (#8954).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceImportEntry {
    /// The workspace's name in the file.
    pub name: String,
    /// The name it has here: the file's name, or "Name (2)" when kept beside
    /// a same-name workspace. Equals `name` when skipped.
    pub imported_name: String,
    /// What the import did (or, on a dry run, would do) with it.
    pub outcome: WorkspaceImportOutcome,
    /// Whether a workspace with this name was already here (or earlier in the
    /// same file).
    pub clash: bool,
    /// The id of the same-name workspace that was here before the import.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_id: Option<String>,
    /// The id it has here; absent when skipped. A replaced workspace keeps the
    /// id of the one it overwrote.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// How many tabs it has.
    pub tab_count: usize,
    /// How many connections its tabs name that are not on this machine (or
    /// match several here).
    pub unlinked_connections: usize,
    /// How many of its tabs wait for confirmation before they run or connect.
    pub held_tabs: usize,
}

impl Default for WorkspaceStore {
    fn default() -> Self {
        Self {
            version: <Self as crate::utils::migrate::VersionedStore>::CURRENT_VERSION.to_string(),
            workspaces: Vec::new(),
            folders: Vec::new(),
            extra: serde_json::Map::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── #7057: tab kinds, colors, shown tab/panel/group, window geometry ──

    /// A workspace an older version saved: none of the #7057 fields.
    const OLD_WORKSPACE: &str = r#"{"id":"ws-old","name":"Old","tabGroups":[{"name":"Main","layout":{"type":"split","direction":"horizontal","children":[{"type":"leaf","tabs":[{"connectionRef":"c1"}]},{"type":"leaf","tabs":[{"inlineConfig":{"type":"local","config":{}},"title":"zsh"}]}],"sizes":[50.0,50.0]}}],"windows":[{"id":"main"},{"id":"win-1"}]}"#;

    #[test]
    fn an_old_workspace_loads_unchanged() {
        let def: WorkspaceDefinition = serde_json::from_str(OLD_WORKSPACE).unwrap();
        let group = &def.tab_groups[0];
        assert!(!group.active);
        assert_eq!(group.active_panel_index, None);
        let WorkspaceLayoutNode::Split { children, .. } = &group.layout else {
            panic!("split expected");
        };
        let WorkspaceLayoutNode::Leaf {
            tabs,
            active_tab_index,
        } = &children[0]
        else {
            panic!("leaf expected");
        };
        assert_eq!(*active_tab_index, None);
        assert_eq!(tabs[0].kind, None);
        assert_eq!(tabs[0].color, None);
        assert!(!tabs[0].pinned);
        assert_eq!(def.windows.as_ref().unwrap()[1].geometry, None);
        // Saving it again writes exactly what was read: no new keys appear.
        assert_eq!(
            serde_json::to_value(&def).unwrap(),
            serde_json::from_str::<serde_json::Value>(OLD_WORKSPACE).unwrap()
        );
    }

    #[test]
    fn the_new_fields_round_trip() {
        let json = serde_json::json!({
            "id": "ws-new",
            "name": "New",
            "tabGroups": [{
                "name": "Main",
                "active": true,
                "activePanelIndex": 0,
                "windowId": "win-1",
                "layout": {
                    "type": "leaf",
                    "activeTabIndex": 1,
                    "tabs": [
                        { "kind": "remote-desktop", "connectionRef": "rdp-1", "color": "#ff6b6b" },
                        { "kind": "editor", "title": "a.txt", "editor": { "filePath": "/tmp/a.txt" } },
                        { "kind": "editor", "title": "Untitled", "editor": { "unsaved": true } },
                        { "kind": "network-tool", "networkTool": { "tool": "ping", "prefillHost": "h" } },
                        { "kind": "transfer-view", "transferView": { "localPath": "/tmp" } },
                        { "kind": "file-browser", "connectionRef": "ftp-1" }
                    ]
                }
            }],
            "windows": [
                { "id": "main", "geometry": { "x": -1200, "y": 40, "width": 1100, "height": 760 } },
                { "id": "win-1", "geometry": { "x": 50, "y": 60, "width": 900, "height": 600, "maximized": true } }
            ]
        });
        let def: WorkspaceDefinition = serde_json::from_value(json.clone()).unwrap();
        assert!(def.tab_groups[0].active);
        let WorkspaceLayoutNode::Leaf {
            tabs,
            active_tab_index,
        } = &def.tab_groups[0].layout
        else {
            panic!("leaf expected");
        };
        assert_eq!(*active_tab_index, Some(1));
        assert_eq!(tabs[0].color.as_deref(), Some("#ff6b6b"));
        assert!(tabs[2].editor.as_ref().unwrap().unsaved);
        let windows = def.windows.as_ref().unwrap();
        assert_eq!(windows[0].geometry.unwrap().x, -1200);
        assert!(windows[1].geometry.unwrap().maximized);
        assert_eq!(serde_json::to_value(&def).unwrap(), json);
    }

    #[test]
    fn a_pinned_tab_round_trips_and_unpinned_writes_nothing() {
        // #7060: `pinned` is written only when set, so unpinned tabs and older
        // files keep their exact shape.
        let pinned: WorkspaceTabDef =
            serde_json::from_value(serde_json::json!({ "connectionRef": "c1", "pinned": true }))
                .unwrap();
        assert!(pinned.pinned);
        assert_eq!(
            serde_json::to_value(&pinned).unwrap(),
            serde_json::json!({ "connectionRef": "c1", "pinned": true })
        );
        let unpinned = WorkspaceTabDef {
            connection_ref: Some("c1".to_string()),
            ..Default::default()
        };
        assert!(!serde_json::to_string(&unpinned).unwrap().contains("pinned"));
    }

    #[test]
    fn a_transfer_view_and_an_agent_network_tool_keep_their_references() {
        use crate::connection::id_changes::ConnectionIdChange;
        // #7071: the remote pane's connection and the tool's agent, flat and
        // optional, never a session or a result.
        let json = serde_json::json!({
            "type": "leaf",
            "tabs": [
                {
                    "kind": "transfer-view",
                    "title": "File transfer",
                    "connectionRef": "ssh-1",
                    "transferView": { "localPath": "/home/me", "remotePath": "/srv" }
                },
                {
                    "kind": "network-tool",
                    "title": "Ping",
                    "networkTool": { "tool": "ping", "runAgentId": "agent-7" }
                }
            ]
        });
        let mut layout: WorkspaceLayoutNode = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&layout).unwrap(), json);
        let remap = ConnectionIdRemap::new(&[ConnectionIdChange::new("ssh-1", "Work/ssh-1")]);
        assert!(layout.follow_connection_id_changes(&remap));
        let WorkspaceLayoutNode::Leaf { tabs, .. } = &layout else {
            panic!("leaf expected");
        };
        assert_eq!(tabs[0].connection_ref.as_deref(), Some("Work/ssh-1"));
        let tool = tabs[1].network_tool.as_ref().unwrap();
        assert_eq!(tool.run_agent_id.as_deref(), Some("agent-7"));
    }

    #[test]
    fn an_older_network_tool_tab_loads_without_a_run_agent() {
        let tool: WorkspaceNetworkToolDef =
            serde_json::from_value(serde_json::json!({ "tool": "dns" })).unwrap();
        assert_eq!(tool.run_agent_id, None);
        assert_eq!(
            serde_json::to_value(&tool).unwrap(),
            serde_json::json!({ "tool": "dns" })
        );
    }

    #[test]
    fn a_remote_editor_tab_keeps_its_reference_and_follows_an_id_change() {
        use crate::connection::id_changes::ConnectionIdChange;
        // #7070: the connection and the remote path, never the file content.
        let json = serde_json::json!({
            "type": "leaf",
            "tabs": [{
                "kind": "editor",
                "title": "app.conf",
                "connectionRef": "ssh-1",
                "editor": { "filePath": "/etc/app.conf", "remote": true }
            }]
        });
        let mut layout: WorkspaceLayoutNode = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&layout).unwrap(), json);
        let remap = ConnectionIdRemap::new(&[ConnectionIdChange::new("ssh-1", "Work/ssh-1")]);
        assert!(layout.follow_connection_id_changes(&remap));
        let WorkspaceLayoutNode::Leaf { tabs, .. } = &layout else {
            panic!("leaf expected");
        };
        assert_eq!(tabs[0].connection_ref.as_deref(), Some("Work/ssh-1"));
        let editor = tabs[0].editor.as_ref().unwrap();
        assert!(editor.remote);
        assert_eq!(editor.file_path.as_deref(), Some("/etc/app.conf"));
    }

    #[test]
    fn an_unknown_tab_kind_still_loads() {
        // A newer version's kind must not make the whole file unreadable.
        let tab: WorkspaceTabDef =
            serde_json::from_value(serde_json::json!({ "kind": "future-thing", "title": "x" }))
                .unwrap();
        assert_eq!(tab.kind.as_deref(), Some("future-thing"));
    }

    fn sample_tab_group(name: &str, connection_ref: &str) -> WorkspaceTabGroupDef {
        WorkspaceTabGroupDef {
            name: name.to_string(),
            color: None,
            layout: WorkspaceLayoutNode::Leaf {
                tabs: vec![WorkspaceTabDef {
                    connection_ref: Some(connection_ref.to_string()),
                    inline_config: None,
                    agent_ref: None,
                    title: None,
                    initial_command: None,
                    pending_initial_command: None,
                    inline_config_unconfirmed: false,
                    ..Default::default()
                }],
                active_tab_index: None,
            },
            window_id: None,
            active: false,
            active_panel_index: None,
        }
    }

    fn sample_workspace() -> WorkspaceDefinition {
        WorkspaceDefinition {
            id: "ws-1".to_string(),
            name: "Dev Setup".to_string(),
            description: Some("My daily dev layout".to_string()),
            windows: None,
            settings: None,
            tab_groups: vec![
                WorkspaceTabGroupDef {
                    name: "Dev".to_string(),
                    color: None,
                    window_id: None,
                    layout: WorkspaceLayoutNode::Split {
                        direction: SplitDirection::Horizontal,
                        children: vec![
                            WorkspaceLayoutNode::Leaf {
                                tabs: vec![WorkspaceTabDef {
                                    connection_ref: Some("conn-1".to_string()),
                                    inline_config: None,
                                    agent_ref: None,
                                    title: Some("Server".to_string()),
                                    initial_command: Some("cd /app && npm start".to_string()),
                                    pending_initial_command: None,
                                    inline_config_unconfirmed: false,
                                    ..Default::default()
                                }],
                                active_tab_index: None,
                            },
                            WorkspaceLayoutNode::Leaf {
                                tabs: vec![
                                    WorkspaceTabDef {
                                        connection_ref: Some("conn-2".to_string()),
                                        inline_config: None,
                                        agent_ref: None,
                                        title: None,
                                        initial_command: None,
                                        pending_initial_command: None,
                                        inline_config_unconfirmed: false,
                                        ..Default::default()
                                    },
                                    WorkspaceTabDef {
                                        connection_ref: None,
                                        inline_config: Some(serde_json::json!({
                                            "type": "local",
                                            "config": { "shell": "zsh" }
                                        })),
                                        agent_ref: None,
                                        title: Some("Local Shell".to_string()),
                                        initial_command: None,
                                        pending_initial_command: None,
                                        inline_config_unconfirmed: false,
                                        ..Default::default()
                                    },
                                ],
                                active_tab_index: None,
                            },
                        ],
                        sizes: None,
                    },
                    active: false,
                    active_panel_index: None,
                },
                sample_tab_group("Deploy", "conn-3"),
            ],
            folder_id: None,
        }
    }

    #[test]
    fn workspace_definition_serde_round_trip() {
        let ws = sample_workspace();
        let json = serde_json::to_string(&ws).unwrap();
        let deserialized: WorkspaceDefinition = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.id, "ws-1");
        assert_eq!(deserialized.name, "Dev Setup");
        assert_eq!(
            deserialized.description.as_deref(),
            Some("My daily dev layout")
        );
        assert_eq!(deserialized.tab_groups.len(), 2);
        assert_eq!(deserialized.tab_groups[0].name, "Dev");
        assert_eq!(deserialized.tab_groups[1].name, "Deploy");
    }

    #[test]
    fn workspace_layout_leaf_serde() {
        let leaf = WorkspaceLayoutNode::Leaf {
            tabs: vec![WorkspaceTabDef {
                connection_ref: Some("conn-1".to_string()),
                inline_config: None,
                agent_ref: None,
                title: None,
                initial_command: None,
                pending_initial_command: None,
                inline_config_unconfirmed: false,
                ..Default::default()
            }],
            active_tab_index: None,
        };
        let json = serde_json::to_string(&leaf).unwrap();
        let deserialized: WorkspaceLayoutNode = serde_json::from_str(&json).unwrap();
        if let WorkspaceLayoutNode::Leaf { tabs, .. } = deserialized {
            assert_eq!(tabs.len(), 1);
            assert_eq!(tabs[0].connection_ref.as_deref(), Some("conn-1"));
        } else {
            panic!("Expected Leaf");
        }
    }

    #[test]
    fn workspace_layout_split_serde() {
        let split = WorkspaceLayoutNode::Split {
            direction: SplitDirection::Vertical,
            children: vec![
                WorkspaceLayoutNode::Leaf {
                    tabs: vec![WorkspaceTabDef {
                        connection_ref: Some("conn-1".to_string()),
                        inline_config: None,
                        agent_ref: None,
                        title: None,
                        initial_command: None,
                        pending_initial_command: None,
                        inline_config_unconfirmed: false,
                        ..Default::default()
                    }],
                    active_tab_index: None,
                },
                WorkspaceLayoutNode::Leaf {
                    tabs: vec![WorkspaceTabDef {
                        connection_ref: Some("conn-2".to_string()),
                        inline_config: None,
                        agent_ref: None,
                        title: None,
                        initial_command: None,
                        pending_initial_command: None,
                        inline_config_unconfirmed: false,
                        ..Default::default()
                    }],
                    active_tab_index: None,
                },
            ],
            sizes: None,
        };
        let json = serde_json::to_string(&split).unwrap();
        let deserialized: WorkspaceLayoutNode = serde_json::from_str(&json).unwrap();
        if let WorkspaceLayoutNode::Split {
            direction,
            children,
            ..
        } = deserialized
        {
            assert_eq!(direction, SplitDirection::Vertical);
            assert_eq!(children.len(), 2);
        } else {
            panic!("Expected Split");
        }
    }

    #[test]
    fn workspace_tab_def_with_inline_config() {
        let tab = WorkspaceTabDef {
            connection_ref: None,
            inline_config: Some(serde_json::json!({
                "type": "local",
                "config": { "shell": "bash" }
            })),
            agent_ref: None,
            title: Some("My Shell".to_string()),
            initial_command: Some("ls -la".to_string()),
            pending_initial_command: None,
            inline_config_unconfirmed: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&tab).unwrap();
        assert!(!json.contains("connectionRef"));
        let deserialized: WorkspaceTabDef = serde_json::from_str(&json).unwrap();
        assert!(deserialized.connection_ref.is_none());
        assert!(deserialized.inline_config.is_some());
        assert_eq!(deserialized.title.as_deref(), Some("My Shell"));
        assert_eq!(deserialized.initial_command.as_deref(), Some("ls -la"));
    }

    #[test]
    fn workspace_tab_def_optional_fields_omitted() {
        let tab = WorkspaceTabDef {
            connection_ref: Some("conn-1".to_string()),
            inline_config: None,
            agent_ref: None,
            title: None,
            initial_command: None,
            pending_initial_command: None,
            inline_config_unconfirmed: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&tab).unwrap();
        assert!(!json.contains("inlineConfig"));
        assert!(!json.contains("agentRef"));
        assert!(!json.contains("title"));
        assert!(!json.contains("initialCommand"));
    }

    #[test]
    fn workspace_tab_def_agent_ref_round_trip() {
        let tab = WorkspaceTabDef {
            connection_ref: None,
            inline_config: None,
            agent_ref: Some(AgentRef {
                agent_id: "agent-1".to_string(),
                definition_id: "def-42".to_string(),
            }),
            title: Some("My Remote Shell".to_string()),
            initial_command: None,
            pending_initial_command: None,
            inline_config_unconfirmed: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&tab).unwrap();
        assert!(json.contains("agentRef"));
        assert!(json.contains("agentId"));
        assert!(json.contains("definitionId"));
        assert!(!json.contains("connectionRef"));
        let deserialized: WorkspaceTabDef = serde_json::from_str(&json).unwrap();
        let agent_ref = deserialized.agent_ref.unwrap();
        assert_eq!(agent_ref.agent_id, "agent-1");
        assert_eq!(agent_ref.definition_id, "def-42");
    }

    #[test]
    fn workspace_tab_def_agent_ref_omitted_when_none() {
        let tab = WorkspaceTabDef {
            connection_ref: Some("conn-1".to_string()),
            inline_config: None,
            agent_ref: None,
            title: None,
            initial_command: None,
            pending_initial_command: None,
            inline_config_unconfirmed: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&tab).unwrap();
        assert!(!json.contains("agentRef"));
    }

    #[test]
    fn workspace_summary_from_single_group() {
        let ws = WorkspaceDefinition {
            id: "ws-1".to_string(),
            name: "Simple".to_string(),
            description: None,
            tab_groups: vec![sample_tab_group("Main", "conn-1")],
            windows: None,
            settings: None,
            folder_id: None,
        };
        let summary = ws.to_summary();
        assert_eq!(summary.id, "ws-1");
        assert_eq!(summary.name, "Simple");
        assert_eq!(summary.connection_count, 1);
        assert!(
            summary.group_count.is_none(),
            "group_count omitted for 1 group"
        );
    }

    #[test]
    fn workspace_summary_from_multi_group() {
        let ws = sample_workspace();
        let summary = ws.to_summary();
        assert_eq!(summary.id, "ws-1");
        assert_eq!(summary.connection_count, 4); // 1 + 2 + 1 tabs across groups
        assert_eq!(summary.group_count, Some(2));
    }

    #[test]
    fn workspace_summary_lists_each_referenced_connection_once() {
        // #8957: the connection delete confirm names the workspaces using it.
        let mut ws = sample_workspace();
        ws.tab_groups.push(sample_tab_group("Again", "conn-1"));
        let summary = ws.to_summary();
        assert_eq!(summary.connection_refs, vec!["conn-1", "conn-2", "conn-3"]);
        let json = serde_json::to_value(&summary).unwrap();
        assert_eq!(json["connectionRefs"][0], "conn-1");
    }

    #[test]
    fn workspace_summary_omits_connection_refs_when_none() {
        let mut ws = sample_workspace();
        ws.tab_groups.clear();
        let json = serde_json::to_value(ws.to_summary()).unwrap();
        assert!(json.get("connectionRefs").is_none());
    }

    #[test]
    fn workspace_store_serde_round_trip() {
        let store = WorkspaceStore {
            version: "1".to_string(),
            workspaces: vec![sample_workspace()],
            extra: Default::default(),
            folders: Vec::new(),
        };
        let json = serde_json::to_string_pretty(&store).unwrap();
        let deserialized: WorkspaceStore = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.version, "1");
        assert_eq!(deserialized.workspaces.len(), 1);
    }

    #[test]
    fn workspace_store_default_is_empty() {
        let store = WorkspaceStore::default();
        assert_eq!(store.version, "3");
        assert!(store.folders.is_empty());
        assert!(store.workspaces.is_empty());
    }

    #[test]
    fn count_tabs_nested() {
        let layout = WorkspaceLayoutNode::Split {
            direction: SplitDirection::Horizontal,
            children: vec![
                WorkspaceLayoutNode::Split {
                    direction: SplitDirection::Vertical,
                    children: vec![
                        WorkspaceLayoutNode::Leaf {
                            tabs: vec![
                                WorkspaceTabDef {
                                    connection_ref: Some("a".to_string()),
                                    inline_config: None,
                                    agent_ref: None,
                                    title: None,
                                    initial_command: None,
                                    pending_initial_command: None,
                                    inline_config_unconfirmed: false,
                                    ..Default::default()
                                },
                                WorkspaceTabDef {
                                    connection_ref: Some("b".to_string()),
                                    inline_config: None,
                                    agent_ref: None,
                                    title: None,
                                    initial_command: None,
                                    pending_initial_command: None,
                                    inline_config_unconfirmed: false,
                                    ..Default::default()
                                },
                            ],
                            active_tab_index: None,
                        },
                        WorkspaceLayoutNode::Leaf {
                            tabs: vec![WorkspaceTabDef {
                                connection_ref: Some("c".to_string()),
                                inline_config: None,
                                agent_ref: None,
                                title: None,
                                initial_command: None,
                                pending_initial_command: None,
                                inline_config_unconfirmed: false,
                                ..Default::default()
                            }],
                            active_tab_index: None,
                        },
                    ],
                    sizes: None,
                },
                WorkspaceLayoutNode::Leaf {
                    tabs: vec![WorkspaceTabDef {
                        connection_ref: Some("d".to_string()),
                        inline_config: None,
                        agent_ref: None,
                        title: None,
                        initial_command: None,
                        pending_initial_command: None,
                        inline_config_unconfirmed: false,
                        ..Default::default()
                    }],
                    active_tab_index: None,
                },
            ],
            sizes: None,
        };
        assert_eq!(count_tabs(&layout), 4);
    }

    #[test]
    fn serde_produces_correct_json_shape() {
        let ws = sample_workspace();
        let json: serde_json::Value = serde_json::to_value(&ws).unwrap();
        assert!(json.get("id").is_some());
        assert!(json.get("name").is_some());
        assert!(json.get("description").is_some());
        assert!(json.get("tabGroups").is_some(), "tabGroups field present");
        assert!(json.get("layout").is_none(), "old layout field absent");
        let groups = json.get("tabGroups").unwrap().as_array().unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].get("name").unwrap(), "Dev");
    }

    #[test]
    fn description_omitted_when_none() {
        let ws = WorkspaceDefinition {
            id: "ws-2".to_string(),
            name: "Simple".to_string(),
            description: None,
            tab_groups: vec![sample_tab_group("Main", "conn-1")],
            windows: None,
            settings: None,
            folder_id: None,
        };
        let json = serde_json::to_string(&ws).unwrap();
        assert!(!json.contains("description"));
    }

    #[test]
    fn tab_group_color_omitted_when_none() {
        let group = sample_tab_group("Main", "conn-1");
        let json = serde_json::to_string(&group).unwrap();
        assert!(!json.contains("color"));
    }

    #[test]
    fn tab_group_color_round_trips() {
        let group = WorkspaceTabGroupDef {
            name: "Dev".to_string(),
            color: Some("#ff6b6b".to_string()),
            layout: WorkspaceLayoutNode::Leaf {
                tabs: vec![],
                active_tab_index: None,
            },
            window_id: None,
            active: false,
            active_panel_index: None,
        };
        let json = serde_json::to_string(&group).unwrap();
        let deserialized: WorkspaceTabGroupDef = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.color.as_deref(), Some("#ff6b6b"));
    }

    #[test]
    fn split_with_sizes_serde_round_trip() {
        let split = WorkspaceLayoutNode::Split {
            direction: SplitDirection::Horizontal,
            children: vec![
                WorkspaceLayoutNode::Leaf {
                    tabs: vec![WorkspaceTabDef {
                        connection_ref: Some("conn-1".to_string()),
                        inline_config: None,
                        agent_ref: None,
                        title: None,
                        initial_command: None,
                        pending_initial_command: None,
                        inline_config_unconfirmed: false,
                        ..Default::default()
                    }],
                    active_tab_index: None,
                },
                WorkspaceLayoutNode::Leaf {
                    tabs: vec![WorkspaceTabDef {
                        connection_ref: Some("conn-2".to_string()),
                        inline_config: None,
                        agent_ref: None,
                        title: None,
                        initial_command: None,
                        pending_initial_command: None,
                        inline_config_unconfirmed: false,
                        ..Default::default()
                    }],
                    active_tab_index: None,
                },
            ],
            sizes: Some(vec![60.0, 40.0]),
        };
        let json = serde_json::to_string(&split).unwrap();
        assert!(json.contains("\"sizes\""));
        let deserialized: WorkspaceLayoutNode = serde_json::from_str(&json).unwrap();
        if let WorkspaceLayoutNode::Split { sizes, .. } = deserialized {
            assert_eq!(sizes, Some(vec![60.0, 40.0]));
        } else {
            panic!("Expected Split");
        }
    }

    #[test]
    fn split_without_sizes_serde_backward_compat() {
        let json =
            r#"{"type":"split","direction":"horizontal","children":[{"type":"leaf","tabs":[]}]}"#;
        let node: WorkspaceLayoutNode = serde_json::from_str(json).unwrap();
        if let WorkspaceLayoutNode::Split { sizes, .. } = node {
            assert_eq!(sizes, None);
        } else {
            panic!("Expected Split");
        }
    }

    #[test]
    fn split_sizes_omitted_when_none_in_json() {
        let split = WorkspaceLayoutNode::Split {
            direction: SplitDirection::Horizontal,
            children: vec![WorkspaceLayoutNode::Leaf {
                tabs: vec![],
                active_tab_index: None,
            }],
            sizes: None,
        };
        let json = serde_json::to_string(&split).unwrap();
        assert!(!json.contains("sizes"));
    }

    // ── Window dimension (#1905) ─────────────────────────────────────────

    #[test]
    fn tab_group_window_id_omitted_when_none() {
        let group = sample_tab_group("Main", "conn-1");
        let json = serde_json::to_string(&group).unwrap();
        assert!(
            !json.contains("windowId"),
            "a main-window/legacy group omits windowId"
        );
    }

    #[test]
    fn tab_group_window_id_round_trips() {
        let group = WorkspaceTabGroupDef {
            name: "Logs".to_string(),
            color: None,
            layout: WorkspaceLayoutNode::Leaf {
                tabs: vec![],
                active_tab_index: None,
            },
            window_id: Some("win-2".to_string()),
            active: false,
            active_panel_index: None,
        };
        let json = serde_json::to_string(&group).unwrap();
        assert!(json.contains("\"windowId\":\"win-2\""));
        let back: WorkspaceTabGroupDef = serde_json::from_str(&json).unwrap();
        assert_eq!(back.window_id.as_deref(), Some("win-2"));
    }

    #[test]
    fn workspace_windows_round_trips() {
        let mut ws = sample_workspace();
        ws.windows = Some(vec![
            WorkspaceWindowDef {
                id: "main".to_string(),
                geometry: None,
                focused: false,
            },
            WorkspaceWindowDef {
                id: "win-1".to_string(),
                geometry: None,
                focused: false,
            },
        ]);
        ws.tab_groups[1].window_id = Some("win-1".to_string());
        let json = serde_json::to_string(&ws).unwrap();
        let back: WorkspaceDefinition = serde_json::from_str(&json).unwrap();
        let windows = back.windows.expect("windows preserved");
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[1].id, "win-1");
        assert_eq!(back.tab_groups[1].window_id.as_deref(), Some("win-1"));
    }

    #[test]
    fn workspace_windows_omitted_when_none() {
        let ws = sample_workspace();
        let json = serde_json::to_string(&ws).unwrap();
        assert!(
            !json.contains("\"windows\""),
            "a single-window layout omits the windows set"
        );
    }

    #[test]
    fn legacy_workspace_without_window_dimension_deserializes() {
        // A pre-multi-window save: no windowId on groups, no windows set.
        let json = r#"{
            "id": "ws-legacy",
            "name": "Legacy",
            "tabGroups": [
                { "name": "Main", "layout": { "type": "leaf", "tabs": [] } }
            ]
        }"#;
        let ws: WorkspaceDefinition = serde_json::from_str(json).unwrap();
        assert!(ws.windows.is_none());
        assert!(ws.tab_groups[0].window_id.is_none());
    }
}
