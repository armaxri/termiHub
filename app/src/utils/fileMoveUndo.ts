/**
 * Undo for a move or rename in the file browsers (#9600): the result toast of
 * a drag-move, Cut and Paste, Move to… or rename offers Undo, and Cmd/Ctrl+Z
 * in the focused list undoes the last one (one level). Undo uses the same
 * calls as the operation itself: a move is moved back, a rename is renamed
 * back. Before anything moves, every item must still be where the operation
 * put it and its old place must still be free; otherwise Undo refuses and
 * says why, so it never replaces anything.
 *
 * Only operations that are a rename on one file system are offered: a move
 * within this computer's disk or within one session, and a rename. A move
 * between file systems (copy, then delete) and a confirmed Replace are not,
 * because putting them back would not restore what they changed. The toast
 * is the shared undo toast ({@link showUndoToast}), so it looks like every
 * other Undo in the app.
 */

import { toast } from "@/components/ui";
import { localListDir, localRename, sessionListFiles, sessionRenameFile } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import { foldFileName, localNamesIgnoreCase } from "@/utils/fileDragMove";
import { quoteName } from "@/utils/joinWords";
import { parentDir } from "@/utils/paths";
import { displayAddress, isRawAddress } from "@/utils/rawPath";
import { settleEach } from "@/utils/settleFileDeletes";
import { showUndoToast } from "@/utils/undoableDelete";

/** `data-testid` of the toast; its Undo button is `<id>-undo`. */
export const FILE_MOVE_UNDO_TEST_ID = "file-move-undo";

/** The file system an operation ran on: this computer, or one session. */
export type FileUndoPlace = { kind: "local" } | { kind: "session"; sessionId: string };

/** One item an operation moved or renamed, from `from` to `to`. */
export interface FileUndoStep {
  from: string;
  to: string;
}

/** A move or rename that can be put back. */
export interface UndoableFileOp {
  kind: "move" | "rename";
  place: FileUndoPlace;
  steps: readonly FileUndoStep[];
  /** Runs once some items are back, to re-list the folder. */
  onUndone?: () => void;
}

/** Options for {@link offerFileUndo}. */
export interface OfferFileUndoOptions {
  /** Turn this toast (the operation's loading toast) into the undo offer. */
  id?: string | number;
}

/** The last offered operation, for Cmd/Ctrl+Z (one level). */
let last: { op: UndoableFileOp; used: boolean } | null = null;

const noun = (n: number) => (n === 1 ? "item" : "items");

/** The name at the end of `path` (either separator). */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * The place a file browser pane in `mode` works on: this computer, the
 * session `sessionId`, or `null` when there is none.
 */
export function fileUndoPlace(
  mode: "local" | "session" | "none",
  sessionId: string | null
): FileUndoPlace | null {
  if (mode === "local") return { kind: "local" };
  if (mode === "session" && sessionId) return { kind: "session", sessionId };
  return null;
}

function samePlace(a: FileUndoPlace, b: FileUndoPlace): boolean {
  if (a.kind === "local") return b.kind === "local";
  return b.kind === "session" && a.sessionId === b.sessionId;
}

/**
 * Whether an operation on `steps` can be offered as undoable: something
 * moved, and every path is a plain one (a name that is not valid UTF-8 is
 * addressed by its bytes, which the checks below cannot compare, #7842).
 */
export function canOfferFileUndo(steps: readonly FileUndoStep[]): boolean {
  return (
    steps.length > 0 &&
    steps.every((s) => s.from !== s.to && !isRawAddress(s.from) && !isRawAddress(s.to))
  );
}

/** The steps of moving `entries` into `destDir`, keeping their names. */
export function moveSteps(
  entries: readonly FileEntry[],
  destPath: (entry: FileEntry) => string
): FileUndoStep[] {
  return entries.map((e) => ({ from: e.path, to: destPath(e) }));
}

/** "Renamed “a.txt” to “b.txt”". */
export function renamedMessage(step: FileUndoStep): string {
  return `Renamed ${quoteName(baseName(step.from))} to ${quoteName(baseName(step.to))}`;
}

/**
 * Offer Undo for `op` in a toast reading `message`, and remember it for
 * Cmd/Ctrl+Z. Nothing when {@link canOfferFileUndo} refuses its steps.
 * Returns whether the toast was raised.
 */
