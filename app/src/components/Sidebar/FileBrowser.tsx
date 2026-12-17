import { useCallback, useState, useEffect, useRef, useMemo, useId } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import {
  Folder,
  File,
  FileSymlink,
  FolderSymlink,
  RefreshCw,
  Upload,
  FolderPlus,
  AlertCircle,
  Download,
  Pencil,
  Trash2,
  KeyRound,
  UserCog,
  Link2,
  MoreHorizontal,
  FolderOpen,
  MonitorOff,
  CodeXml,
  FileEdit,
  FilePlus,
  Copy,
  Scissors,
  ClipboardPaste,
  Globe,
  X,
  ExternalLink,
  FolderInput,
  CopyPlus,
  FileWarning,
} from "lucide-react";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { FileBrowserEmptyActions } from "./FileBrowserEmptyActions";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useProjectedFileBrowsers } from "@/store/useProjectedFileBrowsers";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { sessionPaneShowsOtherSession } from "@/store/slices/fileBrowsersSlice";
import { findAgentConnectionType } from "@/utils/agentSessionType";
import {
  Button,
  Tooltip,
  Input,
  SearchInput,
  Spinner,
  EmptyState,
  toast,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSeparator,
  ROW_FOCUS_CLASS,
} from "@/components/ui";
import { TransferSummaryChip } from "@/components/TransferQueue";
import { useFileBrowser } from "@/hooks/useFileBrowser";
import { onVscodeEditComplete } from "@/services/events";
import { showVscodeEditOutcome } from "./vscodeEditFeedback";
import { getHomeDir, localOpenFolder, localStat, vscodeEditUpload } from "@/services/api";
import { sendInputDetached } from "@/services/detachedSessionInput";
import { FileEntry } from "@/types/connection";
import type { ConnectionTypeInfo } from "@/services/api";
import { isLocalConnectionConfig, isWslConnectionConfig } from "@/utils/typedConnectionConfig";
import { getWslDistroName, wslToWindowsPath, windowsToWslPath } from "@/utils/shell-detection";
import { formatBytes, formatCompactAge, formatAbsoluteTime } from "@/utils/formatters";
import {
  nextFileSort,
  resolveSymlinkTarget,
  sortNeedsMenu,
  fileListEditKey,
  isHiddenEntry,
  resolveShowHiddenFiles,
  type FileSortKey,
  type SortDirection,
} from "@/utils/fileBrowserNav";
import { resolveFeatureEnabled } from "@/utils/featureFlags";
import { fileManagerActionLabel, getPlatform, isMac } from "@/utils/platform";
import { baseNameSelectionEnd } from "@/utils/fileNameSelection";
import { frontendLog } from "@/utils/frontendLog";
import { getBasename, joinPath, normalizeDirPath, toDisplayPath } from "@/utils/paths";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { readConfigString } from "@/utils/connectionConfigFields";
import { useRovingListNav } from "@/hooks/useRovingListNav";
import { localKeyShortcut } from "@/services/localKeys";
import { useOsFileDrop } from "@/hooks/useOsFileDrop";
import { useLocalDirWatch } from "@/hooks/useLocalDirWatch";
import { ConfirmDeleteDialog } from "@/components/ui/ConfirmDeleteDialog";
import { deleteConfirmCopy } from "@/utils/deleteConfirmCopy";
import {
  fileBrowserPlaceholderTitle,
  resolveFileBrowserPlaceholder,
} from "./fileBrowserPlaceholder";
import { PermissionsDialog } from "./PermissionsDialog";
import { OwnerDialog } from "./OwnerDialog";
import { SymlinkDialog } from "./SymlinkDialog";
import {
  FileBrowserPathBar,
  historyMouseButton,
  historyShortcut,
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
import { useFileRowDnd } from "./fileBrowserDnd";
import { UndecodableNameMenuNote } from "./UndecodableNameMenuNote";
import {
  currentFolderTextPathUnavailable,
  entryAddress,
  isUndecodableEntry,
  refuseUndecodable,
  suggestValidName,
  undecodableBlocks,
  undecodableNameExplanation,
} from "@/utils/undecodableName";
import { useFileMoveTransfer, type FileWriteRequest } from "@/hooks/useFileMoveTransfer";
import { useFileDragOut } from "@/hooks/useFileDragOut";
import { useFileBookmarkScope, useFileBrowserOwnerTab } from "@/hooks/useFileBookmarkScope";
import { fileBrowserHost, remoteHostLabel } from "@/utils/fileBrowserHost";
import { FileBrowserHostLabel } from "./FileBrowserHostLabel";
import { useRemoteDesktopBrowseStore } from "@/store/remoteDesktopBrowseStore";
import { RemoteDesktopBrowseRoute } from "@/components/RemoteDesktop/RemoteDesktopBrowseRoute";
import "./FileBrowser.css";
import { isImeComposing } from "@/utils/imeComposition";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { useElementWidth } from "@/hooks/useElementWidth";
import { errorMessage } from "@/utils/errorMessage";
import { describeFileOpFailure, hasSeparateDetail } from "@/utils/fileOpError";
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
  useAgentChangesBlocked,
} from "./AgentReconnectingMenuNote";
import { parentDir } from "@/utils/paths";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { resolveUiLocale } from "@/utils/locale";
import {
  FileBrowserLoadMoreButton,
  FileBrowserMoreEntries,
  useSessionListingMore,
} from "./FileBrowserMoreEntries";
import { CutName } from "@/components/ui/TruncatedText";
import { FileRowSymlinkTarget } from "./FileRowSymlinkTarget";
/**
 * Fixed row height in px, matching `.file-browser__row` in FileBrowser.css. Rows
 * are a single line: the filename (ellipsized when it does not fit, full name in
 * its tooltip) followed by the Modified / Size columns, which hide together with
 * their headers at narrow widths (#5623); permissions are a hover-reveal overlay.
 * The list is virtualized
 * (@tanstack/react-virtual) so only the visible window of rows is mounted; a
 * uniform height keeps the windowing math exact and cheap — this constant MUST
 * stay in sync with `.file-browser__row`'s CSS height (28px).
 */
const ROW_HEIGHT = 28;

/** Extra rows rendered above/below the viewport so fast scrolls stay smooth. */
const ROW_OVERSCAN = 8;

interface FileRowProps {
  entry: FileEntry;
  vscodeAvailable: boolean;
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
  onRowClick: (entry: FileEntry, e: React.MouseEvent) => void;
  selectedCount: number;
  onMultiContextAction: (action: string) => void;
  onShareVia?: (path: string, protocol: "http" | "ftp" | "tftp") => void;
  /** Roving-tabindex value: 0 for the active row, -1 for the rest. */
  tabIndex: number;
  /** Ref callback so the parent can move focus to this row's button. */
  rowRef: (el: HTMLButtonElement | null) => void;
  /**
   * What dragging this row carries: the whole selection when the row is part of
   * a multi-selection, otherwise just the row.
   */
  dragEntries: FileEntry[];
  /** Which data columns the listing shows (#5623); a column never shows without data. */
  columns: FileListColumns;
}

