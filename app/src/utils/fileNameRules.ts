/**
 * The one set of rules for naming a file or folder (#8803): rename, New file
 * and New folder in the sidebar File browser and in the transfer-view panes
 * all check a name here, so each refuses the same names with the same words.
 *
 * The rules know the folder's filesystem (#8836): a folder on this computer
 * when it runs Windows also refuses the names Windows can't hold, so the
 * field says why instead of the OS failing with a raw error later.
 */

import { getPlatform, type Platform } from "@/utils/platform";
import { isWindowsReservedName, WINDOWS_INVALID_CHARACTER } from "@/utils/remoteEntryName";

/**
 * Which naming rules a folder follows: `windows` for a folder on this
 * computer when it runs Windows (a WSL folder included, since the app reaches
 * it through a Windows path), `posix` for every other folder.
 */
export type NameTarget = "windows" | "posix";

/**
 * The {@link NameTarget} of a folder: `local` says it is on this computer,
 * `platform` is this computer's platform. Remote folders keep the POSIX rules.
 */
export function nameTargetFor(local: boolean, platform: Platform = getPlatform()): NameTarget {
  return local && platform === "windows" ? "windows" : "posix";
}

/** Options for {@link entryNameError}. */
export interface EntryNameOptions {
  /** The entry's own name on a rename: keeping it is not a clash. */
  current?: string;
  /** The folder's naming rules; `posix` when left out. */
  target?: NameTarget;
}

/** Why Windows can't hold `name`, or `null` when it can. */
function windowsNameError(name: string): string | null {
  if (WINDOWS_INVALID_CHARACTER.test(name)) {
    return 'A name on Windows cannot contain < > : " | ? or *.';
  }
  if (/[. ]$/.test(name)) return "A name on Windows cannot end with a dot or a space.";
  if (isWindowsReservedName(name)) {
    return `“${name}” is reserved by Windows. Choose another name.`;
  }
  return null;
}

/**
 * Why `name` cannot name an entry in a folder holding `existing` (names), or
 * `null` when it can. A name already in the folder is refused, never
 * replaced: that is the one clash rule of every naming field. With a
 * `windows` target, the Windows rules apply too: `< > : " | ? *`, a trailing
 * dot or space, and the device names (CON, PRN, AUX, NUL, COM1–9, LPT1–9),
 * with or without an extension, in any case.
 */
export function entryNameError(
  name: string,
  existing: readonly string[],
  { current, target = "posix" }: EntryNameOptions = {}
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a name.";
  if (trimmed === "." || trimmed === "..") return `“${trimmed}” is not a valid name.`;
  if (/[/\\]/.test(trimmed)) return "A name cannot contain / or \\.";
  if (target === "windows") {
    const problem = windowsNameError(trimmed);
    if (problem) return problem;
  }
  if (trimmed !== current && existing.includes(trimmed)) {
    return `“${trimmed}” already exists here.`;
  }
  return null;
}
