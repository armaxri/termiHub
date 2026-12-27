import { ArrowLeft, ArrowRight, FolderPlus } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui";
import { useRunAfterMenuClose } from "@/components/ui/RowMenu";
import { useChangesUnavailableReason } from "@/components/Sidebar/AgentReconnectingMenuNote";
import { FileMenuItems, type FileMenuOmittable } from "@/components/Sidebar/FileBrowser";
import { localKeyShortcut } from "@/services/localKeys";
import { copyFileText, showEntryInFileManager } from "@/components/Sidebar/FileEntryMenuRows";
import { getPlatform } from "@/utils/platform";
import { toDisplayPath } from "@/utils/paths";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import type { FileAttributeAction } from "@/components/Sidebar/useFileAttributeDialogs";
import { copyDisabledReason, type CopyBlocker } from "./TransferCopyButton";
import type { PaneMenuRows } from "./usePaneEntryActions";

/** Why Rename is off for a selection of more than one item. */
export const RENAME_ONE_AT_A_TIME = "Select one item to rename it";

/**
 * The sidebar file menu's rows a pane leaves out (#9598): the ones the
 * transfer copy replaces. Each acts through the sidebar File browser, not
 * through this pane: its clipboard (Copy, Cut, Paste), its Move to… and Copy
 * to… dialogs and its download flow (Save a copy…, Download…), which "Copy to
 * <other pane>" stands in for beside a transfer. Every other row runs on the
 * pane's own side (#9610).
 */
export const PANE_OMITTED_ROWS: readonly FileMenuOmittable[] = [
  "download",
  "clipboard",
  "moveTo",
  "copyTo",
];

/**
 * Why Change permissions, Change owner or Create symlink is off for a
 * selection of more than one item (#9610): each changes the row it opened on.
 */
export const ATTRIBUTE_ONE_AT_A_TIME: Record<FileAttributeAction, string> = {
  permissions: "Select one item to change its permissions",
  owner: "Select one item to change its owner",
  symlink: "Select one item to link to it",
};

/** The rows of {@link PaneMenuRows} a pane without them offers: none. */
const NO_EXTRA_ROWS: PaneMenuRows = {
  canChangePermissions: () => false,
  canChangeOwner: () => false,
  canCreateSymlink: false,
  vscodeAvailable: false,
  terminalSource: { mode: "none", sessionId: null },
  openAttribute: () => {},
  openInVscode: () => {},
};

/** Props for {@link PaneRowMenuItems}. */
export interface PaneRowMenuItemsProps {
  side: PaneSide;
  /** The row the menu opened on. */
  entry: FileEntry;
  /** What the menu acts on: the selection when the row is in it, else the row. */
  targets: FileEntry[];
  /** The other pane's name, for "Copy to <name>" ("Local", the remote's title). */
  otherTitle: string;
  /** Why the view cannot copy out of this pane yet, as for the arrows (#9291). */
  copyBlocker: CopyBlocker;
  /** Copy `entries` to the other pane, as F5 does. */
  onCopy: (entries: FileEntry[]) => void;
  /** Open a folder (navigate into it). */
  onOpen: (entry: FileEntry) => void;
  /** Open a file in the editor, as the sidebar's Edit does. */
  onEdit: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  /** Delete `entries`; `permanent` skips the Trash (#8802). */
  onDelete: (entries: FileEntry[], options?: { permanent?: boolean }) => void;
  onNewFolder: () => void;
  /**
   * The rows that run on the pane's side (#9610): permissions, owner, symlink,
   * VS Code and "Open a terminal here" ({@link usePaneEntryActions}).
   */
  rows?: PaneMenuRows;
}

/**
 * A transfer-view row's menu (#6643): its right-click menu and "…" button. It
 * is the sidebar File browser's own menu ({@link FileMenuItems}, #9598) with
 * the same labels, icons, keys and off reasons, led by "Copy to <other pane>"
 * (F5) and closed by New folder; the rows the transfer copy replaces are left
 * out ({@link PANE_OMITTED_ROWS}), the rest run on the pane's side (#9610). While the pane's session link is
 * down (#8938) the changes are off and the menu's first line says why, as in
 * the sidebar; the off rows stay reachable by the arrows and say it too (#9283).
 */
