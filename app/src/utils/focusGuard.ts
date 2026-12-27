/**
 * Whether moving focus to `anchor` (or a control near it) would not steal it
 * from the user (#4331, #4513): focus is nowhere (the page body) or already
 * inside the anchor's host — the nearest `[data-overlay-host]` ancestor (a
 * split-view panel or the zoom overlay), else the anchor's parent. Focus held by
 * a dialog, the sidebar or another panel is never taken.
 */
export function isFocusUnclaimed(anchor: HTMLElement): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  const host = anchor.closest("[data-overlay-host]") ?? anchor.parentElement;
  return host?.contains(active) ?? false;
}

/**
 * Whether keyboard focus is nowhere (#6593): the page body holds it, which is
 * where the browser drops focus when the focused element is removed.
 */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body;
}

/** An open design-system menu or submenu surface (Radix menu content). */
const OPEN_MENU_SELECTOR = '[data-radix-menu-content][data-state="open"]';

/**
 * Whether an open menu holds keyboard focus (#9627). A terminal that becomes
 * visible must not take focus from it: the focus leaving the menu closes its
 * open submenu (Radix closes a submenu on focus outside), so a menu opened
 * while a fresh window's terminals were still mounting lost its submenu. A
 * closing menu (`data-state="closed"`) no longer holds it.
 */
export function isFocusInOpenMenu(): boolean {
  return document.activeElement?.closest(OPEN_MENU_SELECTOR) != null;
}