/**
 * Shared menu items for file/directory actions.
 * Renders identically in both the DropdownMenu (kebab) and ContextMenu (right-click)
 * by accepting the Radix Item/Separator components as props.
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
}: {
  entry: FileEntry;
  vscodeAvailable: boolean;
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
}) {
  // While the session's agent reconnects, the actions it refuses are disabled
  // and the menu's first line says why (#7346).
  const changesBlocked = useAgentChangesBlocked();
  // A name that is not valid UTF-8 is shown lossily, so every action that
  // addresses the entry by text is disabled and the first line says why
  // (#7735); the rest act on it by its raw bytes (#7824, #7842).
  const blocked = (action: string) => undecodableBlocks(entry, action);
  // "Share via …" switches to the Services sidebar, which is always available
  // since Services graduated from the experimental switch (#5858).
  return (
    <>
      <AgentReconnectingMenuNote blocked={changesBlocked} />
      <UndecodableNameMenuNote entry={entry} />
      {entry.isDirectory && (
        <MenuItem
          disabled={blocked("open")}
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
            disabled={blocked("share")}
            onSelect={() => onShareVia(entry.path, "http")}
            data-testid={`${testIdPrefix}-share-http`}
          >
            <Globe size={ICON_SIZE.sm} /> Share this folder in a browser…
          </MenuItem>
          <MenuItem
            disabled={blocked("share")}
            onSelect={() => onShareVia(entry.path, "ftp")}
            data-testid={`${testIdPrefix}-share-ftp`}
          >
            <Globe size={ICON_SIZE.sm} /> Share this folder by FTP…
          </MenuItem>
          <MenuItem
            disabled={blocked("share")}
            onSelect={() => onShareVia(entry.path, "tftp")}
            data-testid={`${testIdPrefix}-share-tftp`}
          >
            <Globe size={ICON_SIZE.sm} /> Share this folder by TFTP…
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {entry.isDirectory && onShareVia && (
        <>
          <MenuItem
            disabled={blocked("openInExplorer")}
            onSelect={() => onContextAction(entry, "openInExplorer")}
            data-testid={`${testIdPrefix}-open-in-explorer`}
          >
            <ExternalLink size={ICON_SIZE.sm} /> {fileManagerActionLabel()}
          </MenuItem>
          {vscodeAvailable && (
            <MenuItem
              disabled={blocked("openFolderVscode")}
              onSelect={() => onContextAction(entry, "openFolderVscode")}
              data-testid={`${testIdPrefix}-open-folder-vscode`}
            >
              <CodeXml size={ICON_SIZE.sm} /> Open folder in VS Code
            </MenuItem>
          )}
          <MenuSeparator />
        </>
      )}
      {!entry.isDirectory && (
        <MenuItem
          disabled={blocked("download")}
          onSelect={() => onContextAction(entry, "download")}
          data-testid={`${testIdPrefix}-download`}
        >
          <Download size={ICON_SIZE.sm} /> Download
        </MenuItem>
      )}
      {!entry.isDirectory && (
        <MenuItem
          disabled={blocked("edit")}
          onSelect={() => onContextAction(entry, "edit")}
          data-testid={`${testIdPrefix}-edit`}
        >
          <FileEdit size={ICON_SIZE.sm} /> Edit
        </MenuItem>
      )}
      {!entry.isDirectory && vscodeAvailable && (
        <MenuItem
          disabled={blocked("vscode")}
          onSelect={() => onContextAction(entry, "vscode")}
          data-testid={`${testIdPrefix}-vscode`}
        >
          <CodeXml size={ICON_SIZE.sm} /> Open in VS Code
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem
        disabled={blocked("copy")}
        onSelect={() => onContextAction(entry, "copy")}
        shortcut={fileListShortcut("copy")}
        data-testid={`${testIdPrefix}-copy`}
      >
        <Copy size={ICON_SIZE.sm} /> Copy
      </MenuItem>
      <MenuItem
        disabled={changesBlocked || blocked("cut")}
        onSelect={() => onContextAction(entry, "cut")}
        shortcut={fileListShortcut("cut")}
        data-testid={`${testIdPrefix}-cut`}
      >
        <Scissors size={ICON_SIZE.sm} /> Cut
      </MenuItem>
      <MenuItem
        disabled={!hasClipboard || changesBlocked}
        onSelect={onPaste}
        shortcut={fileListShortcut("paste")}
        data-testid={`${testIdPrefix}-paste`}
      >
        <ClipboardPaste size={ICON_SIZE.sm} /> Paste
      </MenuItem>
      <MenuItem
        disabled={changesBlocked || blocked("moveTo")}
        onSelect={() => onContextAction(entry, "moveTo")}
        data-testid={`${testIdPrefix}-move-to`}
      >
        <FolderInput size={ICON_SIZE.sm} /> Move to…
      </MenuItem>
      <MenuItem
        disabled={changesBlocked || blocked("copyTo")}
        onSelect={() => onContextAction(entry, "copyTo")}
        data-testid={`${testIdPrefix}-copy-to`}
      >
        <CopyPlus size={ICON_SIZE.sm} /> Copy to…
      </MenuItem>
      <MenuItem
        onSelect={() => onContextAction(entry, "copyName")}
        data-testid={`${testIdPrefix}-copy-name`}
      >
        <Copy size={ICON_SIZE.sm} /> Copy name
      </MenuItem>
      <MenuItem
        disabled={blocked("copyPath")}
        onSelect={() => onContextAction(entry, "copyPath")}
        data-testid={`${testIdPrefix}-copy-path`}
      >
        <Copy size={ICON_SIZE.sm} /> Copy path
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        disabled={changesBlocked || blocked("rename")}
        onSelect={() => onContextAction(entry, "rename")}
        shortcut={localKeyShortcut("fileList", "rename")}
        data-testid={`${testIdPrefix}-rename`}
      >
        <Pencil size={ICON_SIZE.sm} /> Rename
      </MenuItem>
      {canChangePermissions && (
        <MenuItem
          disabled={changesBlocked || blocked("permissions")}
          onSelect={() => onContextAction(entry, "permissions")}
          data-testid={`${testIdPrefix}-permissions`}
        >
          <KeyRound size={ICON_SIZE.sm} /> Change permissions
        </MenuItem>
      )}
      {canChangeOwner && (
        <MenuItem
          disabled={changesBlocked || blocked("owner")}
          onSelect={() => onContextAction(entry, "owner")}
          data-testid={`${testIdPrefix}-owner`}
        >
          <UserCog size={ICON_SIZE.sm} /> Change owner
        </MenuItem>
      )}
      {canCreateSymlink && (
        <MenuItem
          disabled={changesBlocked || blocked("symlink")}
          onSelect={() => onContextAction(entry, "symlink")}
          data-testid={`${testIdPrefix}-symlink`}
        >
          <Link2 size={ICON_SIZE.sm} /> Create symlink…
        </MenuItem>
      )}
      <MenuItem
        danger
        disabled={changesBlocked || blocked("delete")}
        onSelect={() => onContextAction(entry, "delete")}
        shortcut={fileListShortcut("delete")}
        data-testid={`${testIdPrefix}-delete`}
      >
        <Trash2 size={ICON_SIZE.sm} /> Delete
      </MenuItem>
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
}: {
  count: number;
  onAction: (action: string) => void;
  onPaste: () => void;
  hasClipboard: boolean;
}) {
  const changesBlocked = useAgentChangesBlocked();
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
        disabled={changesBlocked}
        onSelect={() => onAction("cut")}
        shortcut={fileListShortcut("cut")}
        data-testid="multi-select-cut"
      >
        <Scissors size={ICON_SIZE.sm} /> Cut ({count} items)
      </MenuItem>
      <MenuItem
        disabled={!hasClipboard || changesBlocked}
        onSelect={onPaste}
        shortcut={fileListShortcut("paste")}
        data-testid="multi-select-paste"
      >
        <ClipboardPaste size={ICON_SIZE.sm} /> Paste
      </MenuItem>
      <MenuItem
        disabled={changesBlocked}
        onSelect={() => onAction("moveTo")}
        data-testid="multi-select-move-to"
      >
        <FolderInput size={ICON_SIZE.sm} /> Move to… ({count} items)
      </MenuItem>
      <MenuItem
        disabled={changesBlocked}
        onSelect={() => onAction("copyTo")}
        data-testid="multi-select-copy-to"
      >
        <CopyPlus size={ICON_SIZE.sm} /> Copy to… ({count} items)
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => onAction("download")} data-testid="multi-select-download">
        <Download size={ICON_SIZE.sm} /> Download ({count} items)
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        danger
        disabled={changesBlocked}
        onSelect={() => onAction("delete")}
        shortcut={fileListShortcut("delete")}
        data-testid="multi-select-delete"
      >
        <Trash2 size={ICON_SIZE.sm} /> Delete ({count} items)
      </MenuItem>
    </>
  );
}

/**
 * Screen-reader name for a file row: the entry name plus its type, which the
 * glyph alone conveys only visually (#4349).
 */
