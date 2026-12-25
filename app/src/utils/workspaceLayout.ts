/**
 * Utility functions for workspace layout tree manipulation.
 */

import type { TrustedTabDef } from "@/services/workspaceImportTrust";
import {
  WorkspaceLayoutNode,
  WorkspaceLeafNode,
  WorkspaceSplitNode,
  WorkspaceTabDef,
  WorkspaceTabGroupDef,
} from "@/types/workspace";
import {
  PanelNode,
  ConnectionConfig,
  TerminalTab,
  TabGroup,
  AgentErrorMeta,
  TerminalOptions,
} from "@/types/terminal";
import { hasTabTerminalOptions, tabTerminalOptionsFrom } from "@/utils/tabTerminalOptions";
import { SavedConnection } from "@/types/connection";
import { newId } from "@/services/transport/ids";
import { agentShellTabTitle, numberedTabTitle } from "@/utils/defaultTabTitle";
import { shellDisplayName } from "@/utils/shellLabels";
import {
  buildKindTab,
  captureKindTab,
  emptyRestoreOutcome,
  findSavedConnection,
  isCapturedKind,
  withoutSecrets,
  type RestoreBuildOutcome,
} from "@/utils/workspaceTabKinds";
import { quoteName } from "@/utils/joinWords";
import { deletedConnectionLabel } from "@/utils/deletedConnection";
import { t } from "@/i18n/catalog";

/** Minimal agent state passed in during workspace launch to resolve agentRef tabs. */
export interface AgentContext {
  agents: Array<{ id: string; name: string; connected: boolean }>;
  definitions: Record<
    string,
    Array<{
      id: string;
      name: string;
      sessionType: string;
      persistent: boolean;
      config: Record<string, unknown>;
      /** The definition's terminal options (#7132), seeded into its restored tab. */
      terminalOptions?: TerminalOptions;
    }>
  >;
}

/** Get all leaf nodes from a workspace layout tree. */
export function getWorkspaceLeaves(node: WorkspaceLayoutNode): WorkspaceLeafNode[] {
  if (node.type === "leaf") return [node];
  return node.children.flatMap(getWorkspaceLeaves);
}

/** Count total tabs across all leaves. */
export function countWorkspaceTabs(node: WorkspaceLayoutNode): number {
  if (node.type === "leaf") return node.tabs.length;
  return node.children.reduce((sum, child) => sum + countWorkspaceTabs(child), 0);
}

/**
 * Split a leaf at the given path index into two leaves.
 * Returns a new tree with the split applied, or the original if path is invalid.
 * The `leafIndex` identifies the leaf by its position in a depth-first traversal.
 */
export function splitWorkspaceLeaf(
  node: WorkspaceLayoutNode,
  leafIndex: number,
  direction: "horizontal" | "vertical"
): { node: WorkspaceLayoutNode; newLeafIndex: number } {
  const result = splitAtIndex(node, leafIndex, direction, { current: 0 });
  return { node: result.node, newLeafIndex: result.newLeafIndex ?? leafIndex + 1 };
}

interface Counter {
  current: number;
}

function splitAtIndex(
  node: WorkspaceLayoutNode,
  targetIndex: number,
  direction: "horizontal" | "vertical",
  counter: Counter
): { node: WorkspaceLayoutNode; newLeafIndex: number | null } {
  if (node.type === "leaf") {
    if (counter.current === targetIndex) {
      counter.current++;
      const newLeaf: WorkspaceLeafNode = { type: "leaf", tabs: [] };
      const newLeafIdx = counter.current;
      counter.current++;
      const split: WorkspaceSplitNode = {
        type: "split",
        direction,
        children: [node, newLeaf],
      };
      return { node: split, newLeafIndex: newLeafIdx };
    }
    counter.current++;
    return { node, newLeafIndex: null };
  }

  let foundIndex: number | null = null;
  let foundChildIdx: number | null = null;
  const newChildren = node.children.map((child, i) => {
    const result = splitAtIndex(child, targetIndex, direction, counter);
    if (result.newLeafIndex !== null) {
      foundIndex = result.newLeafIndex;
      foundChildIdx = i;
    }
    return result.node;
  });

  // If a child was split and this split has sizes, recalculate
  let newSizes = node.sizes;
  if (foundChildIdx !== null && newSizes) {
    newSizes = [...newSizes];
    const halfSize = newSizes[foundChildIdx] / 2;
    newSizes[foundChildIdx] = halfSize;
    // The split created a new split child (replacing the leaf), so sizes stay same length
    // unless the new split direction matches this node's direction — in that case the
    // splitAtIndex created a nested split, not an inline sibling, so sizes are unchanged.
  }

  return {
    node: { ...node, children: newChildren, ...(newSizes ? { sizes: newSizes } : {}) },
    newLeafIndex: foundIndex,
  };
}

