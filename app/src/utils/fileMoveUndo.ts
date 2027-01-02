/**
 * Undo for a file change in the file browsers: a move or rename (#9600) and
 * Change permissions or Change owner (#10181). The result toast offers Undo,
 * and Cmd/Ctrl+Z in the focused list undoes the last one (one level). Undo
 * uses the same calls as the operation itself: a move is moved back, a
 * rename is renamed back, a chmod or chown sets the old mode or ids again.
 * Before anything changes, every item must still be where the operation put
 * it (and hold the mode or owner it set), and a move's old place must still
 * be free; otherwise Undo refuses and says why, so it never replaces anything.
 *
 * Only operations that are a rename on one file system are offered: a move
 * within this computer's disk or within one session, and a rename. A move
 * between file systems (copy, then delete) and a confirmed Replace are not,
 * because putting them back would not restore what they changed. The toast
 * is the shared undo toast ({@link showUndoToast}), so it looks like every
 * other Undo in the app.
 */

import { toast } from "@/components/ui";
import {
  localListDir,
  localRename,
  localSetOwner,
  localSetPermissions,
  sessionListFiles,
  sessionRenameFile,
  sessionSetOwner,
  sessionSetPermissions,
} from "@/services/api";
import type { FileEntry } from "@/types/connection";
import type { FileOwner } from "@/types/generated/FileOwner";
import { errorMessage } from "@/utils/errorMessage";
import type { OwnerValue } from "@/utils/fileOwner";
import { formatPermissionString, parsePermissionString } from "@/utils/filePermissions";
import { foldFileName, localNamesIgnoreCase } from "@/utils/fileDragMove";
import { quoteName } from "@/utils/joinWords";
import { parentDir } from "@/utils/paths";
import { displayAddress, isRawAddress } from "@/utils/rawPath";
import { settleEach } from "@/utils/settleFileDeletes";
import { showUndoToast } from "@/utils/undoableDelete";

/** `data-testid` of the toast; its Undo button is `<id>-undo`. */
export const fileMoveUndoTestId = "file-move-undo";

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

/** An offered undo: where it runs, and whether it has run. */
interface OfferedUndo {
  place: FileUndoPlace;
  used: boolean;
  run: () => Promise<void>;
}

/** The last offered operation, for Cmd/Ctrl+Z (one level). */
let last: OfferedUndo | null = null;

/** Remember `run` as the last undo on `place` and raise the shared undo toast. */
function offerUndo(
  place: FileUndoPlace,
  run: () => Promise<void>,
  message: string,
  id?: string | number
): void {
  const entry: OfferedUndo = { place, used: false, run };
  last = entry;
  showUndoToast(message, {
    id,
    testId: fileMoveUndoTestId,
    onUndo: () => void runOnce(entry),
  });
}

/** Run `entry`'s undo once, by the key or the toast's button, whichever comes first. */
async function runOnce(entry: OfferedUndo): Promise<void> {
  if (entry.used) return;
  entry.used = true;
  await entry.run();
}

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
  offerUndo(op.place, () => runUndo(op), message, options.id);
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
 * Undo the last offered move, rename, permissions or owner change on `place` (Cmd/Ctrl+Z in a focused
 * list). Returns whether there was one to undo; it is undone once, by the
 * key or the toast's button, whichever comes first.
 */