export function fileRowAccessibleName(entry: FileEntry): string {
  const name = baseRowAccessibleName(entry);
  return isUndecodableEntry(entry) ? `${name}, ${t("files.undecodableName.badge")}` : name;
}

/** {@link fileRowAccessibleName} without the undecodable-name note. */
function baseRowAccessibleName(entry: FileEntry): string {
  if (entry.isSymlink) {
    const kind = entry.isDirectory ? "symbolic link to a folder" : "symbolic link";
    return entry.symlinkTarget
      ? `${entry.name}, ${kind}, target ${entry.symlinkTarget}`
      : `${entry.name}, ${kind}`;
  }
  return `${entry.name}, ${entry.isDirectory ? "folder" : "file"}`;
}

/** The leading folder/file glyph shared by file rows and the rename editor. */
function FileEntryIcon({ entry }: { entry: FileEntry }) {
  // Symbolic links get a distinct badge-arrow glyph so they read differently
  // from a plain file/folder; a symlink-to-directory keeps the folder variant.
  if (entry.isSymlink) {
    return entry.isDirectory ? (
      <FolderSymlink
        size={ICON_SIZE.md}
        className="file-browser__icon file-browser__icon--folder file-browser__icon--symlink"
      />
    ) : (
      <FileSymlink size={ICON_SIZE.md} className="file-browser__icon file-browser__icon--symlink" />
    );
  }
  return entry.isDirectory ? (
    <Folder size={ICON_SIZE.md} className="file-browser__icon file-browser__icon--folder" />
  ) : (
    <File size={ICON_SIZE.md} className="file-browser__icon" />
  );
}

/**
 * Inline rename editor shown over a file row. Mirrors the New File / New Folder
 * inline-input idiom: an uncontrolled input that commits on Enter and cancels on
 * Escape (the base name is pre-selected so the extension is preserved).
 *
 * It is rendered *outside* the file listbox, absolutely positioned over the
 * row's slot (#4637): a listbox may only own options, and an option's children
 * are presentational, so a text box inside either is invalid ARIA. While the
 * rename runs, the row's option is simply not rendered and this labelled text
 * box takes its place visually.
 *
 * A name that is not valid UTF-8 (#7868) starts on a suggested valid name
 * (each U+FFFD run as `_`, selected) with a line that says so. Its shown
 * name is not its real name, so submitting it keeps the editor open and says
 * why instead of closing without a word.
 */