/** Add a tab to a leaf at the given index. */
export function addTabToLeaf(
  node: WorkspaceLayoutNode,
  leafIndex: number,
  tab: WorkspaceTabDef
): WorkspaceLayoutNode {
  const counter: Counter = { current: 0 };
  return addTabAtIndex(node, leafIndex, tab, counter);
}

function addTabAtIndex(
  node: WorkspaceLayoutNode,
  targetIndex: number,
  tab: WorkspaceTabDef,
  counter: Counter
): WorkspaceLayoutNode {
  if (node.type === "leaf") {
    if (counter.current === targetIndex) {
      counter.current++;
      return { ...node, tabs: [...node.tabs, tab] };
    }
    counter.current++;
    return node;
  }

  return {
    ...node,
    children: node.children.map((child) => addTabAtIndex(child, targetIndex, tab, counter)),
  };
}

/** Remove a tab from a leaf at the given index. */
export function removeTabFromLeaf(
  node: WorkspaceLayoutNode,
  leafIndex: number,
  tabIndex: number
): WorkspaceLayoutNode {
  const counter: Counter = { current: 0 };
  return removeTabAtIndex(node, leafIndex, tabIndex, counter);
}

function removeTabAtIndex(
  node: WorkspaceLayoutNode,
  targetLeaf: number,
  tabIndex: number,
  counter: Counter
): WorkspaceLayoutNode {
  if (node.type === "leaf") {
    if (counter.current === targetLeaf) {
      counter.current++;
      const newTabs = node.tabs.filter((_, i) => i !== tabIndex);
      return { ...node, tabs: newTabs };
    }
    counter.current++;
    return node;
  }

  return {
    ...node,
    children: node.children.map((child) => removeTabAtIndex(child, targetLeaf, tabIndex, counter)),
  };
}

/**
 * Remove a leaf at the given index from the tree.
 * If the parent split has only one child left, collapses to that child.
 */
export function removeWorkspaceLeaf(
  node: WorkspaceLayoutNode,
  leafIndex: number
): WorkspaceLayoutNode | null {
  const counter: Counter = { current: 0 };
  return removeLeafAtIndex(node, leafIndex, counter);
}

function removeLeafAtIndex(
  node: WorkspaceLayoutNode,
  targetIndex: number,
  counter: Counter
): WorkspaceLayoutNode | null {
  if (node.type === "leaf") {
    if (counter.current === targetIndex) {
      counter.current++;
      return null; // Remove this leaf
    }
    counter.current++;
    return node;
  }

  const results = node.children.map((child) => removeLeafAtIndex(child, targetIndex, counter));
  const newChildren = results.filter((child): child is WorkspaceLayoutNode => child !== null);

  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return newChildren[0];

  // Recalculate sizes if present
  let newSizes: number[] | undefined;
  if (node.sizes) {
    newSizes = [];
    let removedSize = 0;
    for (let i = 0; i < results.length; i++) {
      if (results[i] === null) {
        removedSize += node.sizes[i] ?? 0;
      } else {
        newSizes.push(node.sizes[i] ?? 0);
      }
    }
    // Distribute removed size proportionally among remaining
    if (newSizes.length > 0 && removedSize > 0) {
      const remainingTotal = newSizes.reduce((a, b) => a + b, 0);
      if (remainingTotal > 0) {
        newSizes = newSizes.map((s) => s + (removedSize * s) / remainingTotal);
      } else {
        newSizes = newSizes.map(() => 100 / newSizes!.length);
      }
    }
  }

  return { ...node, children: newChildren, ...(newSizes ? { sizes: newSizes } : {}) };
}

/**
 * Add a new empty leaf panel as a child of a specific split node.
 * Identifies the target split by reference equality.
 */
export function addLeafToSplit(
  root: WorkspaceLayoutNode,
  targetSplit: WorkspaceSplitNode
): WorkspaceLayoutNode {
  if (root.type === "leaf") return root;

  if (root === targetSplit) {
    const newLeaf: WorkspaceLeafNode = { type: "leaf", tabs: [] };
    // Recalculate sizes: take fair share from existing panels
    let newSizes: number[] | undefined;
    if (root.sizes) {
      const newCount = root.children.length + 1;
      const fairShare = 100 / newCount;
      const scaleFactor = (100 - fairShare) / 100;
      newSizes = root.sizes.map((s) => s * scaleFactor);
      newSizes.push(fairShare);
    }
    return {
      ...root,
      children: [...root.children, newLeaf],
      ...(newSizes ? { sizes: newSizes } : {}),
    };
  }

  return {
    ...root,
    children: root.children.map((child) => addLeafToSplit(child, targetSplit)),
  };
}

