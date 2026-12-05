import { useAppStore } from "@/store/appStore";
import { useActiveWorkspace } from "@/services/workspaceSettings";
import { getComposedLayout } from "@/store/layoutHelpers";
import { countTabsInTree } from "@/utils/panelTree";
import type { WorkspaceSummary } from "@/types/workspace";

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

/**
 * React hook: how many tabs this window has open, across every tab group. The
 * active group's live tree counts, not its stored copy.
 */
export function useOpenTabCount(): number {
  return useAppStore((s) => {
    const layout = getComposedLayout(s);
    return layout.tabGroups.reduce(
      (n, g) =>
        n + countTabsInTree(g.id === layout.activeTabGroupId ? layout.rootPanel : g.rootPanel),
      0
    );
  });
}

/**
 * Updating would save fewer tabs than the workspace holds (#6523), so the
 * user confirms before tabs are dropped from it.
 */
export function updateDropsTabs(workspace: WorkspaceSummary, openTabs: number): boolean {
  return openTabs < workspace.connectionCount;
}
