import type { FileBrowserActionsInput } from "@/components/Sidebar/fileBrowserHeaderActions";

/**
 * A {@link FileBrowserActionsInput} for tests: a local browser at
 * `/home/user` with every handler a no-op, plus `overrides`.
 */
export function headerActionsInput(
  overrides: Partial<FileBrowserActionsInput> = {}
): FileBrowserActionsInput {
  const noop = () => {};
  return {
    mode: "local",
    currentPath: "/home/user",
    isLoading: false,
    reducedMotion: false,
    hasCwd: true,
    canCd: true,
    showHiddenFiles: false,
    vscodeAvailable: true,
    fileManagerLabel: "Reveal in Finder",
    pasteTooltip: null,
    bookmarksMenu: null,
    backTarget: null,
    forwardTarget: null,
    onBack: noop,
    onForward: noop,
    onNavigateUp: noop,
    onNavigateToCwd: noop,
    onCdHere: noop,
    onRefresh: noop,
    onOpenTransferView: noop,
    onToggleHidden: noop,
    onOpenInFileManager: noop,
    onOpenInVscode: noop,
    onUpload: noop,
    onUploadFolder: noop,
    onPaste: noop,
    onNewFile: noop,
    onNewFolder: noop,
    onCopyPath: noop,
    sort: { key: "name", dir: "asc" },
    sortInMenu: false,
    onSort: noop,
    ...overrides,
  };
}