/**
 * Wrap a specific split node in a new split of a different direction,
 * adding a new empty leaf sibling. Identifies the target by reference equality.
 */
export function wrapSplitInNewDirection(
  root: WorkspaceLayoutNode,
  targetSplit: WorkspaceSplitNode,
  direction: "horizontal" | "vertical"
): WorkspaceLayoutNode {
  if (root === targetSplit) {
    const newLeaf: WorkspaceLeafNode = { type: "leaf", tabs: [] };
    return { type: "split", direction, children: [root, newLeaf] };
  }

  if (root.type === "leaf") return root;

  return {
    ...root,
    children: root.children.map((child) => wrapSplitInNewDirection(child, targetSplit, direction)),
  };
}

/**
 * Update or clear the sizes array on a split node identified by reference equality.
 * Pass `null` to clear sizes (revert to equal distribution).
 */
export function updateSplitSizes(
  root: WorkspaceLayoutNode,
  targetSplit: WorkspaceSplitNode,
  sizes: number[] | null
): WorkspaceLayoutNode {
  if (root === targetSplit) {
    if (sizes === null) {
      const { sizes: _removed, ...rest } = root;
      return rest as WorkspaceSplitNode;
    }
    return { ...root, sizes };
  }

  if (root.type === "leaf") return root;

  return {
    ...root,
    children: root.children.map((child) => updateSplitSizes(child, targetSplit, sizes)),
  };
}

// --- Panel tree building/capture for workspace launch ---

function generatePanelId(): string {
  // Globally unique by construction (#2868, mirroring the tab-id fix): a
  // per-window monotonic counter collides across desktop windows, and panel ids
  // double as layout/session-region keys. The `ws-panel-` prefix stays for
  // debuggability. Old persisted `ws-panel-N` ids remain valid (ids are opaque).
  return newId("ws-panel");
}

function generateTabId(): string {
  // Globally unique by construction: a per-window monotonic counter
  // collides across desktop windows, and tab ids double as cross-window /
  // shared-region keys. The `ws-tab-` prefix stays for debuggability.
  return newId("ws-tab");
}

type ResolvedTab =
  | {
      kind: "terminal";
      config: ConnectionConfig;
      title: string;
      connectionType: string;
      workspaceAgentRef?: { agentId: string; definitionId: string };
      /** The tab opens the def's inline config (not a saved connection). */
      fromInlineConfig?: boolean;
      /** Resolved from a saved connection (`connectionRef`, #6065). */
      fromSavedConnection?: boolean;
      /** The saved connection's or agent definition's terminal options (#7132). */
      terminalOptions?: TerminalOptions;
      /**
       * Set when the def carries no title and the tab is a shell: the name the
       * tab is numbered under once the whole layout is built (#5899).
       */
      defaultTitleBase?: string;
    }
  | {
      kind: "agent-error";
      title: string;
      agentErrorMeta: AgentErrorMeta;
      workspaceAgentRef: { agentId: string; definitionId: string };
    }
  | {
      /** The saved connection is gone and there is no inline config (#8957). */
      kind: "connection-deleted";
      title: string;
      agentErrorMeta: AgentErrorMeta;
    };

/**
 * Build a PanelNode tree from a workspace layout definition.
 * Resolves connection refs to saved connections, falling back to inline configs.
 * When agentContext is provided, agentRef tabs are resolved to terminal or agent-error tabs.
 */
export function buildPanelTreeFromWorkspace(
  layout: WorkspaceLayoutNode,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext?: AgentContext,
  outcome: RestoreBuildOutcome = emptyRestoreOutcome()
): PanelNode {
  const defaults = new Map<TerminalTab, string>();
  const tree = buildPanelTree(
    layout,
    savedConnections,
    defaultShell,
    agentContext,
    defaults,
    outcome
  );
  applyDefaultTitles([tree], defaults);
  return tree;
}

/**
 * Give every untitled shell tab of `trees` its default title (#5899): the
 * shell's name, numbered like a tab opened by hand (`Zsh`, `Zsh 2`). Titles
 * the layout already fixes (saved titles, connection names) are taken first,
 * so a default name never duplicates one of them. Opening a workspace replaces
 * every open tab, so only the layout's own tabs count.
 */
