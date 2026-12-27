/**
 * A move within one session (#9600): every item is renamed on the server, so
 * the move gets one result toast for all of them, like a move on this
 * computer, and that toast offers Undo.
 */

import type { FileEntry } from "@/types/connection";
import { describeEntries, pasteVerbLabels, type PasteOptions } from "@/utils/fileDragMove";
import { offerFileUndo, type FileUndoStep } from "@/utils/fileMoveUndo";
import { joinPath } from "@/utils/paths";
import { displayAddress, joinEntryName } from "@/utils/rawPath";
import { runMaybeTrackedTransfer } from "./transferFeedback";

/** Where the session move runs, and how its folder re-lists. */
export interface SessionMoveTarget {
  sessionId: string;
  destDir: string;
  /** Re-list the folder, after an Undo put items back. */
  refresh: () => void;
}

/**
 * Move `entries` into `target.destDir` of their own session, one `moveOne`
 * leg (a server-side rename) after another; the first failure stops the
 * rest. Resolves to whether every item moved. Unless the user confirmed a
 * Replace, the success toast offers Undo, which renames each item back.
 */
export async function moveWithinSession(
  entries: readonly FileEntry[],
  target: SessionMoveTarget,
  moveOne: (entry: FileEntry) => Promise<boolean>,
  options?: PasteOptions
): Promise<boolean> {
  const { sessionId, destDir, refresh } = target;
  const labels = pasteVerbLabels(options?.verb);
  const what = describeEntries([...entries]);
  const where = options?.destDir ? ` to ${displayAddress(destDir)}` : "";
  const moved: FileUndoStep[] = [];
  return runMaybeTrackedTransfer(
    options?.verb ?? "Paste",
    async () => {
      let tracked = false;
      for (const entry of entries) {
        tracked = (await moveOne(entry)) || tracked;
        // A name that is not valid UTF-8 keeps its bytes (#7842).
        moved.push({ from: entry.path, to: joinEntryName(destDir, entry, joinPath) });
      }
      return tracked;
    },
    {
      loading: `${labels.loading} ${what}…`,
      success: `${labels.done} ${what}${where}`,
      raiseSuccess: (message, id) =>
        !options?.overwrite &&
        offerFileUndo(
          { kind: "move", place: { kind: "session", sessionId }, steps: moved, onUndone: refresh },
          message,
          { id }
        ),
    }
  );
}
