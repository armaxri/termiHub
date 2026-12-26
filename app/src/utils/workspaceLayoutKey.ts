import type { WorkspaceLayoutNode, WorkspaceTabGroupDef } from "@/types/workspace";
import type { PanelNode, TabGroup } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import { draftKey } from "@/utils/draftKey";
import { captureAllTabGroups } from "@/utils/workspaceLayout";

/**
 * The open layout as a workspace would save it, keyed for comparison with the
 * saved one (#8956), the same draft-key idea the editors use to tell unsaved
 * changes (#4314).
 *
 * Only what the user arranges counts: the groups, their splits and the tabs a
 * workspace saves (a Settings tab is never captured, #8953). Which tab, panel
 * or group is merely shown, the split sizes and the window a group was stamped
 * with are left out, so clicking a tab or dragging a divider never reads as a
 * change.
 */
export function workspaceLayoutKey(groups: readonly WorkspaceTabGroupDef[]): string {
  return draftKey(groups.map(arrangedGroup));
}

/** A group without the fields that only say what was shown. */
function arrangedGroup(group: WorkspaceTabGroupDef) {
  return { name: group.name, color: group.color, layout: arrangedNode(group.layout) };
}

/** A layout node without the shown tab and the split sizes. */
function arrangedNode(node: WorkspaceLayoutNode): unknown {
  if (node.type === "leaf") return { type: "leaf", tabs: node.tabs };
  return { type: "split", direction: node.direction, children: node.children.map(arrangedNode) };
}

/** The live layout of this window, as {@link openLayoutKey} reads it. */
export interface OpenLayout {
  tabGroups: TabGroup[];
  activeTabGroupId: string;
  rootPanel: PanelNode;
}

/** The {@link workspaceLayoutKey} of this window's open layout. */
export function openLayoutKey(
  layout: OpenLayout,
  savedConnections: SavedConnection[],
  tabColors: Record<string, string>
): string {
  return workspaceLayoutKey(
    captureAllTabGroups(
      layout.tabGroups,
      layout.activeTabGroupId,
      layout.rootPanel,
      savedConnections,
      { tabColors }
    )
  );
}
