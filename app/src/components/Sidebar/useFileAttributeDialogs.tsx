import { useCallback, useState } from "react";
import { toast } from "@/components/ui";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import type { FileEntry } from "@/types/connection";
import { offerAttributeUndo, type FileUndoPlace } from "@/utils/fileMoveUndo";
import type { OwnerValue } from "@/utils/fileOwner";
import { describeFileOpFailure, hasSeparateDetail } from "@/utils/fileOpError";
import { frontendLog } from "@/utils/frontendLog";
import { parsePermissionString } from "@/utils/filePermissions";
import { quoteName } from "@/utils/joinWords";
import { OwnerDialog } from "./OwnerDialog";
import { PermissionsDialog } from "./PermissionsDialog";
import { SymlinkDialog } from "./SymlinkDialog";

/** The row menu actions {@link useFileAttributeDialogs} answers. */
export type FileAttributeAction = "permissions" | "owner" | "symlink";

/**
 * Show a failed file operation as what failed and why, with the server's own
 * words on the detail line (#6592); a vanished file offers Refresh. The
 * sidebar File browser and the transfer view's panes say it the same way.
 */
export function showFileOpFailure(
  logArea: string,
  action: string,
  name: string,
  err: unknown,
  refresh: () => void
): void {
  const failure = describeFileOpFailure(action, name, err);
  frontendLog(logArea, `${action} "${name}" failed (${failure.kind}): ${failure.detail}`);
  toast.error(failure.title, {
    description: hasSeparateDetail(failure) ? failure.detail : undefined,
    action:
      failure.kind === "not_found"
        ? { label: "Refresh", onClick: refresh, testId: "file-op-error-refresh" }
        : undefined,
  });
}

/** What {@link useFileAttributeDialogs} runs the changes with. */
export interface FileAttributeOpsRunner {
  /** chmod `path` to the low 12 bits of a Unix mode. */
  setPermissions: (path: string, mode: number) => Promise<void>;
  /** chown `path`; `null` keeps that side. */
  setOwner: (path: string, user: OwnerValue, group: OwnerValue) => Promise<void>;
  /** Create a link named `linkName` in the current folder, pointing at `target`. */
  createSymlink: (target: string, linkName: string) => Promise<void>;
  /** Whether user and group names are accepted (only this computer looks them up, #8318). */
  acceptsNames: boolean;
  /** Says a failure (see {@link showFileOpFailure}). */
  onFailure: (action: string, name: string, err: unknown) => void;
  /** Where the changes run, for their Undo (#10181); `null` offers none. */
  undoPlace?: FileUndoPlace | null;
  /** Re-lists the folder once an Undo has put the old value back. */
  onUndone?: () => void;
}

/** The dialogs and their opener, from {@link useFileAttributeDialogs}. */
export interface FileAttributeDialogs {
  /** Open the dialog of `action` for `entry`. */
  open: (action: FileAttributeAction, entry: FileEntry) => void;
  /** The three dialogs; render them once. */
  dialogs: React.ReactNode;
}

/**
 * Change permissions, Change owner and Create symlink (#9610): the row menu
 * rows' dialogs and what they apply, shared by the sidebar File browser and
 * the transfer view's panes, so both look and act the same. A failed change
 * keeps its dialog open (the apply re-throws) and is said by `onFailure`.
 * A permissions or owner change offers Undo (#10181), the same toast and
 * Cmd/Ctrl+Z as a move or rename, when the old value is known; otherwise a
 * plain "… updated" toast. Either is raised once the dialog has closed
 * (#10209): raised while it is open it would land in the dialog's status line
 * (#5830) and go with it.
 */
export function useFileAttributeDialogs(ops: FileAttributeOpsRunner): FileAttributeDialogs {
  const [permissionsTarget, setPermissionsTarget] = useState<FileEntry | null>(null);
  const [ownerTarget, setOwnerTarget] = useState<FileEntry | null>(null);
  const [symlinkTarget, setSymlinkTarget] = useState<FileEntry | null>(null);
  const { setPermissions, setOwner, createSymlink, onFailure, undoPlace, onUndone } = ops;
  const afterPermissionsClose = useToastAfterClose(permissionsTarget !== null);
  const afterOwnerClose = useToastAfterClose(ownerTarget !== null);

  const applyPermissions = useCallback(
    async (entry: FileEntry, newMode: number) => {
      try {
        await setPermissions(entry.path, newMode);
        const before = entry.permissions ? parsePermissionString(entry.permissions) : null;
        afterPermissionsClose(() => {
          const offered =
            !!undoPlace &&
            before !== null &&
            offerAttributeUndo(
              {
                place: undoPlace,
                path: entry.path,
                change: { kind: "permissions", before, after: newMode },
                onUndone,
              },
              entry.name
            );
          // toast-policy: no-in-place-surface — the file list shows no permissions
          if (!offered) toast.success(`Permissions updated for ${quoteName(entry.name)}`);
        });
      } catch (err) {
        onFailure("change permissions for", entry.name, err);
        // Re-throw so the dialog stays open and its Apply button resets.
        throw err;
      }
    },
    [setPermissions, onFailure, undoPlace, onUndone, afterPermissionsClose]
  );

  const applyOwner = useCallback(
    async (entry: FileEntry, user: OwnerValue, group: OwnerValue) => {
      try {
        await setOwner(entry.path, user, group);
        const before = entry.owner;
        afterOwnerClose(() => {
          const offered =
            !!undoPlace &&
            !!before &&
            offerAttributeUndo(
              {
                place: undoPlace,
                path: entry.path,
                change: { kind: "owner", before, user, group },
                onUndone,
              },
              entry.name
            );
          // toast-policy: no-in-place-surface — the file list shows no owner
          if (!offered) toast.success(`Owner updated for ${quoteName(entry.name)}`);
        });
      } catch (err) {
        onFailure("change the owner of", entry.name, err);
        throw err;
      }
    },
    [setOwner, onFailure, undoPlace, onUndone, afterOwnerClose]
  );

  const applySymlink = useCallback(
    async (entry: FileEntry, linkName: string) => {
      try {
        // The entry is the link's target; `linkName` is the new link.
        await createSymlink(entry.path, linkName);
      } catch (err) {
        onFailure("create symlink", linkName, err);
        throw err;
      }
    },
    [createSymlink, onFailure]
  );

  const open = useCallback((action: FileAttributeAction, entry: FileEntry) => {
    if (action === "permissions") setPermissionsTarget(entry);
    else if (action === "owner") setOwnerTarget(entry);
    else setSymlinkTarget(entry);
  }, []);

  const dialogs = (
    <>
      <PermissionsDialog
        entry={permissionsTarget}
        onApply={applyPermissions}
        onClose={() => setPermissionsTarget(null)}
      />
      <OwnerDialog
        entry={ownerTarget}
        acceptsNames={ops.acceptsNames}
        onApply={applyOwner}
        onClose={() => setOwnerTarget(null)}
      />
      <SymlinkDialog
        entry={symlinkTarget}
        onApply={applySymlink}
        onClose={() => setSymlinkTarget(null)}
      />
    </>
  );
  return { open, dialogs };
}
