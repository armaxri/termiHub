/**
 * The walk rule of every folder copy (#7723): a symbolic link to a folder is
 * never descended into, and the walk is bounded in depth and size.
 *
 * Following a link would copy what it points at, which can lie outside the
 * folder the user chose (`home -> ~` uploads `~/.ssh`), and a link loop
 * (`loop -> .`) would never end. The copy engines (the pane copy and the
 * folder paste) recreate such a link where the destination can hold one and
 * otherwise skip it; a skipped link is reported in one failure toast when the
 * copy ends. This is the rule the drag-out staging and the server-side SFTP
 * copy already follow.
 *
 * The bounds are a backstop for a backend that cannot tell a link from a
 * folder (an FTP `MLSD` listing): a loop it lists as a plain folder stops at
 * {@link MAX_FOLDER_COPY_DEPTH} with a clear error instead of running until
 * the disk or the stack gives out.
 */

import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { FileEntry } from "@/types/connection";

/** How deep a folder copy may nest below the copied folder (as drag-out). */
export const MAX_FOLDER_COPY_DEPTH = 32;

/** How many entries one folder copy may list in total. */
export const MAX_FOLDER_COPY_ENTRIES = 100_000;

/** Whether `entry` is a symbolic link to a folder, which a copy never enters. */
export function isLinkedFolder(entry: FileEntry): boolean {
  return entry.isDirectory && entry.isSymlink === true;
}

/** Collects the linked folders one copy skipped and bounds its walk. */
export class FolderWalkGuard {
  readonly skippedLinks: FileEntry[] = [];
  private listed = 0;

  /**
   * Check a folder `depth` levels below the copied folder before it is listed;
   * throws once the walk is nested too deep.
   */
  enter(path: string, depth: number): void {
    if (depth > MAX_FOLDER_COPY_DEPTH) {
      throw new Error(tf("transfer.folderWalk.tooDeep", { path, max: MAX_FOLDER_COPY_DEPTH }));
    }
  }

  /** Count the entries of one listing; throws once the copy lists too many. */
  count(entries: number): void {
    this.listed += entries;
    if (this.listed > MAX_FOLDER_COPY_ENTRIES) {
      throw new Error(
        tf("transfer.folderWalk.tooMany", { max: MAX_FOLDER_COPY_ENTRIES.toLocaleString("en") })
      );
    }
  }

  /** Record a linked folder that was neither followed nor recreated. */
  skipLink(entry: FileEntry): void {
    this.skippedLinks.push(entry);
  }

  /**
   * Report the skipped links in one failure toast; nothing when none were.
   * `sourceKept` says a move left its source in place because of them.
   */
  report(sourceKept = false): void {
    const count = this.skippedLinks.length;
    if (count === 0) return;
    toast.failure({
      title:
        count === 1
          ? tf("transfer.linkedFolder.skipped.title.one", { name: this.skippedLinks[0].name })
          : tf("transfer.linkedFolder.skipped.title", { count }),
      reason: t("transfer.linkedFolder.skipped.reason"),
      ...(sourceKept ? { next: t("transfer.unsafeName.sourceKept") } : {}),
      details: this.skippedLinks.map((link) =>
        link.symlinkTarget ? `${link.path} → ${link.symlinkTarget}` : link.path
      ),
    });
  }
}
