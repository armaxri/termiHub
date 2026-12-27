import { useCallback, useState, useEffect, useRef, useMemo } from "react";
import {
  Upload,
  FolderPlus,
  Download,
  Pencil,
  KeyRound,
  UserCog,
  Link2,
  FolderOpen,
  MonitorOff,
  CodeXml,
  FileEdit,
  FilePlus,
  Copy,
  Scissors,
  ClipboardPaste,
  FolderInput,
  Columns2,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { openEditorFile } from "@/utils/showTabInWindow";
import { FileBrowserEmptyActions } from "./FileBrowserEmptyActions";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { sessionPaneShowsOtherSession } from "@/store/slices/fileBrowsersSlice";
import { activeFileBrowserReveal, useFileBrowserRevealStore } from "@/store/fileBrowserRevealStore";
import { findAgentConnectionType } from "@/utils/agentSessionType";
import {
  SidebarSearch,
  Spinner,
  EmptyState,
  SidebarEmptyState,
  Button,
  toast,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuItem,
  MenuSeparator,
  useMenuAfterClose,
} from "@/components/ui";
import { TransferSummaryChip } from "@/components/TransferQueue";
import { useFileBrowser } from "@/hooks/useFileBrowser";
import { onVscodeEditComplete } from "@/services/events";
import { showVscodeEditOutcome } from "./vscodeEditFeedback";
import { getHomeDir, localMoveToTrash, localOpenFolder, vscodeEditUpload } from "@/services/api";
import { sendInputDetached } from "@/services/detachedSessionInput";
import { FileEntry } from "@/types/connection";
import type { ConnectionTypeInfo } from "@/services/api";
import { isLocalConnectionConfig, isWslConnectionConfig } from "@/utils/typedConnectionConfig";
import { getWslDistroName, wslToWindowsPath, windowsToWslPath } from "@/utils/shell-detection";
import {
  nextFileSort,
  resolveSymlinkTarget,
  sortNeedsMenu,
  fileListEditKey,
  resolveShowHiddenFiles,
  type FileSortKey,
  type SortDirection,
} from "@/utils/fileBrowserNav";
import { resolveFeatureEnabled } from "@/utils/featureFlags";
import { fileManagerActionLabel, getPlatform, isMac } from "@/utils/platform";
import { frontendLog } from "@/utils/frontendLog";
import { getBasename, toDisplayPath } from "@/utils/paths";
import { osDropWriteRequest, refuseOsFileDrop } from "@/utils/osFileDrop";
import { readConfigString } from "@/utils/connectionConfigFields";
import { localKeyShortcut } from "@/services/localKeys";
import { useOsFileDrop } from "@/hooks/useOsFileDrop";
import { useLocalDirWatch } from "@/hooks/useLocalDirWatch";
import { DeleteMenuItems } from "./DeleteMenuItems";
import { useFileDelete } from "@/hooks/useFileDelete";
import { trashName } from "@/utils/fileTrash";
import {
  FILE_BROWSER_PURPOSE,
  fileBrowserPlaceholderDescription,
  fileBrowserPlaceholderTitle,
  resolveFileBrowserPlaceholder,
  type FileBrowserStatusPlaceholder,
} from "./fileBrowserPlaceholder";
import { agentFeatureEnabled, EDIT_AGENT_LABEL } from "@/utils/agentFeatures";
import { PermissionsDialog } from "./PermissionsDialog";
import { OwnerDialog } from "./OwnerDialog";
import type { OwnerValue } from "@/utils/fileOwner";
import { SymlinkDialog } from "./SymlinkDialog";
import {
  FileBrowserPathBar,
  historyMouseButton,
  historyShortcut,
  isFileUndoShortcut,
  isEditPathShortcut,
  type FileBrowserPathBarHandle,
  type NavHistoryDirection,
} from "./FileBrowserPathBar";
import { FileBrowserDndProvider } from "./FileBrowserDndProvider";
import { FileMoveConflictDialog } from "./FileMoveConflictDialog";
import { MoveToDialog, type MoveToRequest } from "./MoveToDialog";
import { FileBookmarksManageDialog, FileBookmarksSubmenu } from "./FileBookmarksMenu";
import { FileBrowserActions } from "./FileBrowserActions";
import { SortHeader, SortedByHint } from "./FileSortHeader";
import { fileListShortcut } from "./fileListShortcut";
import { useFileListView, type FileListColumns } from "@/hooks/useFileListView";
import { buildFileBrowserActions } from "./fileBrowserHeaderActions";
import {
  FileListEmpty,
  type FileListEmptyAction,
  FileListRow,
  FileRenameSlot,
  FileNewEntrySlot,
  type FileNewEntryKind,
  useFileList,
  type FileListKeyContext,
  OsFileDropTargetProvider,
  fileDropDirAt,
  FileDropRefusal,
  type FileRowHost,
} from "@/components/FileList";
import { useRunAfterMenuClose } from "@/components/ui/RowMenu";
import { SelectionCountLine } from "./SelectionCountLine";
import { UndecodableNameMenuNote } from "./UndecodableNameMenuNote";
import {
  currentFolderTextPathUnavailable,
  entryAddress,
  isUndecodableEntry,
  refuseUndecodable,
  undecodableBlocks,
  undecodableNameExplanation,
} from "@/utils/undecodableName";
import { useFileMoveTransfer, type FileWriteRequest } from "@/hooks/useFileMoveTransfer";
import { useFileDragOut } from "@/hooks/useFileDragOut";
import { useFileBookmarkScope, useFileBrowserOwnerTab } from "@/hooks/useFileBookmarkScope";
import { fileBrowserHost, remoteHostLabel } from "@/utils/fileBrowserHost";
import { FileBrowserHostLabel } from "./FileBrowserHostLabel";
import { OpenTerminalHereMenuItem } from "./OpenTerminalHereMenuItem";
import { useOpenTerminalHere } from "./openTerminalHere";
import { useRemoteDesktopBrowseStore } from "@/store/remoteDesktopBrowseStore";
import { RemoteDesktopBrowseRoute } from "@/components/RemoteDesktop/RemoteDesktopBrowseRoute";
import { openRemoteDesktopBrowser } from "@/components/RemoteDesktop/browseRemoteFiles";
import {
  remoteDesktopFileRoute,
  useRemoteDesktopFileRouteStore,
} from "@/store/remoteDesktopFileRouteStore";
import "./FileBrowser.css";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { useElementWidth } from "@/hooks/useElementWidth";
import { errorMessage } from "@/utils/errorMessage";
import { FileBrowserErrorActions, FileListingError } from "./FileListingError";
import { describeFileOpFailure, hasSeparateDetail } from "@/utils/fileOpError";
import { entryNameError, nameTargetFor } from "@/utils/fileNameRules";
import {
  agentChangesUnavailableReason,
  agentIdOfTab,
  isBlockedFileAction,
  refuseAgentChangeWhileReconnecting,
  useAgentReconnecting,
} from "@/utils/agentReconnectingGate";
import {
  AgentChangesBlockedContext,
  AgentReconnectingMenuNote,
  ChangesUnavailableReasonContext,
  useAgentChangesBlocked,
  useChangesUnavailableReason,
} from "./AgentReconnectingMenuNote";
import { useSessionLink } from "@/hooks/useSessionLink";
import { useLinkWaitingTransfers } from "@/hooks/useLinkWaitingTransfers";
import {
  SessionLinkLine,
  sessionLinkChangesUnavailable,
} from "@/components/SessionLink/sessionLinkNotice";
import { joinPath, normalizeDirPath, parentDir } from "@/utils/paths";
import { fileUndoPlace, offerFileUndo, renamedMessage, undoLastFileOp } from "@/utils/fileMoveUndo";
import { hasBinaryExtension } from "@/utils/fileTextProbe";
import { showFileInFolder } from "@/utils/showFileInFolder";
import {
  FileCopyTextSubmenu,
  ShowInFileManagerItem,
  copyFileText,
  showEntryInFileManager,
} from "./FileEntryMenuRows";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { SERVICE_KIND_ICONS } from "@/utils/serviceKindIcons";
import { t, tf } from "@/i18n/catalog";
import { resolveUiLocale } from "@/utils/locale";
import {
  FileBrowserLoadMoreButton,
  FileBrowserMoreEntries,
  useSessionListingMore,
} from "./FileBrowserMoreEntries";
import { FileEntryIcon, FileRowCells, fileRowAccessibleName } from "./FileRowCells";
import { quoteName } from "@/utils/joinWords";
import { displayAddress } from "@/utils/rawPath";
import { useDownloadEntries } from "@/hooks/useDownloadEntries";
interface FileRowProps {
  entry: FileEntry;
  vscodeAvailable: boolean;
  /** The files are on this computer: Delete moves them to the Trash (#8802). */
  local: boolean;
  /** Whether this backend can chmod the entry (SFTP-backed or local Unix). */
  canChangePermissions: boolean;
  /** Whether this backend can chown the entry (SFTP-backed or local Unix). */
  canChangeOwner: boolean;
  /** Whether this backend can create a symlink (SFTP-backed or local Unix). */
  canCreateSymlink: boolean;
  onNavigate: (entry: FileEntry) => void;
  onContextAction: (entry: FileEntry, action: string) => void;
  onPaste: () => void;
  hasClipboard: boolean;
  isSelected: boolean;
  /** A click on the row (selection). */
  onClick: (e: React.MouseEvent) => void;
  /** A right-click on the row: selects it unless it already is. */
  onContextMenu: () => void;
  selectedCount: number;
  onMultiContextAction: (action: string) => void;
  onShareVia?: (path: string, protocol: "http" | "ftp" | "tftp") => void;
  /** Whether the row holds the list's roving cursor (tab stop). */
  current: boolean;
  /** Ref callback so the list can move focus to this row's option. */
  rowRef: (el: HTMLButtonElement | null) => void;
  /** Offset of the row's virtual slot in the list, in px. */
  top: number;
  /**
   * What dragging this row carries: the whole selection when the row is part of
   * a multi-selection, otherwise just the row.
   */
  dragEntries: FileEntry[];
  /** Which data columns the listing shows (#5623); a column never shows without data. */
  columns: FileListColumns;
  /** The list's search, whose match the row's name highlights (#8603). */
  query: string;
}

/**
 * Rows of {@link FileMenuItems} a host can leave out (#9598): the transfer
 * view's panes drop the ones that act through the sidebar browser (its
 * clipboard, its Move to / Copy to dialogs, its download flow, its terminal).
 */
export type FileMenuOmittable = "download" | "clipboard" | "moveTo" | "copyTo" | "openTerminalHere";

/**
 * Shared menu items for file/directory actions.
 * Renders identically in both the DropdownMenu (kebab) and ContextMenu (right-click)
 * by accepting the Radix Item/Separator components as props. The sidebar File
 * browser and the transfer view's panes both render it (#9598), so the two
 * row menus cannot drift apart; a pane adds its own rows with `leading` and
 * `trailing` and leaves out the sidebar-only ones with `omit`.
 */
export function FileMenuItems({
  entry,
  vscodeAvailable,
  canChangePermissions = false,
  canChangeOwner = false,
  canCreateSymlink = false,
  onNavigate,
  onContextAction,
  onPaste,
  hasClipboard,
  onShareVia,
  testIdPrefix,
  local = false,
  leading,
  trailing,
  omit = [],
  count = 1,
  renameDisabledReason = null,
}: {
  entry: FileEntry;
  vscodeAvailable: boolean;
  /** The entry is on this computer: Delete moves it to the Trash (#8802). */
  local?: boolean;
  /** Whether this backend can chmod the entry (SFTP-backed or local Unix). */
  canChangePermissions?: boolean;
  /** Whether this backend can chown the entry (SFTP-backed or local Unix). */
  canChangeOwner?: boolean;
  /** Whether this backend can create a symlink (SFTP-backed or local Unix). */
  canCreateSymlink?: boolean;
  onNavigate: (entry: FileEntry) => void;
  onContextAction: (entry: FileEntry, action: string) => void;
  onPaste: () => void;
  hasClipboard: boolean;
  /** Only provided in local mode for directory entries. */
  onShareVia?: (path: string, protocol: "http" | "ftp" | "tftp") => void;
  testIdPrefix: string;
  /** The host's own rows, first in the menu (a pane's "Copy to <other pane>"). */
  leading?: React.ReactNode;
  /** The host's own rows, last in the menu (a pane's "New folder"). */
  trailing?: React.ReactNode;
  /** Rows this host leaves out (#9598). */
  omit?: readonly FileMenuOmittable[];
  /** How many items Delete removes (the selection the row is in); 1 by default. */
  count?: number;
  /** Why Rename is off besides a blocked change, e.g. a multi-item selection. */
  renameDisabledReason?: string | null;
}) {
  const shown = (row: FileMenuOmittable) => !omit.includes(row);
  // While the session's agent reconnects, the actions it refuses are disabled
  // and the menu's first line says why (#7346).
  const changesBlocked = useAgentChangesBlocked();
  // Off rows say why (#9023): the agent reconnecting for a change, the
  // undecodable name for an action that addresses the entry by text.
  const changesReason = useChangesUnavailableReason();
  // A name that is not valid UTF-8 is shown lossily, so every action that
  // addresses the entry by text is disabled and the first line says why
  // (#7735); the rest act on it by its raw bytes (#7824, #7842).
  const blocked = (action: string) => undecodableBlocks(entry, action);
  const offFor = (action: string) => (blocked(action) ? undecodableNameExplanation(entry) : null);
  const offForChange = (action?: string) => changesReason ?? (action ? offFor(action) : null);
  // The rename field opens once the menu has closed, so the menu's focus
  // return never ends it (#7908).
  const runAfterMenuClose = useRunAfterMenuClose();
  // "Share via …" switches to the Services sidebar, which is always available
  // since Services graduated from the experimental switch (#5858).
  return (
    <>
      <AgentReconnectingMenuNote blocked={changesBlocked} />
      <UndecodableNameMenuNote entry={entry} />
      {leading}
      {entry.isDirectory && (
        <MenuItem
          disabledReason={offFor("open")}
          onSelect={() => onNavigate(entry)}
          data-testid={`${testIdPrefix}-open`}
        >
          <FolderOpen size={ICON_SIZE.sm} /> Open
        </MenuItem>
      )}
      {entry.isDirectory && onShareVia && (
        <>
          <MenuSeparator />
          <MenuItem
            disabledReason={offFor("share")}
            onSelect={() => onShareVia(entry.path, "http")}
            data-testid={`${testIdPrefix}-share-http`}
          >
            <SERVICE_KIND_ICONS.http size={ICON_SIZE.sm} /> Share this folder in a browser…
          </MenuItem>
          <MenuItem
            disabledReason={offFor("share")}
            onSelect={() => onShareVia(entry.path, "ftp")}
            data-testid={`${testIdPrefix}-share-ftp`}
          >
            <SERVICE_KIND_ICONS.ftp size={ICON_SIZE.sm} /> Share this folder by FTP…
          </MenuItem>
          <MenuItem
            disabledReason={offFor("share")}
            onSelect={() => onShareVia(entry.path, "tftp")}
            data-testid={`${testIdPrefix}-share-tftp`}
          >
            <SERVICE_KIND_ICONS.tftp size={ICON_SIZE.sm} /> Share this folder by TFTP…
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {entry.isDirectory && (local || onShareVia) && (
        <>
          <ShowInFileManagerItem
            entry={entry}
            local
            onSelect={() => onContextAction(entry, "openInExplorer")}
            testIdPrefix={testIdPrefix}
          />
          {vscodeAvailable && (
            <MenuItem
              disabledReason={offFor("openFolderVscode")}
              onSelect={() => onContextAction(entry, "openFolderVscode")}
              data-testid={`${testIdPrefix}-open-folder-vscode`}
            >
              <CodeXml size={ICON_SIZE.sm} /> Open folder in VS Code
            </MenuItem>
          )}
          {/* No empty group before the clipboard's separator when a host
              leaves out the rows between (#9598). */}
          {(shown("openTerminalHere") || shown("download")) && <MenuSeparator />}
        </>
      )}
      {entry.isDirectory && shown("openTerminalHere") && (
        <OpenTerminalHereMenuItem
          path={entry.path}
          disabledReason={offFor("openTerminalHere")}
          testIdPrefix={testIdPrefix}
        />
      )}
      {/* A file opens Save as; a folder asks for a target folder (#8801). A
          local entry is already on this computer, so it is saved as a copy,
          in the editor's words (#8933). */}
      {shown("download") && (
        <MenuItem
          disabledReason={offFor("download")}
          onSelect={() => onContextAction(entry, "download")}
          data-testid={`${testIdPrefix}-download`}
        >
          <Download size={ICON_SIZE.sm} /> {local ? "Save a copy…" : "Download…"}
        </MenuItem>
      )}
      {!entry.isDirectory && (
        <MenuItem
          disabledReason={offFor("edit")}
          onSelect={() => onContextAction(entry, "edit")}
          data-testid={`${testIdPrefix}-edit`}
        >
          <FileEdit size={ICON_SIZE.sm} /> Edit
        </MenuItem>
      )}
      {!entry.isDirectory && vscodeAvailable && (
        <MenuItem
          disabledReason={offFor("vscode")}
          onSelect={() => onContextAction(entry, "vscode")}
          data-testid={`${testIdPrefix}-vscode`}
        >
          <CodeXml size={ICON_SIZE.sm} /> Open in VS Code
        </MenuItem>
      )}
      {/* A local file is opened with its app from its folder (#8933): the
          folder rows' item, worded for the platform, shared with the
          transfer panes (#8998). */}
      {!entry.isDirectory && (
        <ShowInFileManagerItem
          entry={entry}
          local={local}
          onSelect={() => onContextAction(entry, "openInExplorer")}
          testIdPrefix={testIdPrefix}
        />
      )}
      <MenuSeparator />
      {shown("clipboard") && (
        <>
          <MenuItem
            disabledReason={offFor("copy")}
            onSelect={() => onContextAction(entry, "copy")}
            shortcut={fileListShortcut("copy")}
            data-testid={`${testIdPrefix}-copy`}
          >
            <Copy size={ICON_SIZE.sm} /> Copy
          </MenuItem>
          <MenuItem
            disabledReason={offForChange("cut")}
            onSelect={() => onContextAction(entry, "cut")}
            shortcut={fileListShortcut("cut")}
            data-testid={`${testIdPrefix}-cut`}
          >
            <Scissors size={ICON_SIZE.sm} /> Cut
          </MenuItem>
        </>
      )}
      {/* Paste shows only when there is something to paste (#8933), as a
          context menu hides what it cannot do: the menu stays short enough
          to show Delete at 800x600. */}
      {shown("clipboard") && hasClipboard && (
        <MenuItem
          disabledReason={changesReason}
          onSelect={onPaste}
          shortcut={fileListShortcut("paste")}
          data-testid={`${testIdPrefix}-paste`}
        >
          <ClipboardPaste size={ICON_SIZE.sm} /> Paste
        </MenuItem>
      )}
      {shown("moveTo") && (
        <MenuItem
          disabledReason={offForChange("moveTo")}
          onSelect={() => onContextAction(entry, "moveTo")}
          data-testid={`${testIdPrefix}-move-to`}
        >
          <FolderInput size={ICON_SIZE.sm} /> Move to…
        </MenuItem>
      )}
      {shown("copyTo") && (
        <MenuItem
          disabledReason={offForChange("copyTo")}
          onSelect={() => onContextAction(entry, "copyTo")}
          data-testid={`${testIdPrefix}-copy-to`}
        >
          <MEANING_ICONS.duplicate size={ICON_SIZE.sm} /> Copy to…
        </MenuItem>
      )}
      {/* Copy name and Copy path share one row (#8933), so the menu fits the
          minimum window with Delete in view; the transfer panes draw the
          same row (#8998). */}
      <FileCopyTextSubmenu
        entry={entry}
        onCopyName={() => onContextAction(entry, "copyName")}
        onCopyPath={() => onContextAction(entry, "copyPath")}
        testIdPrefix={testIdPrefix}
      />
      <MenuSeparator />
      <MenuItem
        disabledReason={offForChange("rename") ?? renameDisabledReason}
        onSelect={() => runAfterMenuClose(() => onContextAction(entry, "rename"))}
        shortcut={localKeyShortcut("fileList", "rename")}
        data-testid={`${testIdPrefix}-rename`}
      >
        <Pencil size={ICON_SIZE.sm} /> Rename
      </MenuItem>
      {canChangePermissions && (
        <MenuItem
          disabledReason={offForChange("permissions")}
          onSelect={() => onContextAction(entry, "permissions")}
          // The row itself never shows the mode (#8112): it would cover the
          // name and the Size column. Its menu item names the current mode.
          hint={
            entry.permissions ? (
              <span
                className="file-browser__permissions"
                data-testid={`${testIdPrefix}-permissions-mode`}
              >
                {entry.permissions}
              </span>
            ) : undefined
          }
          data-testid={`${testIdPrefix}-permissions`}
        >
          <KeyRound size={ICON_SIZE.sm} /> Change permissions
        </MenuItem>
      )}
      {canChangeOwner && (
        <MenuItem
          disabledReason={offForChange("owner")}
          onSelect={() => onContextAction(entry, "owner")}
          data-testid={`${testIdPrefix}-owner`}
        >
          <UserCog size={ICON_SIZE.sm} /> Change owner
        </MenuItem>
      )}
      {canCreateSymlink && (
        <MenuItem
          disabledReason={offForChange("symlink")}
          onSelect={() => onContextAction(entry, "symlink")}
          data-testid={`${testIdPrefix}-symlink`}
        >
          <Link2 size={ICON_SIZE.sm} /> Create symlink…
        </MenuItem>
      )}
      <DeleteMenuItems
        local={local}
        count={count}
        disabledReason={offForChange("delete")}
        onDelete={() => onContextAction(entry, "delete")}
        onDeletePermanently={() => onContextAction(entry, "deletePermanently")}
        testIdPrefix={testIdPrefix}
      />
      {trailing}
    </>
  );
}

/**
 * Context menu items shown when multiple files are selected.
 */
export function MultiSelectMenuItems({
  count,
  onAction,
  onPaste,
  hasClipboard,
  local = false,
}: {
  count: number;
  /** The selection is on this computer: Delete moves it to the Trash (#8802). */
  local?: boolean;
  onAction: (action: string) => void;
  onPaste: () => void;
  hasClipboard: boolean;
}) {
  const changesBlocked = useAgentChangesBlocked();
  const changesReason = useChangesUnavailableReason();
  return (
    <>
      <AgentReconnectingMenuNote blocked={changesBlocked} />
      <MenuItem
        onSelect={() => onAction("copy")}
        shortcut={fileListShortcut("copy")}
        data-testid="multi-select-copy"
      >
        <Copy size={ICON_SIZE.sm} /> Copy ({count} items)
      </MenuItem>
      <MenuItem
        disabledReason={changesReason}
        onSelect={() => onAction("cut")}
        shortcut={fileListShortcut("cut")}
        data-testid="multi-select-cut"
      >
        <Scissors size={ICON_SIZE.sm} /> Cut ({count} items)
      </MenuItem>
      <MenuItem
        disabled={!hasClipboard}
        disabledReason={changesReason}
        onSelect={onPaste}
        shortcut={fileListShortcut("paste")}
        data-testid="multi-select-paste"
      >
        <ClipboardPaste size={ICON_SIZE.sm} /> Paste
      </MenuItem>
      <MenuItem
        disabledReason={changesReason}
        onSelect={() => onAction("moveTo")}
        data-testid="multi-select-move-to"
      >
        <FolderInput size={ICON_SIZE.sm} /> Move to… ({count} items)
      </MenuItem>
      <MenuItem
        disabledReason={changesReason}
        onSelect={() => onAction("copyTo")}
        data-testid="multi-select-copy-to"
      >
        <MEANING_ICONS.duplicate size={ICON_SIZE.sm} /> Copy to… ({count} items)
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => onAction("download")} data-testid="multi-select-download">
        <Download size={ICON_SIZE.sm} /> {local ? "Save a copy…" : "Download…"} ({count} items)
      </MenuItem>
      <MenuSeparator />
      <DeleteMenuItems
        local={local}
        count={count}
        disabledReason={changesReason}
        onDelete={() => onAction("delete")}
        onDeletePermanently={() => onAction("deletePermanently")}
        testIdPrefix="multi-select"
      />
    </>
  );
}

/**
 * The drop overlay's words (#8801): a drop always lands in the current folder
 * (not the hovered row), so the overlay names that folder, and the host for a
 * session: "Drop to upload to releases on Build Box".
 */
export function FileDropOverlayLabel({
  mode,
  currentPath,
  host,
}: {
  mode: "local" | "session" | "none";
  currentPath: string;
  host: string | null;
}) {
  const shown = displayAddress(currentPath);
  const folder = <strong>{getBasename(shown) || shown}</strong>;
  if (mode === "local") return <span>Drop to copy to {folder}</span>;
  return (
    <span>
      Drop to upload to {folder}
      {host && (
        <>
          {" "}
          on <strong>{host}</strong>
        </>
      )}
    </span>
  );
}

/**
 * The OS-drop overlay over a file list while files dragged in from Finder or
 * Explorer hover it, one for the File browser and the Transfer panes (#8999).
 * It names where a drop lands (`dropDir`, the folder row under the pointer,
 * #8932, else `currentPath`) or, while changes are unavailable (`refusal`,
 * #8997), says why with the drag chip's refused look.
 */
export function FileDropOverlay({
  refusal,
  dropDir,
  mode,
  currentPath,
  host,
  testId,
}: {
  refusal: string | null;
  dropDir: string | null;
  mode: "local" | "session" | "none";
  currentPath: string;
  host: string | null;
  testId: string;
}) {
  if (refusal) {
    return (
      <div
        className="file-browser__drag-overlay file-browser__drag-overlay--refused"
        data-testid={testId}
        data-refused="true"
      >
        <FileDropRefusal hint={refusal} testId={`${testId}-refusal`} />
      </div>
    );
  }
  return (
    <div
      className={`file-browser__drag-overlay${dropDir ? " file-browser__drag-overlay--folder" : ""}`}
      data-testid={testId}
      data-drop-dir={dropDir ?? undefined}
    >
      <Upload size={ICON_SIZE.xl} />
      <FileDropOverlayLabel mode={mode} currentPath={dropDir ?? currentPath} host={host} />
    </div>
  );
}

export { fileRowAccessibleName };

function FileRow({
  entry,
  vscodeAvailable,
  canChangePermissions,
  canChangeOwner,
  canCreateSymlink,
  onNavigate,
  onContextAction,
  onPaste,
  hasClipboard,
  isSelected,
  onClick,
  onContextMenu,
  selectedCount,
  onMultiContextAction,
  onShareVia,
  current,
  rowRef,
  top,
  dragEntries,
  columns,
  query,
  local,
}: FileRowProps) {
  // A name that is not valid UTF-8 cannot be addressed, so it never drags
  // (#7735); the move it would start would be refused anyway.
  const undecodable = isUndecodableEntry(entry);
  const menuItemProps = {
    entry,
    local,
    vscodeAvailable,
    canChangePermissions,
    canChangeOwner,
    canCreateSymlink,
    onNavigate,
    onContextAction,
    onPaste,
    hasClipboard,
    onShareVia,
  };
  const showMultiSelect = isSelected && selectedCount > 1;

  return (
    <FileListRow
      entry={entry}
      top={top}
      selected={isSelected}
      current={current}
      rowRef={rowRef}
      testId={`file-row-${entry.name}`}
      ariaLabel={fileRowAccessibleName(entry)}
      ariaKeyShortcuts={
        isMac()
          ? "Space Enter F2 Backspace Delete Meta+Backspace Shift+Delete Meta+Alt+Backspace Meta+C Meta+X Meta+V Shift+F10"
          : "Space Enter F2 Backspace Delete Shift+Delete Control+Alt+Backspace Control+C Control+X Control+V Shift+F10"
      }
      className="file-browser__row-wrapper"
      optionClassName="file-browser__row"
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDoubleClick={() => {
        // Directories and symlinks are followed; other files open for edit,
        // except a file whose name says it is binary (#8661): that goes to the
        // system (shown in its folder, or offered as a download), never into
        // the text editor.
        if (refuseUndecodable([entry], "open")) return;
        if (entry.isDirectory || entry.isSymlink) {
          onNavigate(entry);
        } else if (hasBinaryExtension(entry.name)) {
          onContextAction(entry, "openBinary");
        } else {
          onContextAction(entry, "edit");
        }
      }}
      dragEntries={dragEntries}
      dragDisabled={undecodable}
      menuItems={(menu) =>
        menu === "context" && showMultiSelect ? (
          <MultiSelectMenuItems
            count={selectedCount}
            local={local}
            onAction={onMultiContextAction}
            onPaste={onPaste}
            hasClipboard={hasClipboard}
          />
        ) : menu === "context" ? (
          <FileMenuItems {...menuItemProps} testIdPrefix="context-file" />
        ) : (
          <FileMenuItems {...menuItemProps} testIdPrefix="file-menu" />
        )
      }
      menuLabel="File actions"
      menuTestId={`file-row-menu-${entry.name}`}
    >
      <FileRowCells entry={entry} columns={columns} query={query} />
    </FileListRow>
  );
}

/**
 * Sync file browser mode and content based on the active terminal tab.
 */
function useFileBrowserSync() {
  const tabCwds = useAppStore((s) => s.tabCwds);
  const sidebarView = useAppStore((s) => s.sidebarView);
  const setFileBrowserMode = useAppStore((s) => s.setFileBrowserMode);
  const navigateLocal = useAppStore((s) => s.navigateLocal);
  const navigateSession = useAppStore((s) => s.navigateSession);
  const setSessionFileBrowserId = useAppStore((s) => s.setSessionFileBrowserId);
  const sessionFileBrowserId = useAppStore((s) => s.sessionFileBrowserId);
  // The file-browser view (active pane, per-pane cwd) is sourced from the
  // authoritative `file-browser` projection region (#2283).
  const projectedFileBrowsers = useProjectedFileBrowsers();
  const localCurrentPath = projectedFileBrowsers.local.path;
  const sessionCurrentPath = projectedFileBrowsers.session.path;
  const fileBrowserMode = projectedFileBrowsers.mode;
  const { remoteAgents } = useProjectedAgents();
  const globalFileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;

  // Derive mode from active tab
  const activeTab = useAppStore((s) => getActiveTab(s));
  const activeTabId = activeTab?.id ?? null;
  const activeTabConnectionType = activeTab?.connectionType ?? null;
  const activeTabContentType = activeTab?.contentType ?? null;
  const activeTabConfig = activeTab?.config ?? undefined;

  const connectionTypes = useAppStore((s) => s.connectionTypes);

  // Determine if the active tab's connection type supports file browsing
  const typeSupportsFileBrowser = (typeId: string, types: ConnectionTypeInfo[]): boolean => {
    const info = types.find((ct) => ct.typeId === typeId);
    return info?.capabilities.fileBrowser ?? false;
  };

  const fileBrowserEnabled =
    activeTabConnectionType && typeSupportsFileBrowser(activeTabConnectionType, connectionTypes)
      ? resolveFeatureEnabled(activeTabConfig, "enableFileBrowser", globalFileBrowserEnabled)
      : activeTabConnectionType === "local";

  const activeTabEditorMeta = activeTab?.editorMeta ?? null;
  // A remote-desktop tab's side-channel browser, once "Browse remote files"
  // opened it (#4193).
  const remoteDesktopSource = useRemoteDesktopBrowseStore((s) =>
    activeTabId ? (s.sources[activeTabId] ?? null) : null
  );
  const remoteDesktopSessionId = remoteDesktopSource?.sessionId ?? null;
  // The tab's file route, for the empty state's "Browse remote files" (#9288).
  const remoteDesktopRoute = useRemoteDesktopFileRouteStore((s) =>
    remoteDesktopFileRoute(s.routes, activeTabId)
  );

  // Extract the WSL distro name (if any) from the active tab's shell type
  const activeTabConfigForShell = activeTab?.config;
  const activeTabShellType = isLocalConnectionConfig(activeTabConfigForShell)
    ? (activeTabConfigForShell.config.shell ?? activeTabConfigForShell.config.shellType ?? null)
    : null;
  const wslDistro = isWslConnectionConfig(activeTabConfigForShell)
    ? (activeTabConfigForShell.config.distribution ?? null)
    : activeTabShellType
      ? getWslDistroName(activeTabShellType)
      : null;

  useEffect(() => {
    if (!activeTab || activeTabContentType === "settings") {
      setFileBrowserMode("none");
      return;
    }
    if (activeTabContentType === "editor") {
      // Editor tabs: derive mode from the transport the tab was opened with. A
      // remote tab is session-backed (SSH since the convergence #2422, plus FTP /
      // Docker / agent); a local tab browses the local disk.
      if (activeTabEditorMeta?.sessionBrowser) {
        setSessionFileBrowserId(activeTabEditorMeta.sessionBrowser.sessionId);
        setFileBrowserMode("session");
      } else {
        setFileBrowserMode("local");
      }
      return;
    }
    if (activeTabContentType === "remote-desktop") {
      // A VNC tab browses its session's file side channel once the user asked
      // for it ("Browse remote files", #4193); the backend serves the
      // graphical session id through the session layer.
      if (remoteDesktopSessionId) {
        setSessionFileBrowserId(remoteDesktopSessionId);
        setFileBrowserMode("session");
      } else {
        setFileBrowserMode("none");
      }
      return;
    }
    if (activeTabConnectionType === "local" || activeTabConnectionType === "wsl") {
      setFileBrowserMode("local");
    } else if (activeTabConnectionType === "remote-session") {
      // Remote agent sessions: check if the agent's connection type supports file browsing
      const agentId = readConfigString(activeTab.config, "agentId");
      const sessionType = readConfigString(activeTab.config, "sessionType") ?? "local";
      if (agentId) {
        const agent = remoteAgents.find((a) => a.id === agentId);
        const agentConnectionTypes = agent?.capabilities?.connectionTypes ?? [];
        // Alias-aware: an agent shell tab says `shell`, the registry `local`.
        const agentTypeInfo = findAgentConnectionType(agentConnectionTypes, sessionType);
        const agentSupportsFileBrowser = agentTypeInfo?.capabilities?.fileBrowser ?? false;
        if (
          agentSupportsFileBrowser &&
          globalFileBrowserEnabled &&
          agentFeatureEnabled(agent, "fileBrowser")
        ) {
          setSessionFileBrowserId(activeTab.sessionId);
          setFileBrowserMode("session");
        } else {
          setSessionFileBrowserId(null);
          setFileBrowserMode("none");
        }
      } else {
        setFileBrowserMode("none");
      }
    } else if (
      activeTabConnectionType &&
      typeSupportsFileBrowser(activeTabConnectionType, connectionTypes)
    ) {
      if (!fileBrowserEnabled) {
        setSessionFileBrowserId(null);
        setFileBrowserMode("none");
      } else if (activeTab.sessionId) {
        // Every file-browser-capable type dispatches through the session layer:
        // SessionManager keys sessions by id and routes file ops via
        // ConnectionType::file_browser(), so this works for any backend that
        // implements the trait (#1335). Since the SFTP convergence (#2421) this
        // includes SSH — its SFTP-backed session drives the dedicated transfer
        // channel + VS Code remote open through useSessionFileSystem, retiring the
        // separate SftpManager/sftp_* browser path (the sftpSessionId model is
        // removed in #2422).
        setSessionFileBrowserId(activeTab.sessionId);
        setFileBrowserMode("session");
      } else {
        // Session not established yet (still connecting) — this effect re-runs
        // once the tab receives its session id.
        setSessionFileBrowserId(null);
        setFileBrowserMode("none");
      }
    } else {
      setFileBrowserMode("none");
    }
  }, [
    fileBrowserEnabled,
    activeTab,
    activeTabId,
    activeTabConnectionType,
    activeTabContentType,
    activeTabEditorMeta,
    setFileBrowserMode,
    setSessionFileBrowserId,
    connectionTypes,
    remoteAgents,
    globalFileBrowserEnabled,
    remoteDesktopSessionId,
  ]);

  // Open a remote-desktop side channel at the folder Browse / Reveal asked for
  // (#4193), again on every open and when its tab becomes active.
  const remoteDesktopDir = remoteDesktopSource?.dir ?? null;
  const remoteDesktopOpenCount = remoteDesktopSource?.openCount ?? 0;
  useEffect(() => {
    if (sidebarView !== "files" || !remoteDesktopSessionId || !remoteDesktopDir) return;
    navigateSession(remoteDesktopSessionId, remoteDesktopDir);
  }, [
    sidebarView,
    remoteDesktopSessionId,
    remoteDesktopDir,
    remoteDesktopOpenCount,
    navigateSession,
  ]);

  // Auto-navigate on tab switch or CWD change
  const cwd = activeTabId ? tabCwds[activeTabId] : undefined;
  // A terminal folder link's reveal request wins over the cwd while the tab's
  // cwd stays the same (#8872).
  const revealRequest = useFileBrowserRevealStore((s) => s.request);
  const reveal = activeFileBrowserReveal(revealRequest, activeTabId, cwd ?? null);
  const revealPath = reveal?.path ?? null;
  const revealSeq = reveal?.seq ?? 0;
  useEffect(() => {
    if (sidebarView !== "files") return;

    // Editor tabs: navigate to the file's parent directory. A remote editor tab
    // is session-backed and navigates through the session-mode effects below; only
    // a local editor tab drives the local pane here. The tab's Reveal in file
    // browser (#9234) opens a remote file's folder in its session's pane too.
    if (activeTabContentType === "editor" && activeTabEditorMeta) {
      if (!activeTabEditorMeta.isRemote) {
        navigateLocal(revealPath ?? parentDir(activeTabEditorMeta.filePath));
      } else if (revealPath !== null && activeTabEditorMeta.sessionBrowser) {
        navigateSession(activeTabEditorMeta.sessionBrowser.sessionId, revealPath);
      }
      return;
    }

    const currentMode = currentFileBrowsersView().mode;
    if (revealPath !== null) {
      if (currentMode === "local") navigateLocal(revealPath);
      else if (currentMode === "session" && sessionFileBrowserId) {
        navigateSession(sessionFileBrowserId, revealPath);
      }
      return;
    }
    if (currentMode === "local") {
      if (cwd) {
        navigateLocal(wslDistro ? wslToWindowsPath(cwd, wslDistro) : cwd);
      } else if (wslDistro) {
        navigateLocal(wslToWindowsPath("/", wslDistro));
      } else {
        getHomeDir()
          .then((home) => navigateLocal(home))
          .catch(() => navigateLocal("/"));
      }
    } else if (currentMode === "session" && sessionFileBrowserId && cwd) {
      navigateSession(sessionFileBrowserId, cwd);
    }
  }, [
    activeTabId,
    cwd,
    wslDistro,
    sidebarView,
    activeTabContentType,
    activeTabEditorMeta,
    navigateLocal,
    navigateSession,
    sessionFileBrowserId,
    revealPath,
    revealSeq,
  ]);

  // Auto-navigate when entering local mode with no entries loaded yet.
  // Shells that don't send OSC 7 (e.g., bash) leave cwd undefined,
  // so we fall back to the user's home directory (or WSL root for WSL tabs).
  useEffect(() => {
    if (fileBrowserMode !== "local") return;
    const localFileEntries = currentFileBrowsersView().local.entries;
    if (localFileEntries.length > 0) return; // Already loaded

    if (revealPath !== null) {
      navigateLocal(revealPath);
    } else if (cwd) {
      navigateLocal(wslDistro ? wslToWindowsPath(cwd, wslDistro) : cwd);
    } else if (wslDistro) {
      navigateLocal(wslToWindowsPath("/", wslDistro));
    } else {
      getHomeDir()
        .then((home) => navigateLocal(home))
        .catch(() => navigateLocal("/"));
    }
  }, [fileBrowserMode, navigateLocal, cwd, wslDistro, revealPath]);

  // Auto-navigate when entering session mode with no entries loaded yet — or
  // when the shared session pane still shows another session's directory. The
  // pane is one view across sessions, so after switching to a session that never
  // reports a cwd (an SFTP-only or FTP host has no shell, hence no OSC 7) its
  // leftover entries must not count as "already loaded": they belong to the
  // previous session, and browsing, refreshing or uploading would act on that
  // session's path in this one.
  useEffect(() => {
    if (fileBrowserMode !== "session" || !sessionFileBrowserId) return;
    // A remote-desktop side channel opens at its own folder (effect above).
    if (remoteDesktopSessionId) return;
    const sessionFileEntries = currentFileBrowsersView().session.entries;
    if (sessionFileEntries.length > 0 && !sessionPaneShowsOtherSession(sessionFileBrowserId)) {
      return; // Already loaded for this session
    }
    // Fall back to "~" so the agent resolves the home directory instead of "/".
    navigateSession(sessionFileBrowserId, revealPath ?? cwd ?? "~");
  }, [
    fileBrowserMode,
    sessionFileBrowserId,
    navigateSession,
    cwd,
    remoteDesktopSessionId,
    revealPath,
  ]);

  // (Removed in #2421 / #2422) The SSH-specific standalone SFTP browser and its
  // auto-connect effect. SSH now browses through the session layer (mode
  // "session") like every other remote type, and the legacy `sftpSessionId` store
  // model has been retired.

  // The folder "Go to the terminal's folder" opens in the current pane, or
  // `null` when the terminal's folder is not known there (#8929): a local or
  // WSL pane takes the shell's OSC 7 folder (a WSL one in Windows form); a
  // session pane (SSH, Docker, FTP, agent) takes it as is, like the auto-follow
  // effect above.
  const cwdTarget =
    !cwd || activeTabContentType === "editor" || activeTabContentType === "remote-desktop"
      ? null
      : fileBrowserMode === "local"
        ? wslDistro
          ? wslToWindowsPath(cwd, wslDistro)
          : cwd
        : fileBrowserMode === "session" && sessionFileBrowserId
          ? cwd
          : null;

  // Why the terminal's folder is unknown, shown beside the disabled entry.
  const cwdUnavailable =
    cwdTarget !== null
      ? null
      : activeTabContentType === "editor" ||
          activeTabContentType === "remote-desktop" ||
          !activeTab?.sessionId
        ? "no active terminal"
        : "the terminal hasn't reported its folder";

  // Callback to jump the file browser back to the terminal's current CWD.
  const navigateToCwd = useCallback(() => {
    if (cwdTarget === null) return;
    if (fileBrowserMode === "local") {
      navigateLocal(cwdTarget);
    } else if (fileBrowserMode === "session" && sessionFileBrowserId) {
      navigateSession(sessionFileBrowserId, cwdTarget);
    }
  }, [cwdTarget, fileBrowserMode, sessionFileBrowserId, navigateLocal, navigateSession]);

  // Callback to send "cd <current-file-browser-path>" to the active terminal.
  const cdToCurrentPath = useCallback(async () => {
    const sessionId = activeTab?.sessionId ?? null;
    if (!sessionId) return;
    const fileBrowserMode = currentFileBrowsersView().mode;

    let path: string;
    if (fileBrowserMode === "local") {
      // Convert Windows-style WSL paths back to Linux paths for the WSL terminal
      path = wslDistro ? windowsToWslPath(localCurrentPath) : localCurrentPath;
    } else if (fileBrowserMode === "session") {
      path = sessionCurrentPath;
    } else {
      return;
    }

    // Build the cd command with appropriate quoting
    /* eslint-disable copy/copy-style -- shell quoting for the cd command, not copy */
    const cdCmd = /^[A-Za-z]:/.test(path)
      ? `cd "${path.replace(/"/g, '\\"')}"` // Windows path: double quotes
      : `cd -- '${path.replace(/'/g, "'\\''")}'`; // Unix path: single quotes
    /* eslint-enable copy/copy-style */
    await sendInputDetached(sessionId, cdCmd + "\n", "cd to browsed folder");
  }, [activeTab?.sessionId, localCurrentPath, sessionCurrentPath, wslDistro]);

  const canCd =
    !!activeTab?.sessionId && fileBrowserMode !== "none" && activeTab?.contentType !== "editor";

  // Why there is no browser while the mode is "none" (#5299).
  const placeholder = useMemo(() => {
    const agentId = activeTab ? readConfigString(activeTab.config, "agentId") : undefined;
    const agent = agentId ? remoteAgents.find((a) => a.id === agentId) : undefined;
    const agentTypeInfo = agent
      ? findAgentConnectionType(
          agent.capabilities?.connectionTypes ?? [],
          (activeTab && readConfigString(activeTab.config, "sessionType")) ?? "local"
        )
      : undefined;
    return resolveFileBrowserPlaceholder({
      hasActiveTab: !!activeTab,
      contentType: activeTabContentType,
      connectionType: activeTabConnectionType,
      sessionId: activeTab?.sessionId ?? null,
      fileBrowserEnabled:
        activeTabConnectionType === "remote-session"
          ? globalFileBrowserEnabled
          : !!fileBrowserEnabled,
      connectionTypes,
      agentTypeInfo,
      agentId: agent?.id,
      agentFileBrowserEnabled: agentFeatureEnabled(agent, "fileBrowser"),
      remoteDesktopRoute: remoteDesktopRoute?.files ?? null,
    });
  }, [
    remoteDesktopRoute,
    activeTab,
    activeTabContentType,
    activeTabConnectionType,
    remoteAgents,
    globalFileBrowserEnabled,
    fileBrowserEnabled,
    connectionTypes,
  ]);

  // "Browse remote files" from the empty state: the same call as the toolbar's
  // Files popover, on the tab's own session (#9288).
  const remoteRouteSessionId = remoteDesktopRoute?.sessionId ?? null;
  const browseRemoteFiles = useCallback(() => {
    if (!activeTabId || !remoteRouteSessionId) return;
    void openRemoteDesktopBrowser(activeTabId, remoteRouteSessionId);
  }, [activeTabId, remoteRouteSessionId]);

  return {
    navigateToCwd,
    cwdTarget,
    cwdUnavailable,
    cdToCurrentPath,
    canCd,
    placeholder,
    reveal,
    browseRemoteFiles,
  };
}

/** Props for {@link FileBrowserStatusIcon}. */
interface FileBrowserStatusIconProps {
  placeholder: FileBrowserStatusPlaceholder;
}

/** The icon of a status placeholder: the transfer view's own, else "no browser". */
function FileBrowserStatusIcon({ placeholder }: FileBrowserStatusIconProps) {
  if (placeholder.kind === "transfer-view") return <Columns2 size={ICON_SIZE.md} aria-hidden />;
  if (placeholder.kind === "remote-files-ready") {
    return <FolderOpen size={ICON_SIZE.md} aria-hidden />;
  }
  return <MonitorOff size={ICON_SIZE.md} aria-hidden />;
}

export function FileBrowser() {
  const {
    navigateToCwd,
    cwdTarget,
    cwdUnavailable,
    cdToCurrentPath,
    canCd,
    placeholder,
    reveal,
    browseRemoteFiles,
  } = useFileBrowserSync();
  // The refresh spinner is static under reduced motion (#4039); the refresh
  // button then carries a steady "Refreshing…" label instead.
  const reducedMotion = usePrefersReducedMotion();
  // The agent-off placeholder's Edit agent opens the agent's settings (#9472).
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);

  const {
    fileEntries,
    currentPath,
    isConnected,
    isLoading,
    error,
    navigateTo,
    navigateUp,
    refresh,
    dismissError,
    downloadEntryTo,
    uploadFile,
    uploadFileFromPath,
    createDirectory,
    createFile,
    deleteEntry,
    renameEntry,
    setPermissions,
    supportsPermissions,
    setOwner,
    createSymlink,
    supportsOwner,
    supportsSymlink,
    supportsDragOut,
    transferQueueCapable,
    openInVscode,
    copyEntry,
    cutEntry,
    pasteEntry,
    history,
    mode,
  } = useFileBrowser();

  const containerRef = useRef<HTMLDivElement | null>(null);
  // The browser's own width decides whether a column header is hidden (the
  // CSS container queries), and so whether the "…" menu offers "Sort by".
  const [observeBrowserWidth, browserWidth] = useElementWidth<HTMLDivElement>();
  const setContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      observeBrowserWidth(node);
    },
    [observeBrowserWidth]
  );
  const pathBarRef = useRef<FileBrowserPathBarHandle>(null);

  // Cmd/Ctrl+L anywhere in the focused browser edits the path (#5540).
  const handleEditPathShortcut = useCallback((e: React.KeyboardEvent) => {
    if (!isEditPathShortcut(e)) return;
    e.preventDefault();
    pathBarRef.current?.startEditing();
  }, []);

  // Auto-refresh the local listing when its directory changes on disk under
  // another process (#1626). Event-driven via the backend directory watcher;
  // local transport only (remote external-change detection is #1627). The
  // toolbar Refresh button stays as a manual backstop.
  useLocalDirWatch(mode === "local", mode === "local" ? currentPath : null, refresh);

  // A failed file operation reads as what failed and why, with the server's
  // own words on the detail line (#6592). A vanished file offers Refresh.
  const showFileOpFailure = useCallback(
    (action: string, name: string, err: unknown) => {
      const failure = describeFileOpFailure(action, name, err);
      frontendLog(
        "file_browser",
        `${action} "${name}" failed (${failure.kind}): ${failure.detail}`
      );
      toast.error(failure.title, {
        description: hasSeparateDetail(failure) ? failure.detail : undefined,
        action:
          failure.kind === "not_found"
            ? { label: "Refresh", onClick: refresh, testId: "file-op-error-refresh" }
            : undefined,
      });
    },
    [refresh]
  );

  const vscodeAvailable = useAppStore((s) => s.vscodeAvailable);
  // The copy-cut clipboard is sourced from the authoritative client-scoped
  // file-browser region (#2228).
  const fileClipboard = useProjectedFileBrowsers().clipboard;
  const openServerEditorTab = useAppStore((s) => s.openServerEditorTab);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  // The kind of entry whose inline name field is open (#8803), or `null`.
  const [newEntry, setNewEntry] = useState<FileNewEntryKind | null>(null);
  // The empty space's menu opens that field once it has closed: opened at
  // once, the menu's focus return would end it.
  const emptyMenu = useMenuAfterClose();
  const [permissionsTarget, setPermissionsTarget] = useState<FileEntry | null>(null);
  const [ownerTarget, setOwnerTarget] = useState<FileEntry | null>(null);
  const [symlinkTarget, setSymlinkTarget] = useState<FileEntry | null>(null);
  const [moveToRequest, setMoveToRequest] = useState<MoveToRequest | null>(null);
  const [sort, setSort] = useState<{ key: FileSortKey; dir: SortDirection }>({
    key: "name",
    dir: "asc",
  });
  const [filterQuery, setFilterQuery] = useState("");

  // Persisted show/hide toggle for hidden (dot-prefixed) entries.
  // Lives on the layout config so it survives restarts alongside the other
  // file-browser view prefs; default (absent) shows them (#7145).
  const showHiddenFiles = useAppStore((s) =>
    resolveShowHiddenFiles(s.layoutConfig.showHiddenFiles)
  );
  const updateLayoutConfig = useAppStore((s) => s.updateLayoutConfig);

  // Hidden filter first, then sort, then the text filter — shared with the
  // transfer view's panes (#6643); the single source of order for both the
  // rendered rows and keyboard navigation.
  const { visibleEntries, displayEntries, columns } = useFileListView(fileEntries, {
    showHidden: showHiddenFiles,
    sort,
    filterQuery,
  });
  // A session folder larger than one listing holds only its first pages
  // (#7747): filter, sort and count then cover only those, and say so (#7822).
  const sessionMore = useSessionListingMore(currentPath);
  const listingMore = mode === "session" ? sessionMore : null;
  // The search hides every row the folder lists (#8572): the one sidebar
  // no-results block shows under the field. A paged folder only holds its first
  // pages, so a miss there may sit further on and keeps its own state (#7822).
  // A search over a folder whose every row is hidden (or that emptied while it
  // was searched) is a search that matches nothing too, not "empty" (#8805).
  const nothingMatches = filterQuery !== "" && displayEntries.length === 0 && !listingMore;

  // The one file list (#7911), shared with the Transfer panes: virtualized
  // rows, roving keyboard focus, the tree selection, type-ahead and inline
  // rename. Its callbacks run on events, after the handlers below exist.
  const listedNames = useMemo(() => fileEntries.map((e) => e.name), [fileEntries]);
  // A folder on this computer follows its OS's naming rules (#8836).
  const nameTarget = nameTargetFor(mode === "local");
  const list = useFileList({
    entries: displayEntries,
    keyOf: entryAddress,
    onActivate: (entry) => activateEntry(entry),
    onNavigateUp: () => handleNavigateUp(),
    onRename: (entry, name) => handleRenameSubmit(entry, name),
    // The shared name rules (#8803), against every listed name: a hidden
    // entry's name is taken too.
    validateRename: (entry, name) =>
      entryNameError(name, listedNames, { current: entry.name, target: nameTarget }),
    onKey: (e, context) => handleEditKey(e, context),
  });
  const { listRef, virtualizer: rowVirtualizer, reset } = list;

  // A revealed file (#9234) is selected once its folder is listed: once per
  // request, so browsing back to the folder later selects nothing.
  const revealedSeq = useRef(0);
  const revealSelect = reveal?.select;
  const revealFolder = reveal?.path ?? null;
  const revealRequestSeq = reveal?.seq ?? 0;
  const revealEntry = list.reveal;
  useEffect(() => {
    if (revealSelect === undefined || revealFolder === null) return;
    if (revealedSeq.current === revealRequestSeq) return;
    if (normalizeDirPath(currentPath) !== normalizeDirPath(revealFolder)) return;
    revealedSeq.current = revealRequestSeq;
    revealEntry(revealSelect);
  }, [revealSelect, revealFolder, revealRequestSeq, currentPath, revealEntry]);
  const { selectedIds: selectedPaths, clearSelection } = list.selection;
  const startRename = list.rename.start;

  // Listen for VS Code edit-complete events (remote file re-upload)
  useEffect(() => {
    let cleanup: (() => void) | null = null;
    onVscodeEditComplete((event) => {
      showVscodeEditOutcome(event, { refresh, upload: vscodeEditUpload });
    })
      .then((fn) => {
        cleanup = fn;
      })
      .catch((err: unknown) => {
        frontendLog(
          "file_browser",
          `VS Code edit listener failed to register: ${errorMessage(err)}`
        );
      });
    return () => {
      if (cleanup) cleanup();
    };
  }, [refresh]);

  // Full reset when the listing changes underfoot (navigation): drop the
  // selection, return roving focus to the top, and clear any active filter.
  const resetNavState = useCallback(() => {
    reset();
    setFilterQuery("");
  }, [reset]);

  const handleNavigatePath = useCallback(
    (path: string) => {
      resetNavState();
      navigateTo(path);
    },
    [navigateTo, resetNavState]
  );

  const handleNavigate = useCallback(
    (entry: FileEntry) => {
      if (refuseUndecodable([entry], "open")) return;
      // A real directory (including a symlink-to-dir, which reports
      // isDirectory) is listed by its own path. A symlink whose target type is
      // unknown (e.g. FTP) is followed via its resolved target path.
      if (entry.isDirectory) {
        handleNavigatePath(entry.path);
      } else if (entry.isSymlink) {
        handleNavigatePath(resolveSymlinkTarget(entry));
      }
    },
    [handleNavigatePath]
  );

  const handleNavigateUp = useCallback(() => {
    resetNavState();
    navigateUp();
  }, [navigateUp, resetNavState]);

  // Back / Forward through the folders this browser showed (#7101): the
  // header buttons, Cmd+[ / Cmd+] (macOS) or Alt+Left / Alt+Right, and the
  // mouse's back / forward buttons, anywhere in the focused browser.
  const { goBack, goForward, rememberCurrentFolder } = history;
  const handleHistoryStep = useCallback(
    (direction: NavHistoryDirection) => {
      resetNavState();
      if (direction === "back") goBack();
      else goForward();
    },
    [goBack, goForward, resetNavState]
  );

  const sessionFileBrowserId = useAppStore((s) => s.sessionFileBrowserId);
  // Where a move or rename here runs, for its Undo (#9600).
  const undoPlace = useMemo(
    () => fileUndoPlace(mode, sessionFileBrowserId),
    [mode, sessionFileBrowserId]
  );

  const handleBrowserKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = historyShortcut(e);
      if (step) {
        e.preventDefault();
        handleHistoryStep(step);
        return;
      }
      // Cmd/Ctrl+Z undoes the last move or rename here (#9600).
      if (isFileUndoShortcut(e)) {
        if (undoPlace && undoLastFileOp(undoPlace)) e.preventDefault();
        return;
      }
      handleEditPathShortcut(e);
    },
    [handleHistoryStep, handleEditPathShortcut, undoPlace]
  );

  const handleBrowserMouseUp = useCallback(
    (e: React.MouseEvent) => {
      const step = historyMouseButton(e);
      if (!step) return;
      e.preventDefault();
      handleHistoryStep(step);
    },
    [handleHistoryStep]
  );

  const handleNavigateToCwd = useCallback(() => {
    // Back returns to the folder left behind; already there, there is none
    // (#8929).
    if (cwdTarget !== null && cwdTarget !== currentPath) rememberCurrentFolder();
    navigateToCwd();
  }, [rememberCurrentFolder, navigateToCwd, cwdTarget, currentPath]);

  const toggleSort = useCallback((key: FileSortKey) => {
    setSort((prev) => nextFileSort(prev, key));
  }, []);

  const bookmarkScope = useFileBookmarkScope(mode, sessionFileBrowserId);
  const ownerTab = useFileBrowserOwnerTab(mode, sessionFileBrowserId);
  const openTerminalHere = useOpenTerminalHere();
  const host = useMemo(() => fileBrowserHost(mode, ownerTab), [mode, ownerTab]);
  // Delete (#8802): on this computer to the Trash, Shift+Delete and every
  // remote delete after a permanent-delete confirmation; one flow with the
  // transfer-view panes. The local listing re-lists itself on the change.
  const { request: requestDelete, dialog: deleteDialog } = useFileDelete<FileEntry>({
    remove: (entry) => deleteEntry(entryAddress(entry), entry.isDirectory),
    trash:
      mode === "local"
        ? async (entry) => {
            const receipt = await localMoveToTrash(entryAddress(entry));
            refresh();
            return receipt;
          }
        : undefined,
    host: remoteHostLabel(host),
    onSingleFailure: (action, entry, err) =>
      showFileOpFailure(
        action === "trash" ? `move to the ${trashName()}` : "delete",
        entry.name,
        err
      ),
  });
  // The session's agent is reconnecting (#7346): the changes it refuses are
  // disabled, say why, and are stopped on every other path to them.
  const agentReconnecting = useAgentReconnecting(
    mode === "session" ? agentIdOfTab(ownerTab) : null
  );
  // The browsed session's own link (#8930), read like the remote editor's: a
  // dropped or reconnecting session disables the changes too, says so in a
  // line under the toolbar, and offers Reconnect.
  const {
    link: sessionLink,
    reconnect: reconnectSession,
    lost: sessionLost,
    startNewShell,
  } = useSessionLink(mode === "session" ? (ownerTab?.id ?? null) : null);
  const linkHost = ownerTab
    ? readConfigString(ownerTab.config, "host")?.trim() || ownerTab.title
    : null;
  // The browsed session's transfers that wait for its link (#9131): the
  // lost-link line names them, and they resume once it is back.
  const linkWaitingTransfers = useLinkWaitingTransfers(
    mode === "session" ? sessionFileBrowserId : null
  );
  // Why changes are unavailable right now, or `null` (they are available).
  const changesBlocked: string | null =
    sessionLink !== "up"
      ? sessionLinkChangesUnavailable(sessionLink, linkHost, sessionLost)
      : agentReconnecting
        ? agentChangesUnavailableReason()
        : null;
  // The link was down and is back: list the shown folder again, so the
  // last-known listing is replaced by the live one (#8930).
  const previousLink = useRef(sessionLink);
  useEffect(() => {
    const wasDown = previousLink.current !== "up";
    previousLink.current = sessionLink;
    if (wasDown && sessionLink === "up" && mode === "session") refresh();
  }, [sessionLink, mode, refresh]);
  // Copy path hands a local Windows path over in its native form (`C:\Users`,
  // `\\wsl$\Ubuntu`), which cmd.exe and Windows dialogs accept (#7186). A
  // session's (remote) paths are copied verbatim.
  const clipboardPath = useCallback(
    (path: string) => toDisplayPath(path, getPlatform(), mode === "local" ? "local" : "remote"),
    [mode]
  );
  // The overflow menu's bookmarks sub-menu unmounts on close, so its manage
  // dialog lives here (#5520).
  const [bookmarksManageOpen, setBookmarksManageOpen] = useState(false);
  const activeTabConnectionType = useAppStore((s) => getActiveTab(s)?.connectionType ?? null);
  const openTransferViewTab = useAppStore((s) => s.openTransferViewTab);

  // Open the dual-pane transfer view for the browsed remote session —
  // attached to the terminal tab that owns it, so a reconnect keeps it — seeded
  // with the folder shown here.
  const handleOpenTransferView = useCallback(() => {
    const owner =
      mode === "session" && sessionFileBrowserId
        ? getAllTabsAcrossGroupTrees().find(
            (t) => t.sessionId === sessionFileBrowserId && !t.editorMeta
          )
        : undefined;
    openTransferViewTab({
      remoteTabId: owner?.id ?? null,
      localPath: mode === "local" && currentPath ? currentPath : undefined,
      remotePath: mode === "session" && currentPath ? currentPath : undefined,
    });
  }, [mode, sessionFileBrowserId, currentPath, openTransferViewTab]);

  // Drag-to-move / Move to… engine: guards, conflict prompt, and the
  // shared paste plumbing with a one-shot clipboard.
  // The plain Paste reuses the same engine with the user's clipboard (#3458).
  const {
    requestTransfer,
    requestPaste,
    requestWrite,
    requestWriteBatch,
    answerBatch,
    pendingConflict,
    confirmConflict,
    keepBothConflict,
    cancelConflict,
  } = useFileMoveTransfer({ mode, sessionId: sessionFileBrowserId, pasteEntry });

  // Upload (session pane) or OS drop (either pane) of local files or folders
  // into `destDir` (the current folder, or the folder an OS drop landed on,
  // #8932), through the same exists-check and "Upload and
  // replace?" prompt as a move/paste, with Replace / Keep both / Skip (#5157).
  // Several files are checked as one batch: one question covers all their
  // existing names, with Cancel stopping the rest (#6521).
  // Onto a queue-capable session every file is queued at once, as one batch
  // the Transfers panel shows, pauses and cancels as one row (#9402).
  const buildUploadRequest = useCallback(
    async (localPath: string, destDir: string): Promise<FileWriteRequest | null> => {
      const request = await osDropWriteRequest(
        localPath,
        destDir,
        mode === "local",
        (destName, overwrite, group) =>
          uploadFileFromPath(localPath, {
            destName,
            overwrite,
            ...(destDir !== currentPath && { destDir }),
            ...(group && { group }),
          })
      );
      return request && { ...request, queued: mode === "session" && transferQueueCapable };
    },
    [mode, currentPath, uploadFileFromPath, transferQueueCapable]
  );

  const guardedUploadMany = useCallback(
    async (localPaths: string[], destDir: string = currentPath) => {
      const requests: FileWriteRequest[] = [];
      for (const localPath of localPaths) {
        const request = await buildUploadRequest(localPath, destDir);
        if (request) requests.push(request);
      }
      await requestWriteBatch(requests);
    },
    [buildUploadRequest, requestWriteBatch, currentPath]
  );

  // An OS drop over a folder row or a path breadcrumb uploads into that folder,
  // elsewhere into the current one (#8932), as a row dragged there would move.
  const osDropDirAt = useCallback(
    (pos: { x: number; y: number }) => fileDropDirAt(containerRef.current, pos.x, pos.y),
    []
  );
  const handleOsDrop = useCallback(
    (paths: string[], dir: string | null) => {
      if (refuseOsFileDrop(changesBlocked, dir, fileEntries)) return;
      void guardedUploadMany(paths, dir ?? currentPath);
    },
    [fileEntries, guardedUploadMany, currentPath, changesBlocked]
  );

  const { isDragOver, dropTarget: osDropDir } = useOsFileDrop(
    containerRef,
    handleOsDrop,
    osDropDirAt
  );
  // Where a row dropped on a terminal pane may be typed (#8932).
  const rowHost = useMemo<FileRowHost | null>(
    () =>
      mode === "local"
        ? { kind: "local" }
        : mode === "session" && sessionFileBrowserId
          ? { kind: "session", sessionId: sessionFileBrowserId }
          : null,
    [mode, sessionFileBrowserId]
  );

  const handleUploadClick = useCallback(
    () => uploadFile((paths) => guardedUploadMany(paths)),
    [uploadFile, guardedUploadMany]
  );
  const handleUploadFolderClick = useCallback(
    () => uploadFile((paths) => guardedUploadMany(paths), true),
    [uploadFile, guardedUploadMany]
  );

  // A file, a folder or several entries, saved into one picked folder (#8801,
  // #9407); a local browser words it as a copy, a remote one as a download (#8945).
  const downloadEntries = useDownloadEntries({
    local: mode === "local",
    sessionId: mode === "session" ? sessionFileBrowserId : null,
    queued: mode === "session" && transferQueueCapable,
    downloadEntryTo,
    requestWriteBatch,
  });

  // Drag rows out of the window onto the OS file manager (#3457).
  const handleDragOut = useFileDragOut(
    mode === "session"
      ? { mode, sessionId: sessionFileBrowserId, transferQueueCapable: supportsDragOut }
      : { mode }
  );

  const handleContextAction = useCallback(
    (entry: FileEntry, action: string) => {
      if (isBlockedFileAction(action) && refuseAgentChangeWhileReconnecting(changesBlocked)) return;
      if (refuseUndecodable([entry], action)) return;
      switch (action) {
        case "edit":
          if (mode === "local") {
            // Goes to the file's open editor, in any group or window (#9229).
            void openEditorFile(entry.path, false);
          } else if (mode === "session" && sessionFileBrowserId) {
            // Session-layer browsing (FTP, Docker, agent sessions): the editor
            // reads and writes through session_read_file / session_write_file. (#1557)
            void openEditorFile(entry.path, true, entry.permissions, {
              sessionId: sessionFileBrowserId,
              connectionType: activeTabConnectionType ?? "remote-session",
            });
          }
          break;
        case "openBinary":
          // A double-clicked binary file (#8661): a local one is shown in its
          // folder, a remote one is offered as a download, as Download does.
          if (mode === "local") {
            void showFileInFolder(entry.path, entry.name);
          } else {
            void downloadEntries([entry]);
          }
          break;
        case "download":
          // A file or a folder: one folder picker, then the entry is copied
          // there like a multi-item download (#8801), with the same question
          // when its name is taken (#9407).
          void downloadEntries([entry]);
          break;
        case "vscode":
          openInVscode(entry.path).catch((err: unknown) => {
            frontendLog("file_browser", `Open in VS Code failed: ${errorMessage(err)}`);
            toast.failure({
              title: `Couldn't open ${quoteName(entry.name)} in VS Code`,
              reason: err,
            });
          });
          break;
        case "openInExplorer":
          // Local-only: open the OS-native file manager at this folder, or at
          // a file's folder so it can be opened with its app (#8933).
          void showEntryInFileManager(entry);
          break;
        case "openFolderVscode":
          // Local-only: open this folder as a VS Code workspace (`code <dir>`).
          openInVscode(entry.path).catch((err: unknown) => {
            frontendLog("file_browser", `Open folder in VS Code failed: ${errorMessage(err)}`);
            toast.failure({
              title: `Couldn't open ${quoteName(entry.name)} in VS Code`,
              reason: err,
            });
          });
          break;
        case "copy":
          copyEntry([entry]);
          break;
        case "cut":
          cutEntry([entry]);
          break;
        case "moveTo":
        case "copyTo":
          setMoveToRequest({
            entries: [entry],
            operation: action === "moveTo" ? "move" : "copy",
          });
          break;
        case "copyName":
          void copyFileText("name", entry.name);
          break;
        case "copyPath":
          void copyFileText("path", clipboardPath(entry.path));
          break;
        case "rename": {
          // Inline rename: the row's slot shows the shared rename field.
          startRename(entryAddress(entry));
          break;
        }
        case "permissions": {
          // Opens the chmod editor dialog, pre-filled from the row's mode.
          setPermissionsTarget(entry);
          break;
        }
        case "owner": {
          // Opens the chown editor dialog for this entry.
          setOwnerTarget(entry);
          break;
        }
        case "symlink": {
          // Opens the create-symlink dialog; the entry is the link target.
          setSymlinkTarget(entry);
          break;
        }
        case "delete":
        case "deletePermanently":
          // The row goes away; that is the confirmation (#5859).
          requestDelete([entry], { permanent: action === "deletePermanently" });
          break;
      }
    },
    [
      mode,
      sessionFileBrowserId,
      activeTabConnectionType,
      downloadEntries,
      openInVscode,
      copyEntry,
      cutEntry,
      requestDelete,
      clipboardPath,
      changesBlocked,
      startRename,
    ]
  );

  // A rename the inline field confirmed; the list puts focus back on the row.
  const handleRenameSubmit = useCallback(
    (entry: FileEntry, newName: string) => {
      // A confirmed Replace cannot be put back; a plain rename can (#9600).
      let replaced = false;
      // Same exists-check and "Rename and Replace?" prompt as a move (#5157).
      return requestWrite({
        verb: "Rename",
        destDir: parentDir(entry.path),
        name: newName,
        isDirectory: entry.isDirectory,
        run: (name, overwrite) => {
          replaced = overwrite;
          return renameEntry(entry.path, name, { overwrite, source: entryAddress(entry) });
        },
        onDone: (name) => {
          if (replaced || !undoPlace) return;
          const step = { from: entryAddress(entry), to: joinPath(parentDir(entry.path), name) };
          offerFileUndo(
            { kind: "rename", place: undoPlace, steps: [step], onUndone: refresh },
            renamedMessage(step)
          );
        },
        onError: (err) => showFileOpFailure("rename", entry.name, err),
      });
    },
    [renameEntry, requestWrite, showFileOpFailure, undoPlace, refresh]
  );

  const handleApplyPermissions = useCallback(
    async (entry: FileEntry, newMode: number) => {
      try {
        await setPermissions(entry.path, newMode);
        // toast-policy: no-in-place-surface — the file list shows no permissions
        toast.success(`Permissions updated for ${quoteName(entry.name)}`);
      } catch (err) {
        showFileOpFailure("change permissions for", entry.name, err);
        // Re-throw so the dialog stays open and its Apply button resets.
        throw err;
      }
    },
    [setPermissions, showFileOpFailure]
  );

  const handleApplyOwner = useCallback(
    async (entry: FileEntry, user: OwnerValue, group: OwnerValue) => {
      try {
        await setOwner(entry.path, user, group);
        // toast-policy: no-in-place-surface — the file list shows no owner
        toast.success(`Owner updated for ${quoteName(entry.name)}`);
      } catch (err) {
        showFileOpFailure("change the owner of", entry.name, err);
        // Re-throw so the dialog stays open and its Apply button resets.
        throw err;
      }
    },
    [setOwner, showFileOpFailure]
  );

  const handleCreateSymlink = useCallback(
    async (entry: FileEntry, linkName: string) => {
      try {
        // The selected entry is the link's target; `linkName` is the new link,
        // created in the current directory.
        await createSymlink(entry.path, linkName);
      } catch (err) {
        showFileOpFailure("create symlink", linkName, err);
        // Re-throw so the dialog stays open and its Create button resets.
        throw err;
      }
    },
    [createSymlink, showFileOpFailure]
  );

  const handleShareVia = useCallback(
    // Asks who and what in the editor tab, for this session (#6028, slice 12).
    (path: string, protocol: "http" | "ftp" | "tftp") => {
      openServerEditorTab(null, { serverType: protocol, folder: path });
      setSidebarView("services");
    },
    [openServerEditorTab, setSidebarView]
  );

  const handlePaste = useCallback(() => {
    if (refuseAgentChangeWhileReconnecting(changesBlocked)) return;
    // Same guards, conflict prompt and success/error feedback as drag-to-move and
    // Move to… (#3458); requestPaste never rejects.
    void requestPaste(currentPath);
  }, [requestPaste, currentPath, changesBlocked]);

  // Local-only: open the OS-native file manager at the currently-browsed folder.
  const handleOpenInExplorer = useCallback(() => {
    localOpenFolder(currentPath).catch((err: unknown) => {
      frontendLog("file_browser", `Open in file manager failed: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't open the file manager",
        reason: err,
        retry: handleOpenInExplorer,
      });
    });
  }, [currentPath]);

  // Local-only: open the current folder as a VS Code workspace (`code <dir>`).
  const handleOpenFolderInVscode = useCallback(() => {
    openInVscode(currentPath).catch((err: unknown) => {
      frontendLog("file_browser", `Open folder in VS Code failed: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't open the folder in VS Code",
        reason: err,
        retry: handleOpenFolderInVscode,
      });
    });
  }, [currentPath, openInVscode]);

  // File-manager action label, worded per the host OS (Finder / File Explorer / …).
  const fileManagerLabel = fileManagerActionLabel();

  // Enter on a row: folders and symlinks are followed; other files open for edit.
  const activateEntry = useCallback(
    (entry: FileEntry) => {
      if (entry.isDirectory || entry.isSymlink) handleNavigate(entry);
      else handleContextAction(entry, "edit");
    },
    [handleNavigate, handleContextAction]
  );

  // Resolve the currently-selected entries only when a multi-action fires,
  // rather than filtering on every render.
  const handleMultiAction = useCallback(
    (action: string) => {
      if (isBlockedFileAction(action) && refuseAgentChangeWhileReconnecting(changesBlocked)) return;
      const entries = displayEntries.filter((e) => selectedPaths.has(entryAddress(e)));
      if (refuseUndecodable(entries, action)) return;
      switch (action) {
        case "copy":
          copyEntry(entries);
          break;
        case "cut":
          cutEntry(entries);
          break;
        case "moveTo":
        case "copyTo":
          setMoveToRequest({ entries, operation: action === "moveTo" ? "move" : "copy" });
          break;
        case "download":
          // One folder picker for all of them, then one transfer each (#8801).
          void downloadEntries(entries);
          break;
        case "delete":
        case "deletePermanently":
          // Every item settles on its own and a partial failure names the
          // items that stayed (#1394); a clean delete shows as the rows going
          // away (#5859).
          requestDelete(entries, {
            permanent: action === "deletePermanently",
            onDone: clearSelection,
          });
          break;
      }
    },
    [
      displayEntries,
      selectedPaths,
      copyEntry,
      cutEntry,
      requestDelete,
      downloadEntries,
      changesBlocked,
      clearSelection,
    ]
  );

  // Delete and Ctrl/Cmd+C, X, V on the list run the same actions as the row
  // menus (#6642): copy / cut / delete act on the selection, or the cursor's
  // row without one (one row → the single-row action and its confirmation;
  // several → the multi-select one), paste goes into the current folder. Every
  // other key is the shared list's.
  const handleEditKey = useCallback(
    (e: React.KeyboardEvent, { targets }: FileListKeyContext): boolean => {
      const edit = fileListEditKey(e);
      if (edit === null) return false;
      if (edit === "paste") {
        if (!fileClipboard) return false;
        e.preventDefault();
        handlePaste();
        return true;
      }
      if (targets.length === 0) return false;
      e.preventDefault();
      if (targets.length === 1) handleContextAction(targets[0], edit);
      else handleMultiAction(edit);
      return true;
    },
    [fileClipboard, handlePaste, handleContextAction, handleMultiAction]
  );

  // Why a create failed, in the words of the toast it used to be: shown
  // under the name field, which stays open on the typed name (#8803).
  const createFailure = useCallback((action: string, name: string, err: unknown) => {
    const failure = describeFileOpFailure(action, name, err);
    frontendLog("file_browser", `${action} "${name}" failed (${failure.kind}): ${failure.detail}`);
    return hasSeparateDetail(failure) ? `${failure.title} ${failure.detail}` : failure.title;
  }, []);

  // Create the entry the inline field named; `null` once it exists, else why
  // not. The new row is the confirmation (#5859).
  const handleCreateEntry = useCallback(
    async (kind: FileNewEntryKind, name: string): Promise<string | null> => {
      if (kind === "folder") {
        try {
          await createDirectory(name);
          return null;
        } catch (err) {
          return createFailure("create folder", name, err);
        }
      }
      let failure: string | null = null;
      // Same exists-check and "Create and Replace?" prompt as a move (#5157),
      // for a name the listing did not show (added since, or not loaded yet).
      await requestWrite({
        verb: "Create",
        destDir: currentPath,
        name,
        run: (fileName, overwrite) => createFile(fileName, { overwrite }),
        onError: (err) => {
          failure = createFailure("create file", name, err);
        },
      });
      return failure;
    },
    [createDirectory, createFile, requestWrite, currentPath, createFailure]
  );

  // A move or copy inside the agent's host, by drag or from Move to… / Copy
  // to…: refused while the agent reconnects (#7346).
  const guardedTransfer = useCallback(
    (...args: Parameters<typeof requestTransfer>): ReturnType<typeof requestTransfer> => {
      if (refuseAgentChangeWhileReconnecting(changesBlocked)) return Promise.resolve();
      return requestTransfer(...args);
    },
    [requestTransfer, changesBlocked]
  );

  const copyCurrentPath = useCallback(() => {
    void copyFileText("path", clipboardPath(currentPath));
  }, [currentPath, clipboardPath]);

  // A folder whose own or an ancestor's name is not valid UTF-8 (#7852): the
  // actions that hand its path on as text are disabled, and say why.
  const currentFolderNote = currentFolderTextPathUnavailable(currentPath);
  // A truly empty folder's ways on (#8805), the header's create actions.
  const emptyFolderActions: FileListEmptyAction[] = [
    {
      label: t("files.list.newFile"),
      onClick: () => setNewEntry("file"),
      testId: "file-browser-empty-new-file",
    },
    {
      label: t("files.list.newFolder"),
      onClick: () => {
        if (!refuseAgentChangeWhileReconnecting(changesBlocked)) setNewEntry("folder");
      },
      testId: "file-browser-empty-new-folder",
    },
    ...(mode === "session"
      ? [
          {
            label: t("files.list.upload"),
            onClick: handleUploadClick,
            testId: "file-browser-empty-upload",
          },
        ]
      : []),
    ...(fileClipboard
      ? [{ label: t("files.list.paste"), onClick: handlePaste, testId: "file-browser-empty-paste" }]
      : []),
  ];
  const headerActions = buildFileBrowserActions({
    mode: mode === "session" ? "session" : "local",
    currentPath,
    isLoading,
    reducedMotion,
    hasCwd: cwdTarget !== null,
    cwdUnavailable,
    canCd,
    showHiddenFiles,
    vscodeAvailable,
    fileManagerLabel,
    pasteTooltip: fileClipboard
      ? fileClipboard.entries.length === 1
        ? `Paste ${quoteName(fileClipboard.entries[0].name)} (${fileClipboard.operation})`
        : `Paste ${fileClipboard.entries.length} items (${fileClipboard.operation})`
      : null,
    bookmarksMenu: (
      <FileBookmarksSubmenu
        scope={bookmarkScope}
        currentPath={currentPath}
        onNavigate={handleNavigatePath}
        onManage={() => setBookmarksManageOpen(true)}
      />
    ),
    backTarget: history.backTarget,
    forwardTarget: history.forwardTarget,
    onBack: () => handleHistoryStep("back"),
    onForward: () => handleHistoryStep("forward"),
    onNavigateUp: handleNavigateUp,
    onNavigateToCwd: handleNavigateToCwd,
    onCdHere: cdToCurrentPath,
    onOpenTerminalHere: openTerminalHere ? () => openTerminalHere(currentPath) : undefined,
    onRefresh: refresh,
    onOpenTransferView: handleOpenTransferView,
    onToggleHidden: () => updateLayoutConfig({ showHiddenFiles: !showHiddenFiles }),
    onOpenInFileManager: handleOpenInExplorer,
    onOpenInVscode: handleOpenFolderInVscode,
    onUpload: handleUploadClick,
    onUploadFolder: handleUploadFolderClick,
    onPaste: handlePaste,
    onNewFile: () => setNewEntry("file"),
    onNewFolder: () => {
      if (!refuseAgentChangeWhileReconnecting(changesBlocked)) setNewEntry("folder");
    },
    changesUnavailable: changesBlocked,
    sessionDown: sessionLink !== "up",
    textPathUnavailable: currentFolderNote,
    onCopyPath: copyCurrentPath,
    sort,
    sortInMenu: sortNeedsMenu({ width: browserWidth, columns, sortKey: sort.key }),
    onSort: setSort,
  });

  // "none" mode — show placeholder
  if (mode === "none") {
    return (
      <div className="file-browser">
        {placeholder.kind === "no-tab" ? (
          // The one sidebar first-use empty state (#6579, #8539): the area's
          // icon, a "No … yet" title, what it is for, then the ways in.
          <SidebarEmptyState
            icon={FolderOpen}
            title="No files to browse yet"
            purpose={FILE_BROWSER_PURPOSE}
            choices={<FileBrowserEmptyActions />}
            data-testid="file-browser-placeholder"
          />
        ) : (
          <EmptyState
            icon={<FileBrowserStatusIcon placeholder={placeholder} />}
            title={fileBrowserPlaceholderTitle(placeholder)}
            description={fileBrowserPlaceholderDescription(placeholder)}
            action={
              placeholder.kind === "agent-disabled" ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => openConnectionEditorTab(placeholder.agentId)}
                  data-testid="file-browser-placeholder-edit-agent"
                >
                  {EDIT_AGENT_LABEL}
                </Button>
              ) : placeholder.kind === "remote-files-ready" ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<FolderOpen size={ICON_SIZE.sm} />}
                  onClick={browseRemoteFiles}
                  data-testid="file-browser-placeholder-browse-remote"
                >
                  Browse remote files
                </Button>
              ) : undefined
            }
            data-testid="file-browser-placeholder"
          />
        )}
      </div>
    );
  }

  // Session mode — show loading/error state when not yet connected
  if (mode === "session" && !isConnected) {
    return (
      <div className="file-browser">
        {isLoading ? (
          <EmptyState
            loading
            title="Loading files…"
            data-testid="file-browser-session-connecting"
          />
        ) : error ? (
          <EmptyState
            tone="failure"
            icon={<MEANING_ICONS.failure size={ICON_SIZE.md} aria-hidden />}
            title={error}
            announce="alert"
            action={
              <FileBrowserErrorActions
                onRetry={refresh}
                onDismiss={dismissError}
                testIdPrefix="file-browser-connect"
              />
            }
            data-testid="file-browser-session-connecting"
          />
        ) : (
          <EmptyState title="Waiting for session…" data-testid="file-browser-session-connecting" />
        )}
      </div>
    );
  }

  return (
    <div
      className={`file-browser${isDragOver ? " file-browser--drag-over" : ""}`}
      ref={setContainerRef}
      // Not a control: it catches Cmd/Ctrl+L and Back/Forward (keys and the
      // mouse's back / forward buttons) bubbling up from inside the browser.
      role="presentation"
      onKeyDown={handleBrowserKeyDown}
      onMouseUp={handleBrowserMouseUp}
    >
      <ChangesUnavailableReasonContext.Provider value={changesBlocked}>
        <AgentChangesBlockedContext.Provider value={changesBlocked !== null}>
          <FileBrowserDndProvider
            onDrop={guardedTransfer}
            onDragOut={handleDragOut}
            rowHost={rowHost}
            blockedReason={changesBlocked}
          >
            <OsFileDropTargetProvider dir={osDropDir}>
              {isDragOver && (
                <FileDropOverlay
                  refusal={changesBlocked}
                  dropDir={osDropDir}
                  mode={mode}
                  currentPath={currentPath}
                  host={remoteHostLabel(host)}
                  testId="file-browser-drag-overlay"
                />
              )}
              {mode === "session" && <RemoteDesktopBrowseRoute sessionId={sessionFileBrowserId} />}
              <div className="file-browser__toolbar">
                <FileBrowserHostLabel host={host} />
                <FileBrowserPathBar
                  ref={pathBarRef}
                  currentPath={currentPath}
                  onNavigate={handleNavigatePath}
                  onCopyPath={copyCurrentPath}
                  copyPathUnavailable={currentFolderNote}
                  localPlatform={mode === "local" ? getPlatform() : undefined}
                />
                <FileBrowserActions
                  actions={headerActions}
                  folder={currentPath}
                  note={currentFolderNote}
                />
              </div>
              <FileBookmarksManageDialog
                scope={bookmarkScope}
                open={bookmarksManageOpen}
                onOpenChange={setBookmarksManageOpen}
                onNavigate={handleNavigatePath}
              />

              <SidebarSearch
                things="files"
                value={filterQuery}
                onValueChange={setFilterQuery}
                onActivateTopHit={() => displayEntries[0] && activateEntry(displayEntries[0])}
                hasItems={visibleEntries.length > 0 || filterQuery !== ""}
                nothingMatches={nothingMatches}
                data-testid="file-browser-filter"
                clearTestId="file-browser-filter-clear"
                noResultsTestId="file-browser-no-results"
                noResultsClearTestId="file-browser-no-results-clear"
              />
              {!nothingMatches && (
                <div className="file-browser__subbar">
                  <div className="file-browser__columns">
                    <SortHeader
                      label="Name"
                      col="name"
                      activeKey={sort.key}
                      direction={sort.dir}
                      onToggle={toggleSort}
                    >
                      {sort.key !== "name" && (
                        <SortedByHint
                          sortKey={sort.key}
                          direction={sort.dir}
                          always={!columns[sort.key]}
                        />
                      )}
                    </SortHeader>
                    {columns.modified && (
                      <SortHeader
                        label="Modified"
                        col="modified"
                        activeKey={sort.key}
                        direction={sort.dir}
                        onToggle={toggleSort}
                      />
                    )}
                    {columns.size && (
                      <SortHeader
                        label="Size"
                        col="size"
                        activeKey={sort.key}
                        direction={sort.dir}
                        onToggle={toggleSort}
                      />
                    )}
                  </div>
                </div>
              )}

              {sessionLink !== "up" ? (
                <SessionLinkLine
                  link={sessionLink}
                  host={linkHost}
                  reconnect={reconnectSession}
                  startNewShell={startNewShell}
                  waitingTransfers={linkWaitingTransfers}
                  testIdPrefix="file-browser"
                />
              ) : (
                agentReconnecting && (
                  <p
                    className="file-browser__agent-reconnecting"
                    role="status"
                    data-testid="file-browser-agent-reconnecting"
                  >
                    {agentChangesUnavailableReason()}
                  </p>
                )
              )}

              {error && (
                <FileListingError
                  error={error}
                  onRetry={refresh}
                  onDismiss={dismissError}
                  testIdPrefix="file-browser-error"
                  currentFolder={currentPath}
                  sessionLineShown={sessionLink !== "up"}
                />
              )}

              <ContextMenuRoot>
                <ContextMenuTrigger asChild>
                  {isLoading && fileEntries.length === 0 ? (
                    <div className="file-browser__loading">
                      <Spinner size="md" label={null} />
                      <span>Loading…</span>
                    </div>
                  ) : (
                    <div
                      ref={listRef}
                      className={`file-browser__list${
                        sessionLink === "failed" || sessionLink === "ended"
                          ? " file-browser__list--stale"
                          : ""
                      }`}
                      // The session is gone: the rows are the last known listing.
                      data-stale={sessionLink === "failed" || sessionLink === "ended" || undefined}
                      data-testid="file-browser-list"
                      // Not a control: the listbox inside is. This catches its rows' keys
                      // and a click on empty space (Escape clears the selection too).
                      role="presentation"
                      onKeyDown={list.onKeyDown}
                      // Clicking empty space (never a row) clears the selection.
                      onClick={list.onEmptyClick}
                    >
                      {newEntry && (
                        <FileNewEntrySlot
                          key={newEntry}
                          kind={newEntry}
                          icon={<FileEntryIcon entry={{ isDirectory: newEntry === "folder" }} />}
                          validate={(name) =>
                            entryNameError(name, listedNames, { target: nameTarget })
                          }
                          onCreate={(name) => handleCreateEntry(newEntry, name)}
                          onClose={() => setNewEntry(null)}
                          onCreated={list.reveal}
                          testId={`file-browser-new-${newEntry}-input`}
                        />
                      )}
                      {displayEntries.length === 0 ? (
                        filterQuery && listingMore ? (
                          <EmptyState
                            announce
                            title={tf("files.paged.noMatch.title", {
                              count: fileEntries.length.toLocaleString(resolveUiLocale()),
                            })}
                            description={t("files.paged.noMatch.description")}
                            action={
                              <FileBrowserLoadMoreButton
                                more={listingMore}
                                testId="file-browser-filter-load-more"
                              />
                            }
                            data-testid="file-browser-filter-partial-empty"
                          />
                        ) : (
                          // A search that hides every row says so under its field (#8572).
                          !nothingMatches &&
                          !newEntry && (
                            <FileListEmpty
                              testIdPrefix="file-browser"
                              hiddenCount={fileEntries.length - visibleEntries.length}
                              onShowHidden={() => updateLayoutConfig({ showHiddenFiles: true })}
                              actions={emptyFolderActions}
                            />
                          )
                        )
                      ) : (
                        <div
                          className="file-list__inner file-browser__list-inner"
                          // A named, multi-selectable listbox of file rows (#4349,
                          // #4559); each row button is an option with aria-selected.
                          role="listbox"
                          aria-multiselectable="true"
                          aria-label={`Files in ${currentPath || "/"}`}
                          style={{ height: rowVirtualizer.getTotalSize() }}
                        >
                          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                            const index = virtualRow.index;
                            const entry = displayEntries[index];
                            // The row being renamed is drawn by FileRenameSlot, outside
                            // the listbox (#4637); its slot stays reserved by the spacer.
                            if (!entry || entryAddress(entry) === list.rename.renamingId)
                              return null;
                            return (
                              <FileRow
                                key={virtualRow.key}
                                entry={entry}
                                vscodeAvailable={vscodeAvailable}
                                canChangePermissions={supportsPermissions && !!entry.permissions}
                                canChangeOwner={supportsOwner && !!entry.permissions}
                                canCreateSymlink={supportsSymlink}
                                onNavigate={handleNavigate}
                                onContextAction={handleContextAction}
                                onPaste={handlePaste}
                                hasClipboard={fileClipboard !== null}
                                isSelected={selectedPaths.has(entryAddress(entry))}
                                onClick={(e) => list.onRowClick(index, e)}
                                onContextMenu={() => list.onRowContextMenu(index)}
                                selectedCount={selectedPaths.size}
                                onMultiContextAction={handleMultiAction}
                                onShareVia={mode === "local" ? handleShareVia : undefined}
                                local={mode === "local"}
                                current={index === list.activeIndex}
                                rowRef={list.getRowRef(index)}
                                top={virtualRow.start}
                                columns={columns}
                                query={filterQuery}
                                dragEntries={list.dragEntriesOf(entry)}
                              />
                            );
                          })}
                        </div>
                      )}
                      {list.renamingSlot && (
                        <FileRenameSlot
                          entry={list.renamingSlot.entry}
                          top={list.renamingSlot.top}
                          field={
                            list.rename.fieldFor(
                              entryAddress(list.renamingSlot.entry),
                              list.renamingSlot.entry.name
                            )!
                          }
                          icon={<FileEntryIcon entry={list.renamingSlot.entry} />}
                          testId="file-row-rename-input"
                          hintTestId="file-row-rename-hint"
                        />
                      )}
                    </div>
                  )}
                </ContextMenuTrigger>
                <ContextMenuContent onCloseAutoFocus={emptyMenu.onCloseAutoFocus}>
                  <MenuItem
                    disabled={!fileClipboard}
                    onSelect={handlePaste}
                    shortcut={fileListShortcut("paste")}
                    data-testid="context-bg-paste"
                  >
                    <ClipboardPaste size={ICON_SIZE.sm} /> Paste
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onSelect={() => emptyMenu.defer(() => setNewEntry("file"))}
                    data-testid="context-bg-new-file"
                  >
                    <FilePlus size={ICON_SIZE.sm} /> New file
                  </MenuItem>
                  <MenuItem
                    onSelect={() => emptyMenu.defer(() => setNewEntry("folder"))}
                    data-testid="context-bg-new-folder"
                  >
                    <FolderPlus size={ICON_SIZE.sm} /> New folder
                  </MenuItem>
                </ContextMenuContent>
              </ContextMenuRoot>
            </OsFileDropTargetProvider>
          </FileBrowserDndProvider>
        </AgentChangesBlockedContext.Provider>
      </ChangesUnavailableReasonContext.Provider>
      {/* The drop target announces itself only during a drag, via the drag
          overlay, in both modes (#5624) — no permanent "Drop files here". */}
      {mode === "session" && (
        <FileBrowserMoreEntries
          path={currentPath}
          counts={{
            loaded: fileEntries.length,
            hidden: fileEntries.length - visibleEntries.length,
            filterQuery,
            matches: displayEntries.length,
          }}
        />
      )}
      {selectedPaths.size > 1 && (
        <SelectionCountLine
          count={selectedPaths.size}
          onClear={clearSelection}
          noun="items"
          testIdPrefix="file-browser-selected"
        />
      )}
      {deleteDialog}
      <PermissionsDialog
        entry={permissionsTarget}
        onApply={handleApplyPermissions}
        onClose={() => setPermissionsTarget(null)}
      />
      <OwnerDialog
        entry={ownerTarget}
        // Only this computer can look up user and group names (#8318).
        acceptsNames={mode === "local"}
        onApply={handleApplyOwner}
        onClose={() => setOwnerTarget(null)}
      />
      <SymlinkDialog
        entry={symlinkTarget}
        onApply={handleCreateSymlink}
        onClose={() => setSymlinkTarget(null)}
      />
      <MoveToDialog
        request={moveToRequest}
        currentPath={currentPath}
        onSubmit={(req, destDir) => guardedTransfer(req.entries, destDir, req.operation)}
        onClose={() => setMoveToRequest(null)}
      />
      <FileMoveConflictDialog
        pending={pendingConflict}
        onConfirm={confirmConflict}
        onKeepBoth={keepBothConflict}
        onCancel={cancelConflict}
        onBatchAnswer={answerBatch}
      />
      {/* Transfers are listed only in the docked Transfers panel (#5625); the
          sidebar shows a one-line summary of this session's that opens it. */}
      <TransferSummaryChip sessionId={sessionFileBrowserId} />
    </div>
  );
}
