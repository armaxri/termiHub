import { useAppStore } from "@/store/appStore";
import { useActiveWorkspace } from "@/services/workspaceSettings";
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
 * Updating would save fewer tabs than the workspace holds (#6523), so the
 * user confirms before tabs are dropped from it.
 */
export function updateDropsTabs(workspace: WorkspaceSummary, openTabs: number): boolean {
  return openTabs < workspace.connectionCount;
}
