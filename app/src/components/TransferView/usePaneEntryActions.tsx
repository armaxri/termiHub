import { useCallback, useMemo } from "react";
import {
  showFileOpFailure,
  useFileAttributeDialogs,
  type FileAttributeAction,
} from "@/components/Sidebar/useFileAttributeDialogs";
import type { OpenTerminalHereSource } from "@/components/Sidebar/openTerminalHere";
import { openEntryInVscode, useVscodeEditFeedback } from "@/components/Sidebar/vscodeEditFeedback";
import {
  offersVscodeRows,
  useSessionAttributeOps,
  useSessionSftpCapable,
} from "@/hooks/sessionFileCapabilities";
import type { PaneSide } from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import type { FileEntry } from "@/types/connection";
import type { OwnerValue } from "@/utils/fileOwner";
import { joinPath, joinRemotePath } from "@/utils/paths";
import type { PaneListing } from "./usePaneListing";

/** What a pane's row menu offers beyond the transfer rows (#9610). */
export interface PaneMenuRows {
  /** Whether Change permissions is offered for `entry`. */
  canChangePermissions: (entry: FileEntry) => boolean;
  /** Whether Change owner is offered for `entry`. */
  canChangeOwner: (entry: FileEntry) => boolean;
  /** Whether Create symlink… is offered. */
  canCreateSymlink: boolean;
  /** Whether the VS Code rows are offered. */
  vscodeAvailable: boolean;
  /** Whose files "Open a terminal here" starts in: this pane's side. */
  terminalSource: OpenTerminalHereSource;
  /** Open the permissions, owner or symlink dialog for `entry`. */
  openAttribute: (action: FileAttributeAction, entry: FileEntry) => void;
  /** Open `entry` in VS Code (a folder as a workspace). */
  openInVscode: (entry: FileEntry) => void;
}

/** {@link usePaneEntryActions}' rows and the dialogs they open. */
export interface PaneEntryActions {
  rows: PaneMenuRows;
  /** The permissions, owner and symlink dialogs; render them once in the pane. */
  dialogs: React.ReactNode;
}

/**
 * The sidebar File browser's attribute and editor rows for a transfer pane
 * (#9610): Change permissions, Change owner, Create symlink…, the VS Code
 * rows and "Open a terminal here", run on the pane's own side through the
 * sidebar's own dialogs and actions. They are offered on the same checks as
 * the sidebar: this computer always (permissions and owner where the entry
 * reports a mode); a session where its file capability probe says so (#4353);
 * VS Code once it is installed, a remote file only on an SFTP-backed session,
 * which alone can open it (#2421).
 */
export function usePaneEntryActions(side: PaneSide, listing: PaneListing): PaneEntryActions {
  const { ops, path, refresh, undoPlace } = listing;
  const local = side === "local";
  const sessionId = local ? null : (listing.sessionId ?? null);
  const sessionOps = useSessionAttributeOps(sessionId);
  const sftpCapable = useSessionSftpCapable(sessionId);
  const vscodeInstalled = useAppStore((s) => s.vscodeAvailable);
  const supports = local ? { permissions: true, owner: true, symlink: true } : sessionOps;

  const afterChange = useCallback(
    async (change: Promise<void>) => {
      try {
        await change;
      } finally {
        void refresh();
      }
    },
    [refresh]
  );
  const onFailure = useCallback(
    (action: string, name: string, err: unknown) =>
      showFileOpFailure("transfer_view", action, name, err, () => void refresh()),
    [refresh]
  );
  const dialogs = useFileAttributeDialogs({
    setPermissions: (target: string, mode: number) =>
      afterChange(ops.setPermissions?.(target, mode) ?? Promise.resolve()),
    setOwner: (target: string, user: OwnerValue, group: OwnerValue) =>
      afterChange(ops.setOwner?.(target, user, group) ?? Promise.resolve()),
    createSymlink: (target: string, linkName: string) => {
      const linkPath = local ? joinPath(path, linkName) : joinRemotePath(path, linkName);
      return afterChange(ops.createSymlink?.(target, linkPath) ?? Promise.resolve());
    },
    // Only this computer looks up user and group names (#8318).
    acceptsNames: local,
    onFailure,
    // A permissions or owner change offers Undo, as in the sidebar (#10181).
    undoPlace: undoPlace ?? null,
    onUndone: () => void refresh(),
  });

  // A remote file edited in VS Code is uploaded again when it is saved.
  useVscodeEditFeedback(refresh, !local && sftpCapable);

  const canPermissions = supports.permissions && !!ops.setPermissions;
  const canOwner = supports.owner && !!ops.setOwner;
  const openInVscode = ops.openInVscode;
  const rows = useMemo<PaneMenuRows>(
    () => ({
      // The dialogs start from the entry's mode, as in the sidebar.
      canChangePermissions: (entry) => canPermissions && !!entry.permissions,
      canChangeOwner: (entry) => canOwner && !!entry.permissions,
      canCreateSymlink: supports.symlink && !!ops.createSymlink,
      vscodeAvailable: !!openInVscode && offersVscodeRows(vscodeInstalled, local, sftpCapable),
      terminalSource: local ? { mode: "local", sessionId: null } : { mode: "session", sessionId },
      openAttribute: dialogs.open,
      openInVscode: (entry) => {
        if (openInVscode) openEntryInVscode(openInVscode, entry, "transfer_view");
      },
    }),
    [
      canPermissions,
      canOwner,
      supports.symlink,
      ops.createSymlink,
      vscodeInstalled,
      openInVscode,
      local,
      sftpCapable,
      sessionId,
      dialogs.open,
    ]
  );
  return { rows, dialogs: dialogs.dialogs };
}
