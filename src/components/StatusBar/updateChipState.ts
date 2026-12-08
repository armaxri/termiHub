import type { UpdateInfo } from "@/types/connection";
import type { AppUpdateInstallState } from "@/store/slices/updateCheckerSlice";
import {
  developUpdateSummary,
  isDevelopUpdate,
} from "@/components/UpdateNotification/developUpdate";
import { downloadLabel } from "@/components/UpdateNotification/installRoute";

/** What the status-bar update chip shows for an available update (#6899). */
export type UpdateChipKind = "available" | "skipped" | "downloading" | "ready";

/**
 * What clicking the chip does: every state opens something. A click never
 * restarts: that closes open sessions, so it stays an explicit button.
 */
export type UpdateChipAction = "showPopup" | "openSettings";

/** The chip for an available update. */
export interface UpdateChip {
  kind: UpdateChipKind;
  /** The chip's text. */
  label: string;
  /** The tooltip: what the state is and what a click does. */
  title: string;
  /** The dot's tone; `null` for no dot (a skipped version is neutral). */
  dot: "notice" | "error" | null;
  action: UpdateChipAction;
}

/**
 * The chip for `info` (an available update), given the in-app install state
 * and the skipped version (#6899):
 *
 * - downloading: "Downloading 42%", a click shows the popup;
 * - ready: "Restart to update", a click shows the popup with its explicit
 *   "Restart to update" button (a chip click never closes sessions);
 * - skipped (not a security update): "Skipped v1.2", no dot, a click opens
 *   Settings ▸ Updates (the popup stays hidden for a skipped version, so a
 *   skipped version's download or restart also opens Settings ▸ Updates);
 * - otherwise "Update v1.2" with an amber (or red, security) dot, a click
 *   shows the popup.
 */
export function updateChipState(
  info: UpdateInfo,
  install: AppUpdateInstallState,
  skippedVersion: string | undefined
): UpdateChip {
  const develop = isDevelopUpdate(info);
  const version = develop ? "" : ` v${info.latestVersion}`;
  const skipped = !info.isSecurity && skippedVersion === info.latestVersion;
  // The popup stays hidden for a skipped version; Settings ▸ Updates has the
  // same actions.
  const open: UpdateChipAction = skipped ? "openSettings" : "showPopup";
  if (install.phase === "downloading") {
    return {
      kind: "downloading",
      // "Downloading… 42%" reads as "Downloading 42%" in the narrow chip.
      label: downloadLabel(install.downloaded, install.total).replace("… ", " "),
      title: `Downloading termiHub${version} — click to view`,
      dot: "notice",
      action: open,
    };
  }
  if (install.phase === "ready" || install.phase === "restarting") {
    return {
      kind: "ready",
      label: install.phase === "restarting" ? "Restarting…" : "Restart to update",
      title: `termiHub${version} is downloaded and verified — click to review and restart`,
      dot: "notice",
      action: open,
    };
  }
  if (skipped) {
    const name = develop ? "This develop build" : `v${info.latestVersion}`;
    return {
      kind: "skipped",
      label: develop ? "Update skipped" : `Skipped v${info.latestVersion}`,
      title: `${name} skipped — click to review`,
      dot: null,
      action: "openSettings",
    };
  }
  return {
    kind: "available",
    label: develop ? "Update" : `Update v${info.latestVersion}`,
    title: develop
      ? `${developUpdateSummary(info)} — click to view`
      : `termiHub v${info.latestVersion} is available — click to view`,
    dot: info.isSecurity ? "error" : "notice",
    action: "showPopup",
  };
}