export function undoLastFileOp(place: FileUndoPlace): boolean {
  if (!last || last.used || !samePlace(last.place, place)) return false;
  void runOnce(last);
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

/** Put `op`'s items back, then report what stayed. */
async function runUndo(op: UndoableFileOp): Promise<void> {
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

/** A chmod that can be put back (#10181): the full 12-bit mode before and after. */
export interface PermissionsChange {
  kind: "permissions";
  before: number;
  after: number;
}

/**
 * A chown that can be put back (#10181): who owned the entry before, and
 * what each side was set to (`null` kept that side).
 */
export interface OwnerChange {
  kind: "owner";
  before: FileOwner;
  user: OwnerValue;
  group: OwnerValue;
}

/** A Change permissions or Change owner on one entry that can be put back. */
export interface UndoableAttributeOp {
  place: FileUndoPlace;
  path: string;
  change: PermissionsChange | OwnerChange;
  /** Runs once the old value is back, to re-list the folder. */
  onUndone?: () => void;
}

/** Each changed side with the id it had before, `undefined` for a kept side. */
function ownerRestore(change: OwnerChange): { uid?: number | null; gid?: number | null } {
  return {
    uid: change.user === null ? undefined : change.before.uid,
    gid: change.group === null ? undefined : change.before.gid,
  };
}

/**
 * Whether a Change permissions or Change owner can be offered as undoable:
 * something changed, the path is a plain one, and every changed side of an
 * owner has a known old id to set back.
 */
export function canOfferAttributeUndo(op: UndoableAttributeOp): boolean {
  if (isRawAddress(op.path)) return false;
  const { change } = op;
  if (change.kind === "permissions") return change.before !== change.after;
  if (change.user === null && change.group === null) return false;
  const { uid, gid } = ownerRestore(change);
  return uid !== null && gid !== null;
}

/** "rw-r--r--" for a mode; "root / staff", "root" or "staff" for an owner change. */
function attributeMessage(change: PermissionsChange | OwnerChange, name: string): string {
  const quoted = quoteName(name);
  if (change.kind === "permissions") {
    return `Permissions of ${quoted} changed to ${formatPermissionString(change.after)}`;
  }
  if (change.user !== null && change.group !== null) {
    return `Owner of ${quoted} changed to ${change.user} / ${change.group}`;
  }
  if (change.user !== null) return `Owner of ${quoted} changed to ${change.user}`;
  return `Group of ${quoted} changed to ${change.group}`;
}

/** What the change is called in a failure: "permissions change" or "owner change". */
const changeNoun = (change: PermissionsChange | OwnerChange) => `${change.kind} change`;

/**
 * Offer Undo for a Change permissions or Change owner of the entry `name`
 * (#10181), in the same toast and on the same Cmd/Ctrl+Z as a move or
 * rename. Nothing when {@link canOfferAttributeUndo} refuses it. Returns
 * whether the toast was raised.
 */
export function offerAttributeUndo(op: UndoableAttributeOp, name: string): boolean {
  if (!canOfferAttributeUndo(op)) return false;
  offerUndo(op.place, () => runAttributeUndo(op), attributeMessage(op.change, name));
  return true;
}

/** Whether one owner side holds the value it was set to (`null`: kept, any value). */
function sideHolds(set: OwnerValue, id: number | null, name: string | null): boolean {
  if (set === null) return true;
  return typeof set === "number" ? id === set : name === set;
}

/**
 * Why `op` cannot be put back, or `null` when the entry is still there and
 * still holds the mode or owner the change set. A folder that cannot be
 * listed (gone, or the session is disconnected) says so with its reason.
 */
export async function attributeUndoBlocker(op: UndoableAttributeOp): Promise<string | null> {
  const dir = parentDir(op.path);
  const name = baseName(op.path);
  let entries: FileEntry[];
  try {
    entries =
      op.place.kind === "local"
        ? await localListDir(dir)
        : await sessionListFiles(op.place.sessionId, dir);
  } catch (err) {
    return `Couldn't read ${displayAddress(dir)} to check ${quoteName(name)}: ${errorMessage(err)}`;
  }
  const entry = entries.find((e) => e.name === name);
  if (!entry) return `${quoteName(name)} is no longer in ${displayAddress(dir)}`;
  const { change } = op;
  if (change.kind === "permissions") {
    const now = entry.permissions ? parsePermissionString(entry.permissions) : null;
    return now === change.after ? null : `The permissions of ${quoteName(name)} have changed since`;
  }
  const owner = entry.owner;
  const holds =
    !!owner &&
    sideHolds(change.user, owner.uid, owner.user) &&
    sideHolds(change.group, owner.gid, owner.group);
  return holds ? null : `The owner of ${quoteName(name)} has changed since`;
}

/** Set the old mode or owner back on `op.place`. */
function restoreAttribute(op: UndoableAttributeOp): Promise<void> {
  const { place, path, change } = op;
  if (change.kind === "permissions") {
    return place.kind === "local"
      ? localSetPermissions(path, change.before)
      : sessionSetPermissions(place.sessionId, path, change.before);
  }
  const { uid, gid } = ownerRestore(change);
  return place.kind === "local"
    ? localSetOwner(path, uid ?? null, gid ?? null)
    : sessionSetOwner(place.sessionId, path, uid ?? null, gid ?? null);
}

/** Put the old mode or owner back, or say why it stays. */
async function runAttributeUndo(op: UndoableAttributeOp): Promise<void> {
  const title = `Couldn't undo the ${changeNoun(op.change)}`;
  const blocker = await attributeUndoBlocker(op);
  if (blocker) {
    toast.failure({ title, reason: blocker });
    return;
  }
  try {
    await restoreAttribute(op);
  } catch (err) {
    toast.failure({ title, reason: errorMessage(err) });
    return;
  }
  op.onUndone?.();
}
