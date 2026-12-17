/**
 * Entries whose name is not valid UTF-8 (#7735, #7824).
 *
 * A listing decodes such a name lossily, so the entry's `name` and `path` do
 * not address it: opening, copying, moving, renaming or deleting it by `path`
 * would act on nothing, or on another file whose name really is the lossy
 * string. The backend flags these entries (`undecodableName`); the file
 * browser marks the row and explains why.
 *
 * The local listing on Unix, on the desktop and on an agent, also sends the
 * path's raw bytes (`rawPath`, #7824). Such an entry can be downloaded,
 * renamed and deleted by its raw address ({@link entryAddress}); every other
 * action stays disabled, as do all of them for an entry without a raw path
 * (an SFTP listing, an older agent, Windows). "Copy name" always works, as it
 * reads nothing but the shown text.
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

/** Actions that work on an entry by its raw address (#7824). */
const RAW_ADDRESS_ACTIONS: ReadonlySet<string> = new Set(["download", "rename", "delete"]);

/**
 * What a raw address starts with: a NUL, which no real path holds, so the
 * backend can never take it for a path (`crates/core/src/files/raw_path.rs`).
 */
export const RAW_PATH_PREFIX = "\u0000raw:";

/**
 * Whether `action` stays enabled for an entry whose name is not valid UTF-8.
 * Without `entry`, only the actions that never address it. A folder is not
 * downloaded by its raw address: its files would be addressed by their
 * lossy paths.
 */
export function undecodableAllows(
  action: string,
  entry?: Pick<FileEntry, "rawPath" | "isDirectory">
): boolean {
  if (ADDRESS_FREE_ACTIONS.has(action)) return true;
  if (!entry?.rawPath || !RAW_ADDRESS_ACTIONS.has(action)) return false;
  return action !== "download" || !entry.isDirectory;
}

/** Whether `action` is disabled for `entry` because of its name (#7735). */
export function undecodableBlocks(
  entry: Pick<FileEntry, "undecodableName" | "rawPath" | "isDirectory">,
  action: string
): boolean {
  return isUndecodableEntry(entry) && !undecodableAllows(action, entry);
}

/**
 * The path a request addresses `entry` by: its raw address when the backend
 * sent its raw bytes (#7824), else its `path`.
 */
export function entryAddress(entry: Pick<FileEntry, "path" | "rawPath">): string {
  return entry.rawPath ? `${RAW_PATH_PREFIX}${entry.rawPath}` : entry.path;
}

/**
 * Why the actions on such an entry are disabled. `actionable`: the entry has
 * a raw path, so download, rename and delete still work (#7824).
 */
export function undecodableNameExplanation(actionable = false): string {
  return t(
    actionable
      ? "files.undecodableName.explanation.actionable"
      : "files.undecodableName.explanation"
  );
}

/**
 * Refuse `action` on `entries` when any of them has a name that is not valid
 * UTF-8 and cannot take it by its raw address, with one failure toast that says why. Returns `true` when refused,
 * so the caller stops. Nothing of the selection is acted on: a partial
 * delete or copy would be harder to follow than a clear refusal.
 */
export function refuseUndecodable(entries: readonly FileEntry[], action: string): boolean {
  const flagged = entries.filter((e) => undecodableBlocks(e, action));
  if (flagged.length === 0) return false;
  toast.failure({
    title:
      flagged.length === 1
        ? tf("files.undecodableName.refused.title.one", { name: flagged[0].name })
        : tf("files.undecodableName.refused.title", { count: flagged.length }),
    reason: undecodableNameExplanation(flagged.every((e) => !!e.rawPath)),
  });
  return true;
}
