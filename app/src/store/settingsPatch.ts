/**
 * Field-level settings edits (#7034).
 *
 * The persisted `AppSettings` document is saved whole, so a writer that builds
 * the document from an older snapshot silently reverts every field another
 * writer changed in between: a lost update. Writers that may race (the Settings
 * panel's debounced auto-save, a switch flipped right after it) record *which
 * fields they changed* instead, and re-apply exactly those fields onto the
 * freshest document when they actually save.
 */

import type { AppSettings } from "@/types/connection";

/** The top-level fields one edit changed, with their new values. */
export type SettingsPatch = Partial<AppSettings>;

/**
 * The top-level fields that differ between `base` and `next`, with `next`'s
 * values. A field removed in `next` is in the patch as `undefined`, so applying
 * the patch removes it too. Fields are compared by content (JSON), so a
 * re-created but equal array or object is not a change.
 */
export function diffSettings(base: AppSettings, next: AppSettings): SettingsPatch {
  const patch: Record<string, unknown> = {};
  const baseRecord = base as unknown as Record<string, unknown>;
  const nextRecord = next as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(baseRecord), ...Object.keys(nextRecord)]);
  for (const key of keys) {
    if (JSON.stringify(baseRecord[key]) !== JSON.stringify(nextRecord[key])) {
      patch[key] = nextRecord[key];
    }
  }
  return patch as SettingsPatch;
}

/** `doc` with the patch's fields set (an `undefined` field is removed). */
export function applySettingsPatch(doc: AppSettings, patch: SettingsPatch): AppSettings {
  const next: Record<string, unknown> = { ...doc };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as unknown as AppSettings;
}

/** Whether the patch removes a field (a shallow `settings.patch` cannot). */
export function patchRemovesField(patch: SettingsPatch): boolean {
  return Object.values(patch).some((value) => value === undefined);
}
