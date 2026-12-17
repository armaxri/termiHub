import { useCallback, useState } from "react";
import { toast } from "@/components/ui";
import { ConfirmDeleteDialog } from "@/components/ui/ConfirmDeleteDialog";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { deleteConfirmCopy } from "@/utils/deleteConfirmCopy";
import { describeEntries } from "@/utils/fileDragMove";
import { frontendLog } from "@/utils/frontendLog";
import { joinPath } from "@/utils/paths";
import { PaneNameDialog } from "./PaneNameDialog";
import { entryNameError } from "./paneFileOps";
import type { PaneListing } from "./usePaneListing";

/** The row actions of one pane and the dialogs they open. */
export interface PaneFileActions {
  /** Rename `entry` to `name` (the list's inline rename field confirmed it). */
  rename: (entry: FileEntry, name: string) => Promise<void>;
  /** Why `name` cannot be `entry`'s new name in this folder, or `null`. */
  validateRename: (entry: FileEntry, name: string) => string | null;
  /** Ask to delete `entries` (the selection, or the row the menu opened on). */
  remove: (entries: FileEntry[]) => void;
  newFolder: () => void;
  /** The new-folder / delete dialogs; render them once in the pane. */
  dialogs: React.ReactNode;
}

/**
 * Rename, delete and new-folder for a transfer-view pane (#6643), so the
 * destination can be tidied without leaving the view. A rename is the file
 * list's inline field (#7911); a new folder asks for its name in a dialog.
 * Each runs on the pane's own side (`listing.ops`) and re-lists the folder after; the changed listing
 * is the feedback, a failure is a toast. `host` names the remote machine in
 * the delete confirmation (#7100); leave it out for this computer.
 */
export function usePaneFileActions(
  side: PaneSide,
  listing: PaneListing,
  host?: string | null
): PaneFileActions {
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<FileEntry[] | null>(null);
  const { ops, path, entries, refresh } = listing;

  const run = useCallback(
    async (what: string, action: () => Promise<void>) => {
      frontendLog("transfer_view", `${side} pane: ${what}`);
      try {
        await action();
      } catch (err) {
        toast.failure({ title: `Couldn't ${what}`, reason: err });
      } finally {
        void refresh();
      }
    },
    [side, refresh]
  );

  const createFolder = (name: string) => {
    setNewFolderOpen(false);
    if (!path) return;
    void run(`create folder “${name}”`, () => ops.mkdir(joinPath(path, name)));
  };

  const confirmDelete = () => {
    const targets = deleteTargets ?? [];
    setDeleteTargets(null);
    if (targets.length === 0) return;
    void run(`delete ${describeEntries(targets)}`, async () => {
      for (const entry of targets) await ops.remove(entry);
    });
  };

  const deleteCopy = deleteConfirmCopy(deleteTargets ?? [], host);
  const dialogs = (
    <>
      <PaneNameDialog
        open={newFolderOpen}
        title="New folder"
        confirmLabel="Create"
        initialName=""
        existingNames={entries.map((e) => e.name)}
        onSubmit={createFolder}
        onCancel={() => setNewFolderOpen(false)}
        testIdBase={`transfer-pane-${side}-name-dialog`}
      />
      <ConfirmDeleteDialog
        open={deleteTargets !== null}
        title={deleteCopy.title}
        message={deleteCopy.message}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTargets(null)}
      />
    </>
  );

  return {
    rename: useCallback(
      (entry: FileEntry, name: string) =>
        path
          ? run(`rename “${entry.name}”`, () => ops.rename(entry.path, joinPath(path, name)))
          : Promise.resolve(),
      [run, ops, path]
    ),
    validateRename: useCallback(
      (entry: FileEntry, name: string) =>
        entryNameError(
          name,
          entries.map((e) => e.name),
          entry.name
        ),
      [entries]
    ),
    remove: useCallback((targets: FileEntry[]) => {
      if (targets.length > 0) setDeleteTargets(targets);
    }, []),
    newFolder: useCallback(() => setNewFolderOpen(true), []),
    dialogs,
  };
}
