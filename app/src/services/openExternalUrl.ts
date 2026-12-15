/**
 * The one way the webview opens an external link (#7347).
 *
 * The opener plugin's `openUrl` started the desktop's launcher (`xdg-open`)
 * with the app's own environment. From an AppImage that is the image's
 * private `LD_LIBRARY_PATH`, `GTK_*`, `GIO_MODULE_DIR` and `XDG_DATA_DIRS`,
 * which the browser then inherited. The backend's `open_external_url` command
 * starts the launcher with the host's environment instead (and opens links
 * exactly as before on every other install), and checks the scheme again:
 * `http:`, `https:` and `mailto:` only.
 *
 * Nothing in `app/src/` may import the opener plugin: ESLint forbids it and
 * `openExternalUrl.guard.test.ts` scans for it (which is why its module name
 * is not spelled out here). The webview holds no
 * opener capability, so a direct call would fail at runtime anyway.
 *
 * Prefer {@link import("@/utils/safeOpenExternal").safeOpenExternal} for a
 * link that did not come from the app's own constants (a release URL, a link
 * in file content): it refuses a disallowed scheme without throwing.
 */

import { invoke } from "@tauri-apps/api/core";

/**
 * Open `url` in the desktop's browser or mail program. Rejects when the
 * backend refuses the scheme or no launcher could be started.
 */
export async function openExternalUrl(url: string): Promise<void> {
  await invoke("open_external_url", { url });
}
