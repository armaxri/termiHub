import type { FileEntry } from "@/types/connection";
import type { FileClipboard } from "@/store/appStore";
import type { TransferGroup } from "@/types/transfer";
import { normalizeDirPath, parentDir } from "@/utils/paths";
import { entryNameKey, isRawAddress, pathBytes } from "@/utils/rawPath";
import { errorMessage } from "@/utils/errorMessage";
import { fileOpFailureKind } from "@/utils/fileOpError";
import { isMac, isWindows } from "@/utils/platform";
import { quoteName } from "@/utils/joinWords";

/**
 * Pure planning helpers for moving/copying file-browser entries into another
 * folder of the same filesystem — the drag-to-move gesture and the keyboard
 * "Move to… / Copy to…" dialog. No I/O lives here: the caller
 * lists the destination for conflicts and executes the transfer through the
 * existing paste plumbing.
 */

/** Whether the entries are moved (renamed, no data copy) or copied. */
export type FileTransferOperation = "move" | "copy";

/** Why a move/copy request was refused before touching the filesystem. */
export type FileDropRefusal = "into-self" | "read-only" | "empty";

/**
 * Outcome of {@link planFileDrop}. A refusal's `message` is an error toast
 * title in the "Couldn't …" form (#7012); fileDragMove.test.ts checks each.
 * Its `hint` says the same while the drag is still held over the target, in
 * the "Can't …" form: the drag chip and the screen-reader announcement show
 * it (#8317).
 */
export type FileDropPlan =
  | { kind: "refuse"; reason: FileDropRefusal; message: string; hint: string }
  | { kind: "noop" }
  | { kind: "ok"; entries: FileEntry[] };

/** True when `dir` is `entryPath` itself or lies somewhere beneath it. */
export function isSameOrDescendant(entryPath: string, dir: string): boolean {
  // A raw address (#7842) is compared on its bytes, written out lossily is
  // not enough: two raw names can share their lossy text.
  if (isRawAddress(entryPath) || isRawAddress(dir)) {
    return isSameOrDescendantBytes(pathBytes(entryPath), pathBytes(dir));
  }
  const src = normalizeDirPath(entryPath);
  const dest = normalizeDirPath(dir);
  if (dest === src) return true;
  const prefix = src.endsWith("/") ? src : `${src}/`;
  return dest.startsWith(prefix);
}

/** Whether the folder `dest` is `src` or below it, both given as bytes. */
function isSameOrDescendantBytes(src: Uint8Array, dest: Uint8Array): boolean {
  if (dest.length < src.length) return false;
  for (let i = 0; i < src.length; i++) if (src[i] !== dest[i]) return false;
  return dest.length === src.length || src[src.length - 1] === 0x2f || dest[src.length] === 0x2f;
}

/**
 * Decide whether `entries` may be moved/copied into `destDir`.
 *
 * - A folder can never go into itself or one of its own descendants.
 * - A destination folder reported read-only (`writable === false`) is refused;
 *   `null` (unknown) is allowed and left to the backend.
 * - An entry dropped into the folder it already lives in is skipped — a move
 *   there is meaningless, and a copy onto itself would clobber the source — so
 *   if nothing is left the whole request is a no-op.
 */
export function planFileDrop(
  entries: FileEntry[],
  destDir: string,
  operation: FileTransferOperation,
  destEntry?: FileEntry | null
): FileDropPlan {
  if (entries.length === 0) {
    return {
      kind: "refuse",
      reason: "empty",
      message: `Couldn't ${operation}: nothing is selected`,
      hint: `Can't ${operation}: nothing is selected`,
    };
  }
  const intoSelf = entries.find((e) => e.isDirectory && isSameOrDescendant(e.path, destDir));
  if (intoSelf) {
    return {
      kind: "refuse",
      reason: "into-self",
      message: `Couldn't ${operation} ${quoteName(intoSelf.name)} into itself`,
      hint: `Can't ${operation} ${quoteName(intoSelf.name)} into itself`,
    };
  }
  if (destEntry && destEntry.writable === false) {
    return {
      kind: "refuse",
      reason: "read-only",
      message: `Couldn't ${operation} into ${quoteName(destEntry.name)}: it is read-only`,
      hint: `Can't ${operation} into ${quoteName(destEntry.name)}: it is a read-only folder`,
    };
  }
  const dest = normalizeDirPath(destDir);
  const effective = entries.filter((e) => normalizeDirPath(parentDir(e.path)) !== dest);
  if (effective.length === 0) return { kind: "noop" };
  return { kind: "ok", entries: effective };
}

/**
 * Whether this computer's own folders treat names that differ only in case as
 * one name, as macOS and Windows do by default (#7728). A Linux folder (and
 * a remote one, whose filesystem is unknown) is compared exactly.
 */
export function localNamesIgnoreCase(): boolean {
  return isMac() || isWindows();
}

/**
 * The form of `name` a case-insensitive folder compares (#7728): lower-cased,
 * in one Unicode normalization form (macOS also treats `é` and `e` + accent
 * as one name).
 */
export function foldFileName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/**
 * The key `name` is compared by: folded on a case-insensitive destination,
 * except a name that is not valid UTF-8, which only its own bytes match
 * (#7842).
 */
export function compareKey(name: string, ignoreCase: boolean): string {
  return ignoreCase && !isRawAddress(name) ? foldFileName(name) : name;
}

