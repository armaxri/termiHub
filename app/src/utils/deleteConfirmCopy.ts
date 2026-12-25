/**
 * The wording of a permanent file delete confirmation (#7100, #8802), shared by
 * the sidebar File browser and the transfer view's panes so the same
 * destructive action reads the same everywhere.
 *
 * Only a delete that skips the Trash asks: Delete on this computer moves files
 * to the Trash without a question, so this confirmation is for Shift+Delete
 * ("Delete permanently…"), for a file the Trash could not take, and for every
 * delete on a remote host, which has no Trash.
 *
 * - The title says it is permanent and names what goes: `Permanently delete
 *   “logs”?` or `Permanently delete 3 items?`, plus `on <host>` when the files
 *   are on a remote host.
 * - The message gives the reason the Trash was skipped when there is one, lists
 *   the first few names of a multi-item delete, says a folder goes with
 *   everything in it, and that there is no undo: the files skip the Trash here,
 *   and a remote host has none.
 */

import { t, tf } from "@/i18n/catalog";
import { joinWordsCapped } from "@/utils/joinWords";
import { trashName } from "@/utils/fileTrash";
import type { FileEntry } from "@/types/connection";

/** The parts of an entry the wording needs. */
export type DeleteConfirmEntry = Pick<FileEntry, "name" | "isDirectory">;

/** Title and message of a delete confirmation. */
export interface DeleteConfirmCopy {
  title: string;
  message: string;
}

/** What the confirmation is about beyond the entries themselves. */
export interface DeleteConfirmContext {
  /** The remote machine the files are on; leave it out for this computer. */
  host?: string | null;
  /** Why the Trash could not take them, said first (a full sentence). */
  reason?: string | null;
}

/** The confirm button of a permanent delete. */
export const DELETE_PERMANENTLY_LABEL = "Delete permanently";

/**
 * The names of `entries` as a sentence fragment: `logs and notes.md`,
 * `a, b and c`, or `a, b and 3 more` once there are more than three
 * ({@link joinWordsCapped}).
 */
export function listEntryNames(entries: DeleteConfirmEntry[]): string {
  return joinWordsCapped(entries.map((e) => e.name));
}

/** `text` as a sentence: ends with a full stop unless it already ends a sentence. */
function asSentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The confirmation wording for permanently deleting `entries`. */
export function deleteConfirmCopy(
  entries: DeleteConfirmEntry[],
  { host, reason }: DeleteConfirmContext = {}
): DeleteConfirmCopy {
  const where = host ? ` on ${host}` : "";
  const single = entries.length === 1 ? entries[0] : null;
  const title = single
    ? `Permanently delete “${single.name}”${where}?`
    : `Permanently delete ${entries.length} items${where}?`;

  const sentences: string[] = [];
  if (reason?.trim()) sentences.push(asSentence(reason));
  if (!single && entries.length > 0) sentences.push(`${listEntryNames(entries)}.`);
  if (single?.isDirectory) {
    sentences.push("The folder is deleted with everything in it.");
  } else if (!single && entries.some((e) => e.isDirectory)) {
    sentences.push("Folders are deleted with everything in them.");
  }
  // Confirm-only (#7909): a permanent delete cannot be undone, and says why.
  if (host) sentences.push(tf("delete.file.permanent.remote", { host }));
  else if (entries.length === 0) sentences.push(t("delete.permanent"));
  else
    sentences.push(
      tf(single ? "delete.file.permanent.local" : "delete.file.permanent.local.many", {
        trash: trashName(),
      })
    );
  return { title, message: sentences.join(" ") };
}
