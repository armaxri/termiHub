/**
 * Replacing a deleted connection's placeholder tab (#8957) with the connection
 * the user picks instead. The placeholder is the agent-error tab a workspace or
 * restored tab becomes when its saved connection no longer exists; it never
 * opens as a local shell and never runs its command.
 */

import type { PanelNode, TerminalTab } from "@/types/terminal";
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

/**
 * `panel` with the placeholder `tabId` replaced by the tab `ctx.picked` opens.
 * Any other tab, and a tab that is not a deleted connection's placeholder, is
 * left as it is.
 */
export function replaceDeletedConnectionTabIn(
  panel: PanelNode,
  tabId: string,
  ctx: ReplacementContext
): PanelNode {
  if (panel.type === "split") {
    return {
      ...panel,
      children: panel.children.map((c) => replaceDeletedConnectionTabIn(c, tabId, ctx)),
    };
  }
  if (!panel.tabs.some((t) => t.id === tabId && isDeletedConnectionTab(t))) return panel;
  return {
    ...panel,
    tabs: panel.tabs.map(
      (tab): TerminalTab =>
        tab.id === tabId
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
