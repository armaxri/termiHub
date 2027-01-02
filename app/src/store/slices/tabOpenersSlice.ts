import { StateCreator } from "zustand";

import type { AppState } from "../appStore";
import {
  createTab,
  getComposedLayout,
  type LayoutAwareState,
  type LayoutReducerResult,
  patchTabContentEntry,
  setTabContentEntry,
  tabContentFromGroups,
} from "../layoutHelpers";
import { isEditorOfFile, resolveEditorConnectionId, resolveEditorSessionKey } from "../tabQueries";
import {
  TerminalTab,
  PanelNode,
  LeafPanel,
  ConnectionConfig,
  EditorTabMeta,
  EditorSessionRef,
  ConnectionEditorMeta,
  ConnectionEditorFocusRequest,
  ConnectionEditorPrefill,
  ServerEditorMeta,
  TunnelEditorMeta,
  WorkspaceEditorMeta,
  WorkspaceEditorFocusRequest,
  NetworkDiagnosticMeta,
  PluginDetailMeta,
  NetworkTool,
  ReopenableTab,
} from "@/types/terminal";
import type { ContainerSpawn, ShellSpawn } from "@/services/api";
import { quotePath } from "@/utils/quotePath";
import { getAllLeaves, updateLeaf } from "@/utils/panelTree";
import { currentAgentsView } from "@/store/agentsBridge";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { createLayoutCommit } from "./layoutCommit";
import { refuseLockedCreate } from "./lockedCreate";
import {
  agentContextFrom,
  deletedConnectionRefOf,
  deletedConnectionTabIds,
  layoutPanels,
  replaceDeletedConnectionTabIn,
} from "../deletedConnectionTabs";
import type { WorkspaceTabDef } from "@/types/workspace";
import { getBasename } from "@/utils/paths";
import { isIdleNetworkToolTab, networkToolTabTitle } from "@/utils/networkToolTabTitle";
import { newConnectionTitle } from "@/utils/networkToolActions";
import type { RunLocation } from "@/types/tunnel";

/**
 * Activate the existing editor tab `tab` in leaf `leafId`, writing its
 * updated meta (a focus request, #6757) to the tab-content map when `changed`.
 */
function activateExisting(
  state: LayoutAwareState,
  leafId: string,
  tab: TerminalTab,
  changed: boolean
): LayoutReducerResult {
  const rootPanel = updateLeaf(state.rootPanel, leafId, (l) => ({
    ...l,
    tabs: l.tabs.map((t) =>
      t.id === tab.id ? { ...tab, isActive: true } : { ...t, isActive: false }
    ),
    activeTabId: tab.id,
  }));
  return changed
    ? { rootPanel, activePanelId: leafId, tabContent: setTabContentEntry(state.tabContent, tab) }
    : { rootPanel, activePanelId: leafId };
}

/**
 * Tab-openers slice (appStore god-module split via #2881): the
 * actions that open (or focus) a singleton or content tab on behalf of another
 * domain — settings, log viewer, network diagnostics, transfer view, editors,
 * connection / agent-definition / tunnel / workspace editors, plugin detail,
 * spawned shells and containers — plus `resolveAgentErrorTabs`.
 *
 * Extracted verbatim from the monolithic root store as a behavior-preserving
 * Zustand slice. Cross-domain calls go through `get()`, so call order is
 * unchanged. The layout commit helpers (`setLayoutLocal`, `setAndReseed`, …) come
 * from {@link createLayoutCommit}, bound to this store's `set` / `get`.
 */
export interface TabOpenersSlice {
  /**
   * Open a Docker session tab for a resolved external container spawn (#1446).
   * Reuses the standard {@link addTab} open path with the spawn's Docker
   * settings + tab title and marks the tab `spawned` (no saved connection id).
   * Returns the created tab id.
   */
  openSpawnedContainer: (spawn: ContainerSpawn) => string;

  /**
   * Open a session tab for a resolved external local/WSL/SSH spawn (#1365 local,
   * #1511 WSL/SSH). Branches on the spawn's `type`: a `local` shell or `wsl`
   * distribution opens at the resolved `startingDirectory`; an `ssh` saved
   * connection opens and `cd`s into `cdPath` after connect (via the tab's
   * `initialCommand`). Reuses the standard {@link addTab} open path and marks the
   * tab `spawned` (no saved connection id). Returns the created tab id.
   */
  openSpawnedShell: (spawn: ShellSpawn) => string;

  /**
   * Open (or focus the existing) Settings tab. An optional `target` deep-links
   * into a specific category — and, for the Plugins category, an optional plugin
   * to scroll to and highlight (#2000). The target is consumed once by the
   * settings panel via {@link pendingSettingsCategory}/{@link
   * pendingSettingsPluginId}; passing none leaves the current category alone.
   * An optional `section` scrolls to that part of the category (the element
   * marked `data-settings-anchor="<section>"`), e.g. Plugins ▸ Browse (#6476).
   * An optional `search` fills in the Settings search, e.g. from the command
   * palette's "Search settings for …" (#6675). `changedShortcuts` turns on
   * the Keyboard page's "Changed only" filter, e.g. from the restored-shortcuts
   * notice (#8988). `shortcutSearch` opens the Keyboard page with its shortcut
   * search filled in, landing on `shortcutAction`'s row when one is given,
   * e.g. from the shortcuts overlay's "Edit shortcuts…" (#9143).
   * `shortcutUnsetOnly` also turns on that page's "Not set" filter, e.g. from
   * the overlay's line about the actions with no key (#9775).
   * `browsePlugins` loads the plugin index on arrival, for the Plugins view's
   * "Browse plugins…": that click is the user's request to fetch it (#9848).
   */
  openSettingsTab: (target?: {
    category?: string;
    pluginId?: string;
    section?: string;
    search?: string;
    changedShortcuts?: boolean;
    shortcutSearch?: string;
    shortcutAction?: string;
    shortcutUnsetOnly?: boolean;
    browsePlugins?: boolean;
  }) => void;