export function PaneRowMenuItems({
  side,
  entry,
  targets,
  otherTitle,
  copyBlocker,
  onCopy,
  onOpen,
  onEdit,
  onRename,
  onDelete,
  onNewFolder,
  rows = NO_EXTRA_ROWS,
}: PaneRowMenuItemsProps) {
  const prefix = `transfer-pane-${side}-menu`;
  const onContextAction = (target: FileEntry, action: string) => {
    switch (action) {
      case "edit":
        onEdit(target);
        break;
      case "openInExplorer":
        void showEntryInFileManager(target);
        break;
      case "copyName":
        void copyFileText("name", target.name);
        break;
      case "copyPath":
        void copyFileText("path", paneClipboardPath(side, target.path));
        break;
      case "vscode":
      case "openFolderVscode":
        rows.openInVscode(target);
        break;
      case "permissions":
      case "owner":
      case "symlink":
        rows.openAttribute(action, target);
        break;
      case "rename":
        // FileMenuItems runs it once the menu has closed (#7908).
        onRename(target);
        break;
      case "delete":
        onDelete(targets);
        break;
      case "deletePermanently":
        onDelete(targets, { permanent: true });
        break;
    }
  };
  return (
    <FileMenuItems
      entry={entry}
      local={side === "local"}
      vscodeAvailable={rows.vscodeAvailable}
      canChangePermissions={rows.canChangePermissions(entry)}
      canChangeOwner={rows.canChangeOwner(entry)}
      canCreateSymlink={rows.canCreateSymlink}
      terminalSource={rows.terminalSource}
      onNavigate={onOpen}
      onContextAction={onContextAction}
      onPaste={() => {}}
      hasClipboard={false}
      testIdPrefix={prefix}
      omit={PANE_OMITTED_ROWS}
      count={targets.length}
      renameDisabledReason={targets.length > 1 ? RENAME_ONE_AT_A_TIME : null}
      oneItemReason={targets.length > 1 ? (action) => ATTRIBUTE_ONE_AT_A_TIME[action] : null}
      leading={
        <>
          <PaneCopyToOtherItem
            side={side}
            targets={targets}
            otherTitle={otherTitle}
            copyBlocker={copyBlocker}
            onCopy={onCopy}
          />
          <MenuSeparator />
        </>
      }
      trailing={
        <>
          <MenuSeparator />
          <PaneNewFolderItem side={side} onNewFolder={onNewFolder} />
        </>
      }
    />
  );
}

/**
 * The label of "Copy to <other pane>" (#9598): the count once the row is in a
 * selection of more than one item, as the copy arrows count it (#9291).
 */
export function copyToOtherLabel(count: number, otherTitle: string): string {
  return count > 1 ? `Copy ${count} items to ${otherTitle}` : `Copy to ${otherTitle}`;
}

/**
 * "Copy to <other pane>" (#9598): the view's main action in a row's own menu,
 * with its F5 key, the arrow's direction and, while the other pane cannot take
 * the items, the arrow's reason (`copyDisabledReason`).
 */
function PaneCopyToOtherItem({
  side,
  targets,
  otherTitle,
  copyBlocker,
  onCopy,
}: {
  side: PaneSide;
  targets: FileEntry[];
  otherTitle: string;
  copyBlocker: CopyBlocker;
  onCopy: (entries: FileEntry[]) => void;
}) {
  const Icon = side === "local" ? ArrowRight : ArrowLeft;
  return (
    <MenuItem
      disabledReason={copyDisabledReason(side, copyBlocker, targets.length)}
      onSelect={() => onCopy(targets)}
      shortcut={localKeyShortcut("transferList", "copy")}
      data-testid={`transfer-pane-${side}-menu-copy-to-other`}
    >
      <Icon size={ICON_SIZE.sm} /> {copyToOtherLabel(targets.length, otherTitle)}
    </MenuItem>
  );
}

/** "New folder" in the current folder; also the menu of the list's empty space. */
export function PaneNewFolderItem({
  side,
  onNewFolder,
}: {
  side: PaneSide;
  onNewFolder: () => void;
}) {
  // The name field opens once the menu has closed: opened at once, the menu's
  // focus return would end it (#8803).
  const afterClose = useRunAfterMenuClose();
  const changesReason = useChangesUnavailableReason();
  return (
    <MenuItem
      disabledReason={changesReason}
      onSelect={() => afterClose(onNewFolder)}
      data-testid={`transfer-pane-${side}-menu-new-folder`}
    >
      <FolderPlus size={ICON_SIZE.sm} /> New folder
    </MenuItem>
  );
}

/**
 * A path as Copy path hands it on (#7186, #8390): a local Windows path in its
 * native form (`C:\Users`), a remote path verbatim — as the sidebar does.
 */
export function paneClipboardPath(side: PaneSide, path: string): string {
  return toDisplayPath(path, getPlatform(), side === "local" ? "local" : "remote");
}
