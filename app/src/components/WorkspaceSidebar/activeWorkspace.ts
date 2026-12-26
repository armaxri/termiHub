import { useMemo } from "react";
import { getComposedLayout, useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { openLayoutKey } from "@/utils/workspaceLayoutKey";
import { useActiveWorkspace } from "@/services/workspaceSettings";
import type { WorkspaceSummary } from "@/types/workspace";
import type { TerminalTab } from "@/types/terminal";
import { isSavedInWorkspace } from "@/utils/workspaceTabKinds";

/**
 * The saved workspace the live layout comes from (#6523), or `null`. The
 * backend's active workspace id wins; `activeWorkspaceName` is the fallback
 * while that broadcast has not reached this window yet.
 */
export function findActiveWorkspace(
  workspaces: readonly WorkspaceSummary[],
  activeId: string | null | undefined,
  activeName: string | null
): WorkspaceSummary | null {
  if (activeId) {
    const byId = workspaces.find((ws) => ws.id === activeId);
    if (byId) return byId;
  }
  if (activeName === null) return null;
  return workspaces.find((ws) => ws.name === activeName) ?? null;
}

/** React hook: the active saved workspace (#6523), or `null` when none is active. */
export function useActiveWorkspaceSummary(): WorkspaceSummary | null {
  const workspaces = useAppStore((s) => s.workspaces);
  const activeName = useAppStore((s) => s.activeWorkspaceName);
  const info = useActiveWorkspace();
  return findActiveWorkspace(workspaces, info?.id, activeName);
}

/** How many of `tabs` saving the layout as a workspace keeps (#8953). */
export function savedTabCount(tabs: readonly TerminalTab[]): number {
  return tabs.filter(isSavedInWorkspace).length;
}

/**
 * Updating would save fewer tabs than the workspace holds (#6523), so the
 * user confirms before tabs are dropped from it. Only the open tabs a
 * workspace can hold count (#8953): a Settings tab is never saved, so it
 * cannot stand in for a saved tab that is gone.
 */
export function updateDropsTabs(
  workspace: WorkspaceSummary,
  openTabs: readonly TerminalTab[]
): boolean {
  return savedTabCount(openTabs) < workspace.connectionCount;
}

/**
 * Whether the open tabs still match the active workspace's saved layout
 * (#8956): `changed` once a tab a workspace saves was opened, closed or moved
 * since it was launched or saved, `unchanged` while they match, `unknown`
 * while no workspace is active or its saved layout is not known in this
 * window (it was active before the app started).
 */
export type ActiveWorkspaceChange = "changed" | "unchanged" | "unknown";

/**
 * React hook: {@link ActiveWorkspaceChange} of the active workspace. The open
 * layout is keyed the way a save would capture it, so a Settings tab (never
 * saved, #8953), a click on another tab or a dragged divider is no change.
 */
export function useActiveWorkspaceChanged(): ActiveWorkspaceChange {
  const active = useActiveWorkspaceSummary();
  const baseline = useAppStore((s) => s.activeWorkspaceBaseline);
  const known = active !== null && baseline !== null && baseline.id === active.id;
  // The open layout is only read while there is a saved one to compare with.
  const layout = useAppStore((s) => (known ? getComposedLayout(s) : null));
  const tabColors = useAppStore((s) => s.tabColors);
  const { connections } = useProjectedConnections();
  const liveKey = useMemo(
    () => (layout ? openLayoutKey(layout, connections, tabColors) : null),
    [layout, connections, tabColors]
  );
  if (!known || liveKey === null) return "unknown";
  return liveKey === baseline.key ? "unchanged" : "changed";
}