  /**
   * Category the Settings panel should switch to when it next reads this, or
   * `null` for no pending navigation. Set by {@link openSettingsTab} and cleared
   * by the panel after it applies (#2000).
   */
  pendingSettingsCategory: string | null;

  /**
   * Plugin the Plugins settings section should scroll to and highlight when it
   * next reads this, or `null`. Set by {@link openSettingsTab} and cleared by the
   * panel after it applies (#2000).
   */
  pendingSettingsPluginId: string | null;

  /**
   * Section (a `data-settings-anchor` value) the Settings panel should scroll
   * to when it next reads this, or `null`. Set by {@link openSettingsTab} and
   * cleared by the panel after it applies (#6476).
   */
  pendingSettingsSection: string | null;

  /**
   * Text the Settings search should be filled with when the panel next reads
   * this, or `null`. Set by {@link openSettingsTab} and cleared by the panel
   * after it applies (#6675).
   */
  pendingSettingsSearch: string | null;

  /**
   * Whether the Settings panel should put focus in its search field when it
   * next reads this (#7174). Set by {@link openSettingsTab} for an open that
   * names no category, plugin or section (the shortcut, the palette, a search
   * from the palette); a deep link focuses its own target instead. Cleared by
   * the panel after it applies.
   */
  pendingSettingsFocusSearch: boolean;

  /**
   * Whether the Keyboard settings page should turn on its "Changed only"
   * filter when the panel next reads this (#8988). Set by
   * {@link openSettingsTab} and cleared by the panel after it applies.
   */
  pendingSettingsChangedShortcuts: boolean;

  /**
   * The shortcut search the Keyboard settings page should fill in, and the
   * action whose row it should land on, when the panel next reads this
   * (#9143), or `null`; `unsetOnly` turns on the "Not set" filter (#9775).
   * Set by {@link openSettingsTab} and cleared by the panel after it applies.
   */
  pendingSettingsShortcutSearch: { text: string; action?: string; unsetOnly?: boolean } | null;

  /**
   * Whether Settings ▸ Plugins ▸ Add a plugin should load the plugin index
   * when the panel next reads this (#9848). Set by {@link openSettingsTab}
   * for "Browse plugins…" and cleared by the panel after it applies.
   */
  pendingSettingsBrowsePlugins: boolean;

  openLogViewerTab: () => void;

  /**
   * Open a closed non-terminal tab again from its definition (#9149) in
   * `panelId` (the active panel when it is gone), active, at the end of the
   * strip. Returns the new tab's id, or `""` when there is no panel.
   */
  openReopenedTab: (tab: ReopenableTab, panelId?: string) => string;

  /**
   * Open a network tool's tab. The HTTP monitor's single tab is focused if open
   * (#6830); a targeted tool focuses its idle tab, one that has never run and
   * holds no input, before it opens another (#6832). `prefillPorts` fills the
   * port scanner's ports (#6833). `runLocation` gives the tab a place to run of
   * its own, e.g. the agent a connection is saved on (#6878); without one the
   * tab follows the tool's "Run on" choice.
   */
  openNetworkDiagnosticTab: (
    tool: NetworkTool,
    prefillHost?: string,
    connectionId?: string,
    prefillPorts?: string,
    runLocation?: RunLocation
  ) => void;

  /**
   * Set where one network tool tab runs (#6878), leaving the tool's "Run on"
   * choice, and so its other tabs, as they are.
   */
  setNetworkToolTabRunLocation: (tabId: string, location: RunLocation) => void;

  /**
   * Record that the network tool tab `tabId` started a run aimed at `target`
   * (#6832): the tab is retitled after it (`Ping: db1`, `DNS: example.com (MX)`)
   * and a quick action no longer reuses it. The target becomes the tab's
   * `prefillHost`, so a restart restores the tab with it (#8113).
   */
  markNetworkToolRun: (tabId: string, target: string, detail?: string) => void;

  /** Mark whether the network tool tab `tabId` holds typed form input (#6832). */
  setNetworkToolEdited: (tabId: string, edited: boolean) => void;

  /**
   * Open (or focus) the dual-pane local ↔ remote transfer view for the terminal
   * tab `remoteTabId` (#3558); `null` opens it with no remote chosen.
   */
  openTransferViewTab: (meta: import("@/types/terminal").TransferViewMeta) => void;

  /**
   * Record the tab a transfer view's remote pane is paired with (#7071), and
   * that tab's saved connection, so the pairing is saved by reference and a
   * restart pairs the view again. `null` unpairs it.
   */
  setTransferViewRemote: (tabId: string, remoteTabId: string | null) => void;

  /**
   * Open (or focus) an editor tab for a file.
   *
   * A remote tab is backed by the protocol-agnostic session layer via
   * `sessionBrowser` (SSH, FTP, Docker, agent sessions — #1557 / #2422).
   */
  openEditorTab: (
    filePath: string,
    isRemote: boolean,
    permissions?: string | null,
    sessionBrowser?: EditorSessionRef
  ) => void;