function applyDefaultTitles(trees: PanelNode[], defaults: Map<TerminalTab, string>): void {
  if (defaults.size === 0) return;
  const tabs = trees.flatMap((tree) => getAllWorkspaceLeafPanels(tree).flatMap((l) => l.tabs));
  const taken = tabs.filter((tab) => !defaults.has(tab)).map((tab) => tab.title);
  for (const tab of tabs) {
    const base = defaults.get(tab);
    if (base === undefined) continue;
    tab.title = numberedTabTitle(base, taken);
    taken.push(tab.title);
  }
}

function buildPanelTree(
  layout: WorkspaceLayoutNode,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext: AgentContext | undefined,
  defaults: Map<TerminalTab, string>,
  outcome: RestoreBuildOutcome
): PanelNode {
  if (layout.type === "leaf") {
    const panelId = generatePanelId();
    // Position of each def's built tab; `null` for a def that was skipped.
    const builtIndex: (number | null)[] = [];
    const tabs: TerminalTab[] = [];
    for (const tabDef of layout.tabs) {
      const tab = buildLeafTab(
        tabDef,
        panelId,
        savedConnections,
        defaultShell,
        agentContext,
        defaults,
        outcome
      );
      builtIndex.push(tab ? tabs.length : null);
      if (tab) tabs.push(tab);
    }

    // Show the tab that was showing (#7057), else the first one.
    const shown =
      (layout.activeTabIndex !== undefined ? builtIndex[layout.activeTabIndex] : null) ?? 0;
    if (tabs.length > 0) {
      tabs[shown].isActive = true;
    }

    return {
      type: "leaf",
      id: panelId,
      tabs,
      activeTabId: tabs[shown]?.id ?? null,
    };
  }

  return {
    type: "split",
    id: generatePanelId(),
    direction: layout.direction,
    children: layout.children.map((child) =>
      buildPanelTree(child, savedConnections, defaultShell, agentContext, defaults, outcome)
    ),
    ...(layout.sizes ? { sizes: [...layout.sizes] } : {}),
  };
}

/**
 * Build one saved tab of a leaf, or `null` when it cannot come back (recorded
 * in `outcome.skipped`). Its saved color is recorded in `outcome.tabColors`,
 * and a pinned tab (#7060) comes back pinned.
 */
function buildLeafTab(
  tabDef: WorkspaceTabDef,
  panelId: string,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext: AgentContext | undefined,
  defaults: Map<TerminalTab, string>,
  outcome: RestoreBuildOutcome
): TerminalTab | null {
  const tab = buildLeafTabBody(
    tabDef,
    panelId,
    savedConnections,
    defaultShell,
    agentContext,
    defaults,
    outcome
  );
  if (tab && tabDef.color) outcome.tabColors[tab.id] = tabDef.color;
  // A pinned tab comes back pinned (#7060); the saved order already has it first.
  if (tab && tabDef.pinned) tab.pinned = true;
  return tab;
}

function buildLeafTabBody(
  tabDef: WorkspaceTabDef,
  panelId: string,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext: AgentContext | undefined,
  defaults: Map<TerminalTab, string>,
  outcome: RestoreBuildOutcome
): TerminalTab | null {
  const tabId = generateTabId();
  if (tabDef.kind) {
    // A remote desktop, file browser, editor, network tool or transfer view (#7057).
    const built = buildKindTab(tabDef, savedConnections, agentContext?.agents);
    if ("skipped" in built) {
      outcome.skipped.push(built.skipped);
      return null;
    }
    return {
      ...built.tab,
      id: tabId,
      panelId,
      isActive: false,
      ...importedTrustFields(tabDef, built.opens),
    };
  }
  const resolved = resolveTabConfig(tabDef, savedConnections, defaultShell, agentContext);
  if (resolved.kind === "agent-error") {
    return {
      id: tabId,
      sessionId: null,
      title: resolved.title,
      connectionType: "remote-session",
      contentType: "agent-error" as const,
      config: { type: "remote-session", config: {} },
      panelId,
      isActive: false,
      agentErrorMeta: resolved.agentErrorMeta,
      workspaceAgentRef: resolved.workspaceAgentRef,
      initialCommand: resolved.agentErrorMeta.initialCommand,
      ...importedTrustFields(tabDef, "other"),
    };
  }
  if (resolved.kind === "connection-deleted") {
    // Never a local shell, never its command (#8957): the same failed-tab
    // placeholder an unreachable agent gets, with no `initialCommand` and no
    // imported command to confirm.
    return deletedConnectionTab(tabId, panelId, resolved.title, resolved.agentErrorMeta);
  }
  const tab: TerminalTab = {
    id: tabId,
    sessionId: null,
    title: resolved.title,
    connectionType: resolved.connectionType,
    contentType: "terminal" as const,
    config: resolved.config,
    panelId,
    isActive: false,
    workspaceAgentRef: resolved.workspaceAgentRef,
    initialCommand: tabDef.initialCommand,
    ...importedTrustFields(
      tabDef,
      resolved.fromInlineConfig ? "inline" : resolved.fromSavedConnection ? "saved" : "other"
    ),
  };
  if (resolved.defaultTitleBase !== undefined) defaults.set(tab, resolved.defaultTitleBase);
  // The connection's terminal options reach the restored tab as they do an
  // opened one (#7132): font, line ending, log to file, syntax highlighting.
  const tabOpts = tabTerminalOptionsFrom(resolved.terminalOptions);
  if (hasTabTerminalOptions(tabOpts)) outcome.tabTerminalOptions[tabId] = tabOpts;
  return tab;
}

