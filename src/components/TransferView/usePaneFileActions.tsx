import { useCallback, useState } from "react";
import { toast } from "@/components/ui";
import { ConfirmDeleteDialog } from "@/components/Sidebar/ConfirmDeleteDialog";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { describeEntries } from "@/utils/fileDragMove";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { joinPath } from "@/utils/paths";
import { PaneNameDialog } from "./PaneNameDialog";
import type { PaneListing } from "./usePaneListing";

/** The name dialog that is open: a rename of `entry`, or a new folder. */
type NameRequest = { kind: "rename"; entry: FileEntry } | { kind: "mkdir" } | null;

/** The row actions of one pane and the dialogs they open. */
export interface PaneFileActions {
  rename: (entry: FileEntry) => void;
  /** Ask to delete `entries` (the selection, or the row the menu opened on). */
  remove: (entries: FileEntry[]) => void;
  newFolder: () => void;
  /** The rename / new-folder / delete dialogs; render them once in the pane. */
  dialogs: React.ReactNode;
}

/**
 * Rename, delete and new-folder for a transfer-view pane (#6643), so the
 * destination can be tidied without leaving the view. Each runs on the pane's
 * own side (`listing.ops`) and re-lists the folder after; the changed listing
 * is the feedback, a failure is a toast.
 */
export function usePaneFileActions(side: PaneSide, listing: PaneListing): PaneFileActions {
  const [nameRequest, setNameRequest] = useState<NameRequest>(null);
  const [deleteTargets, setDeleteTargets] = useState<FileEntry[] | null>(null);
  const { ops, path, entries, refresh } = listing;

  const run = useCallback(
    async (what: string, action: () => Promise<void>) => {
      frontendLog("transfer_view", `${side} pane: ${what}`);
      try {
        await action();
      } catch (err) {
        toast.error(`Could not ${what}`, { description: errorMessage(err) });
      } finally {
        void refresh();
      }
    },
    [side, refresh]
  );

  const submitName = (name: string) => {
    const request = nameRequest;
    setNameRequest(null);
    if (!request || !path) return;
    if (request.kind === "mkdir") {
      void run(`create folder “${name}”`, () => ops.mkdir(joinPath(path, name)));
    } else {
      const { entry } = request;
      void run(`rename “${entry.name}”`, () => ops.rename(entry.path, joinPath(path, name)));
    }
  };

  const confirmDelete = () => {
    const targets = deleteTargets ?? [];
    setDeleteTargets(null);
    if (targets.length === 0) return;
    void run(`delete ${describeEntries(targets)}`, async () => {
      for (const entry of targets) await ops.remove(entry);
    });
  };

  const renaming = nameRequest?.kind === "rename" ? nameRequest.entry : null;
  const dialogs = (
    <>
      <PaneNameDialog
        open={nameRequest !== null}
        title={renaming ? `Rename “${renaming.name}”` : "New folder"}
        confirmLabel={renaming ? "Rename" : "Create"}
        initialName={renaming?.name ?? ""}
        existingNames={entries.map((e) => e.name)}
        onSubmit={submitName}
        onCancel={() => setNameRequest(null)}
        testIdBase={`transfer-pane-${side}-name-dialog`}
      />
      <ConfirmDeleteDialog
        open={deleteTargets !== null}
        title={
          deleteTargets && deleteTargets.length === 1
            ? `Delete “${deleteTargets[0].name}”?`
            : `Delete ${deleteTargets?.length ?? 0} items?`
        }
        message={
          deleteTargets?.some((e) => e.isDirectory)
            ? "Folders are deleted with everything in them. This cannot be undone."
            : "This cannot be undone."
        }
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTargets(null)}
      />
    </>
  );

  return {
    rename: useCallback((entry: FileEntry) => setNameRequest({ kind: "rename", entry }), []),
    remove: useCallback((targets: FileEntry[]) => {
      if (targets.length > 0) setDeleteTargets(targets);
    }, []),
    newFolder: useCallback(() => setNameRequest({ kind: "mkdir" }), []),
    dialogs,
  };
}
