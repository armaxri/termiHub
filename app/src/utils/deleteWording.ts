/**
 * The wording of every saved-item delete (#7909), from the i18n catalog: the
 * confirmation's title and message, and the Undo toast. One template, so a
 * delete reads the same in every list: the name in curly quotes, what goes
 * with it, and whether it can be undone.
 */

import { t, tf, type MessageId } from "@/i18n/catalog";

/** The kinds of saved item a list deletes. */
export type DeleteNoun =
  | "connection"
  | "folder"
  | "automation"
  | "schedule"
  | "workspace"
  | "tunnel"
  | "fileServer"
  | "monitor"
  | "wolDevice"
  | "theme"
  | "credential"
  | "agent";

/** What a delete removes: a saved item, or an entry of the session history. */
export type DeleteEntity = DeleteNoun | "historyEntry";

function noun(entity: DeleteNoun): string {
  return t(`delete.noun.${entity}` as MessageId);
}

function nouns(entity: DeleteNoun): string {
  return t(`delete.nouns.${entity}` as MessageId);
}

/** `Delete automation “Deploy”?` */
export function deleteTitle(entity: DeleteNoun, name: string): string {
  return tf("delete.title", { noun: noun(entity), name });
}

/** `3 connections`: how a bulk delete's toasts name what goes (#9698). */
export function countedNouns(entity: DeleteNoun, count: number): string {
  return tf("delete.count.many", { count, nouns: nouns(entity) });
}

/** `Delete 3 connections?` */
export function deleteTitleMany(entity: DeleteNoun, count: number): string {
  return tf("delete.title.many", { count, nouns: nouns(entity) });
}

/**
 * The confirmation's message: the sentences on what goes with the item (empty
 * ones are left out), then whether it can be undone.
 */
export function deleteMessage(
  details: ReadonlyArray<string | false | null | undefined>,
  undoable: boolean
): string {
  const sentences = details.filter((d): d is string => typeof d === "string" && d !== "");
  sentences.push(t(undoable ? "delete.undoable" : "delete.permanent"));
  return sentences.join(" ");
}

/** The Undo toast: `Deleted automation “Deploy”` / `Removed “ssh a” from history`. */
export function deletedMessage(entity: DeleteEntity, name: string): string {
  if (entity === "historyEntry") return tf("delete.done.historyEntry", { name });
  return tf("delete.done", { noun: noun(entity), name });
}

/** `Deleted 3 connections` */
export function deletedManyMessage(entity: DeleteNoun, count: number): string {
  return tf("delete.done.many", { count, nouns: nouns(entity) });
}

/** The failure toast's title. */
export function deleteFailedTitle(entity: DeleteEntity, name: string): string {
  if (entity === "historyEntry") return tf("delete.failed.historyEntry", { name });
  return tf("delete.failed", { noun: noun(entity), name });
}

/** The failure toast's title of a bulk delete: `Couldn't delete 3 automations`. */
export function deleteFailedManyTitle(entity: DeleteNoun, count: number): string {
  return tf("delete.failed.many", { count, nouns: nouns(entity) });
}

/** A bulk delete's Undo that came too late: `The 3 automations were already deleted`. */
export function alreadyDeletedManyMessage(entity: DeleteNoun, count: number): string {
  return tf("delete.already.many", { count, nouns: nouns(entity) });
}

/** An Undo that came too late: the delete was already committed. */
export function alreadyDeletedMessage(entity: DeleteEntity, name: string): string {
  if (entity === "historyEntry") return tf("delete.already.historyEntry", { name });
  return tf("delete.already", { name });
}
