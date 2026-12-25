/**
 * Tauri command wrappers for workspace operations.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  ActiveWorkspaceInfo,
  WorkspaceDefinition,
  WorkspaceExportResult,
  WorkspaceImportOptions,
  WorkspaceImportResult,
  WorkspaceSummary,
} from "@/types/workspace";

/** Get all workspace summaries for sidebar display. */
export async function getWorkspaces(): Promise<WorkspaceSummary[]> {
  return await invoke<WorkspaceSummary[]>("get_workspaces");
}

/** Load a full workspace definition by ID. */
export async function loadWorkspace(workspaceId: string): Promise<WorkspaceDefinition> {
  return await invoke<WorkspaceDefinition>("load_workspace", { workspaceId });
}

/** Save (add or update) a workspace definition. */
export async function saveWorkspace(definition: WorkspaceDefinition): Promise<void> {
  await invoke("save_workspace", { definition });
}

/**
 * Mark a workspace as active so its settings overrides apply to new
 * sessions on the backend; `null` clears it.
 */
export async function setActiveWorkspace(workspaceId: string | null): Promise<void> {
  await invoke("set_active_workspace", { workspaceId });
}

/** The active workspace whose overrides are in effect, or `null`. */
export async function getActiveWorkspace(): Promise<ActiveWorkspaceInfo | null> {
  return await invoke<ActiveWorkspaceInfo | null>("get_active_workspace");
}

/** Store the workspaces in this id order, the user's order (#7906). */
export async function reorderWorkspaces(workspaceIds: string[]): Promise<void> {
  await invoke("reorder_workspaces", { workspaceIds });
}

/** Delete a workspace by ID. */
export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await invoke("delete_workspace", { workspaceId });
}

/** Duplicate a workspace by ID, returning the new workspace's ID. */
export async function duplicateWorkspace(workspaceId: string): Promise<string> {
  return await invoke<string>("duplicate_workspace", { workspaceId });
}

/** Check CLI arguments for a workspace to launch. Returns workspace name or null. */
export async function getCliWorkspace(): Promise<string | null> {
  return await invoke<string | null>("get_cli_workspace");
}

/**
 * Export all workspaces as portable JSON (connection IDs replaced with names).
 * Returns the JSON plus any non-fatal warnings (e.g. a tab bound to an id that
 * several connection files hold, exported without a portable name).
 * `workspaceIds` picks the workspaces to export (#8203); `null` exports all.
 */
export async function exportWorkspaces(
  workspaceIds: readonly string[] | null = null
): Promise<WorkspaceExportResult> {
  return await invoke<WorkspaceExportResult>("export_workspaces", { workspaceIds });
}

/**
 * Import workspaces from portable JSON. Returns the number imported, what
 * happened to each workspace of the file, and any non-fatal warnings (e.g.
 * dangling connection references) for the UI to surface. `options` (#8954)
 * asks for a dry run (the preview) or gives the choice per workspace; absent,
 * names already taken are skipped and reported.
 */
export async function importWorkspaces(
  json: string,
  options?: WorkspaceImportOptions
): Promise<WorkspaceImportResult> {
  return await invoke<WorkspaceImportResult>(
    "import_workspaces",
    options ? { json, options } : { json }
  );
}
