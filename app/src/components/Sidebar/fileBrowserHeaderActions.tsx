import {
  ArrowLeft,
  ArrowRight,
  ClipboardPaste,
  CodeXml,
  Columns2,
  ExternalLink,
  FilePlus,
  FolderPlus,
  FolderUp,
  Plus,
  RefreshCw,
  Upload,
  LocateFixed,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type React from "react";
import type { FileBrowserAction } from "./FileBrowserActions";
import { FileSortSubmenu, type FileSort } from "./FileSortSubmenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { navHistoryLabel } from "@/utils/fileBrowserNav";
import { isRootDir } from "@/utils/paths";
import { historyTooltip } from "./FileBrowserHistoryButtons";
import { OPEN_TERMINAL_HERE_LABEL } from "./openTerminalHere";
import { commandIcon } from "@/services/commandIcons";

/** The New terminal glyph, shared by every "Open a terminal here" (#8847). */
const NewTerminalIcon = commandIcon("new-terminal");

/** What {@link buildFileBrowserActions} needs to know about the browser. */
export interface FileBrowserActionsInput {
  mode: "local" | "session";
  currentPath: string;
  isLoading: boolean;
  /** Reduced motion: Refresh shows "Refreshing…" instead of a spinning icon. */
  reducedMotion: boolean;
  hasCwd: boolean;
  /**
   * Why the terminal's folder is unknown while `hasCwd` is false (#8929), e.g.
   * "the terminal hasn't reported its folder". The disabled entry names it.
   */
  cwdUnavailable?: string | null;
  canCd: boolean;
  showHiddenFiles: boolean;
  vscodeAvailable: boolean;
  /** OS-worded "Reveal in Finder" / "Open in File Explorer" label. */
  fileManagerLabel: string;
  /** Tooltip of Paste when the clipboard holds entries, else `null` (Paste disabled). */
  pasteTooltip: string | null;
  /**
   * Why changes on the host are unavailable right now, or `null`: the
   * session's agent is reconnecting (#7346). New ▸ Folder and Paste are then
   * disabled; Paste shows the reason as its tooltip.
   */
  changesUnavailable?: string | null;
  /**
   * The browsed session is down or reconnecting (#8930): New ▸ File and the
   * uploads are disabled too, since nothing reaches the host until it is back.
   */
  sessionDown?: boolean;
  /**
   * Why the current folder's path cannot be handed on as text, or `null`: the
   * folder's own name or one above it is not valid UTF-8, so it is addressed
   * by its raw bytes (#7852). Copy path, cd the terminal here, the file
   * manager and VS Code are then disabled; the "…" menu's note says why.
   */
  textPathUnavailable?: string | null;
  /** The bookmarks sub-menu node for the overflow menu. */
  bookmarksMenu: React.ReactNode;
  /** The folder Back opens, or `null` (#7101). */
  backTarget: string | null;
  /** The folder Forward opens, or `null` (#7101). */
  forwardTarget: string | null;
  onBack: () => void;
  onForward: () => void;
  onNavigateUp: () => void;
  onNavigateToCwd: () => void;
  onCdHere: () => void;
  /**
   * Open a new terminal in the current folder (#8847), or `undefined` where
   * the browsed files have no shell that can start there (the entry is then
   * not offered).
   */
  onOpenTerminalHere?: () => void;
  onRefresh: () => void;
  onOpenTransferView: () => void;
  onToggleHidden: () => void;
  onOpenInFileManager: () => void;
  onOpenInVscode: () => void;
  /** Upload files picked in the OS dialog (several at once, #6165). */
  onUpload: () => void;
  /** Upload folders picked in the OS dialog, each with its tree (#8801). */
  onUploadFolder: () => void;
  onPaste: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  /** Copy the current folder's full path to the clipboard (#5624). */
  onCopyPath: () => void;
  /** The file list's active sort, offered as the "Sort by" sub-menu (#5671). */
  sort: FileSort;
  /**
   * Whether the column headers cannot change the sort right now (a column is
   * hidden at this width, #5832). Only then does the menu offer "Sort by":
   * otherwise the headers are the one sort control.
   */
  sortInMenu: boolean;
  onSort: (sort: FileSort) => void;
}

/**
 * Whether `path` is a filesystem root with no parent: "/", a drive root in
 * either separator ("C:/", "C:\\") or a UNC share root (#6396).
 */
export const isRootPath = isRootDir;

/** What {@link buildFileNavActions} needs to know about a file listing. */
export interface FileNavActionsInput {
  /** Test-id prefix: `<prefix>-back`, `-forward`, `-up` and `-refresh`. */
  testIdPrefix: string;
  /**
   * Prefix of the buttons' accessible names, for a view that shows two
   * listings ("Local: Go up one folder" in a transfer pane).
   */
  labelPrefix?: string;
  currentPath: string;
  isLoading: boolean;
  /** Reduced motion: Refresh shows "Refreshing…" instead of a spinning icon. */
  reducedMotion: boolean;
  /** The folder Back opens, or `null` (#7101). */
  backTarget: string | null;
  /** The folder Forward opens, or `null` (#7101). */
  forwardTarget: string | null;
  onBack: () => void;
  onForward: () => void;
  onNavigateUp: () => void;
  onRefresh: () => void;
  /** Nothing listed yet (an unconnected transfer pane): every button is off. */
  disabled?: boolean;
}

/**
 * A file listing's pinned navigation, in display order: Back, Forward (#7101),
 * Up and Refresh. The sidebar file browser and each transfer-view pane take
 * their navigation from here, so both draw the same glyphs in the same order
 * (#8315); Up is the parent-folder glyph, never the queue's upload arrow.
 */
export function buildFileNavActions(input: FileNavActionsInput): FileBrowserAction[] {
  const refreshing = input.isLoading;
  const off = !!input.disabled;
  const prefix = input.labelPrefix ? `${input.labelPrefix}: ` : "";
  const id = input.testIdPrefix;
  return [
    {
      id: "back",
      label: `${prefix}${navHistoryLabel("back", input.backTarget)}`,
      tooltip: historyTooltip("back", input.backTarget),
      icon: <ArrowLeft size={ICON_SIZE.sm} />,
      iconName: "arrow-left",
      onClick: input.onBack,
      disabled: off || input.backTarget === null,
      testId: `${id}-back`,
      group: "navigate",
      inline: 0,
      pinned: true,
    },
    {
      id: "forward",
      label: `${prefix}${navHistoryLabel("forward", input.forwardTarget)}`,
      tooltip: historyTooltip("forward", input.forwardTarget),
      icon: <ArrowRight size={ICON_SIZE.sm} />,
      iconName: "arrow-right",
      onClick: input.onForward,
      disabled: off || input.forwardTarget === null,
      testId: `${id}-forward`,
      group: "navigate",
      inline: 0,
      pinned: true,
    },
    {
      id: "up",
      label: `${prefix}Go up one folder`,
      tooltip: "Go up",
      // A parent-folder glyph, so Up never reads as Upload's tray-arrow (#5624)
      // or the transfer queue's upload arrow (#8315).
      icon: <MEANING_ICONS.upFolder size={ICON_SIZE.sm} />,
      iconName: "corner-left-up",
      onClick: input.onNavigateUp,
      disabled: off || !input.currentPath || isRootPath(input.currentPath),
      testId: `${id}-up`,
      group: "navigate",
      inline: 0,
      pinned: true,
    },
    {
      id: "refresh",
      label: `${prefix}Refresh file list`,
      tooltip: "Refresh",
      icon: (
        <RefreshCw
          size={ICON_SIZE.sm}
          className={refreshing ? "file-browser__spinner motion-essential-spinner" : ""}
        />
      ),
      onClick: input.onRefresh,
      disabled: off,
      busy: refreshing,
      inlineText: refreshing && input.reducedMotion ? "Refreshing…" : undefined,
      testId: `${id}-refresh`,
      group: "navigate",
      inline: 1,
      pinned: true,
    },
  ];
}

/** A file listing's Bookmarks sub-menu entry of its "…" menu (#5520, #8315). */
export function fileBookmarksAction(
  testIdPrefix: string,
  menuNode: React.ReactNode
): FileBrowserAction {
  return {
    id: "bookmarks",
    label: "Bookmarks",
    icon: null,
    testId: `${testIdPrefix}-bookmarks`,
    group: "navigate",
    menuNode,
  };
}

/**
 * A file listing's "Copy path" entry of its "…" menu (#5624): copies the
 * current folder's path. The sidebar and each transfer-view pane share it
 * (#8390). Disabled while the path cannot be handed on as text (#7852).
 */
export function copyPathAction(
  testIdPrefix: string,
  onCopyPath: () => void,
  textPathUnavailable?: string | null
): FileBrowserAction {
  return {
    id: "copy-path",
    label: "Copy path",
    icon: <MEANING_ICONS.copyPath size={ICON_SIZE.sm} />,
    onClick: onCopyPath,
    disabled: !!textPathUnavailable,
    disabledReason: textPathUnavailable,
    testId: `${testIdPrefix}-copy-path`,
    group: "navigate",
  };
}

/**
 * A transfer-view pane's "New folder" entry of its "…" menu (#8390): the
 * glyph of the sidebar's New ▸ Folder, labelled like the pane's row menu.
 */
export function newFolderAction(
  testIdPrefix: string,
  onNewFolder: () => void,
  disabled = false,
  disabledReason: string | null = null
): FileBrowserAction {
  return {
    id: "new-folder",
    label: "New folder",
    icon: <FolderPlus size={ICON_SIZE.sm} />,
    onClick: onNewFolder,
    disabled,
    disabledReason,
    testId: `${testIdPrefix}-new-folder`,
    group: "create",
  };
}

/** A file listing's "Show hidden files" check box in its "…" menu (#5832, #8315). */
export function hiddenFilesAction(
  testIdPrefix: string,
  checked: boolean,
  onToggle: () => void
): FileBrowserAction {
  return {
    id: "toggle-hidden",
    label: "Show hidden files",
    // A toggle: its check box sits in the icon column of the menu (#5832, #6698).
    icon: null,
    onClick: onToggle,
    checked,
    testId: `${testIdPrefix}-toggle-hidden`,
    group: "view",
  };
}

/**
 * The file browser's header actions (#5520), in display order. Inline (icon)
 * by usefulness: Back, Forward (#7101), Up and Refresh are pinned (core
 * navigation, never collapsed);
 * "New ▾" (File / Folder, #5832), Upload (remote only) and Paste (only while
 * the file clipboard holds entries) follow, collapsing into the "…" menu as the
 * sidebar narrows. Everything else is a labelled entry of the overflow menu.
 */
export function buildFileBrowserActions(input: FileBrowserActionsInput): FileBrowserAction[] {
  const blocked = !!input.changesUnavailable;
  const down = !!input.sessionDown;
  const noTextPath = !!input.textPathUnavailable;
  // Why an entry is off, said in the "…" menu (#9283): the session down or the
  // agent reconnecting for a change, the undecodable folder for an action that
  // hands its path on as text.
  const changesReason = input.changesUnavailable ?? null;
  const textPathReason = input.textPathUnavailable ?? null;
  const actions: FileBrowserAction[] = [
    ...buildFileNavActions({
      testIdPrefix: "file-browser",
      currentPath: input.currentPath,
      isLoading: input.isLoading,
      reducedMotion: input.reducedMotion,
      backTarget: input.backTarget,
      forwardTarget: input.forwardTarget,
      onBack: input.onBack,
      onForward: input.onForward,
      onNavigateUp: input.onNavigateUp,
      onRefresh: input.onRefresh,
    }),
    {
      // One slot for both creations (#5832): "New ▾" opens File / Folder.
      id: "new",
      label: "New",
      tooltip: "New file or folder",
      icon: <Plus size={ICON_SIZE.sm} />,
      iconName: "plus",
      testId: "file-browser-new",
      group: "create",
      inline: 4,
      children: [
        {
          id: "new-file",
          label: "File",
          icon: <FilePlus size={ICON_SIZE.sm} />,
          onClick: input.onNewFile,
          disabled: down,
          disabledReason: down ? changesReason : null,
          opensField: true,
          testId: "file-browser-new-file",
          group: "create",
        },
        {
          id: "new-folder",
          label: "Folder",
          icon: <FolderPlus size={ICON_SIZE.sm} />,
          onClick: input.onNewFolder,
          disabled: blocked,
          disabledReason: changesReason,
          opensField: true,
          testId: "file-browser-new-folder",
          group: "create",
        },
      ],
    },
  ];
  if (input.mode === "session") {
    // Files and folders each have their own picker (#8801): the OS dialog
    // picks one kind or the other, never both.
    actions.push(
      {
        id: "upload",
        label: "Upload files…",
        icon: <Upload size={ICON_SIZE.sm} />,
        iconName: "upload",
        onClick: input.onUpload,
        disabled: down,
        disabledReason: down ? changesReason : null,
        testId: "file-browser-upload",
        group: "create",
        inline: 3,
      },
      {
        id: "upload-folder",
        label: "Upload folder…",
        icon: <FolderUp size={ICON_SIZE.sm} />,
        iconName: "folder-up",
        onClick: input.onUploadFolder,
        disabled: down,
        disabledReason: down ? changesReason : null,
        testId: "file-browser-upload-folder",
        group: "create",
        inline: 5,
      }
    );
  }
  actions.push(
    {
      id: "paste",
      label: "Paste",
      tooltip: input.changesUnavailable ?? input.pasteTooltip ?? "Paste",
      icon: <ClipboardPaste size={ICON_SIZE.sm} />,
      onClick: input.onPaste,
      disabled: input.pasteTooltip === null || blocked,
      // Nothing copied has no reason to give, as the row menus' Paste.
      disabledReason: changesReason,
      testId: "file-browser-paste",
      group: "create",
      // Contextual: an icon only while there is something to paste.
      inline: input.pasteTooltip === null ? undefined : 2,
    },
    {
      id: "go-to-cwd",
      // A command, so a command's name: "Follow …" read as a toggle (#5832).
      // It sits beside the cd-here entry under the menu's "Terminal" label,
      // and each label names its own direction (#6698, #7622): this one moves
      // the browser, cd-here moves the terminal.
      label: input.hasCwd
        ? "Go to the terminal's folder"
        : `Go to the terminal's folder (${input.cwdUnavailable ?? "folder not known"})`,
      tooltip: "Go to the terminal's working directory",
      icon: <LocateFixed size={ICON_SIZE.sm} />,
      onClick: input.onNavigateToCwd,
      disabled: !input.hasCwd,
      testId: "file-browser-go-to-cwd",
      group: "terminal",
    },
    copyPathAction("file-browser", input.onCopyPath, input.textPathUnavailable),
    fileBookmarksAction("file-browser", input.bookmarksMenu),
    {
      id: "cd-here",
      label: input.canCd ? "cd the terminal here" : "cd the terminal here (no active terminal)",
      icon: <MEANING_ICONS.terminal size={ICON_SIZE.sm} />,
      onClick: input.onCdHere,
      disabled: !input.canCd || noTextPath,
      // Without a terminal the label says so already.
      disabledReason: input.canCd ? textPathReason : null,
      testId: "file-browser-cd-here",
      group: "terminal",
    },
    ...(input.onOpenTerminalHere
      ? [
          {
            // Beside cd-here: this one opens a new terminal there (#8847).
            id: "open-terminal-here",
            label: OPEN_TERMINAL_HERE_LABEL,
            icon: <NewTerminalIcon size={ICON_SIZE.sm} />,
            onClick: input.onOpenTerminalHere,
            disabled: noTextPath,
            disabledReason: textPathReason,
            testId: "file-browser-open-terminal-here",
            group: "terminal" as const,
          },
        ]
      : []),
    hiddenFilesAction("file-browser", input.showHiddenFiles, input.onToggleHidden),
    {
      // Not the palette's "Open transfer view…" (`open-transfer-view`, #9792),
      // so it shows no key of it: that one pairs the active tab's session and
      // seeds no folder, while this one opens the view on the browsed
      // connection (the local pane in local mode), seeded with the folder shown
      // here. Listed as a look-alike in `services/actionLabel.guard.test.ts`.
      id: "transfer-view",
      label: "Open dual-pane transfer view",
      icon: <Columns2 size={ICON_SIZE.sm} />,
      onClick: input.onOpenTransferView,
      testId: "file-browser-open-transfer-view",
      group: "view",
    }
  );
  if (input.sortInMenu) {
    const toggleIndex = actions.findIndex((a) => a.id === "toggle-hidden");
    actions.splice(toggleIndex, 0, {
      id: "sort",
      label: "Sort by",
      icon: null,
      testId: "file-browser-sort-menu",
      group: "view",
      menuNode: <FileSortSubmenu sort={input.sort} onSort={input.onSort} />,
    });
  }
  if (input.mode === "local") {
    actions.push({
      id: "open-in-explorer",
      label: input.fileManagerLabel,
      icon: <ExternalLink size={ICON_SIZE.sm} />,
      onClick: input.onOpenInFileManager,
      disabled: noTextPath,
      disabledReason: textPathReason,
      testId: "file-browser-open-in-explorer",
      group: "open",
    });
    if (input.vscodeAvailable) {
      actions.push({
        id: "open-folder-vscode",
        label: "Open folder in VS Code",
        icon: <CodeXml size={ICON_SIZE.sm} />,
        onClick: input.onOpenInVscode,
        disabled: noTextPath,
        disabledReason: textPathReason,
        testId: "file-browser-open-folder-vscode",
        group: "open",
      });
    }
  }
  return actions;
}
