/**
 * "Reveal in file browser" (#8872, #9234): open the File Browser sidebar at a
 * folder for one tab. A file is shown in the folder holding it, selected.
 * Terminal path links and editor tabs both reveal through this one routine,
 * so they open the same view the same way.
 */

import { useAppStore } from "@/store/appStore";
import { requestFileBrowserReveal } from "@/store/fileBrowserRevealStore";
import { showSidebarView } from "@/services/sidebarFocus";
import { focusTabAnywhere } from "@/store/focusTab";
import { getBasename, parentDir } from "@/utils/paths";
import { SESSION_OWNER_KINDS } from "@/utils/transferHost";
import type { TabContent } from "@/types/terminal";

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

/**
 * The open tab that owns session `sessionId` (#10183): the first terminal or
 * file-browser tab on it, the tab the file browser shows the session for.
 * `null` when no open tab owns it (the session is closed).
 */
export function sessionOwnerTabId(
  tabs: Readonly<Record<string, TabContent>>,
  sessionId: string
): string | null {
  for (const tab of Object.values(tabs)) {
    if (tab.sessionId === sessionId && SESSION_OWNER_KINDS.has(tab.contentType)) return tab.id;
  }
  return null;
}

/**
 * Show `path` of session `sessionId` in the file browser (#10183), as a
 * finished upload's row menu does: the file browser follows the active tab,
 * so the tab owning the session comes forward first, then the browser opens
 * the path (a file in its folder, selected). Returns `false`, doing nothing,
 * when no open tab owns the session.
 */
export function revealSessionFileInFileBrowser(
  sessionId: string,
  path: string,
  kind: "dir" | "file"
): boolean {
  const tabId = sessionOwnerTabId(useAppStore.getState().tabContent, sessionId);
  if (tabId === null) return false;
  focusTabAnywhere(tabId);
  revealInFileBrowser(tabId, path, kind);
  return true;
}