/**
 * The live-tab side of an imported tab's pending confirmations (#4434): a
 * pending command is carried as `pendingImportedCommand` (never as
 * `initialCommand`), and a tab that opens an unconfirmed inline config is held
 * with `pendingImportedConnection` so it does not connect.
 */
function importedTrustFields(
  tabDef: WorkspaceTabDef,
  opens: "inline" | "saved" | "other"
): Pick<
  TerminalTab,
  "pendingImportedCommand" | "pendingImportedConnection" | "pendingConnectionChanged"
> {
  return {
    ...(tabDef.pendingInitialCommand
      ? { pendingImportedCommand: tabDef.pendingInitialCommand }
      : {}),
    ...(opens === "inline" && tabDef.inlineConfigUnconfirmed
      ? { pendingImportedConnection: true }
      : {}),
    // A saved connection changed elsewhere since it was confirmed here (#6065).
    ...(opens === "saved" && (tabDef as TrustedTabDef).savedConnectionUnconfirmed
      ? { pendingImportedConnection: true, pendingConnectionChanged: true }
      : {}),
  };
}

/** The def side of {@link importedTrustFields}: what a captured tab still waits on. */
function capturedTrustFields(
  tab: TerminalTab,
  inline: boolean
): Pick<WorkspaceTabDef, "pendingInitialCommand" | "inlineConfigUnconfirmed"> {
  return {
    ...(tab.pendingImportedCommand ? { pendingInitialCommand: tab.pendingImportedCommand } : {}),
    ...(inline && tab.pendingImportedConnection ? { inlineConfigUnconfirmed: true } : {}),
  };
}

function resolveTabConfig(
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext?: AgentContext
): ResolvedTab {
  // Resolve agentRef tabs
  if (tabDef.agentRef) {
    const { agentId, definitionId } = tabDef.agentRef;
    const agent = agentContext?.agents.find((a) => a.id === agentId);
    const agentName = agent?.name ?? agentId;
    const workspaceAgentRef = { agentId, definitionId };

    if (agent?.connected) {
      const defs = agentContext?.definitions[agentId] ?? [];
      const def = defs.find((d) => d.id === definitionId);
      if (def) {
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
          kind: "terminal",
          config,
          title: tabDef.title ?? def.name,
          connectionType: "remote-session",
          workspaceAgentRef,
          terminalOptions: def.terminalOptions,
        };
      }
      // Definition not found on connected agent — show error
      return {
        kind: "agent-error",
        title: tabDef.title ?? definitionId,
        workspaceAgentRef,
        agentErrorMeta: {
          agentId,
          agentName,
          definitionId,
          definitionName: tabDef.title ?? definitionId,
          error: `Connection definition ${quoteName(definitionId)} was not found on agent ${quoteName(agentName)}.`,
          initialCommand: tabDef.initialCommand,
        },
      };
    }

    // Agent not connected or not found
    return {
      kind: "agent-error",
      title: tabDef.title ?? agentName,
      workspaceAgentRef,
      agentErrorMeta: {
        agentId,
        agentName,
        definitionId,
        definitionName: tabDef.title ?? definitionId,
        error: agent
          ? `Agent ${quoteName(agentName)} is not connected.`
          : `Agent ${quoteName(agentName)} was not found.`,
        initialCommand: tabDef.initialCommand,
      },
    };
  }

  // Try to resolve by connection ref
  if (tabDef.connectionRef) {
    const saved = savedConnections.find((c) => c.id === tabDef.connectionRef);
    if (saved) {
      return {
        kind: "terminal",
        config: saved.config,
        title: tabDef.title ?? saved.name,
        connectionType: saved.config.type,
        fromSavedConnection: true,
        terminalOptions: saved.terminalOptions,
      };
    }
    // The saved connection was deleted and nothing else says what to open: a
    // placeholder, never the default local shell below (#8957).
    if (!tabDef.inlineConfig) return deletedConnectionResolution(tabDef, tabDef.connectionRef);
  }

  // Fall back to inline config
  if (tabDef.inlineConfig) {
    const config = tabDef.inlineConfig as ConnectionConfig;
    const base = tabDef.title
      ? undefined
      : inlineShellTitleBase(config, defaultShell, agentContext);
    return {
      kind: "terminal",
      config,
      title: tabDef.title ?? base ?? "Terminal",
      connectionType: config.type ?? "local",
      fromInlineConfig: true,
      ...(base !== undefined ? { defaultTitleBase: base } : {}),
    };
  }

  // Default: local shell
  const base = tabDef.title ? undefined : shellDisplayName(defaultShell);
  return {
    kind: "terminal",
    config: { type: "local", config: { shell: defaultShell } },
    title: tabDef.title ?? base ?? "Terminal",
    connectionType: "local",
    ...(base !== undefined ? { defaultTitleBase: base } : {}),
  };
}