/**
 * Entries whose name already exists among `existingNames` in the destination.
 * With `ignoreCase` (a case-insensitive destination) a name that differs only
 * in case or normalization counts too: writing it would replace that entry.
 * Names are compared as {@link entryNameKey} gives them, so a name that is not
 * valid UTF-8 never matches the sibling named by its lossy text (#7842).
 */
export function findNameConflicts(
  entries: FileEntry[],
  existingNames: Iterable<string>,
  ignoreCase = false
): string[] {
  const existing = new Set(Array.from(existingNames, (n) => compareKey(n, ignoreCase)));
  return entries
    .filter((e) => existing.has(compareKey(entryNameKey(e), ignoreCase)))
    .map((e) => e.name);
}

/**
 * For each entry that would replace an existing entry spelled differently on
 * a case-insensitive destination, that existing spelling, by the entry's path
 * (#7728). A confirmed replacement is written under the existing name, as the
 * download's final rename refuses to replace a file under another spelling.
 */
export function caseVariantNames(
  entries: FileEntry[],
  existingNames: Iterable<string>
): Record<string, string> {
  const names = Array.from(existingNames);
  const exact = new Set(names);
  const folded = new Map(names.map((n) => [foldFileName(n), n]));
  const variants: Record<string, string> = {};
  for (const entry of entries) {
    // A name that is not valid UTF-8 has no other spelling (#7842).
    if (isRawAddress(entryNameKey(entry)) || exact.has(entry.name)) continue;
    const existing = folded.get(foldFileName(entry.name));
    if (existing !== undefined) variants[entry.path] = existing;
  }
  return variants;
}

/**
 * How a rename or New File treats an existing entry of the target name
 * (#5157): `overwrite` only once the user confirmed replacing it; otherwise
 * the transport refuses to clobber where it can.
 */
export interface WriteTargetOptions {
  overwrite?: boolean;
}

/**
 * A rename's options: `source` addresses the renamed entry when its path does
 * not, as for a name that is not valid UTF-8 (its raw address, #7824). The
 * new name still goes into the folder of the entry's shown path.
 */
export interface RenameOptions extends WriteTargetOptions {
  source?: string;
}

/**
 * Where an upload lands: `destName` overrides the source's basename ("Keep
 * Both"). `overwrite` only once the user confirmed replacing the file there
 * (#7734); otherwise the upload refuses to write over one, and the refusal
 * reaches the caller so its prompt can ask.
 */
export interface UploadTargetOptions {
  destName?: string;
  overwrite?: boolean;
  /** The folder to upload into; the current folder when left out (#8932). */
  destDir?: string;
  /**
   * The multi-file batch the file is one of (#9402): its queued transfer
   * carries the group, so the Transfers panel shows the batch as one row.
   */
  group?: TransferGroup;
}

/**
 * A free name for a "Keep both" upload (#5157): `report.txt` becomes
 * `report (1).txt`, then `report (2).txt`, … — the first not in
 * `existingNames`. A folder, a dotfile (`.bashrc`) or an extension-less name
 * gets the suffix at the end (`docs (1)`, `.bashrc (1)`).
 */
export function keepBothName(
  name: string,
  existingNames: Iterable<string>,
  isDirectory = false
): string {
  const existing = new Set(existingNames);
  const dot = isDirectory ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
}

/**
 * Whether a backend error says the target already exists — the refusal of a
 * no-clobber rename / exclusive create (#5157) that lost a race against
 * another writer after the exists-check.
 */
export function isAlreadyExistsError(err: unknown): boolean {
  // The typed `already_exists` code (#6592) first; the text match covers
  // errors that do not carry it (a local command, an older agent).
  if (fileOpFailureKind(err) === "already_exists") return true;
  return /already exists|file exists|EEXIST/i.test(errorMessage(err));
}

/** Human summary of the entries for toasts/dialogs ("a.txt" or "3 items"). */
export function describeEntries(entries: FileEntry[]): string {
  return entries.length === 1 ? quoteName(entries[0].name) : `${entries.length} items`;
}

/**
 * Optional overrides for a browser's `pasteEntry`, letting drag-to-move and the
 * "Move to… / Copy to…" dialog reuse the paste plumbing without touching the
 * user's copy/cut clipboard: `clipboard` replaces the stored clipboard for this
 * one call (and is never cleared afterwards), `destDir` replaces the current
 * folder as the destination, and `verb` words the progress toasts.
 */
export interface PasteOptions {
  clipboard?: FileClipboard;
  destDir?: string;
  verb?: "Paste" | "Move" | "Copy";
  /**
   * The name to write an entry under, by its path, where the user confirmed
   * replacing an entry spelled differently on a case-insensitive destination
   * (#7728). Every other entry keeps its own name.
   */
  destNames?: Record<string, string>;
  /**
   * The user confirmed replacing what the destination already holds
   * (#7734). Without it the transfer legs refuse to write over an existing
   * file.
   */
  overwrite?: boolean;
}

/** Progress/success toast wording for a paste-like action. */
export function pasteVerbLabels(verb: PasteOptions["verb"] = "Paste"): {
  loading: string;
  done: string;
} {
  switch (verb) {
    case "Move":
      return { loading: "Moving", done: "Moved" };
    case "Copy":
      return { loading: "Copying", done: "Copied" };
    default:
      return { loading: "Pasting", done: "Pasted" };
  }
}
