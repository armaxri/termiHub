/**
 * The operating system's Trash as the local file browser names it (#8802):
 * Delete on this computer moves files there, Shift+Delete skips it.
 */

import { getPlatform, type Platform } from "@/utils/platform";

/** "Recycle Bin" on Windows, "Trash" on macOS and Linux. */
export function trashName(platform: Platform = getPlatform()): string {
  return platform === "windows" ? "Recycle Bin" : "Trash";
}

/** The menu label of a local Delete: "Move to Trash" / "Move to Recycle Bin". */
export function moveToTrashLabel(platform: Platform = getPlatform()): string {
  return `Move to ${trashName(platform)}`;
}
