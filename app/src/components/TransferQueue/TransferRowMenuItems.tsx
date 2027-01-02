import type { ReactNode } from "react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Copy, FolderOpen, ListX, Pause, Play } from "lucide-react";
import { MenuItem, MenuSeparator, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { copyFileText } from "@/components/Sidebar/FileEntryMenuRows";
import { REVEAL_IN_FILE_BROWSER_LABEL } from "@/components/Terminal/terminalTabMenuItems";
import { revealSessionFileInFileBrowser, sessionOwnerTabId } from "@/services/revealInFileBrowser";
import { useAppStore } from "@/store/appStore";
import type { TransferEntry } from "@/types/transfer";
import type { TransferRowMenuItemsProps } from "./transferRowMenu";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { toDisplayPath } from "@/utils/paths";
import { getPlatform } from "@/utils/platform";
import { displayAddress } from "@/utils/rawPath";
import { t } from "@/i18n/catalog";
import { revealDownload, revealDownloadLabel, revealableUploadTarget } from "./revealDownload";

const ICON = ICON_SIZE.sm;

/** Why a finished upload's Reveal in file browser is off (#10183). */
export const UPLOAD_SESSION_CLOSED_REASON = "The session this file went to is closed.";

/** A row's paths as shown and copied: either end may be unknown. */
interface TransferPaths {
  source: string | null;
  destination: string | null;
}

/** A remote path as shown; a local one in its native form (#7186). */
function shownPath(path: string | undefined, side: "local" | "remote"): string | null {
  if (!path) return null;
  return side === "remote" ? displayAddress(path) : toDisplayPath(path, getPlatform(), "local");
}

/**
 * Where a row's transfer comes from and goes to (#10183). A file row's
 * `path` is its remote end: an upload's destination, a download's source,
 * whose destination is its `localPath`. A folder row's `path` is its
 * destination folder, at the far end of its direction. An upload's local
 * source is not recorded.
 */
export function transferRowPaths(entry: TransferEntry, folder: boolean): TransferPaths {
  const upload = entry.direction === "upload";
  if (folder) {
    return { source: null, destination: shownPath(entry.path, upload ? "remote" : "local") };
  }
  if (upload) return { source: null, destination: shownPath(entry.path, "remote") };
  return {
    source: shownPath(entry.path, "remote"),
    destination: shownPath(entry.localPath, "local"),
  };
}

/** Copy error: the row's whole failure text, with the shared copy feedback. */
function copyErrorText(text: string): void {
  writeClipboard(text)
    // toast-policy: no-in-place-surface — the text is on the clipboard
    .then(() => toast.success("Copied error"))
    .catch((err: unknown) => {
      frontendLog("transfers", `Copy error failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't copy error", reason: err });
    });
}

/** The groups of the menu, in order; an empty group draws nothing and no line. */
function joinGroups(groups: ReactNode[][]): ReactNode[] {
  const out: ReactNode[] = [];
  for (const group of groups.filter((g) => g.length > 0)) {
    if (out.length > 0) out.push(<MenuSeparator key={`sep-${out.length}`} />);
    out.push(...group);
  }
  return out;
}

/** The row's state actions, as its buttons offer them: Pause, Resume or Retry. */
function stateItems(p: TransferRowMenuItemsProps): ReactNode[] {
  const { state } = p.entry;
  if (state === "active") {
    return [
      <MenuItem
        key="pause"
        icon={<Pause size={ICON} />}
        onSelect={() => void p.onPause()}
        data-testid="transfer-menu-pause"
      >
        Pause
      </MenuItem>,
    ];
  }
  if (state === "paused") {
    return [
      <MenuItem
        key="resume"
        icon={<Play size={ICON} />}
        onSelect={() => void p.onResume()}
        data-testid="transfer-menu-resume"
      >
        Resume
      </MenuItem>,
    ];
  }
  if (state === "failed" || state === "cancelled") {
    return [
      <MenuItem
        key="retry"
        icon={<MEANING_ICONS.retry size={ICON} />}
        onSelect={() => void p.onRetry()}
        disabledReason={state === "failed" ? p.retryUnavailableReason : null}
        data-testid="transfer-menu-retry"
      >
        Retry
      </MenuItem>,
    ];
  }
  return [];
}

/** The row's ending actions, last: Cancel while it runs, Remove once it settled. */
function endItems({ entry, onCancel, onRemove }: TransferRowMenuItemsProps): ReactNode[] {
  if (entry.state === "active" || entry.state === "paused" || entry.state === "queued") {
    return [
      <MenuItem
        key="cancel"
        icon={<MEANING_ICONS.stop size={ICON} />}
        onSelect={() => void onCancel()}
        data-testid="transfer-menu-cancel"
      >
        {entry.inPlace ? t("transfer.cancel.inPlace.tooltip") : "Cancel"}
      </MenuItem>,
    ];
  }
  return [
    <MenuItem
      key="remove"
      icon={<ListX size={ICON} />}
      onSelect={onRemove}
      data-testid="transfer-menu-remove"
    >
      Remove from list
    </MenuItem>,
  ];
}

/**
 * The one menu of a transfer row (#10183), shown by its right-click, its "…"
 * and Shift+F10 through the shared `RowMenu`: the row's state action first
 * (Pause, Resume, Retry), then where the file is (Reveal in file browser for
 * a finished upload, the OS file manager for a finished download), Copy error
 * for a failure and the row's paths, and Cancel or Remove from list last.
 */
export function TransferRowMenuItems(props: TransferRowMenuItemsProps) {
  const { entry, folder, errorText, downloadPath } = props;
  const upload = revealableUploadTarget(entry, folder);
  // Read while the menu is open only: the row itself never re-renders for it.
  const uploadSessionOpen = useAppStore(
    (s) => upload !== null && sessionOwnerTabId(s.tabContent, upload.sessionId) !== null
  );
  const paths = transferRowPaths(entry, folder);

  const place: ReactNode[] = [];
  if (upload) {
    place.push(
      <MenuItem
        key="reveal-file-browser"
        icon={<FolderOpen size={ICON} />}
        onSelect={() => revealSessionFileInFileBrowser(upload.sessionId, upload.path, upload.kind)}
        disabledReason={uploadSessionOpen ? null : UPLOAD_SESSION_CLOSED_REASON}
        data-testid="transfer-menu-reveal-file-browser"
      >
        {REVEAL_IN_FILE_BROWSER_LABEL}
      </MenuItem>
    );
  }
  if (downloadPath) {
    place.push(
      <MenuItem
        key="reveal-download"
        icon={<FolderOpen size={ICON} />}
        onSelect={() => revealDownload(downloadPath)}
        data-testid="transfer-menu-reveal-download"
      >
        {revealDownloadLabel()}
      </MenuItem>
    );
  }

  const copies: ReactNode[] = [];
  if (errorText) {
    copies.push(
      <MenuItem
        key="copy-error"
        icon={<Copy size={ICON} />}
        onSelect={() => copyErrorText(errorText)}
        data-testid="transfer-menu-copy-error"
      >
        Copy error
      </MenuItem>
    );
  }
  for (const end of ["source", "destination"] as const) {
    const path = paths[end];
    if (!path) continue;
    copies.push(
      <MenuItem
        key={`copy-${end}`}
        icon={<Copy size={ICON} />}
        onSelect={() => void copyFileText("path", path)}
        data-testid={`transfer-menu-copy-${end}`}
      >
        {end === "source" ? "Copy source path" : "Copy destination path"}
      </MenuItem>
    );
  }

  return <>{joinGroups([stateItems(props), [...place, ...copies], endItems(props)])}</>;
}