  /**
   * Open a new "scratch" editor tab seeded with in-memory content that is not
   * backed by a file on disk (e.g. captured terminal output). The tab is
   * treated as unsaved until the user saves it via Save As. Each call creates a
   * new tab — scratch buffers are never deduplicated.
   */
  openScratchEditorTab: (title: string, fileName: string, content: string) => void;

  /**
   * Open (or focus) the editor for a connection. `focusRequest` focuses one of
   * its fields once shown — a failed connect's Edit connection action (#5183).
   * `prefill` starts a new connection from that type and settings instead of
   * the default (#6685); an open new-connection editor is reused only when it
   * was opened with the same prefill, so a prefilled one (#6833) never takes
   * over an open blank draft.
   */
  openConnectionEditorTab: (
    connectionId: string,
    folderId?: string | null,
    focusRequest?: ConnectionEditorFocusRequest,
    prefill?: ConnectionEditorPrefill
  ) => void;

  /**
   * Open (or focus) the editor for an agent's saved connection definition.
   * `focusRequest` focuses one of its fields once shown (#6757). `prefill`
   * starts a new definition from that type and settings, e.g. a serial port
   * the agent menu offered (#9469); an open new-definition editor is reused
   * only when it was opened with the same prefill.
   */
  openAgentDefinitionEditorTab: (
    agentId: string,
    definitionId: string,
    folderId?: string | null,
    focusRequest?: ConnectionEditorFocusRequest,
    prefill?: ConnectionEditorPrefill
  ) => void;

  // Remote agents — the ordered agent list plus each agent's live sessions, saved
  // definitions and folders are region-authoritative (#2409): they live only in the
  // shared `agents` projection region, read via `useProjectedAgents()` /
  // `currentAgentsView()`. The lifecycle / definition / folder actions and the
  // per-client update sub-slices (`agentUpdates` / `agentUpdatesDismissed` /
  // `agentUpdatePending`) are provided by AgentsSlice
  // (extracted under #2077 via #2881). `resolveAgentErrorTabs` lives in this slice
  // because it rewrites the tab trees (tabs/layout domain).
  /** Convert all agent-error tabs for the given agent into live terminal tabs after reconnect. */
  resolveAgentErrorTabs: (agentId: string) => void;

  /**
   * Replace a deleted connection's placeholder tab (#8957) with the tab the
   * picked connection opens. The old startup command is not carried over.
   * With `all` (#9001), every placeholder of the same deleted connection, in
   * any group, is replaced the same way. Returns the ids of the replaced tabs.
   */
  replaceDeletedConnectionTab: (
    tabId: string,
    picked: WorkspaceTabDef,
    options?: { all?: boolean }
  ) => string[];

  // SSH Tunnels — tunnel data + lifecycle live in TunnelSlice (#2077); the
  // tab-opening action lives here as it belongs to the panel/tab domain.
  /** Open (or focus) the editor tab of a file server; `null` makes one (#6028). */
  openServerEditorTab: (
    serverId: string | null,
    options?: Pick<ServerEditorMeta, "serverType" | "copyOf" | "folder" | "folderId">
  ) => void;
  /**
   * Open (or focus) the tunnel-editor tab for `tunnelId` (`null` = new tunnel).
   * `options.sshConnectionId` pre-selects the SSH connection of a NEW tunnel —
   * used by the connection editor's "SSH tunnels" section. `options.folderId`
   * is the Services folder a NEW tunnel is saved in (#9823).
   */
  openTunnelEditorTab: (
    tunnelId: string | null,
    options?: Pick<TunnelEditorMeta, "sshConnectionId" | "tunnelType" | "folderId">
  ) => void;

  // Plugins — installed-plugin list, derived backend/theme registries, and the
  // load/install/enable/disable/settings actions live in PluginsSlice (#2115).
  // `selectPlugin` lives here: it opens the plugin-detail tab via the shared
  // `createTab` factory (same as `openTunnelEditorTab`).
  /**
   * Select a plugin in the Plugins sidebar: records {@link selectedPluginId} and
   * opens (or updates, and focuses) the single plugin-detail tab in the main area.
   */
  selectPlugin: (pluginId: string) => void;

  // Workspaces — the list/CRUD surface (`workspaces`, `activeWorkspaceName`,
  // `loadWorkspaces` / `saveWorkspaceToBackend` / `deleteWorkspaceFromBackend` /
  // `duplicateWorkspaceInBackend`) is provided by createWorkspacesSlice
  // (extracted under #2077 via #2881). The workspace-editor
  // tab opener lives here; launch / save live in LayoutPersistenceSlice.
  /**
   * Open (or focus) the workspace editor. `focusRequest` focuses one of its
   * settings fields once shown — the default working directory of a local
   * shell that could not start there (#6757).
   */
  openWorkspaceEditorTab: (
    workspaceId: string | null,
    focusRequest?: WorkspaceEditorFocusRequest
  ) => void;
}

/**
 * The tab a quick action for `tool` focuses instead of opening another: the
 * HTTP monitor's one tab (#6830), or an idle tab of a targeted tool (#6832),
 * preferring one in the active panel. `null` when a new tab is due.
 */
