import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { ExternalLink } from "lucide-react";
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localOpenFolder } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import { errorMessage } from "@/utils/errorMessage";
import { fileManagerActionLabel } from "@/utils/platform";
import { frontendLog } from "@/utils/frontendLog";
import { quoteName } from "@/utils/joinWords";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { showFileInFolder } from "@/utils/showFileInFolder";
import { undecodableBlocks, undecodableNameExplanation } from "@/utils/undecodableName";

/*
 * The rows a file row's menu shares between the sidebar File browser and the
 * transfer-view panes (#8998): "Copy as text ▸ Copy name / Copy path" and the
 * system file manager item of a local entry. Both menus render these
 * components, so a change to them lands in both places at once.
 */

/**
 * "Copy name" of a file row's menu. The sidebar file browser and each
 * transfer-view pane render this one item (#8390), so both menus share its
 * label, glyph and test id (`<prefix>-copy-name`).
 */
export function CopyNameMenuItem({
  onSelect,
  testIdPrefix,
}: {
  onSelect: () => void;
  testIdPrefix: string;
}) {
  return (
    <MenuItem onSelect={onSelect} data-testid={`${testIdPrefix}-copy-name`}>
      <MEANING_ICONS.copyName size={ICON_SIZE.sm} /> Copy name
    </MenuItem>
  );
}

/**
 * "Copy path" of a file row's menu, shared like {@link CopyNameMenuItem}
 * (#8390). Disabled for an entry whose path is not valid UTF-8 text (#7735).
 */
export function CopyPathMenuItem({
  entry,
  onSelect,
  testIdPrefix,
}: {
  entry: FileEntry;
  onSelect: () => void;
  testIdPrefix: string;
}) {
  return (
    <MenuItem
      disabledReason={
        undecodableBlocks(entry, "copyPath") ? undecodableNameExplanation(entry) : null
      }
      onSelect={onSelect}
      data-testid={`${testIdPrefix}-copy-path`}
    >
      <MEANING_ICONS.copyPath size={ICON_SIZE.sm} /> Copy path
    </MenuItem>
  );
}

/** Props for {@link FileCopyTextSubmenu}. */
export interface FileCopyTextSubmenuProps {
  entry: FileEntry;
  onCopyName: () => void;
  onCopyPath: () => void;
  /**
   * Test ids are `<prefix>-copy-text` (the row), `<prefix>-copy-text-menu`,
   * `<prefix>-copy-name` and `<prefix>-copy-path`.
   */
  testIdPrefix: string;
}

/**
 * "Copy as text ▸ Copy name / Copy path" (#8933): one row, so a file menu fits
 * the minimum window with Delete in view.
 */
export function FileCopyTextSubmenu({
  entry,
  onCopyName,
  onCopyPath,
  testIdPrefix,
}: FileCopyTextSubmenuProps) {
  return (
    <MenuSub>
      <MenuSubTrigger
        icon={<MEANING_ICONS.copyName size={ICON_SIZE.sm} />}
        data-testid={`${testIdPrefix}-copy-text`}
      >
        Copy as text
      </MenuSubTrigger>
      <MenuSubContent sideOffset={4} data-testid={`${testIdPrefix}-copy-text-menu`}>
        <CopyNameMenuItem onSelect={onCopyName} testIdPrefix={testIdPrefix} />
        <CopyPathMenuItem entry={entry} onSelect={onCopyPath} testIdPrefix={testIdPrefix} />
      </MenuSubContent>
    </MenuSub>
  );
}

/** Props for {@link ShowInFileManagerItem}. */
export interface ShowInFileManagerItemProps {
  entry: FileEntry;
  /** The entry is on this computer. A remote entry gets no item. */
  local: boolean;
  onSelect: () => void;
  /** The test id is `<prefix>-open-in-explorer`. */
  testIdPrefix: string;
}

/**
 * "Reveal in Finder" / "Show in File Explorer" / "Open in File Manager" of a
 * local entry (#8933): a folder opens in the system file manager, a file's
 * folder does, so it can be opened with its app. Nothing for a remote entry.
 */
export function ShowInFileManagerItem({
  entry,
  local,
  onSelect,
  testIdPrefix,
}: ShowInFileManagerItemProps) {
  if (!local) return null;
  return (
    <MenuItem
      disabledReason={
        undecodableBlocks(entry, "openInExplorer") ? undecodableNameExplanation(entry) : null
      }
      onSelect={onSelect}
      data-testid={`${testIdPrefix}-open-in-explorer`}
    >
      <ExternalLink size={ICON_SIZE.sm} /> {fileManagerActionLabel()}
    </MenuItem>
  );
}

/**
 * What {@link ShowInFileManagerItem} does: open a local folder in the system
 * file manager, or a local file's folder (#8933). A failure is a toast.
 */
export async function showEntryInFileManager(entry: FileEntry): Promise<void> {
  if (!entry.isDirectory) {
    await showFileInFolder(entry.path, entry.name);
    return;
  }
  try {
    await localOpenFolder(entry.path);
  } catch (err) {
    frontendLog("file_browser", `Open in file manager failed: ${errorMessage(err)}`);
    toast.failure({
      title: `Couldn't open ${quoteName(entry.name)} in the file manager`,
      reason: err,
    });
  }
}

/**
 * Put a file's name or path on the clipboard and say so (#8390): the one copy
 * routine behind the sidebar file browser's and the transfer panes' Copy name
 * and Copy path. `text` is already in the form to hand on (see `toDisplayPath`).
 */
export function copyFileText(kind: "name" | "path", text: string): Promise<void> {
  return (
    writeClipboard(text)
      // toast-policy: no-in-place-surface — the text is on the clipboard
      .then(() => {
        toast.success(kind === "name" ? "Copied name" : "Copied path");
      })
      .catch((err: unknown) => {
        frontendLog("file_browser", `Copy ${kind} failed: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't copy ${kind}`, reason: err });
      })
  );
}