export function offerFileUndo(
  op: UndoableFileOp,
  message: string,
  options: OfferFileUndoOptions = {}
): boolean {
  if (!canOfferFileUndo(op.steps)) return false;
  const entry = { op, used: false };
  last = entry;
  showUndoToast(message, {
    id: options.id,
    testId: FILE_MOVE_UNDO_TEST_ID,
    onUndo: () => void runUndo(entry),
  });
  return true;
}

/**
 * Offer Undo for a rename from `from` to `to` on `place` (#9600): the one
 * rename offer of the sidebar File browser and the transfer panes, reading
 * "Renamed “a” to “b”". `onUndone` re-lists the folder once it is back.
 */
export function offerRenameUndo(
  place: FileUndoPlace,
  step: FileUndoStep,
  onUndone?: () => void
): boolean {
  return offerFileUndo({ kind: "rename", place, steps: [step], onUndone }, renamedMessage(step));
}

/**
 * Undo the last offered move or rename on `place` (Cmd/Ctrl+Z in a focused
 * list). Returns whether there was one to undo; it is undone once, by the
 * key or the toast's button, whichever comes first.
 */
export function undoLastFileOp(place: FileUndoPlace): boolean {
  if (!last || last.used || !samePlace(last.op.place, place)) return false;
  void runUndo(last);
  return true;
}

/** Forget the remembered operation (tests). */
export function resetFileUndo(): void {
  last = null;
}

/** List a folder on `place`; `null` when it cannot be listed. */
async function listIn(place: FileUndoPlace, dir: string): Promise<FileEntry[] | null> {
  try {
    return place.kind === "local"
      ? await localListDir(dir)
      : await sessionListFiles(place.sessionId, dir);
  } catch {
    // Control-flow probe: an unlistable folder is reported by the caller as
    // "no longer there", the safe answer for an undo.
    return null;
  }
}

/** Rename `from` to `to` on `place`, never over an existing entry where it can refuse. */
function renameOn(place: FileUndoPlace, from: string, to: string): Promise<void> {
  return place.kind === "local"
    ? localRename(from, to, { overwrite: false })
    : sessionRenameFile(place.sessionId, from, to);
}

/**
 * Why `op` cannot be put back, or `null` when every item is still where the
 * operation put it and every old place is free. The item itself may hold its
 * old place: a rename that only changed the case on a folder that ignores
 * case.
 */
export async function undoBlocker(op: UndoableFileOp): Promise<string | null> {
  const ignoreCase = op.place.kind === "local" && localNamesIgnoreCase();
  const key = (name: string) => (ignoreCase ? foldFileName(name) : name);
  const listings = new Map<string, Promise<FileEntry[] | null>>();
  const listing = (dir: string) => {
    let found = listings.get(dir);
    if (!found) {
      found = listIn(op.place, dir);
      listings.set(dir, found);
    }
    return found;
  };
  for (const step of op.steps) {
    const toDir = parentDir(step.to);
    const toName = baseName(step.to);
    const here = await listing(toDir);
    if (!here?.some((e) => e.name === toName)) {
      return `${quoteName(toName)} is no longer in ${displayAddress(toDir)}`;
    }
    const fromDir = parentDir(step.from);
    const fromName = baseName(step.from);
    const there = await listing(fromDir);
    if (there === null) return `${displayAddress(fromDir)} is no longer there`;
    const occupant = there.find((e) => key(e.name) === key(fromName));
    const isItself = occupant && fromDir === toDir && key(occupant.name) === key(toName);
    if (occupant && !isItself) {
      return `${displayAddress(fromDir)} already has an item named ${quoteName(occupant.name)}`;
    }
  }
  return null;
}

/** Put `entry`'s items back once, then report what stayed. */
async function runUndo(entry: { op: UndoableFileOp; used: boolean }): Promise<void> {
  if (entry.used) return;
  entry.used = true;
  const { op } = entry;
  const blocker = await undoBlocker(op);
  if (blocker) {
    toast.failure({ title: `Couldn't undo the ${op.kind}`, reason: blocker });
    return;
  }
  const { done, failed } = await settleEach(op.steps, (s) => renameOn(op.place, s.to, s.from));
  if (done.length > 0) op.onUndone?.();
  if (failed.length === 0) return;
  if (op.steps.length === 1) {
    toast.failure({ title: `Couldn't undo the ${op.kind}`, reason: failed[0].error });
    return;
  }
  const names = failed.map((f) => baseName(f.entry.to));
  toast.failure({
    title: `Couldn't move back ${failed.length} ${noun(failed.length)}`,
    reason: `${names.join(", ")} (${done.length} ${noun(done.length)} moved back)`,
  });
}
