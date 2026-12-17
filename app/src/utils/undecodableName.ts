/**
 * Entries whose name is not valid UTF-8 on their system (#7735).
 *
 * A listing decodes such a name lossily, so the entry's `name` and `path` do
 * not address it: opening, copying, moving, renaming or deleting it would act
 * on nothing, or on another file whose name really is the lossy string. The
 * backend flags these entries (`undecodableName`); the file browser marks the
 * row, explains why, and refuses every action that would address the entry.
 * Only "Copy name" stays, as it reads nothing but the shown text.
 */

import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";

/** Whether the backend flagged `entry`'s name as not valid UTF-8. */
export function isUndecodableEntry(entry: Pick<FileEntry, "undecodableName">): boolean {
  return entry.undecodableName === true;
}

/** Row actions that never address the entry on disk, so they stay enabled. */
const ADDRESS_FREE_ACTIONS: ReadonlySet<string> = new Set(["copyName"]);

/** Whether `action` stays enabled for an entry whose name is not valid UTF-8. */
export function undecodableAllows(action: string): boolean {
  return ADDRESS_FREE_ACTIONS.has(action);
}

/** Why the actions on such an entry are disabled. */
export function undecodableNameExplanation(): string {
  return t("files.undecodableName.explanation");
}

/**
 * Refuse `action` on `entries` when any of them has a name that is not valid
 * UTF-8, with one failure toast that says why. Returns `true` when refused,
 * so the caller stops. Nothing of the selection is acted on: a partial
 * delete or copy would be harder to follow than a clear refusal.
 */
export function refuseUndecodable(entries: readonly FileEntry[], action: string): boolean {
  if (undecodableAllows(action)) return false;
  const flagged = entries.filter(isUndecodableEntry);
  if (flagged.length === 0) return false;
  toast.failure({
    title:
      flagged.length === 1
        ? tf("files.undecodableName.refused.title.one", { name: flagged[0].name })
        : tf("files.undecodableName.refused.title", { count: flagged.length }),
    reason: undecodableNameExplanation(),
  });
  return true;
}