function RenameRow({
  entry,
  top,
  onSubmit,
  onCancel,
}: {
  entry: FileEntry;
  /** Offset of the row's virtual slot within the scrolling list, in px. */
  top: number;
  onSubmit: (entry: FileEntry, newName: string) => void;
  onCancel: () => void;
}) {
  const undecodable = isUndecodableEntry(entry);
  const suggestion = undecodable ? suggestValidName(entry.name) : null;
  const [shownNameRefused, setShownNameRefused] = useState(false);
  const hintId = useId();
  return (
    <div
      className="file-browser__row-wrapper file-browser__row-wrapper--renaming"
      style={{ transform: `translateY(${top}px)` }}
    >
      <div className="file-browser__row file-browser__row--renaming">
        <FileEntryIcon entry={entry} />
        <Input
          size="sm"
          defaultValue={suggestion ? suggestion.name : entry.name}
          autoFocus
          spellCheck={false}
          data-testid="file-row-rename-input"
          aria-label={`Rename ${entry.name}`}
          aria-describedby={suggestion ? hintId : undefined}
          error={shownNameRefused}
          onChange={() => setShownNameRefused(false)}
          onFocus={(e) => {
            // Pre-select the base name, preserving the extension; for a
            // suggested name, the characters that replaced U+FFFD.
            if (suggestion) {
              e.currentTarget.setSelectionRange(suggestion.selectionStart, suggestion.selectionEnd);
            } else {
              e.currentTarget.setSelectionRange(0, baseNameSelectionEnd(entry.name));
            }
          }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            // The editor sits inside the list's keyboard scope; keep its keys
            // (typing, Enter, Escape, arrows) from also driving the listbox's
            // roving navigation, type-ahead and activation.
            e.stopPropagation();
            if (isImeComposing(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (undecodable && e.currentTarget.value.trim() === entry.name) {
                setShownNameRefused(true);
                return;
              }
              onSubmit(entry, e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
      </div>
      {suggestion && (
        <div
          id={hintId}
          className={`file-browser__rename-hint${shownNameRefused ? " file-browser__rename-hint--error" : ""}`}
          data-testid="file-row-rename-hint"
          aria-live="polite"
        >
          {t(
            shownNameRefused
              ? "files.undecodableName.rename.unchanged"
              : "files.undecodableName.rename.hint"
          )}
        </div>
      )}
    </div>
  );
}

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
  onRowClick,
  selectedCount,
  onMultiContextAction,
  onShareVia,
  tabIndex,
  rowRef,
  dragEntries,
  columns,
}: FileRowProps) {
  // Every row is a drag source for drag-to-move; directory rows are also drop
  // targets. A row being renamed is not rendered as a FileRow at all
  // (see RenameRow), so drag-and-drop is never live during a rename.
  // A name that is not valid UTF-8 cannot be addressed, so it never drags
  // (#7735); the move it would start would be refused anyway.
  const undecodable = isUndecodableEntry(entry);
  const dnd = useFileRowDnd(entry, dragEntries, undecodable);
  const menuItemProps = {
    entry,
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

  /**
   * Keyboard path to the row's actions (#4559): Shift+F10 or the ContextMenu
   * key opens the same (selection-aware) context menu a right-click opens.
   * WKWebView on macOS has no Menu key and does not turn Shift+F10 into a
   * `contextmenu` event, so the row synthesizes one itself, anchored at the
   * row's bottom-left. `preventDefault` stops engines that *do* translate the
   * key from firing a second, native `contextmenu`.
   */
  const openRowMenuFromKeyboard = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!isContextMenuShortcut(e)) return;
    e.preventDefault();
    openContextMenuFromKeyboard(e.currentTarget);
  };

  // Files show a real byte size; directories show none. `formatBytes` returns an
  // empty string when the size is missing/invalid, so a file whose backend never
  // populated `size` gets a blank cell instead of the old "NaN GB" (#2798).
  const sizeLabel = entry.isDirectory ? "" : formatBytes(entry.size);
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <div
          ref={dnd.setNodeRef}
          className={`file-browser__row-wrapper${isSelected ? " file-browser__row-wrapper--selected" : ""}${
            dnd.isDragging ? " file-browser__row-wrapper--dragging" : ""
          }${dnd.highlight ? ` file-browser__row-wrapper--drop-${dnd.highlight}` : ""}`}
          data-drop-highlight={dnd.highlight ?? undefined}
          {...dnd.listeners}
        >
          <button
            ref={rowRef}
            className={`${ROW_FOCUS_CLASS} file-browser__row`}
            // Each row is an option of the multi-selectable file listbox
            // (#4349, #4559); the actions button beside it is hidden from
            // assistive tech and the Tab order, so the listbox only owns options.
            role="option"
            aria-selected={isSelected}
            aria-label={fileRowAccessibleName(entry)}
            // The row's keys, from the shared table in services/localKeys.ts (#6597).
            aria-keyshortcuts={
              isMac()
                ? "Enter F2 Backspace Delete Meta+Backspace Meta+C Meta+X Meta+V Shift+F10"
                : "Enter F2 Backspace Delete Control+C Control+X Control+V Shift+F10"
            }
            tabIndex={tabIndex}
            onKeyDown={openRowMenuFromKeyboard}
            data-testid={`file-row-${entry.name}`}
            // Mirrored from the wrapper so the row's own testid exposes the drop
            // state (the bridge's dragTo `observe` reads it mid-drag, #4007).
            data-drop-highlight={dnd.highlight ?? undefined}
            onClick={(e) => onRowClick(entry, e)}
            onDoubleClick={() => {
              // Directories and symlinks are followed; other files open for edit.
              if (refuseUndecodable([entry], "open")) return;
              if (entry.isDirectory || entry.isSymlink) {
                onNavigate(entry);
              } else {
                onContextAction(entry, "edit");
              }
            }}
          >
            <FileEntryIcon entry={entry} />
            <span className="file-browser__body">
              <span className="file-browser__name-line">
                <span
                  className={[
                    "file-browser__name",
                    entry.isSymlink && entry.symlinkTarget && "file-browser__name--link",
                    // Hidden (dot) entries are shown by default but dimmed (#7145).
                    isHiddenEntry(entry) && "file-browser__name--hidden",
                    undecodable && "file-browser__name--undecodable",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <CutName
                    text={entry.name}
                    tooltip={
                      undecodable
                        ? `${entry.name} — ${undecodableNameExplanation(entry)}`
                        : entry.isSymlink
                          ? entry.symlinkTarget
                            ? `${entry.name} — symbolic link → ${entry.symlinkTarget}`
                            : `${entry.name} — symbolic link`
                          : entry.name
                    }
                  />
                </span>
                {undecodable && (
                  <FileWarning
                    size={ICON_SIZE.sm}
                    className="file-browser__undecodable-icon"
                    aria-hidden="true"
                    data-testid={`file-row-undecodable-${entry.name}`}
                  />
                )}
                {entry.isSymlink && entry.symlinkTarget && (
                  <FileRowSymlinkTarget name={entry.name} target={entry.symlinkTarget} />
                )}
              </span>
            </span>
            {/* Data columns, aligned under the Modified / Size headers (#5623). A
                cell stays (blank) when its entry has no value, so columns line up. */}
            {columns.modified && (
              <span
                className="file-browser__cell file-browser__modified"
                title={entry.modified ? formatAbsoluteTime(entry.modified) || undefined : undefined}
              >
                {entry.modified ? formatCompactAge(entry.modified) : ""}
              </span>
            )}
            {columns.size && (
              <span className="file-browser__cell file-browser__size">{sizeLabel}</span>
            )}
          </button>
          {/* Hover-reveal permissions overlay: a sibling of the row button (not
              nested in it) so it can be absolutely positioned over the name's
              tail, left of the data columns, without reserving space. */}
          {entry.permissions && (
            <span className="file-browser__meta">
              <span className="file-browser__permissions">{entry.permissions}</span>
            </span>
          )}
          <div className="file-browser__row-menu">
            <DropdownMenuRoot>
              <Tooltip content="Actions" side="top">
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="file-browser__menu-reveal"
                    icon={<MoreHorizontal size={ICON_SIZE.sm} />}
                    aria-label="File actions"
                    // Mouse-only affordance (#4559): the keyboard path to a row's
                    // actions is Shift+F10 / the ContextMenu key on the row itself.
                    // Keeping this button out of the Tab order and the a11y tree
                    // keeps it from being an invalid child of the listbox.
                    aria-hidden="true"
                    tabIndex={-1}
                    data-testid={`file-row-menu-${entry.name}`}
                  />
                </DropdownMenuTrigger>
              </Tooltip>
              <DropdownMenuContent align="end">
                <FileMenuItems {...menuItemProps} testIdPrefix="file-menu" />
              </DropdownMenuContent>
            </DropdownMenuRoot>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {showMultiSelect ? (
          <MultiSelectMenuItems
            count={selectedCount}
            onAction={onMultiContextAction}
            onPaste={onPaste}
            hasClipboard={hasClipboard}
          />
        ) : (
          <FileMenuItems {...menuItemProps} testIdPrefix="context-file" />
        )}
      </ContextMenuContent>
    </ContextMenuRoot>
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
        if (agentSupportsFileBrowser && globalFileBrowserEnabled) {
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
  useEffect(() => {
    if (sidebarView !== "files") return;

    // Editor tabs: navigate to the file's parent directory. A remote editor tab
    // is session-backed and navigates through the session-mode effects below; only
    // a local editor tab drives the local pane here.
    if (activeTabContentType === "editor" && activeTabEditorMeta) {
      if (!activeTabEditorMeta.isRemote) {
        navigateLocal(parentDir(activeTabEditorMeta.filePath));
      }
      return;
    }

    const currentMode = currentFileBrowsersView().mode;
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
  ]);

  // Auto-navigate when entering local mode with no entries loaded yet.
  // Shells that don't send OSC 7 (e.g., bash) leave cwd undefined,
  // so we fall back to the user's home directory (or WSL root for WSL tabs).
  useEffect(() => {
    if (fileBrowserMode !== "local") return;
    const localFileEntries = currentFileBrowsersView().local.entries;
    if (localFileEntries.length > 0) return; // Already loaded

    if (cwd) {
      navigateLocal(wslDistro ? wslToWindowsPath(cwd, wslDistro) : cwd);
    } else if (wslDistro) {
      navigateLocal(wslToWindowsPath("/", wslDistro));
    } else {
      getHomeDir()
        .then((home) => navigateLocal(home))
        .catch(() => navigateLocal("/"));
    }
  }, [fileBrowserMode, navigateLocal, cwd, wslDistro]);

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
    navigateSession(sessionFileBrowserId, cwd ?? "~");
  }, [fileBrowserMode, sessionFileBrowserId, navigateSession, cwd, remoteDesktopSessionId]);

  // (Removed in #2421 / #2422) The SSH-specific standalone SFTP browser and its
  // auto-connect effect. SSH now browses through the session layer (mode
  // "session") like every other remote type, and the legacy `sftpSessionId` store
  // model has been retired.

  // Callback to jump the file browser back to the terminal's current CWD.
  const navigateToCwd = useCallback(() => {
    if (!cwd) return;
    const currentMode = currentFileBrowsersView().mode;
    if (currentMode === "local") {
      navigateLocal(wslDistro ? wslToWindowsPath(cwd, wslDistro) : cwd);
    }
  }, [cwd, wslDistro, navigateLocal]);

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
    const cdCmd = /^[A-Za-z]:/.test(path)
      ? `cd "${path.replace(/"/g, '\\"')}"` // Windows path: double quotes
      : `cd -- '${path.replace(/'/g, "'\\''")}'`; // Unix path: single quotes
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
    });
  }, [
    activeTab,
    activeTabContentType,
    activeTabConnectionType,
    remoteAgents,
    globalFileBrowserEnabled,
    fileBrowserEnabled,
    connectionTypes,
  ]);

  return { navigateToCwd, hasCwd: !!cwd, cdToCurrentPath, canCd, placeholder };
}

