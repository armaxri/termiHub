/**
 * The one rule for workspace names (#8955): names are unique, compared
 * trimmed and case-insensitively, the same way the connection editor compares
 * connection names (`connectionRename.ts`). Save current layout's overwrite
 * check, inline rename and the workspace editor all use it, so none of them
 * accepts a name another one would treat as taken.
 */

import { quoteName } from "@/utils/joinWords";

/** What a workspace name is compared by: trimmed, case-insensitive. */
export function workspaceNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The workspace among `workspaces` that already has `name`, if any. */
export function findWorkspaceByName<T extends { name: string }>(
  workspaces: readonly T[],
  name: string
): T | undefined {
  const key = workspaceNameKey(name);
  return key ? workspaces.find((ws) => workspaceNameKey(ws.name) === key) : undefined;
}

/**
 * Why `name` cannot be workspace `id`'s name because another workspace has
 * it, or `null` when it can. An empty name is left to the caller, which says
 * so in its own words.
 *
 * @param workspaces Every saved workspace, hidden ones included.
 * @param id The workspace being named, left out of the check; `null` for a
 *   new one.
 */
export function workspaceNameError(
  workspaces: readonly { id: string; name: string }[],
  id: string | null,
  name: string
): string | null {
  const taken = findWorkspaceByName(
    workspaces.filter((ws) => ws.id !== id),
    name
  );
  return taken ? `A workspace named ${quoteName(name.trim())} already exists.` : null;
}
