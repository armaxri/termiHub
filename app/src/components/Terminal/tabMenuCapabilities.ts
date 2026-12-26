import type { EditorTabMeta, TerminalTab } from "@/types/terminal";
import { canMoveTabWithoutSession } from "@/store/windowHelpers";

/**
 * Which tab-management actions a tab's kind supports (#7061). The tab menu and
 * the matching gestures (double-click rename, tear-off) are bound from the
 * same answer, so a gesture never does something the menu does not offer.
 */
export interface TabMenuCapabilities {
  /** Rename the tab (menu item and double-click). */
  rename: boolean;
  /** Move the tab to a new or existing window (#1901). */
  moveToWindow: boolean;
  /** Copy the full path of the file an editor tab holds (#9234). */
  copyPath: boolean;
  /**
   * Show the editor tab's file in the file browser (#9234): a local file in
   * the local pane, a remote one in its session's pane. A remote file whose
   * session is not back yet (a restored tab) has no pane to show it in.
   */
  revealInFileBrowser: boolean;
}

/** Kinds that open their own connection from `tab.config` (#1901, #1680, #1335). */
const CONNECTION_KINDS: ReadonlySet<TerminalTab["contentType"]> = new Set([
  "terminal",
  "remote-desktop",
  "file-browser",
]);

/**
 * Whether the window hand-off can carry `tab` (#1901, #4501): a connection tab
 * (terminal, remote desktop, file browser — the destination adopts its live
 * session or connects from its config), and every session-less kind a hand-off
 * record describes in full ({@link canMoveTabWithoutSession}).
 */
export function canMoveTabToWindow(tab: TerminalTab): boolean {
  if (CONNECTION_KINDS.has(tab.contentType)) return true;
  if (tab.sessionId) return true;
  return canMoveTabWithoutSession(tab);
}

/**
 * The tab-management capabilities of `tab`. Every kind's title is a plain
 * tab-content field (`renameTab`), and the editors that rewrite their title
 * (Save As, a renamed connection) only do so on their own action, so rename
 * is offered for every kind.
 */
export function tabMenuCapabilities(tab: TerminalTab): TabMenuCapabilities {
  const file = editorTabFile(tab);
  return {
    rename: true,
    moveToWindow: canMoveTabToWindow(tab),
    copyPath: file !== null,
    revealInFileBrowser: file !== null && (!file.isRemote || !!file.sessionBrowser),
  };
}

/**
 * The file an editor tab holds (#9234), or `null` for any other tab and for a
 * scratch buffer, which has no path until it is saved.
 */
export function editorTabFile(tab: TerminalTab): EditorTabMeta | null {
  if (tab.contentType !== "editor") return null;
  const meta = tab.editorMeta;
  if (!meta || meta.scratch || !meta.filePath) return null;
  return meta;
}