/** The placeholder a tab whose saved connection was deleted resolves to (#8957). */
function deletedConnectionResolution(tabDef: WorkspaceTabDef, connectionRef: string): ResolvedTab {
  const label = deletedConnectionLabel(connectionRef);
  return {
    kind: "connection-deleted",
    title: label,
    agentErrorMeta: {
      agentId: "",
      agentName: "",
      definitionId: "",
      definitionName: tabDef.title ?? label,
      error: t("workspace.layout.tabGone"),
      // Kept for capture only; the placeholder never sends it.
      ...(tabDef.initialCommand ? { initialCommand: tabDef.initialCommand } : {}),
      deletedConnection: {
        connectionRef,
        ...(tabDef.title ? { savedTitle: tabDef.title } : {}),
      },
    },
  };
}

/**
 * The live placeholder tab for a saved connection that was deleted (#8957):
 * the agent-error content type, so it shares that failed-tab look, the restore
 * cohort's "couldn't open" count and the window transfer. It holds no config
 * that could connect and no `initialCommand`.
 */
function deletedConnectionTab(
  tabId: string,
  panelId: string,
  title: string,
  meta: AgentErrorMeta
): TerminalTab {
  return {
    id: tabId,
    sessionId: null,
    title,
    connectionType: "remote-session",
    contentType: "agent-error" as const,
    config: { type: "remote-session", config: {} },
    panelId,
    isActive: false,
    agentErrorMeta: meta,
  };
}

/** Whether a live tab is the placeholder of a deleted saved connection (#8957). */
export function isDeletedConnectionTab(tab: TerminalTab): boolean {
  return tab.contentType === "agent-error" && !!tab.agentErrorMeta?.deletedConnection;
}

/**
 * Build the live tab a picked connection opens in place of a deleted
 * connection's placeholder (#8957). The picked def comes from the workspace
 * layout's connection picker; the old command is not carried over, since it
 * was written for the connection that is gone.
 */
export function buildReplacementTab(
  picked: WorkspaceTabDef,
  placeholder: TerminalTab,
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext?: AgentContext
): TerminalTab {
  const outcome = emptyRestoreOutcome();
  const built = buildLeafTabBody(
    { ...picked, initialCommand: undefined },
    placeholder.panelId,
    savedConnections,
    defaultShell,
    agentContext,
    new Map(),
    outcome
  );
  // The picker offers only connections, never a kind tab, so a tab is built.
  if (!built) return placeholder;
  return {
    ...built,
    id: placeholder.id,
    panelId: placeholder.panelId,
    isActive: placeholder.isActive,
    ...(placeholder.pinned ? { pinned: true } : {}),
  };
}

/**
 * The default name of an untitled inline-config tab that opens a shell
 * (#5899): a local shell reads its shell (`Zsh`), a shell on a known agent
 * `<agent> · <shell>` — the names #5829 gives such tabs when opened by hand.
 * Any other inline config keeps no default name.
 */
