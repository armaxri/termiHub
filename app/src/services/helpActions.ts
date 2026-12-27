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
import {
  DOCUMENTATION_DOC,
  buildInfoLines,
  docUrl,
  releaseNotesUrl,
  type DocLink,
} from "./helpLinks";

/** Open `url` in the browser; a failure is logged and rethrown for the caller to show. */
export async function openHelpUrl(url: string): Promise<void> {
  try {
    await safeOpenExternal(url);
  } catch (err) {
    frontendLog("help", `Failed to open ${url}: ${errorMessage(err)}`);
    throw err;
  }
}

/**
 * The build info `info`, or the session's cached copy when none is passed. A failed
 * fetch is logged and gives `null`, so a link falls back to its build-less target.
 */
async function resolveAppInfo(info: AppInfo | null | undefined, purpose: string) {
  if (info) return info;
  try {
    return await loadAppInfo();
  } catch (err) {
    frontendLog("help", `No build info for ${purpose}: ${errorMessage(err)}`);
    return null;
  }
}

/**
 * The URL of `doc` as of the running build (#9475): a release's own tag, a
 * development build's `develop` (see {@link docUrl}).
 */
export async function docLinkUrl(doc: DocLink, info?: AppInfo | null): Promise<string> {
  return docUrl(doc, await resolveAppInfo(info, doc.path));
}

/** Open `doc` as of the running build (see {@link docLinkUrl}). */
export async function openDoc(doc: DocLink, info?: AppInfo | null): Promise<void> {
  await openHelpUrl(await docLinkUrl(doc, info));
}

/** Open the documentation (the user guide) as of the running build. */
export function openDocumentation(info?: AppInfo | null): Promise<void> {
  return openDoc(DOCUMENTATION_DOC, info);
}

/**
 * Open the installed version's release notes. Without build info (a failed
 * fetch) it falls back to the list of releases.
 */
export async function openReleaseNotes(info?: AppInfo | null): Promise<void> {
  await openHelpUrl(releaseNotesUrl(await resolveAppInfo(info, "release notes")));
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
