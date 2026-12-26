import { useAppStore } from "@/store/appStore";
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
