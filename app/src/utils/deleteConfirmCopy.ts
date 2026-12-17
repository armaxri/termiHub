/**
 * The wording of a file delete confirmation (#7100), shared by the sidebar
 * File browser and the transfer view's panes so the same destructive action
 * reads the same everywhere.
 *
 * - The title names what goes: `Delete “logs”?` or `Delete 3 items?`, plus
 *   `on <host>` when the files are on a remote host.
 * - The message lists the first few names of a multi-item delete, says a
 *   folder goes with everything in it, and that there is no undo (there is
 *   no trash, least of all on a remote host).
 */

import { t } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";

/** The parts of an entry the wording needs. */
export type DeleteConfirmEntry = Pick<FileEntry, "name" | "isDirectory">;

/** Title and message of a delete confirmation. */
export interface DeleteConfirmCopy {
  title: string;
  message: string;
}

/** How many names a multi-item message lists before "and N more". */
const LISTED_NAMES = 3;

/**
 * The names of `entries` as a sentence fragment: `logs and notes.md`,
 * `a, b and c`, or `a, b and 3 more` once there are more than
 * {@link LISTED_NAMES}.
 */
export function listEntryNames(entries: DeleteConfirmEntry[]): string {
  const names = entries.map((e) => e.name);
  if (names.length <= 1) return names.join("");
  if (names.length <= LISTED_NAMES) {
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  const shown = names.slice(0, LISTED_NAMES - 1);
  return `${shown.join(", ")} and ${names.length - shown.length} more`;
}

/**
 * The confirmation wording for deleting `entries`. `host` names the remote
 * machine the files are on; leave it out for this computer.
 */
export function deleteConfirmCopy(
  entries: DeleteConfirmEntry[],
  host?: string | null
): DeleteConfirmCopy {
  const where = host ? ` on ${host}` : "";
  const single = entries.length === 1 ? entries[0] : null;
  const title = single
    ? `Delete “${single.name}”${where}?`
    : `Delete ${entries.length} items${where}?`;

  const sentences: string[] = [];
  if (!single && entries.length > 0) sentences.push(`${listEntryNames(entries)}.`);
  if (single?.isDirectory) {
    sentences.push("The folder is deleted with everything in it.");
  } else if (!single && entries.some((e) => e.isDirectory)) {
    sentences.push("Folders are deleted with everything in them.");
  }
  // Confirm-only (#7909): a file delete cannot be undone, and says so.
  sentences.push(t("delete.permanent"));
  return { title, message: sentences.join(" ") };
}