function findReusableNetworkToolTab(
  leaves: LeafPanel[],
  tool: NetworkTool,
  activePanelId: string | null
): { leafId: string; tab: TerminalTab } | null {
  const fits = (t: TerminalTab) =>
    tool === "http-monitor"
      ? t.networkDiagnosticMeta?.tool === tool
      : isIdleNetworkToolTab(t.networkDiagnosticMeta, tool);
  const ordered = [...leaves].sort(
    (a, b) => Number(b.id === activePanelId) - Number(a.id === activePanelId)
  );
  for (const leaf of ordered) {
    const tab = leaf.tabs.find(fits);
    if (tab) return { leafId: leaf.id, tab };
  }
  return null;
}

export const createTabOpenersSlice: StateCreator<AppState, [], [], TabOpenersSlice> = (
  set,
  get
) => {
  const { setAndReseed } = createLayoutCommit(set, get);
  return {
    openSpawnedContainer: (spawn) =>
      get().addTab(
        spawn.title,
        "docker",
        { type: "docker", config: spawn.settings },
        { contentType: "terminal", spawned: true }
      ),

    openSpawnedShell: (spawn) => {
      // The resolved backend type decides which session opens: a local shell, a
      // WSL distribution, or an SSH saved connection (#1511). Legacy payloads
      // without a `type` are treated as local (#1365).
      const sessionType = spawn.type ?? "local";
      // SSH cannot set a start cwd at spawn, so `cd` into the target after the
      // session connects, via the tab's `initialCommand` (Terminal.tsx runs it
      // through `send_input`). Local/WSL set a real startingDirectory instead.
      const initialCommand = spawn.cdPath ? `cd ${quotePath(spawn.cdPath)}` : undefined;
      return get().addTab(
        spawn.title,
        sessionType,
        { type: sessionType, config: spawn.settings },
        { contentType: "terminal", spawned: true, initialCommand }
      );
    },

    pendingSettingsCategory: null,

    pendingSettingsPluginId: null,

    pendingSettingsSection: null,

    pendingSettingsSearch: null,

    pendingSettingsFocusSearch: false,

    pendingSettingsChangedShortcuts: false,

    pendingSettingsShortcutSearch: null,

    pendingSettingsBrowsePlugins: false,

    openSettingsTab: (target) =>
      setAndReseed((state) => {
        // Deep-link target (#2000): a null category leaves the panel's current
        // category alone, so a plain open never resets it to General.
        const nav = {
          pendingSettingsCategory: target?.category ?? null,
          pendingSettingsPluginId: target?.pluginId ?? null,
          pendingSettingsSection: target?.section ?? null,
          pendingSettingsSearch: target?.search ?? null,
          pendingSettingsChangedShortcuts: target?.changedShortcuts === true,
          pendingSettingsShortcutSearch:
            target?.shortcutSearch === undefined
              ? null
              : {
                  text: target.shortcutSearch,
                  ...(target.shortcutAction ? { action: target.shortcutAction } : {}),
                  ...(target.shortcutUnsetOnly ? { unsetOnly: true } : {}),
                },
          pendingSettingsBrowsePlugins: target?.browsePlugins === true,
          // No deep link: the search is where the user goes next (#7174).
          pendingSettingsFocusSearch: !target?.category && !target?.pluginId && !target?.section,
        };
        const allLeaves = getAllLeaves(state.rootPanel);

        // Look for an existing settings tab
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find((t) => t.contentType === "settings");
          if (existing) {
            // Activate the existing settings tab
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
              activeTabId: existing.id,
            }));
            return { ...nav, rootPanel, activePanelId: leaf.id };
          }
        }

        // No existing settings tab — create one in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return { ...nav };

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const newTab = createTab("Settings", "local", dummyConfig, targetPanelId, "settings");
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          ...nav,
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content in the by-id map (part of #2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    openLogViewerTab: () =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);

        // Look for an existing log-viewer tab
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find((t) => t.contentType === "log-viewer");
          if (existing) {
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
              activeTabId: existing.id,
            }));
            return { rootPanel, activePanelId: leaf.id };
          }
        }

        // No existing log-viewer tab — create one in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const newTab = createTab("Logs", "local", dummyConfig, targetPanelId, "log-viewer");
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content in the by-id map (part of #2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    openReopenedTab: (tab, panelId) => {
      let createdId = "";
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const target =
          (panelId && allLeaves.some((l) => l.id === panelId) ? panelId : null) ??
          state.activePanelId ??
          allLeaves[0]?.id;
        if (!target) return state;
        const newTab: TerminalTab = {
          ...createTab(tab.title, tab.connectionType, tab.config, target, tab.contentType),
          ...tab,
        };
        createdId = newTab.id;
        const rootPanel = updateLeaf(state.rootPanel, target, (leaf) => ({
          ...leaf,
          tabs: [...leaf.tabs.map((t) => ({ ...t, isActive: false })), newTab],
          activeTabId: newTab.id,
        }));
        return {
          rootPanel,
          activePanelId: target,
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
      return createdId;
    },

    openNetworkDiagnosticTab: (tool, prefillHost, connectionId, prefillPorts, runLocation) =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const title = networkToolTabTitle(tool, prefillHost);
        const meta: NetworkDiagnosticMeta = {
          tool,
          prefillHost,
          connectionId,
          ...(prefillPorts ? { prefillPorts } : {}),
          ...(runLocation ? { runLocation } : {}),
        };
        // The HTTP monitor page is one tab (#6830); a targeted tool reuses a tab
        // that has never run and holds no input (#6832). Either is focused.
        const reuse = findReusableNetworkToolTab(allLeaves, tool, state.activePanelId);
        if (reuse) {
          const { leafId, tab } = reuse;
          // A reused idle tab takes the new prefill; the HTTP monitor is left as is.
          const patch = tool === "http-monitor" ? {} : { title, networkDiagnosticMeta: meta };
          const rootPanel = updateLeaf(state.rootPanel, leafId, (l) => ({
            ...l,
            tabs: l.tabs.map((t) =>
              t.id === tab.id ? { ...t, ...patch, isActive: true } : { ...t, isActive: false }
            ),
            activeTabId: tab.id,
          }));
          return {
            rootPanel,
            activePanelId: leafId,
            tabContent: patchTabContentEntry(state.tabContent, tab.id, patch),
          };
        }
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        const dummyConfig: ConnectionConfig = { type: "local", config: {} };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "network-diagnostic");
        (
          newTab as TerminalTab & { networkDiagnosticMeta: NetworkDiagnosticMeta }
        ).networkDiagnosticMeta = meta;
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. its diagnostic meta) in the by-id
          // map (part of #2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    markNetworkToolRun: (tabId, target, detail) =>
      set((raw) => {
        const entry = raw.tabContent[tabId];
        const meta = entry?.networkDiagnosticMeta;
        if (!meta || !target.trim()) return raw;
        return {
          tabContent: patchTabContentEntry(raw.tabContent, tabId, {
            title: networkToolTabTitle(meta.tool, target, detail),
            networkDiagnosticMeta: { ...meta, hasRun: true, prefillHost: target.trim() },
          }),
        };
      }),

    setNetworkToolTabRunLocation: (tabId, location) =>
      set((raw) => {
        const meta = raw.tabContent[tabId]?.networkDiagnosticMeta;
        if (!meta) return raw;
        return {
          tabContent: patchTabContentEntry(raw.tabContent, tabId, {
            networkDiagnosticMeta: { ...meta, runLocation: location },
          }),
        };
      }),

    setNetworkToolEdited: (tabId, edited) =>
      set((raw) => {
        const meta = raw.tabContent[tabId]?.networkDiagnosticMeta;
        // Called on every keystroke: only a change writes the store.
        if (!meta || !!meta.edited === edited) return raw;
        return {
          tabContent: patchTabContentEntry(raw.tabContent, tabId, {
            networkDiagnosticMeta: { ...meta, edited },
          }),
        };
      }),

    setTransferViewRemote: (tabId, remoteTabId) =>
      set((raw) => {
        const meta = raw.tabContent[tabId]?.transferViewMeta;
        if (!meta) return raw;
        const remoteConnectionId = remoteTabId
          ? raw.tabContent[remoteTabId]?.connectionId
          : undefined;
        if (meta.remoteTabId === remoteTabId && meta.remoteConnectionId === remoteConnectionId) {
          return raw;
        }
        const { remoteConnectionId: _previous, ...rest } = meta;
        return {
          tabContent: patchTabContentEntry(raw.tabContent, tabId, {
            transferViewMeta: {
              ...rest,
              remoteTabId,
              ...(remoteConnectionId ? { remoteConnectionId } : {}),
            },
          }),
        };
      }),

    openTransferViewTab: (meta) =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            (t) =>
              t.contentType === "transfer-view" &&
              t.transferViewMeta?.remoteTabId === meta.remoteTabId
          );
          if (existing) {
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
              activeTabId: existing.id,
            }));
            return { rootPanel, activePanelId: leaf.id };
          }
        }
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;
        const remoteTitle = meta.remoteTabId
          ? state.tabContent[meta.remoteTabId]?.title
          : undefined;
        const title = remoteTitle ? `Transfer: ${remoteTitle}` : "File transfer";
        const dummyConfig: ConnectionConfig = { type: "local", config: {} };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "transfer-view");
        newTab.transferViewMeta = meta;
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    openEditorTab: (filePath, isRemote, permissions, sessionBrowser) => {
      // The file's editor in another tab group: go to that group, so the file
      // keeps one editor and one buffer (#9229). The reducer below then finds
      // the tab in the live tree and shows it.
      const layout = getComposedLayout(get());
      const layoutKey = resolveEditorSessionKey(layout, isRemote, sessionBrowser);
      const layoutConnection = resolveEditorConnectionId(layout, isRemote, sessionBrowser);
      const holdsEditor = (root: PanelNode) =>
        getAllLeaves(root).some((leaf) =>
          leaf.tabs.some((t) => isEditorOfFile(t, filePath, isRemote, layoutKey, layoutConnection))
        );
      if (!holdsEditor(layout.rootPanel)) {
        const other = layout.tabGroups.find(
          (g) => g.id !== layout.activeTabGroupId && holdsEditor(g.rootPanel)
        );
        if (other) get().setActiveTabGroup(other.id);
      }

      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);

        // Stable identity of the backing session, so the same path opened from
        // two different remote sessions gets two tabs while a reconnect of the
        // same connection refreshes one (#1599).
        const sessionKey = resolveEditorSessionKey(state, isRemote, sessionBrowser);
        // Its saved connection, so a restart can reopen the file (#7070).
        const connectionId = resolveEditorConnectionId(state, isRemote, sessionBrowser);

        // Look for an existing editor tab for this file on the same session.
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find((t) =>
            isEditorOfFile(t, filePath, isRemote, sessionKey, connectionId)
          );
          if (existing) {
            // Refresh the backing session so a reconnected session works.
            let refreshedMeta = existing.editorMeta;
            if (isRemote && existing.editorMeta && sessionBrowser) {
              refreshedMeta = {
                ...existing.editorMeta,
                sessionBrowser,
                sessionKey,
                ...(connectionId ? { connectionId } : {}),
              };
            }
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) =>
                t.id === existing.id
                  ? { ...t, isActive: true, editorMeta: refreshedMeta }
                  : { ...t, isActive: false }
              ),
              activeTabId: existing.id,
            }));
            return {
              rootPanel,
              activePanelId: leaf.id,
              // Keep the mapped content in sync with the refreshed meta (#2283).
              tabContent: patchTabContentEntry(state.tabContent, existing.id, {
                editorMeta: refreshedMeta,
              }),
            };
          }
        }

        // Create new editor tab in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        const fileName = getBasename(filePath);
        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const editorMeta: EditorTabMeta = {
          filePath,
          isRemote,
          permissions,
          sessionBrowser,
          sessionKey,
          ...(connectionId ? { connectionId } : {}),
        };
        const newTab = createTab(fileName, "local", dummyConfig, targetPanelId, "editor");
        newTab.editorMeta = editorMeta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. editorMeta) in the by-id map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
    },

    openScratchEditorTab: (title, fileName, content) =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const editorMeta: EditorTabMeta = {
          filePath: fileName,
          isRemote: false,
          scratch: true,
          scratchContent: content,
        };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "editor");
        newTab.editorMeta = editorMeta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the scratch editor's content (incl. editorMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    openConnectionEditorTab: (connectionId, folderId, focusRequest, prefill) => {
      // A new connection cannot be saved over a newer termiHub's file (#9368).
      if (connectionId === "new" && refuseLockedCreate(get(), "connections")) return;
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const prefillKey = JSON.stringify(prefill ?? null);

        // Look for an existing connection-editor tab for this connection. A new
        // connection's editor is the same one only when it started from the same
        // prefill (#6685), so a palette host never lands in a blank draft.
        // An agent-definition editor also stores the agent's id as its
        // `connectionId`, but it is a different kind of editor: skip it, so
        // "Edit agent" opens the agent's own editor (#9617).
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            (t) =>
              t.contentType === "connection-editor" &&
              t.connectionEditorMeta?.agentDefinitionId == null &&
              t.connectionEditorMeta?.connectionId === connectionId &&
              JSON.stringify(t.connectionEditorMeta.prefill ?? null) === prefillKey
          );
          if (existing) {
            // A focus request reaches the already-open editor through its meta.
            const focused =
              focusRequest && existing.connectionEditorMeta
                ? {
                    ...existing,
                    connectionEditorMeta: { ...existing.connectionEditorMeta, focusRequest },
                  }
                : existing;
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) =>
                t.id === existing.id ? { ...focused, isActive: true } : { ...t, isActive: false }
              ),
              activeTabId: existing.id,
            }));
            return focused === existing
              ? { rootPanel, activePanelId: leaf.id }
              : {
                  rootPanel,
                  activePanelId: leaf.id,
                  tabContent: setTabContentEntry(state.tabContent, focused),
                };
          }
        }

        // Create new connection-editor tab in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        // Determine tab title: a prefilled new connection names its type (#6833).
        const prefillNew = connectionId === "new" && prefill ? prefill : undefined;
        let title = "New connection";
        if (prefillNew) {
          title = newConnectionTitle(prefillNew);
        } else if (connectionId === "new-remote-agent") {
          title = "New remote agent";
        } else if (connectionId !== "new") {
          // A remote agent's own settings open here too: its tab names the agent,
          // as a saved connection's names the connection (#8517).
          const named =
            currentConnectionsView().connections.find((c) => c.id === connectionId) ??
            currentAgentsView().remoteAgents.find((a) => a.id === connectionId);
          if (named) {
            title = `Edit: ${named.name}`;
          }
        }

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const meta: ConnectionEditorMeta = {
          connectionId,
          folderId: folderId ?? null,
          ...(focusRequest ? { focusRequest } : {}),
          ...(prefill ? { prefill } : {}),
        };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "connection-editor");
        newTab.connectionEditorMeta = meta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. connectionEditorMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
    },

    openAgentDefinitionEditorTab: (agentId, definitionId, folderId, focusRequest, prefill) =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const prefillKey = JSON.stringify(prefill ?? null);

        // Look for an existing editor tab for this agent definition. A new
        // definition's editor is the same one only when it started from the
        // same prefill (#9469), as for a local connection (#6685).
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            (t) =>
              t.contentType === "connection-editor" &&
              t.connectionEditorMeta?.connectionId === agentId &&
              t.connectionEditorMeta?.agentDefinitionId === definitionId &&
              (definitionId !== "new" ||
                JSON.stringify(t.connectionEditorMeta?.prefill ?? null) === prefillKey)
          );
          if (existing) {
            // A focus request reaches the already-open editor through its meta.
            const focused =
              focusRequest && existing.connectionEditorMeta
                ? {
                    ...existing,
                    connectionEditorMeta: { ...existing.connectionEditorMeta, focusRequest },
                  }
                : existing;
            return activateExisting(state, leaf.id, focused, focused !== existing);
          }
        }

        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        // Determine title. A new one names its agent, so two agents' new
        // connection tabs tell apart (#10234).
        const agentName = currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.name;
        let title = agentName ? `New connection on ${agentName}` : "New agent connection";
        if (definitionId !== "new") {
          const defs = currentAgentsView().agentDefinitions[agentId] ?? [];
          const def = defs.find((d) => d.id === definitionId);
          if (def) title = `Edit: ${def.name}`;
        }

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const meta: ConnectionEditorMeta = {
          connectionId: agentId,
          folderId: null,
          agentDefinitionId: definitionId,
          agentFolderId: folderId ?? null,
          ...(focusRequest ? { focusRequest } : {}),
          ...(prefill && definitionId === "new" ? { prefill } : {}),
        };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "connection-editor");
        newTab.connectionEditorMeta = meta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. connectionEditorMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    resolveAgentErrorTabs: (agentId) => {
      const defs = currentAgentsView().agentDefinitions[agentId] ?? [];
      // Nothing to convert leaves the store untouched: the resolver runs on
      // every agents view change (#9386), so it must not churn the layout.
      const converts = (tab: TerminalTab) =>
        tab.contentType === "agent-error" &&
        tab.agentErrorMeta?.agentId === agentId &&
        !tab.agentErrorMeta.deletedConnection &&
        defs.some((d) => d.id === tab.agentErrorMeta!.definitionId);
      const convertPanel = (panel: PanelNode): PanelNode => {
        if (panel.type === "split") {
          return { ...panel, children: panel.children.map(convertPanel) };
        }
        const updatedTabs = panel.tabs.map((tab) => {
          if (!converts(tab)) return tab; // another agent's, or its definition is missing
          const def = defs.find((d) => d.id === tab.agentErrorMeta!.definitionId);
          if (!def) return tab;
          const config: ConnectionConfig = {
            type: "remote-session",
            config: {
              agentId,
              sessionType: def.sessionType,
              // The whole definition config, as the sidebar opens it: the agent
              // reads a serial port as `port`, with its baud rate and framing (#6970).
              ...def.config,
              persistent: def.persistent,
              title: def.name,
            },
          };
          return {
            ...tab,
            contentType: "terminal" as const,
            connectionType: "remote-session" as const,
            config,
            sessionId: null,
            agentErrorMeta: undefined,
            initialCommand: tab.agentErrorMeta!.initialCommand,
          };
        });
        return { ...panel, tabs: updatedTabs };
      };

      setAndReseed((s) => {
        const anyConverts = layoutPanels(s).some((p) =>
          getAllLeaves(p).some((leaf) => leaf.tabs.some(converts))
        );
        if (!anyConverts) return s;
        const rootPanel = convertPanel(s.rootPanel);
        const tabGroups = s.tabGroups.map((g) => ({ ...g, rootPanel: convertPanel(g.rootPanel) }));
        return {
          rootPanel,
          tabGroups,
          // Instrument the agent-error → terminal conversion so the by-id content
          // map never goes stale (#2539): re-track every tab from the converted
          // trees, so a resolved tab now resolves as a `terminal` from `tabContent`.
          tabContent: tabContentFromGroups(tabGroups, s.activeTabGroupId, rootPanel),
        };
      });
    },

    replaceDeletedConnectionTab: (tabId, picked, options) => {
      const ctx = {
        picked,
        savedConnections: currentConnectionsView().connections,
        defaultShell: get().defaultShell,
        agentContext: agentContextFrom(currentAgentsView()),
      };
      let replaced: string[] = [];
      setAndReseed((s) => {
        const panels = layoutPanels(s);
        const ref = panels
          .flatMap((p) => getAllLeaves(p).flatMap((l) => l.tabs))
          .map((t) => (t.id === tabId ? deletedConnectionRefOf(t) : undefined))
          .find((r) => r !== undefined);
        if (ref === undefined) return s;
        replaced = options?.all ? deletedConnectionTabIds(panels, ref) : [tabId];
        const tabIds = new Set(replaced);
        const rootPanel = replaceDeletedConnectionTabIn(s.rootPanel, tabIds, ctx);
        const tabGroups = s.tabGroups.map((g) => ({
          ...g,
          rootPanel: replaceDeletedConnectionTabIn(g.rootPanel, tabIds, ctx),
        }));
        return {
          rootPanel,
          tabGroups,
          tabContent: tabContentFromGroups(tabGroups, s.activeTabGroupId, rootPanel),
        };
      });
      return replaced;
    },

    openServerEditorTab: (serverId, options) => {
      if (serverId === null && refuseLockedCreate(get(), "fileServers")) return;
      setAndReseed((state) => {
        const meta: ServerEditorMeta = {
          serverId,
          ...(serverId === null && options?.serverType ? { serverType: options.serverType } : {}),
          ...(serverId === null && options?.copyOf ? { copyOf: options.copyOf } : {}),
          ...(serverId === null && options?.folder ? { folder: options.folder } : {}),
          ...(serverId === null && options?.folderId ? { folderId: options.folderId } : {}),
        };
        const allLeaves = getAllLeaves(state.rootPanel);
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            ({ contentType, serverEditorMeta: open }) =>
              contentType === "server-editor" &&
              open?.serverId === meta.serverId &&
              open.serverType === meta.serverType &&
              open.copyOf === meta.copyOf &&
              open.folder === meta.folder &&
              open.folderId === meta.folderId
          );
          if (existing) {
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
              activeTabId: existing.id,
            }));
            return { rootPanel, activePanelId: leaf.id };
          }
        }

        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;
        const server = state.embeddedServers.find(({ id }) => id === serverId);
        // A saved service's tab shows its Settings or its Activity: the name
        // alone says which service, without claiming it is edited (#6248).
        const title = server ? server.name : "New file server";
        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "server-editor");
        newTab.serverEditorMeta = meta;
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
    },

    openTunnelEditorTab: (tunnelId, options) => {
      if (tunnelId === null && refuseLockedCreate(get(), "tunnels")) return;
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        // A new tunnel pre-bound to a connection is only the "same"
        // editor as an open new-tunnel tab pre-bound to that same connection.
        const prefillConnectionId = tunnelId === null ? options?.sshConnectionId : undefined;
        const prefillType = tunnelId === null ? options?.tunnelType : undefined;
        const prefillFolderId = tunnelId === null ? options?.folderId : undefined;

        // Look for an existing tunnel-editor tab for this tunnel
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            (t) =>
              t.contentType === "tunnel-editor" &&
              t.tunnelEditorMeta?.tunnelId === tunnelId &&
              t.tunnelEditorMeta?.sshConnectionId === prefillConnectionId &&
              t.tunnelEditorMeta?.tunnelType === prefillType &&
              t.tunnelEditorMeta?.folderId === prefillFolderId
          );
          if (existing) {
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) => ({ ...t, isActive: t.id === existing.id })),
              activeTabId: existing.id,
            }));
            return { rootPanel, activePanelId: leaf.id };
          }
        }

        // Create new tunnel-editor tab in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        let title = "New tunnel";
        if (tunnelId) {
          const tunnel = state.tunnels.find((t) => t.id === tunnelId);
          // Settings or Activity: the name alone, as for a file server (#6248).
          if (tunnel) {
            title = tunnel.name;
          }
        }

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const meta: TunnelEditorMeta = {
          tunnelId,
          ...(prefillConnectionId ? { sshConnectionId: prefillConnectionId } : {}),
          ...(prefillType ? { tunnelType: prefillType } : {}),
          ...(prefillFolderId ? { folderId: prefillFolderId } : {}),
        };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "tunnel-editor");
        newTab.tunnelEditorMeta = meta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. tunnelEditorMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
    },

    selectPlugin: (pluginId) =>
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);
        const plugin = state.plugins.find((p) => p.manifest.id === pluginId);
        const title = plugin ? plugin.manifest.name : "Plugin";

        // Reuse the single existing plugin-detail tab: re-point its meta/title at
        // the newly-selected plugin and activate it, rather than opening one tab
        // per plugin (matches Settings/Log-Viewer single-tab behaviour).
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find((t) => t.contentType === "plugin-detail");
          if (existing) {
            const rootPanel = updateLeaf(state.rootPanel, leaf.id, (l) => ({
              ...l,
              tabs: l.tabs.map((t) =>
                t.id === existing.id
                  ? { ...t, title, isActive: true, pluginDetailMeta: { pluginId } }
                  : { ...t, isActive: false }
              ),
              activeTabId: existing.id,
            }));
            return {
              rootPanel,
              activePanelId: leaf.id,
              selectedPluginId: pluginId,
              // Keep the mapped content in sync with the re-pointed title/meta (#2283).
              tabContent: patchTabContentEntry(state.tabContent, existing.id, {
                title,
                pluginDetailMeta: { pluginId },
              }),
            };
          }
        }

        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return { selectedPluginId: pluginId };

        const dummyConfig: ConnectionConfig = { type: "local", config: {} };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "plugin-detail");
        (newTab as TerminalTab & { pluginDetailMeta: PluginDetailMeta }).pluginDetailMeta = {
          pluginId,
        };
        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          selectedPluginId: pluginId,
          // Track the new tab's content (incl. pluginDetailMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      }),

    openWorkspaceEditorTab: (workspaceId, focusRequest) => {
      if (workspaceId === null && refuseLockedCreate(get(), "workspaces")) return;
      setAndReseed((state) => {
        const allLeaves = getAllLeaves(state.rootPanel);

        // Look for an existing workspace-editor tab for this workspace
        for (const leaf of allLeaves) {
          const existing = leaf.tabs.find(
            (t) =>
              t.contentType === "workspace-editor" &&
              t.workspaceEditorMeta?.workspaceId === workspaceId
          );
          if (existing) {
            // A focus request reaches the already-open editor through its meta.
            const focused =
              focusRequest && existing.workspaceEditorMeta
                ? {
                    ...existing,
                    workspaceEditorMeta: { ...existing.workspaceEditorMeta, focusRequest },
                  }
                : existing;
            return activateExisting(state, leaf.id, focused, focused !== existing);
          }
        }

        // Create new workspace-editor tab in the active panel
        const targetPanelId = state.activePanelId ?? allLeaves[0]?.id;
        if (!targetPanelId) return state;

        let title = "New workspace";
        if (workspaceId) {
          const ws = state.workspaces.find((w) => w.id === workspaceId);
          if (ws) {
            title = `Edit: ${ws.name}`;
          }
        }

        const dummyConfig: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
        const meta: WorkspaceEditorMeta = {
          workspaceId,
          ...(focusRequest ? { focusRequest } : {}),
        };
        const newTab = createTab(title, "local", dummyConfig, targetPanelId, "workspace-editor");
        newTab.workspaceEditorMeta = meta;

        const rootPanel = updateLeaf(state.rootPanel, targetPanelId, (leaf) => {
          const tabs = leaf.tabs.map((t) => ({ ...t, isActive: false }));
          tabs.push(newTab);
          return { ...leaf, tabs, activeTabId: newTab.id };
        });
        return {
          rootPanel,
          activePanelId: targetPanelId,
          // Track the new tab's content (incl. workspaceEditorMeta) in the map (#2283).
          tabContent: setTabContentEntry(state.tabContent, newTab),
        };
      });
    },
  };
};
