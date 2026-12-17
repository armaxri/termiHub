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
 * path's raw bytes (`rawPath`, #7824), and the frontend addresses such an
 * entry by its raw address ({@link entryAddress}, `utils/rawPath.ts`). So is
 * every entry below a folder of such a name, whose own name is fine but
 * whose path is not valid UTF-8 either (#7842). Such an entry can be opened,
 * edited, downloaded, copied, moved, renamed, deleted and have its
 * permissions changed; what hands its path to another program as text
 * (Copy path, VS Code, the file manager, sharing, a symlink to it) stays
 * disabled. Every action but "Copy name" stays disabled for an entry without
 * a raw path (an SFTP listing, an older agent, Windows).
 */

import { toast } from "@/components/ui";
import { isRawAddress, rawAddress } from "@/utils/rawPath";
import { t, tf } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";

/** Whether the backend flagged `entry`'s name as not valid UTF-8. */
export function isUndecodableEntry(entry: Pick<FileEntry, "undecodableName">): boolean {
  return entry.undecodableName === true;
}

/** Row actions that never address the entry on disk, so they stay enabled. */
const ADDRESS_FREE_ACTIONS: ReadonlySet<string> = new Set(["copyName"]);

/** Actions that work on an entry by its raw address (#7824, #7842). */
const RAW_ADDRESS_ACTIONS: ReadonlySet<string> = new Set([
  "open",
  "edit",
  "download",
  "copy",
  "cut",
  "moveTo",
  "copyTo",
  "rename",
  "delete",
  "permissions",
  "owner",
]);

export { RAW_PATH_PREFIX } from "@/utils/rawPath";

/** The fields that tell how an entry is addressed. */
type AddressFields = Pick<FileEntry, "undecodableName" | "rawPath" | "path">;

/**
 * Whether `entry` is addressed by its raw bytes: its own name or a folder
 * above it is not valid UTF-8 (#7824, #7842).
 */
export function isRawAddressed(entry: Pick<FileEntry, "rawPath" | "path">): boolean {
  return !!entry.rawPath || isRawAddress(entry.path);
}

/**
 * Whether `action` stays enabled for an entry whose name or path is not
 * valid UTF-8. Without `entry`, only the actions that never address it.
 */
export function undecodableAllows(
  action: string,
  entry?: Pick<FileEntry, "rawPath" | "path">
): boolean {
  if (ADDRESS_FREE_ACTIONS.has(action)) return true;
  return !!entry && isRawAddressed(entry) && RAW_ADDRESS_ACTIONS.has(action);
}

/** Whether `action` is disabled for `entry` because of its name or path (#7735). */
export function undecodableBlocks(entry: AddressFields, action: string): boolean {
  return (isUndecodableEntry(entry) || isRawAddressed(entry)) && !undecodableAllows(action, entry);
}

/**
 * The path a request addresses `entry` by: its raw address when the backend
 * sent its raw bytes (#7824), else its `path`.
 */
export function entryAddress(entry: Pick<FileEntry, "path" | "rawPath">): string {
  return entry.rawPath ? rawAddress(entry.rawPath) : entry.path;
}

/**
 * Why some actions on `entry` are disabled: all but Copy name for a name
 * that is not valid UTF-8 without a raw path, only those that hand its path
 * on as text for one with a raw path (#7824) or in such a folder (#7842).
 */
export function undecodableNameExplanation(
  entry?: Omit<AddressFields, "path"> & {
    path?: string;
  }
): string {
  if (!entry || !isRawAddressed({ rawPath: entry.rawPath, path: entry.path ?? "" })) {
    return t("files.undecodableName.explanation");
  }
  return t(
    isUndecodableEntry(entry)
      ? "files.undecodableName.explanation.actionable"
      : "files.undecodableName.explanation.inFolder"
  );
}

/**
 * Refuse `action` on `entries` when any of them has a name or path that is
 * not valid UTF-8 and cannot take it, with one failure toast that says why.
 * Returns `true` when refused, so the caller stops. Nothing of the selection
 * is acted on: a partial delete or copy would be harder to follow than a
 * clear refusal.
 */
export function refuseUndecodable(entries: readonly FileEntry[], action: string): boolean {
  const flagged = entries.filter((e) => undecodableBlocks(e, action));
  if (flagged.length === 0) return false;
  toast.failure({
    title:
      flagged.length === 1
        ? tf("files.undecodableName.refused.title.one", { name: flagged[0].name })
        : tf("files.undecodableName.refused.title", { count: flagged.length }),
    reason: undecodableNameExplanation(flagged.find((e) => !isRawAddressed(e)) ?? flagged[0]),
  });
  return true;
}

/**
 * Why the file browser's current-folder actions that hand its path on as
 * text (Copy path, the file manager, VS Code, cd the terminal here) are
 * disabled, or `null` when they are not: the folder is addressed by its raw
 * bytes because its own name or one above it is not valid UTF-8 (#7852).
 */
export function currentFolderTextPathUnavailable(currentPath: string): string | null {
  return isRawAddress(currentPath) ? t("files.undecodableName.explanation.currentFolder") : null;
}
