/**
 * Pure helpers for Settings ▸ Stored data (#6814): the counts shown on each
 * row and what "Reset all settings to defaults" keeps.
 */

import type { AppSettings } from "@/types/connection";

/**
 * Settings that are not preferences but data or trust the user set up, so a
 * reset to defaults keeps them: the external connection files (connections),
 * the credential store's mode and lock (saved passwords), automation trust,
 * imported workspace confirmations, and content the user created or installed
 * (custom themes, language packages and grammars, broadcast groups) plus the
 * OS integration state, which a reset could not undo on the system side.
 */
export const KEPT_ON_RESET = [
  "version",
  "externalConnectionFiles",
  "credentialStorageMode",
  "credentialStorageChosen",
  "credentialAutoLockMinutes",
  "workflowLocalProcessEnabled",
  "workflowLocalProcessAllowlist",
  "workflowScriptSourceAllowlist",
  "workspaceImportAllowlist",
  "customThemes",
  "installedLanguagePackages",
  "customLanguageGrammars",
  "broadcastGroups",
  "shellIntegration",
] as const satisfies readonly (keyof AppSettings)[];

/**
 * The settings document after "Reset all settings to defaults": every
 * preference is dropped, so the backend's defaults apply on save, and only the
 * {@link KEPT_ON_RESET} fields are carried over. The two fields the document
 * requires are written at their defaults.
 */
export function resetSettingsToDefaults(current: AppSettings): AppSettings {
  const kept: Partial<AppSettings> = {};
  for (const key of KEPT_ON_RESET) {
    if (current[key] !== undefined) Object.assign(kept, { [key]: current[key] });
  }
  return {
    ...kept,
    version: current.version,
    externalConnectionFiles: current.externalConnectionFiles,
    // Required fields, at the backend's defaults.
    powerMonitoringEnabled: true,
    fileBrowserEnabled: true,
  };
}

/** "1 host" / "3 hosts". */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
