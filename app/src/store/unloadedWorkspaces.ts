/**
 * Saved workspaces an open editor has not loaded (#8958): still loading, or the
 * load failed. A definition built in such an editor did not come from the
 * stored workspace, so saving it under that id would replace the real layout,
 * settings and windows with whatever the editor happens to hold (an empty
 * draft). The store refuses those saves unless the caller says the user agreed
 * to replace the stored workspace.
 */

/** How many editors hold each workspace id unloaded. */
const holds = new Map<string, number>();

/**
 * Mark `workspaceId` as not loaded by an editor. Returns the release, which an
 * effect cleanup calls once the workspace has loaded or the editor closes.
 */
export function holdUnloadedWorkspace(workspaceId: string): () => void {
  holds.set(workspaceId, (holds.get(workspaceId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(workspaceId) ?? 1) - 1;
    if (left > 0) holds.set(workspaceId, left);
    else holds.delete(workspaceId);
  };
}

/** Whether an open editor holds `workspaceId` without having loaded it. */
export function isWorkspaceUnloaded(workspaceId: string): boolean {
  return holds.has(workspaceId);
}

/** The refusal's message: the stored workspace stays as it is. */
export const UNLOADED_WORKSPACE_SAVE_REFUSED =
  "The saved workspace hasn't loaded, so saving would replace it. Retry loading it first.";
