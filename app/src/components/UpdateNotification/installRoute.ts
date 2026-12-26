import type { AppUpdateErrorKind } from "@/types/generated/AppUpdateErrorKind";
import type { UpdateInfo } from "@/types/connection";
import { describeAppUpdateError } from "./appUpdateError";

/** Whether this update installs in place through the signed updater (#5758). */
export function isInAppUpdate(info: UpdateInfo | null | undefined): boolean {
  return info?.available === true && info.installMethod === "inApp";
}

/** Said under every manual-install hint: what happens to the user's data. */
export const DATA_KEPT = "Your connections and settings are kept.";

/**
 * Why this build can't install `info`'s update in place, and what the user does
 * instead (#7040): one sentence each, shown under the downloads button. The
 * reason is the backend's `releasePageReason` when it knows one (#5758); an
 * install the backend refused as `unavailable` (#6898) reads as the generic
 * case. Every variant ends with {@link DATA_KEPT}, or says where the data lives.
 */
export function manualInstallHint(info: UpdateInfo): string {
  const target = info.channel === "develop" ? "the newer build" : `v${info.latestVersion}`;
  const overThis = `Download ${target} and install it over this one. ${DATA_KEPT}`;
  switch (info.releasePageReason) {
    case "notStableChannel":
      return `Develop builds don't install updates themselves. ${overThis}`;
    case "noUpdaterKey":
      return `This build isn't signed for in-app updates, so it can't install them itself. ${overThis}`;
    case "packageManager":
      return `termiHub was installed from a .deb or .rpm package, so your package manager updates it. Update it there, or install the ${target} package from the downloads page. ${DATA_KEPT}`;
    case "portable":
      return `This portable copy can't update itself. Download ${target} and replace the program with it, keeping the data folder next to it: your connections and settings are in there.`;
    case "isolatedInstance":
      return `This instance runs on an isolated profile, so it isn't updated in place. ${overThis}`;
    case "unsupportedInstall":
    default:
      return `This build can't install updates itself. ${overThis}`;
  }
}

/**
 * Whether the last in-app failure for `version` rules out installing it in
 * place (#6898): a refused signature (the file was discarded) or a backend that
 * says this install can't update itself. Only the downloads page is left then.
 */
export function inAppInstallRuledOut(
  failure: { kind: AppUpdateErrorKind; version: string | null } | null | undefined,
  version: string | null | undefined
): boolean {
  if (!failure || failure.version !== version) return false;
  return failure.kind === "signature" || failure.kind === "unavailable";
}

/**
 * Whether the last in-app failure for `version` was a dropped or stalled
 * download (#9111): the download button then reads "Retry download", the same
 * words as the failure toast's button.
 */
export function downloadRetryable(
  failure: { kind: AppUpdateErrorKind; version: string | null } | null | undefined,
  version: string | null | undefined
): boolean {
  if (!failure || failure.version !== version) return false;
  return describeAppUpdateError(failure.kind).retryable;
}

/** "Downloading… 42%" (or without a percentage when the size is unknown). */
export function downloadLabel(downloaded: number, total: number | null): string {
  if (!total || total <= 0) return "Downloading…";
  const pct = Math.min(100, Math.floor((downloaded / total) * 100));
  return `Downloading… ${pct}%`;
}