/** Props for {@link FileBrowserErrorActions}. */
interface FileBrowserErrorActionsProps {
  /** Re-invoke the directory listing. Returns a promise so Retry shows a pending state. */
  onRetry: () => void | Promise<void>;
  /** Dismiss the error and return the browser to a usable state. */
  onDismiss: () => void;
  /** Root for the two controls' `data-testid`s (`<prefix>-retry` / `<prefix>-dismiss`). */
  testIdPrefix: string;
}

/**
 * Recovery controls shown on a failed directory listing: a **Retry**
 * that re-invokes the listing (driving the Button's async pending state) and a
 * **Close** that clears the error so the placeholder/banner is no longer a
 * dead-end. Composed from the shared `Button` primitive.
 */
function FileBrowserErrorActions({
  onRetry,
  onDismiss,
  testIdPrefix,
}: FileBrowserErrorActionsProps) {
  return (
    <div className="file-browser__error-actions">
      <Button
        variant="secondary"
        size="sm"
        icon={<RefreshCw size={ICON_SIZE.sm} />}
        onClick={onRetry}
        data-testid={`${testIdPrefix}-retry`}
      >
        Retry
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon={<X size={ICON_SIZE.sm} />}
        onClick={onDismiss}
        data-testid={`${testIdPrefix}-dismiss`}
      >
        Close
      </Button>
    </div>
  );
}

