import { useCallback, useState } from "react";
import { toast } from "@/components/ui";
import { FileNewEntrySlot } from "@/components/FileList";
import { FileEntryIcon } from "@/components/Sidebar/FileRowCells";
import { useFileDelete } from "@/hooks/useFileDelete";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { describeEntries } from "@/utils/fileDragMove";
import { entryNameError, nameTargetFor } from "@/utils/fileNameRules";
import { describeFileOpFailure, hasSeparateDetail } from "@/utils/fileOpError";
import { frontendLog } from "@/utils/frontendLog";
import { offerFileUndo, renamedMessage } from "@/utils/fileMoveUndo";
import { joinPath } from "@/utils/paths";
import type { PaneListing } from "./usePaneListing";

/** The row actions of one pane, the new-folder field and the delete dialog. */
export interface PaneFileActions {
  /** Rename `entry` to `name` (the list's inline rename field confirmed it). */
  rename: (entry: FileEntry, name: string) => Promise<void>;
  /** Why `name` cannot be `entry`'s new name in this folder, or `null`. */
  validateRename: (entry: FileEntry, name: string) => string | null;
  /**
   * Delete `entries` (the selection, or the row the menu opened on): in the
   * local pane to the Trash, or for good after a confirmation with
   * `permanent` and in the remote pane (#8802).
   */
  remove: (entries: FileEntry[], options?: { permanent?: boolean }) => void;
  /** Open the new-folder name field at the top of the list. */
  newFolder: () => void;
  /**
   * The new-folder name field (#8803), an inline row at the top of the list,
   * or `null` while it is closed; the pane renders it above its listbox.
   */
  newFolderSlot: React.ReactNode;
  /** The delete dialog; render it once in the pane. */
  dialogs: React.ReactNode;
}

/**
 * Rename, delete and new-folder for a transfer-view pane (#6643), so the
 * destination can be tidied without leaving the view. A rename is the file
 * list's inline field (#7911); a new folder is named in an inline row at the
 * top of the list, the sidebar's field (#8803), which stays open on the typed
 * name with the reason when the folder cannot be made. Both check the name
 * with the shared rules (`entryNameError`), the local pane with this computer's
 * (#8836). Each runs on the pane's own side
 * (`listing.ops`) and re-lists the folder after; the changed listing is the
 * feedback, a failed rename is a toast. Delete is the sidebar's flow
 * ({@link useFileDelete}, #8802): every item settles on its own and a partial
 * failure names the items that stayed. `host` names the remote machine in
 * the delete confirmation (#7100); leave it out for this computer.
 * `onCreated` gets a new folder's name, so the list can reveal it (#8931).
 */
export function usePaneFileActions(
  side: PaneSide,
  listing: PaneListing,
  host?: string | null,
  onCreated?: (name: string) => void
): PaneFileActions {
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const { ops, path, entries, refresh, undoPlace } = listing;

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

  const names = entries.map((e) => e.name);
  // The local pane follows this computer's naming rules (#8836).
  const nameTarget = nameTargetFor(side === "local");

  // `null` once the folder exists, else why not (shown under the field).
  const createFolder = async (name: string): Promise<string | null> => {
    if (!path) return null;
    frontendLog("transfer_view", `${side} pane: create folder “${name}”`);
    try {
      await ops.mkdir(joinPath(path, name));
      return null;
    } catch (err) {
      const failure = describeFileOpFailure("create folder", name, err);
      frontendLog("transfer_view", `${side} pane: create folder failed: ${failure.detail}`);
      return hasSeparateDetail(failure) ? `${failure.title} ${failure.detail}` : failure.title;
    } finally {
      void refresh();
    }
  };

  const fileDelete = useFileDelete<FileEntry>({
    remove: ops.remove,
    trash: ops.trash,
    host,
  });
  const requestDelete = fileDelete.request;

  const newFolderSlot = newFolderOpen ? (
    <FileNewEntrySlot
      kind="folder"
      icon={<FileEntryIcon entry={{ isDirectory: true }} />}
      validate={(name) => entryNameError(name, names, { target: nameTarget })}
      onCreate={createFolder}
      onClose={() => setNewFolderOpen(false)}
      onCreated={onCreated}
      testId={`transfer-pane-${side}-new-folder-input`}
    />
  ) : null;

  return {
    rename: useCallback(
      (entry: FileEntry, name: string) => {
        if (!path) return Promise.resolve();
        const step = { from: entry.path, to: joinPath(path, name) };
        return run(`rename “${entry.name}”`, async () => {
          await ops.rename(step.from, step.to);
          // The renamed row is the feedback; the toast offers Undo (#9600).
          if (undoPlace) {
            offerFileUndo(
              { kind: "rename", place: undoPlace, steps: [step], onUndone: () => void refresh() },
              renamedMessage(step)
            );
          }
        });
      },
      [run, ops, path, undoPlace, refresh]
    ),
    validateRename: useCallback(
      (entry: FileEntry, name: string) =>
        entryNameError(
          name,
          entries.map((e) => e.name),
          { current: entry.name, target: nameTarget }
        ),
      [entries, nameTarget]
    ),
    remove: useCallback(
      (targets: FileEntry[], options?: { permanent?: boolean }) => {
        if (targets.length === 0) return;
        const how = options?.permanent ? "delete permanently" : "delete";
        frontendLog("transfer_view", `${side} pane: ${how} ${describeEntries(targets)}`);
        requestDelete(targets, { permanent: options?.permanent, onDone: () => void refresh() });
      },
      [side, requestDelete, refresh]
    ),
    newFolder: useCallback(() => setNewFolderOpen(true), []),
    newFolderSlot,
    dialogs: fileDelete.dialog,
  };
}
