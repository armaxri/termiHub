/**
 * The help entries' actions (#6900), shared by the gear menu, the command
 * palette, About and the Report a problem dialog. Each opens a page in the
 * user's browser or copies text; none sends anything.
 */

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "@/components/ui";
import { loadAppInfo } from "@/hooks/useAppInfo";
import type { AppInfo } from "@/types/generated/AppInfo";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { redactForExport } from "@/utils/exportRedaction";
import { getPlatform, type Platform } from "@/utils/platform";
import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { DOCS_URL, buildInfoLines, releaseNotesUrl } from "./helpLinks";

/** Open `url` in the browser; a failure is logged and rethrown for the caller to show. */
export async function openHelpUrl(url: string): Promise<void> {
  try {
    await safeOpenExternal(url);
  } catch (err) {
    frontendLog("help", `Failed to open ${url}: ${errorMessage(err)}`);
    throw err;
  }
}

/** Open the documentation (the README's usage guide). */
export function openDocumentation(): Promise<void> {
  return openHelpUrl(DOCS_URL);
}

/**
 * Open the installed version's release notes. Without build info (a failed
 * fetch) it falls back to the list of releases.
 */
export async function openReleaseNotes(info?: AppInfo | null): Promise<void> {
  let resolved = info ?? null;
  if (!resolved) {
    try {
      resolved = await loadAppInfo();
    } catch (err) {
      frontendLog("help", `No build info for release notes: ${errorMessage(err)}`);
    }
  }
  await openHelpUrl(releaseNotesUrl(resolved));
}

/**
 * Copy the build-info block (#7020), the one copy action for a bug report:
 * the same rows About, Settings ▸ Updates and Report a problem show. It goes
 * through the shared export redaction (#7017) like every other way out; when
 * that fails nothing is copied. A failure raises its own error toast and
 * rejects, so the calling Button passes `errorToast={false}`.
 */
export async function copyBuildInfo(
  info: AppInfo | null,
  platform: Platform = getPlatform()
): Promise<void> {
  try {
    const text = await redactForExport(buildInfoLines(info, platform).join("\n"));
    // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
    // when the window is not focused (#4327).
    await writeText(text);
  } catch (err) {
    frontendLog("help", `Failed to copy build info: ${errorMessage(err)}`);
    toast.failure({ title: "Couldn't copy build info", reason: err });
    throw err;
  }
  // toast-policy: no-in-place-surface — the build info is on the clipboard
  toast.success("Build info copied to clipboard");
}

/**
 * Run a help action from a menu or palette entry, which has no button to show
 * a failure on: a failure becomes an error toast.
 */
export function runHelpAction(action: () => Promise<void>): void {
  action().catch((err: unknown) => {
    toast.failure({ title: "Couldn't open the page", reason: err });
  });
}
