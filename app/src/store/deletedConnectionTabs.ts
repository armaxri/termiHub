/**
 * Replacing a deleted connection's placeholder tab (#8957) with the connection
 * the user picks instead. The placeholder is the agent-error tab a workspace or
 * restored tab becomes when its saved connection no longer exists; it never
 * opens as a local shell and never runs its command.
 */

import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import type { WorkspaceTabDef } from "@/types/workspace";
import type { SavedConnection } from "@/types/connection";
import {
  buildReplacementTab,
  isDeletedConnectionTab,
  type AgentContext,
} from "@/utils/workspaceLayout";
import type { AgentsView } from "./agentsBridge";

/** The agent context a picked agent definition resolves against. */
export function agentContextFrom(view: AgentsView): AgentContext {
  return {
    agents: view.remoteAgents.map((a) => ({
      id: a.id,
      name: a.name,
      connected: a.connectionState === "connected",
    })),
    definitions: view.agentDefinitions,
  };
}

/** What a replacement needs besides the tree. */
export interface ReplacementContext {
  picked: WorkspaceTabDef;
  savedConnections: SavedConnection[];
  defaultShell: string;
  agentContext: AgentContext;
}

/** The deleted connection a placeholder tab stands for, or `undefined`. */
export function deletedConnectionRefOf(tab: TerminalTab): string | undefined {
  return isDeletedConnectionTab(tab)
    ? tab.agentErrorMeta?.deletedConnection?.connectionRef
    : undefined;
}

/** The live layout's trees, as {@link layoutPanels} reads them. */
export interface LiveTrees {
  rootPanel: PanelNode;
  tabGroups: readonly TabGroup[];
  activeTabGroupId: string;
}

/** Every group's tree, the active group's being the live `rootPanel`. */
export function layoutPanels(layout: LiveTrees): PanelNode[] {
  return [
    layout.rootPanel,
    ...layout.tabGroups.filter((g) => g.id !== layout.activeTabGroupId).map((g) => g.rootPanel),
  ];
}

/**
 * The ids of every placeholder tab in `panels` that stands for the deleted
 * connection `connectionRef` (#9001), in tree order.
 */
export function deletedConnectionTabIds(
  panels: readonly PanelNode[],
  connectionRef: string
): string[] {
  return panels.flatMap((panel) =>
    getAllLeaves(panel).flatMap((leaf) =>
      leaf.tabs.filter((t) => deletedConnectionRefOf(t) === connectionRef).map((t) => t.id)
    )
  );
}

/**
 * `panel` with each placeholder in `tabIds` replaced by the tab `ctx.picked`
 * opens. Any other tab, and a tab that is not a deleted connection's
 * placeholder, is left as it is.
 */
export function replaceDeletedConnectionTabIn(
  panel: PanelNode,
  tabIds: ReadonlySet<string>,
  ctx: ReplacementContext
): PanelNode {
  if (panel.type === "split") {
    return {
      ...panel,
      children: panel.children.map((c) => replaceDeletedConnectionTabIn(c, tabIds, ctx)),
    };
  }
  const replaces = (t: TerminalTab) => tabIds.has(t.id) && isDeletedConnectionTab(t);
  if (!panel.tabs.some(replaces)) return panel;
  return {
    ...panel,
    tabs: panel.tabs.map(
      (tab): TerminalTab =>
        replaces(tab)
          ? buildReplacementTab(
              ctx.picked,
              tab,
              ctx.savedConnections,
              ctx.defaultShell,
              ctx.agentContext
            )
          : tab
    ),
  };
}
