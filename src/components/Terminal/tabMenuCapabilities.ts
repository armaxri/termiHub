import type { TerminalTab } from "@/types/terminal";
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
}

/**
 * Whether the window hand-off can carry `tab` (#1901, #4501): a terminal (it
 * re-attaches or respawns from its config), any tab holding a live session
 * (remote desktop, file browser), and every session-less kind a hand-off
 * record describes in full ({@link canMoveTabWithoutSession}).
 */
export function canMoveTabToWindow(tab: TerminalTab): boolean {
  if (tab.contentType === "terminal") return true;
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
  return { rename: true, moveToWindow: canMoveTabToWindow(tab) };
}
