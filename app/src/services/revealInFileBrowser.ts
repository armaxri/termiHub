/**
 * "Reveal in file browser" (#8872, #9234): open the File Browser sidebar at a
 * folder for one tab. A file is shown in the folder holding it, selected.
 * Terminal path links and editor tabs both reveal through this one routine,
 * so they open the same view the same way.
 */

import { useAppStore } from "@/store/appStore";
import { requestFileBrowserReveal } from "@/store/fileBrowserRevealStore";
import { showSidebarView } from "@/services/sidebarFocus";
import { getBasename, parentDir } from "@/utils/paths";

/**
 * Show `path` in the file browser for tab `tabId`: a folder (`kind: "dir"`)
 * at itself, anything else in its parent folder with it selected. Without a
 * tab the sidebar only switches to the file browser.
 */
export function revealInFileBrowser(
  tabId: string | undefined,
  path: string,
  kind: "dir" | "file"
): void {
  if (tabId !== undefined) {
    const cwd = useAppStore.getState().tabCwds[tabId] ?? null;
    if (kind === "dir") requestFileBrowserReveal(tabId, path, cwd);
    else requestFileBrowserReveal(tabId, parentDir(path), cwd, getBasename(path));
  }
  showSidebarView("files");
}