function inlineShellTitleBase(
  config: ConnectionConfig,
  defaultShell: string,
  agentContext: AgentContext | undefined
): string | undefined {
  const fields = (config.config ?? {}) as Record<string, unknown>;
  const shell = typeof fields["shell"] === "string" ? fields["shell"] : undefined;
  if (config.type === "local") return shellDisplayName(shell || defaultShell);
  if (config.type === "remote-session" && (fields["sessionType"] ?? "shell") === "shell") {
    const agentId = fields["agentId"];
    const agent = agentContext?.agents.find((a) => a.id === agentId);
    if (agent) return agentShellTabTitle(agent.name, shell);
  }
  return undefined;
}

/** What a capture records beyond the panel tree itself (#7057). */
export interface CaptureOptions {
  /** Tab colors by tab id (`appStore.tabColors`). */
  tabColors?: Readonly<Record<string, string>>;
  /**
   * Every live tab, across groups, so a remote editor can name the saved
   * connection of the tab that owns its session (#7070). Defaults to the tabs
   * of the captured tree.
   */
  liveTabs?: readonly TerminalTab[];
}

/**
 * Capture the current live panel tree as a workspace layout definition.
 * Matches tabs to saved connection IDs where possible.
 * Agent-error tabs are preserved as agentRef entries so they survive workspace save/reload.
 * Remote desktop, file browser, editor, network tool and transfer view tabs are
 * kept by reference (#7057), with each tab's color and each panel's shown tab.
 */
export function captureCurrentLayout(
  rootPanel: PanelNode,
  savedConnections: SavedConnection[],
  options: CaptureOptions = {}
): WorkspaceLayoutNode {
  const liveTabs =
    options.liveTabs ?? getAllWorkspaceLeafPanels(rootPanel).flatMap((leaf) => leaf.tabs);
  if (rootPanel.type === "leaf") {
    const tabs: WorkspaceTabDef[] = [];
    let activeTabIndex: number | undefined;
    for (const tab of rootPanel.tabs) {
      const def = captureLeafTab(tab, savedConnections, liveTabs);
      if (!def) continue;
      const color = options.tabColors?.[tab.id];
      if (tab.id === rootPanel.activeTabId) activeTabIndex = tabs.length;
      tabs.push({
        ...def,
        ...(color ? { color } : {}),
        // Pinned tabs stay pinned across a restart (#7060).
        ...(tab.pinned ? { pinned: true } : {}),
      });
    }
    return {
      type: "leaf",
      tabs,
      ...(activeTabIndex !== undefined && activeTabIndex > 0 ? { activeTabIndex } : {}),
    };
  }

  return {
    type: "split",
    direction: rootPanel.direction,
    children: rootPanel.children.map((child) =>
      captureCurrentLayout(child, savedConnections, { ...options, liveTabs })
    ),
    ...(rootPanel.sizes ? { sizes: [...rootPanel.sizes] } : {}),
  };
}

/** Capture one live tab, or `null` for a tab that is not saved (settings, …). */
function captureLeafTab(
  tab: TerminalTab,
  savedConnections: SavedConnection[],
  liveTabs: readonly TerminalTab[]
): WorkspaceTabDef | null {
  if (tab.contentType === "terminal" || tab.contentType === "agent-error") {
    return captureTab(tab, savedConnections);
  }
  return isCapturedKind(tab) ? captureKindTab(tab, savedConnections, liveTabs) : null;
}

function captureTab(tab: TerminalTab, savedConnections: SavedConnection[]): WorkspaceTabDef {
  return { ...captureTabConnection(tab, savedConnections), ...capturedBackgroundSession(tab) };
}

/**
 * Whether the tab was attached to a background session (#7081): the same
 * `persistentConnectionId` that makes the quit dialog say "Keeps in
 * background". Recorded only when true, so every other tab saves as before.
 */
function capturedBackgroundSession(tab: TerminalTab): Pick<WorkspaceTabDef, "backgroundSession"> {
  return tab.persistentConnectionId ? { backgroundSession: true } : {};
}

