/**
 * Opening a terminal path link (#8834, #8872).
 *
 * A file opens in termiHub's own editor at its line and column; a folder
 * opens the File Browser sidebar at that folder. A local or WSL tab's path is
 * read from this machine; an SSH or agent tab's path through that session's
 * own file access, so the editor and the file browser read the remote host.
 * A path never goes to the OS opener.
 */

import { useAppStore } from "@/store/appStore";
import { requestFileBrowserReveal } from "@/store/fileBrowserRevealStore";
import { showSidebarView } from "@/services/sidebarFocus";
import { toast } from "@/components/ui";
import { parentDir } from "@/utils/paths";
import { editorRevealKey, requestEditorReveal } from "@/components/FileEditor/editorReveal";
import { statPathKind } from "./terminalPathStat";
import type { TerminalFileTarget } from "./terminalPathMatch";

/** `path:line:col` as shown in a tooltip and copied by Copy path's caller. */
export function formatFileTarget(target: TerminalFileTarget): string {
  if (target.line === undefined) return target.path;
  return target.col === undefined
    ? `${target.path}:${target.line}`
    : `${target.path}:${target.line}:${target.col}`;
}

/** Show folder `dir` of `target`'s tab in the File Browser sidebar. */
function showFolder(target: TerminalFileTarget, dir: string): void {
  if (target.tabId !== undefined) {
    const cwd = useAppStore.getState().tabCwds[target.tabId] ?? null;
    requestFileBrowserReveal(target.tabId, dir, cwd);
  }
  showSidebarView("files");
}

/**
 * Open `target`: a file in termiHub's editor at its line and column, a folder
 * in the file browser (#8872). The path is checked first, through the tab's
 * session for a remote tab; a missing path says so instead of opening an
 * empty editor. Resolves `true` when something was opened.
 */
export async function openTerminalFileTarget(target: TerminalFileTarget): Promise<boolean> {
  const kind = await statPathKind(target.path, target.session);
  if (kind === "missing") {
    toast.failure({ title: "Couldn't open the file", reason: `${target.path} doesn't exist` });
    return false;
  }
  if (kind === "dir") {
    showFolder(target, target.path);
    return true;
  }
  const session = target.session;
  if (target.line !== undefined) {
    requestEditorReveal(editorRevealKey(target.path, session?.sessionId), {
      line: target.line,
      col: target.col,
    });
  }
  if (session) useAppStore.getState().openEditorTab(target.path, true, null, session);
  else useAppStore.getState().openEditorTab(target.path, false);
  return true;
}

/**
 * Reveal in file browser (#8872): open the File Browser sidebar at `target`
 * when it is a folder, else at the folder holding it.
 */
export function revealTerminalFileTarget(target: TerminalFileTarget): void {
  showFolder(target, target.kind === "dir" ? target.path : parentDir(target.path));
}