export function FileBrowser() {
  const { navigateToCwd, hasCwd, cdToCurrentPath, canCd, placeholder } = useFileBrowserSync();
  // The refresh spinner is static under reduced motion (#4039); the refresh
  // button then carries a steady "Refreshing…" label instead.
  const reducedMotion = usePrefersReducedMotion();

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
    downloadFile,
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
  const [newDirName, setNewDirName] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastClickedPath, setLastClickedPath] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);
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

  // Scroll container for the row list; the virtualizer measures and scrolls it.
  const listRef = useRef<HTMLDivElement>(null);

  // Only the visible window of rows (+overscan) is mounted, so a directory with
  // thousands of entries no longer renders thousands of DOM nodes. Uniform row
  // height (ROW_HEIGHT) keeps the layout math exact; the scroll + scrollbar stay
  // on `.file-browser__list`, so the global scrollbar styling is reused as-is.
  const rowVirtualizer = useVirtualizer({
    count: displayEntries.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: ROW_OVERSCAN,
    // Key rows by path so selection/focus survive scroll-driven remounts.
    // Keyed by the address: two names can share a lossy path (#7824).
    getItemKey: (index) => {
      const entry = displayEntries[index];
      return entry ? entryAddress(entry) : index;
    },
    // Reset the `isScrolling` flag from the native `scrollend` event where the
    // platform supports it, rather than arming a 150ms debounce on every scroll.
    // Where `scrollend` is unavailable react-virtual falls back to the debounce,
    // whose timer its own cleanup cancels on unmount (virtual-core >= 3.17.8,
    // #3056) — so no global `onscrollend` shim is needed for teardown safety.
    useScrollendEvent: true,
    // `useFlushSync` stays at react-virtual's default (true) on purpose (#3897):
    // flushing scroll updates synchronously keeps rows painted during fast scrolls.
    // Batching them (`false`) would silence a jsdom-only flushSync warning but risks
    // blank/flickering rows that no automated check here can rule out. The warning
    // is filtered in the FileBrowser tests instead (app/src/test/consoleGuard.ts).
  });

  // Roving-tabindex keyboard navigation over the displayed rows. The hook owns
  // the active focus index, the type-ahead buffer, and the per-row ref wiring;
  // selection/navigation semantics are supplied below via makeKeyDownHandler.
  // The scroll callback lets the hook mount an off-screen focus target (via the
  // virtualizer) before focusing it — essential once rows are windowed.
  const { activeIndex, setActiveIndex, getRowRef, reset, focusRow, makeKeyDownHandler } =
    useRovingListNav<FileEntry, HTMLButtonElement>(displayEntries, (e) => e.name, {
      onScrollToIndex: (index) => rowVirtualizer.scrollToIndex(index),
    });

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

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set());
    setLastClickedPath(null);
  }, []);

  // Full reset when the listing changes underfoot (navigation): drop the
  // selection, return roving focus to the top, and clear any active filter.
  const resetNavState = useCallback(() => {
    clearSelection();
    reset();
    setFilterQuery("");
  }, [clearSelection, reset]);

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

  const handleBrowserKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = historyShortcut(e);
      if (step) {
        e.preventDefault();
        handleHistoryStep(step);
        return;
      }
      handleEditPathShortcut(e);
    },
    [handleHistoryStep, handleEditPathShortcut]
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
    rememberCurrentFolder();
    navigateToCwd();
  }, [rememberCurrentFolder, navigateToCwd]);

  const toggleSort = useCallback((key: FileSortKey) => {
    setSort((prev) => nextFileSort(prev, key));
  }, []);

  const sessionFileBrowserId = useAppStore((s) => s.sessionFileBrowserId);
  const bookmarkScope = useFileBookmarkScope(mode, sessionFileBrowserId);
  const ownerTab = useFileBrowserOwnerTab(mode, sessionFileBrowserId);
  const host = useMemo(() => fileBrowserHost(mode, ownerTab), [mode, ownerTab]);
  // The session's agent is reconnecting (#7346): the changes it refuses are
  // disabled, say why, and are stopped on every other path to them.
  const changesBlocked = useAgentReconnecting(mode === "session" ? agentIdOfTab(ownerTab) : null);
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
  // into the current folder, through the same exists-check and "Upload and
  // replace?" prompt as a move/paste, with Replace / Keep both / Skip (#5157).
  // Several files are checked as one batch: one question covers all their
  // existing names, with Cancel stopping the rest (#6521).
  const buildUploadRequest = useCallback(
    async (localPath: string): Promise<FileWriteRequest | null> => {
      const name = getBasename(localPath) || (mode === "local" ? "file" : "upload");
      // Dropping a local file onto its own folder is a no-op, not a conflict.
      if (mode === "local" && normalizeDirPath(localPath) === joinPath(currentPath, name)) {
        return null;
      }
      // Shapes the "Keep Both" name and the prompt's size/date line; an
      // unreadable path counts as a file of unknown size.
      const stat = await withLoggedFallback(
        localStat(localPath),
        null,
        "file_browser",
        `stat of ${localPath} before upload`,
        "debug"
      );
      return {
        verb: "Upload",
        destDir: currentPath,
        name,
        isDirectory: stat?.isDirectory ?? false,
        allowKeepBoth: true,
        // Shown beside the existing file's size and date in the prompt (#6621).
        incoming:
          stat && !stat.isDirectory ? { size: stat.size, modified: stat.modified || null } : null,
        // The upload legs own their progress/success/error feedback, except a
        // no-clobber refusal, which re-opens the prompt. Only a confirmed
        // Replace writes over the file there (#7734).
        run: (destName, overwrite) => uploadFileFromPath(localPath, { destName, overwrite }),
      };
    },
    [mode, currentPath, uploadFileFromPath]
  );

  const guardedUploadMany = useCallback(
    async (localPaths: string[]) => {
      const requests: FileWriteRequest[] = [];
      for (const localPath of localPaths) {
        const request = await buildUploadRequest(localPath);
        if (request) requests.push(request);
      }
      await requestWriteBatch(requests);
    },
    [buildUploadRequest, requestWriteBatch]
  );

  const handleOsDrop = guardedUploadMany;

  const { isDragOver } = useOsFileDrop(containerRef, handleOsDrop);

  const handleUploadClick = useCallback(
    () => uploadFile(guardedUploadMany),
    [uploadFile, guardedUploadMany]
  );

  // Drag rows out of the window onto the OS file manager (#3457).
  const handleDragOut = useFileDragOut(
    mode === "session"
      ? { mode, sessionId: sessionFileBrowserId, transferQueueCapable: supportsDragOut }
      : { mode }
  );

  // Entries a drag of a selected row carries (the whole multi-selection).
  const selectedEntries = useMemo(
    () => displayEntries.filter((e) => selectedPaths.has(entryAddress(e))),
    [displayEntries, selectedPaths]
  );

  const handleContextAction = useCallback(
    (entry: FileEntry, action: string) => {
      if (isBlockedFileAction(action) && refuseAgentChangeWhileReconnecting(changesBlocked)) return;
      if (refuseUndecodable([entry], action)) return;
      switch (action) {
        case "edit":
          if (mode === "local") {
            useAppStore.getState().openEditorTab(entry.path, false);
          } else if (mode === "session" && sessionFileBrowserId) {
            // Session-layer browsing (FTP, Docker, agent sessions): the editor
            // reads and writes through session_read_file / session_write_file. (#1557)
            useAppStore.getState().openEditorTab(entry.path, true, entry.permissions, {
              sessionId: sessionFileBrowserId,
              connectionType: activeTabConnectionType ?? "remote-session",
            });
          }
          break;
        case "download":
          // downloadFile surfaces its own feedback on every backend:
          // the SFTP-backed path via the transfer channel, and the local Save-as
          // copy + byte-based (Docker / FTP / agent) round-trip via a
          // loading→success/error toast.
          void downloadFile(entryAddress(entry), entry.name);
          break;
        case "vscode":
          openInVscode(entry.path).catch((err: unknown) => {
            frontendLog("file_browser", `Open in VS Code failed: ${errorMessage(err)}`);
            toast.failure({ title: `Couldn't open "${entry.name}" in VS Code`, reason: err });
          });
          break;
        case "openInExplorer":
          // Local-only: open the OS-native file manager at this folder.
          localOpenFolder(entry.path).catch((err: unknown) => {
            frontendLog("file_browser", `Open in file manager failed: ${errorMessage(err)}`);
            toast.failure({
              title: `Couldn't open "${entry.name}" in the file manager`,
              reason: err,
            });
          });
          break;
        case "openFolderVscode":
          // Local-only: open this folder as a VS Code workspace (`code <dir>`).
          openInVscode(entry.path).catch((err: unknown) => {
            frontendLog("file_browser", `Open folder in VS Code failed: ${errorMessage(err)}`);
            toast.failure({ title: `Couldn't open "${entry.name}" in VS Code`, reason: err });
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
          writeClipboard(entry.name)
            // toast-policy: no-in-place-surface — the name is on the clipboard
            .then(() => toast.success("Copied name"))
            .catch((err: unknown) => {
              frontendLog("file_browser", `Copy name failed: ${errorMessage(err)}`);
              toast.failure({ title: "Couldn't copy name", reason: err });
            });
          break;
        case "copyPath":
          writeClipboard(clipboardPath(entry.path))
            // toast-policy: no-in-place-surface — the path is on the clipboard
            .then(() => toast.success("Copied path"))
            .catch((err: unknown) => {
              frontendLog("file_browser", `Copy path failed: ${errorMessage(err)}`);
              toast.failure({ title: "Couldn't copy path", reason: err });
            });
          break;
        case "rename": {
          // Inline rename: the row renders an editable input (see FileRow).
          setRenamingPath(entryAddress(entry));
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
        case "delete": {
          setDeleteConfirm({
            ...deleteConfirmCopy([entry], remoteHostLabel(host)),
            onConfirm: () => {
              // The row goes away; that is the confirmation (#5859).
              deleteEntry(entryAddress(entry), entry.isDirectory).catch((err: unknown) =>
                showFileOpFailure("delete", entry.name, err)
              );
            },
          });
          break;
        }
      }
    },
    [
      mode,
      sessionFileBrowserId,
      activeTabConnectionType,
      downloadFile,
      openInVscode,
      copyEntry,
      cutEntry,
      deleteEntry,
      showFileOpFailure,
      host,
      clipboardPath,
      changesBlocked,
    ]
  );

  // Ending a rename (commit or cancel) hands focus back to the renamed row, so
  // keyboard users land where they started instead of on <body> (#4637). The
  // row remounts once `renamingPath` clears; the roving hook defers the focus
  // until it is in the DOM.
  const endRename = useCallback(
    (path: string) => {
      setRenamingPath(null);
      const index = displayEntries.findIndex((fe) => entryAddress(fe) === path);
      if (index >= 0) focusRow(index);
    },
    [displayEntries, focusRow]
  );

  const handleRenameSubmit = useCallback(
    (entry: FileEntry, rawName: string) => {
      endRename(entryAddress(entry));
      const newName = rawName.trim();
      if (!newName || newName === entry.name) return;
      // Same exists-check and "Rename and Replace?" prompt as a move (#5157).
      void requestWrite({
        verb: "Rename",
        destDir: parentDir(entry.path),
        name: newName,
        isDirectory: entry.isDirectory,
        run: (name, overwrite) =>
          renameEntry(entry.path, name, { overwrite, source: entryAddress(entry) }),
        onError: (err) => showFileOpFailure("rename", entry.name, err),
      });
    },
    [renameEntry, endRename, requestWrite, showFileOpFailure]
  );

  const handleRenameCancel = useCallback(() => {
    if (renamingPath !== null) endRename(renamingPath);
  }, [renamingPath, endRename]);

  // Where the inline rename editor goes: over the renamed row's virtual slot,
  // while that slot is in the rendered window (#4637). Not memoized: the
  // virtualizer instance is stable while its window moves with every scroll.
  let renamingSlot: { entry: FileEntry; top: number } | null = null;
  if (renamingPath !== null) {
    for (const virtualRow of rowVirtualizer.getVirtualItems()) {
      const entry = displayEntries[virtualRow.index];
      if (entry && entryAddress(entry) === renamingPath) {
        renamingSlot = { entry, top: virtualRow.start };
        break;
      }
    }
  }

  const handleApplyPermissions = useCallback(
    async (entry: FileEntry, newMode: number) => {
      try {
        await setPermissions(entry.path, newMode);
        // toast-policy: no-in-place-surface — the file list shows no permissions
        toast.success(`Permissions updated for "${entry.name}"`);
      } catch (err) {
        showFileOpFailure("change permissions for", entry.name, err);
        // Re-throw so the dialog stays open and its Apply button resets.
        throw err;
      }
    },
    [setPermissions, showFileOpFailure]
  );

  const handleApplyOwner = useCallback(
    async (entry: FileEntry, uid: number | null, gid: number | null) => {
      try {
        await setOwner(entry.path, uid, gid);
        // toast-policy: no-in-place-surface — the file list shows no owner
        toast.success(`Owner updated for "${entry.name}"`);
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

  const handleRowClick = useCallback(
    (entry: FileEntry, e: React.MouseEvent) => {
      const index = displayEntries.findIndex((fe) => entryAddress(fe) === entryAddress(entry));
      if (index >= 0) setActiveIndex(index);
      if (e.ctrlKey || e.metaKey) {
        // Toggle this entry's selection
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(entryAddress(entry))) {
            next.delete(entryAddress(entry));
          } else {
            next.add(entryAddress(entry));
          }
          return next;
        });
        setLastClickedPath(entryAddress(entry));
      } else if (e.shiftKey && lastClickedPath) {
        // Range-select from lastClickedPath to this entry using the display order
        const paths = displayEntries.map((fe) => entryAddress(fe));
        const anchorIdx = paths.indexOf(lastClickedPath);
        const targetIdx = paths.indexOf(entryAddress(entry));
        if (anchorIdx >= 0 && targetIdx >= 0) {
          const [start, end] =
            anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
          setSelectedPaths(new Set(paths.slice(start, end + 1)));
        }
      } else {
        // Plain click: select only this entry
        setSelectedPaths(new Set([entryAddress(entry)]));
        setLastClickedPath(entryAddress(entry));
      }
    },
    [displayEntries, lastClickedPath, setActiveIndex]
  );

  // Wire the roving-nav keydown handler to this browser's selection and
  // navigation semantics. The hook owns focus movement and type-ahead; these
  // callbacks apply selection changes (range/single/all/clear) and route
  // Enter/F2/Backspace to the corresponding file-browser actions.
  const handleNavKeyDown = useMemo(
    () =>
      makeKeyDownHandler({
        onActivate: (entry) => {
          if (entry.isDirectory || entry.isSymlink) handleNavigate(entry);
          else handleContextAction(entry, "edit");
        },
        onNavigateUp: handleNavigateUp,
        onRename: (entry) => handleContextAction(entry, "rename"),
        onSelectAll: () => {
          setSelectedPaths(new Set(displayEntries.map((fe) => entryAddress(fe))));
          if (displayEntries.length > 0) {
            setLastClickedPath(entryAddress(displayEntries[displayEntries.length - 1]));
          }
        },
        onClearSelection: clearSelection,
        getAnchorIndex: () =>
          lastClickedPath
            ? displayEntries.findIndex((fe) => entryAddress(fe) === lastClickedPath)
            : -1,
        onSelectRange: (start, end) =>
          setSelectedPaths(
            new Set(displayEntries.slice(start, end + 1).map((fe) => entryAddress(fe)))
          ),
        onSelectSingle: (entry) => {
          setSelectedPaths(new Set([entryAddress(entry)]));
          setLastClickedPath(entryAddress(entry));
        },
      }),
    [
      makeKeyDownHandler,
      displayEntries,
      lastClickedPath,
      clearSelection,
      handleNavigate,
      handleNavigateUp,
      handleContextAction,
    ]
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
        case "download": {
          // Reuse the single-download path for each selected entry:
          // every download surfaces its own transfer feedback. A selected
          // folder is flagged so a session download copies its tree into a
          // picked folder instead of a single-file download of the folder path
          // (#3944); a local Save-as copies a folder in the backend. Sequential
          // so the Save-as dialogs don't race.
          void (async () => {
            for (const entry of entries) {
              await downloadFile(entryAddress(entry), entry.name, entry.isDirectory);
            }
          })();
          break;
        }
        case "delete": {
          setDeleteConfirm({
            ...deleteConfirmCopy(entries, remoteHostLabel(host)),
            onConfirm: () => {
              // Settle every delete independently so a partial failure never
              // hides which items were actually removed (#1394).
              void Promise.allSettled(
                entries.map((e) => deleteEntry(entryAddress(e), e.isDirectory))
              ).then((results) => {
                const failed = entries.filter((_, i) => results[i].status === "rejected");
                const deleted = entries.length - failed.length;
                const noun = (n: number) => (n === 1 ? "item" : "items");
                // A clean delete shows as the rows going away (#5859).
                if (failed.length > 0) {
                  const names = failed.map((e) => e.name).join(", ");
                  toast.failure({
                    title: `Couldn't delete ${failed.length} ${noun(failed.length)}`,
                    reason: `${names} (${deleted} ${noun(deleted)} deleted)`,
                  });
                }
              });
              setSelectedPaths(new Set());
              setLastClickedPath(null);
            },
          });
          break;
        }
      }
    },
    [
      displayEntries,
      selectedPaths,
      copyEntry,
      cutEntry,
      deleteEntry,
      downloadFile,
      host,
      changesBlocked,
    ]
  );

  // Delete and Ctrl/Cmd+C, X, V on the list run the same actions as the row
  // menus (#6642): copy / cut / delete act on the selection (one row → the
  // single-row action and its confirmation; several → the multi-select one),
  // paste goes into the current folder. Every other key is roving navigation.
  // Keys typed into a text field inside the list (the inline rename) stay its own.
  const handleListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target?.closest?.("input, textarea, [contenteditable='true']");
      const edit = typing || isImeComposing(e) ? null : fileListEditKey(e);
      if (edit === null) {
        handleNavKeyDown(e);
        return;
      }
      if (edit === "paste") {
        if (!fileClipboard) return;
        e.preventDefault();
        handlePaste();
        return;
      }
      if (selectedEntries.length === 0) return;
      e.preventDefault();
      if (selectedEntries.length === 1) handleContextAction(selectedEntries[0], edit);
      else handleMultiAction(edit);
    },
    [
      handleNavKeyDown,
      fileClipboard,
      handlePaste,
      selectedEntries,
      handleContextAction,
      handleMultiAction,
    ]
  );

  const handleCreateDir = useCallback(() => {
    if (newDirName && newDirName.trim()) {
      const name = newDirName.trim();
      // The new row is the confirmation (#5859).
      createDirectory(name).catch((err: unknown) => showFileOpFailure("create folder", name, err));
      setNewDirName(null);
    }
  }, [newDirName, createDirectory, showFileOpFailure]);

  const handleCreateFile = useCallback(() => {
    if (newFileName && newFileName.trim()) {
      const name = newFileName.trim();
      // Same exists-check and "Create and Replace?" prompt as a move (#5157).
      void requestWrite({
        verb: "Create",
        destDir: currentPath,
        name,
        run: (fileName, overwrite) => createFile(fileName, { overwrite }),
        onError: (err) => showFileOpFailure("create file", name, err),
      });
      setNewFileName(null);
    }
  }, [newFileName, createFile, requestWrite, currentPath, showFileOpFailure]);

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
    writeClipboard(clipboardPath(currentPath))
      // toast-policy: no-in-place-surface — the path is on the clipboard
      .then(() => toast.success("Copied path"))
      .catch((err: unknown) => {
        frontendLog("file_browser", `Copy path failed: ${errorMessage(err)}`);
        toast.failure({ title: "Couldn't copy path", reason: err });
      });
  }, [currentPath, clipboardPath]);

  // A folder whose own or an ancestor's name is not valid UTF-8 (#7852): the
  // actions that hand its path on as text are disabled, and say why.
  const currentFolderNote = currentFolderTextPathUnavailable(currentPath);
  const headerActions = buildFileBrowserActions({
    mode: mode === "session" ? "session" : "local",
    currentPath,
    isLoading,
    reducedMotion,
    hasCwd,
    canCd,
    showHiddenFiles,
    vscodeAvailable,
    fileManagerLabel,
    pasteTooltip: fileClipboard
      ? fileClipboard.entries.length === 1
        ? `Paste "${fileClipboard.entries[0].name}" (${fileClipboard.operation})`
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
    onRefresh: refresh,
    onOpenTransferView: handleOpenTransferView,
    onToggleHidden: () => updateLayoutConfig({ showHiddenFiles: !showHiddenFiles }),
    onOpenInFileManager: handleOpenInExplorer,
    onOpenInVscode: handleOpenFolderInVscode,
    onUpload: handleUploadClick,
    onPaste: handlePaste,
    onNewFile: () => setNewFileName(""),
    onNewFolder: () => {
      if (!refuseAgentChangeWhileReconnecting(changesBlocked)) setNewDirName("");
    },
    changesUnavailable: changesBlocked ? agentChangesUnavailableReason() : null,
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
        <EmptyState
          icon={<MonitorOff size={ICON_SIZE.md} aria-hidden />}
          title={fileBrowserPlaceholderTitle(placeholder)}
          action={placeholder.kind === "no-tab" ? <FileBrowserEmptyActions /> : undefined}
          data-testid="file-browser-placeholder"
        />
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
            icon={<AlertCircle size={ICON_SIZE.md} aria-hidden />}
            title={error}
            role="alert"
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
      <AgentChangesBlockedContext.Provider value={changesBlocked}>
        <FileBrowserDndProvider onDrop={guardedTransfer} onDragOut={handleDragOut}>
          {isDragOver && (
            <div className="file-browser__drag-overlay" data-testid="file-browser-drag-overlay">
              <Upload size={ICON_SIZE.xl} />
              <span>{mode === "local" ? "Drop to copy here" : "Drop to upload"}</span>
            </div>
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

          <div className="file-browser__subbar">
            <SearchInput
              size="sm"
              value={filterQuery}
              onValueChange={setFilterQuery}
              placeholder="Filter"
              aria-label="Filter files"
              data-testid="file-browser-filter"
              clearLabel="Clear filter"
              clearTestId="file-browser-filter-clear"
            />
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

          {changesBlocked && (
            <p
              className="file-browser__agent-reconnecting"
              role="status"
              data-testid="file-browser-agent-reconnecting"
            >
              {agentChangesUnavailableReason()}
            </p>
          )}

          {error && (
            <div className="file-browser__error">
              <div className="file-browser__error-message">
                <AlertCircle size={ICON_SIZE.sm} />
                <span>{error}</span>
              </div>
              <FileBrowserErrorActions
                onRetry={refresh}
                onDismiss={dismissError}
                testIdPrefix="file-browser-error"
              />
            </div>
          )}

          {newFileName !== null && (
            <div className="file-browser__new-dir">
              <Input
                size="sm"
                placeholder="File name"
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter") handleCreateFile();
                  if (e.key === "Escape") setNewFileName(null);
                }}
                autoFocus
                data-testid="file-browser-new-file-input"
              />
              <Tooltip content="Create" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<FilePlus size={ICON_SIZE.sm} />}
                  onClick={handleCreateFile}
                  aria-label="Create file"
                  data-testid="file-browser-new-file-confirm"
                />
              </Tooltip>
            </div>
          )}

          {newDirName !== null && (
            <div className="file-browser__new-dir">
              <Input
                size="sm"
                placeholder="Folder name"
                value={newDirName}
                onChange={(e) => setNewDirName(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter") handleCreateDir();
                  if (e.key === "Escape") setNewDirName(null);
                }}
                autoFocus
                data-testid="file-browser-new-folder-input"
              />
              <Tooltip content="Create" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<FolderPlus size={ICON_SIZE.sm} />}
                  onClick={handleCreateDir}
                  aria-label="Create folder"
                  data-testid="file-browser-new-folder-confirm"
                />
              </Tooltip>
            </div>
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
                  className="file-browser__list"
                  data-testid="file-browser-list"
                  // Not a control: the listbox inside is. This catches its rows' keys
                  // and a click on empty space (Escape clears the selection too).
                  role="presentation"
                  onKeyDown={handleListKeyDown}
                  onClick={(e) => {
                    // Clicking empty space (the list itself or the virtual spacer,
                    // never a row) clears the selection.
                    const target = e.target as HTMLElement;
                    if (
                      target === e.currentTarget ||
                      target.classList.contains("file-browser__list-inner")
                    ) {
                      clearSelection();
                    }
                  }}
                >
                  {displayEntries.length === 0 ? (
                    filterQuery && listingMore ? (
                      <EmptyState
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
                      <EmptyState
                        title={filterQuery ? "No files match the filter" : "This folder is empty"}
                      />
                    )
                  ) : (
                    <div
                      className="file-browser__list-inner"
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
                        // The row being renamed is drawn by RenameRow, outside the
                        // listbox (#4637); its slot stays reserved by the spacer.
                        if (!entry || entryAddress(entry) === renamingPath) return null;
                        return (
                          <div
                            key={virtualRow.key}
                            className="file-browser__virtual-row"
                            role="presentation"
                            style={{ transform: `translateY(${virtualRow.start}px)` }}
                          >
                            <FileRow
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
                              onRowClick={handleRowClick}
                              selectedCount={selectedPaths.size}
                              onMultiContextAction={handleMultiAction}
                              onShareVia={mode === "local" ? handleShareVia : undefined}
                              tabIndex={index === activeIndex ? 0 : -1}
                              rowRef={getRowRef(index)}
                              columns={columns}
                              dragEntries={
                                selectedPaths.has(entryAddress(entry)) && selectedEntries.length > 1
                                  ? selectedEntries
                                  : [entry]
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {renamingSlot && (
                    <RenameRow
                      entry={renamingSlot.entry}
                      top={renamingSlot.top}
                      onSubmit={handleRenameSubmit}
                      onCancel={handleRenameCancel}
                    />
                  )}
                </div>
              )}
            </ContextMenuTrigger>
            <ContextMenuContent>
              <MenuItem
                disabled={!fileClipboard}
                onSelect={handlePaste}
                shortcut={fileListShortcut("paste")}
                data-testid="context-bg-paste"
              >
                <ClipboardPaste size={ICON_SIZE.sm} /> Paste
              </MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => setNewFileName("")} data-testid="context-bg-new-file">
                <FilePlus size={ICON_SIZE.sm} /> New file
              </MenuItem>
              <MenuItem onSelect={() => setNewDirName("")} data-testid="context-bg-new-folder">
                <FolderPlus size={ICON_SIZE.sm} /> New folder
              </MenuItem>
            </ContextMenuContent>
          </ContextMenuRoot>
        </FileBrowserDndProvider>
      </AgentChangesBlockedContext.Provider>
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
      {selectedPaths.size > 0 && (
        <div className="file-browser__statusbar">
          <span className="file-browser__selected-count" data-testid="file-browser-selected-count">
            {selectedPaths.size} selected
          </span>
        </div>
      )}
      <ConfirmDeleteDialog
        open={deleteConfirm !== null}
        title={deleteConfirm?.title}
        message={deleteConfirm?.message ?? ""}
        onConfirm={() => {
          deleteConfirm?.onConfirm();
          setDeleteConfirm(null);
        }}
        onCancel={() => setDeleteConfirm(null)}
      />
      <PermissionsDialog
        entry={permissionsTarget}
        onApply={handleApplyPermissions}
        onClose={() => setPermissionsTarget(null)}
      />
      <OwnerDialog
        entry={ownerTarget}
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
