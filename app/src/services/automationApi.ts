/**
 * Tauri command wrappers for the merged automation store and its run history
 * (#5818, slice 4). Since slice 4 these are the only library and history
 * commands the UI calls: the legacy `macros.json` / `workflows.json` (and their
 * run-history files) are frozen for older builds and never written again.
 */

import { invoke } from "@tauri-apps/api/core";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import type { AutomationRun } from "@/types/generated/AutomationRun";

/** List all stored automations. */
export async function listAutomations(): Promise<Automation[]> {
  return await invoke<Automation[]>("list_automations");
}

/** Get one stored automation by id. Rejects when there is none. */
export async function getAutomation(automationId: string): Promise<Automation> {
  return await invoke<Automation>("get_automation", { automationId });
}

/**
 * Save (add or update) an automation. Returns it with authoritative timestamps. A
 * new one that is a copy names its source in `copyOf`: the copy of an imported
 * automation is an imported one (#6019).
 */
export async function saveAutomation(automation: Automation, copyOf?: string): Promise<Automation> {
  return await invoke<Automation>("save_automation", { automation, copyOf: copyOf ?? null });
}

/**
 * Save an automation that came from a file. It asks before it first runs a local
 * program (#6019); the backend keeps the mark, so nothing in the file can. With
 * `replace` it takes the place of the stored automation with its id, which the user
 * chose to replace (#6224); without, that id must be free.
 */
export async function importAutomation(
  automation: Automation,
  replace = false
): Promise<Automation> {
  return await invoke<Automation>("import_automation", { automation, replace });
}

/** Store the automations in this id order, the user's order (#7906). */
export async function reorderAutomations(automationIds: string[]): Promise<void> {
  await invoke("reorder_automations", { automationIds });
}

/** The Automations list's folders, in sibling order (#7907). */
export async function listAutomationFolders(): Promise<AutomationFolder[]> {
  return await invoke<AutomationFolder[]>("list_automation_folders");
}

/**
 * Store the whole folder list (#7907): a created, renamed, moved or sorted
 * folder, and every folder's collapse state. Rejects a list that does not hold
 * together (a cycle, a missing parent, two siblings of one name).
 */
export async function saveAutomationFolders(folders: AutomationFolder[]): Promise<void> {
  await invoke("save_automation_folders", { folders });
}

/** Delete a folder; its automations and subfolders move to its parent (#7907). */
export async function deleteAutomationFolder(folderId: string): Promise<void> {
  await invoke("delete_automation_folder", { folderId });
}

/** Put automations into a folder; `null` is the top level (#7907). */
export async function moveAutomationsToFolder(
  automationIds: string[],
  folderId: string | null
): Promise<void> {
  await invoke("move_automations_to_folder", { automationIds, folderId });
}

/** Delete an automation by id. */
export async function deleteAutomation(automationId: string): Promise<void> {
  await invoke("delete_automation", { automationId });
}

/** List every recorded automation run, newest first. */
export async function listAutomationRuns(): Promise<AutomationRun[]> {
  return await invoke<AutomationRun[]>("list_automation_runs");
}

/** Record one finished run. Returns the updated (capped, newest-first) list. */
export async function recordAutomationRun(run: AutomationRun): Promise<AutomationRun[]> {
  return await invoke<AutomationRun[]>("record_automation_run", { run });
}

/**
 * Clear the runs with the given ids, or the whole history when `runIds` is
 * omitted. Returns the remaining runs, newest first.
 */
export async function clearAutomationRunHistory(runIds?: string[]): Promise<AutomationRun[]> {
  return await invoke<AutomationRun[]>("clear_automation_run_history", { runIds });
}