function captureTabConnection(
  tab: TerminalTab,
  savedConnections: SavedConnection[]
): WorkspaceTabDef {
  // A deleted connection's placeholder saves as it was loaded (#8957): still
  // referencing the gone connection, so it stays a placeholder next time.
  const deleted = tab.agentErrorMeta?.deletedConnection;
  if (tab.contentType === "agent-error" && deleted) {
    return {
      connectionRef: deleted.connectionRef,
      ...(deleted.savedTitle ? { title: deleted.savedTitle } : {}),
      ...(tab.agentErrorMeta?.initialCommand
        ? { initialCommand: tab.agentErrorMeta.initialCommand }
        : {}),
    };
  }

  // Agent-error tabs and workspace-launched agent terminal tabs capture as agentRef
  if (tab.workspaceAgentRef) {
    return {
      agentRef: tab.workspaceAgentRef,
      title: tab.title,
      initialCommand: tab.initialCommand ?? tab.agentErrorMeta?.initialCommand,
      ...capturedTrustFields(tab, false),
    };
  }

  // Match the saved connection the tab came from: by its id, else by type and
  // fields. A stored password resolved into the live config does not count
  // (#7057), so such a tab is saved by reference, never with the secret.
  const matchedConnection = findSavedConnection(tab, savedConnections);

  if (matchedConnection) {
    return {
      connectionRef: matchedConnection.id,
      title: tab.title !== matchedConnection.name ? tab.title : undefined,
      initialCommand: tab.initialCommand,
      ...capturedTrustFields(tab, false),
    };
  }

  return {
    // Never a secret on disk (#7057): a typed password is asked for again.
    inlineConfig: withoutSecrets(tab.config) as { type: string; config: Record<string, unknown> },
    title: tab.title,
    initialCommand: tab.initialCommand,
    ...capturedTrustFields(tab, true),
  };
}

/**
 * Build an array of TabGroup objects from workspace tab group definitions.
 * Each group gets a fresh ID and a newly-built PanelNode tree.
 * Pass agentContext to resolve agentRef tabs into terminal or agent-error tabs.
 */
export function buildTabGroupsFromWorkspace(
  tabGroupDefs: WorkspaceTabGroupDef[],
  savedConnections: SavedConnection[],
  defaultShell: string,
  agentContext?: AgentContext,
  outcome: RestoreBuildOutcome = emptyRestoreOutcome()
): TabGroup[] {
  const defaults = new Map<TerminalTab, string>();
  const groups = tabGroupDefs.map((def) => {
    const rootPanel = buildPanelTree(
      def.layout,
      savedConnections,
      defaultShell,
      agentContext,
      defaults,
      outcome
    );
    // Focus the panel that had focus (#7057), else the first one. The built
    // tree has the same leaves, in the same order, as the saved one.
    const leaves = getAllWorkspaceLeafPanels(rootPanel);
    const focused = leaves[def.activePanelIndex ?? 0] ?? leaves[0];
    return {
      id: newId("ws-group"),
      name: def.name,
      color: def.color,
      rootPanel,
      activePanelId: focused?.id ?? null,
    };
  });
  applyDefaultTitles(
    groups.map((g) => g.rootPanel),
    defaults
  );
  return groups;
}

/** Collect all leaf panels from a PanelNode tree (used internally). */
function getAllWorkspaceLeafPanels(node: PanelNode): Extract<PanelNode, { type: "leaf" }>[] {
  if (node.type === "leaf") return [node];
  return node.children.flatMap(getAllWorkspaceLeafPanels);
}

/**
 * Capture all live tab groups as WorkspaceTabGroupDef[].
 * The active group uses the provided live rootPanel; inactive groups use their
 * saved rootPanel from the tabGroups array.
 */
export function captureAllTabGroups(
  tabGroups: TabGroup[],
  activeTabGroupId: string,
  liveRootPanel: PanelNode,
  savedConnections: SavedConnection[],
  options: CaptureOptions & {
    /** The focused panel of the active group (`appStore.activePanelId`). */
    activePanelId?: string | null;
  } = {}
): WorkspaceTabGroupDef[] {
  // Every live tab, so a remote editor finds the tab owning its session even
  // in another group (#7070).
  const liveTabs =
    options.liveTabs ??
    tabGroups.flatMap((group) =>
      getAllWorkspaceLeafPanels(
        group.id === activeTabGroupId ? liveRootPanel : group.rootPanel
      ).flatMap((leaf) => leaf.tabs)
    );
  return tabGroups.map((group) => {
    const isActive = group.id === activeTabGroupId;
    const panelTree = isActive ? liveRootPanel : group.rootPanel;
    // The focused panel, by its depth-first leaf index (#7057).
    const focusedId = isActive
      ? (options.activePanelId ?? group.activePanelId)
      : group.activePanelId;
    const activePanelIndex = getAllWorkspaceLeafPanels(panelTree).findIndex(
      (leaf) => leaf.id === focusedId
    );
    return {
      name: group.name,
      color: group.color,
      layout: captureCurrentLayout(panelTree, savedConnections, { ...options, liveTabs }),
      ...(isActive ? { active: true } : {}),
      ...(activePanelIndex > 0 ? { activePanelIndex } : {}),
    };
  });
}
