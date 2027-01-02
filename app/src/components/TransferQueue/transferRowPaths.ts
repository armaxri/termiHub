/**
 * A transfer row's two ends as shown (#10183, #10306): its row menu copies
 * them, and its folder column shows the destination. A module of its own, so
 * the row reads them without the menu's store and clipboard.
 */

import type { TransferEntry } from "@/types/transfer";
import { toDisplayPath } from "@/utils/paths";
import { getPlatform } from "@/utils/platform";
import { displayAddress } from "@/utils/rawPath";

/** A row's paths as shown and copied: either end may be unknown. */
interface TransferPaths {
  source: string | null;
  destination: string | null;
}

/** A remote path as shown; a local one in its native form (#7186). */
function shownPath(path: string | undefined, side: "local" | "remote"): string | null {
  if (!path) return null;
  return side === "remote" ? displayAddress(path) : toDisplayPath(path, getPlatform(), "local");
}

/**
 * Where a row's transfer comes from and goes to (#10183). A file row's
 * `path` is its remote end: an upload's destination, a download's source,
 * whose destination is its `localPath`. A folder row's `path` is its
 * destination folder, at the far end of its direction. An upload's local
 * source is not recorded.
 */
export function transferRowPaths(entry: TransferEntry, folder: boolean): TransferPaths {
  const upload = entry.direction === "upload";
  if (folder) {
    return { source: null, destination: shownPath(entry.path, upload ? "remote" : "local") };
  }
  if (upload) return { source: null, destination: shownPath(entry.path, "remote") };
  return {
    source: shownPath(entry.path, "remote"),
    destination: shownPath(entry.localPath, "local"),
  };
}
