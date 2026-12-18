import type React from "react";

/**
 * Placement helpers for the shared menu surfaces (ui/Menu.tsx, #6660).
 */

/**
 * The margin (px) a menu keeps to the window edge (#6660). Radix shifts,
 * flips and caps a surface against the window inset by this much, so a menu
 * never touches or runs past the edge.
 */
export const MENU_COLLISION_PADDING = 8;

/**
 * Where the last right-click (or keyboard context-menu request) happened, so
 * a context menu can open toward the side with more room (#6660). Radix
 * anchors the menu at the pointer and always grows it down from there; near
 * the bottom of the window it would only shift up over the pointer.
 */
let contextMenuY: number | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "contextmenu",
    (event) => {
      contextMenuY = event.clientY;
    },
    { capture: true }
  );
}

/** The pointer y of the last `contextmenu` event, or null before the first. */
export function lastContextMenuY(): number | null {
  return contextMenuY;
}

/**
 * The vertical offset for a context menu of `menuHeight` opened at pointer
 * `y` in a window `viewportHeight` tall (#6660): `0` grows it down from the
 * pointer; when it does not fit below and there is more room above, minus its
 * height grows it up from the pointer (Radix still shifts it into the window
 * and caps its height if it fits neither way).
 */
export function contextMenuAlignOffset(
  y: number | null,
  menuHeight: number,
  viewportHeight: number,
  padding = MENU_COLLISION_PADDING
): number {
  if (y === null) return 0;
  const below = viewportHeight - padding - y;
  const above = y - padding;
  if (menuHeight <= below || above <= below) return 0;
  return -Math.min(menuHeight, viewportHeight - 2 * padding);
}

/** Assigns `node` to a forwarded ref of either shape. */
export function setRef<T>(ref: React.ForwardedRef<T>, node: T | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

/**
 * The collision boundary of a dropdown portaled into `container` (#8098).
 * Outside a dialog Radix's default (the window) applies. In a dialog the menu
 * fits into it, since a dialog clips what it holds; opened from the dialog's
 * `body`, it fits between the head and the footer, so it flips, shifts or
 * scrolls instead of covering the footer's actions and still-needed line.
 */
export function dropdownBoundary(
  container: Element | DocumentFragment | null | undefined,
  body: HTMLElement | null
): Element | undefined {
  if (!(container instanceof Element)) return undefined;
  return body !== null && container.contains(body) ? body : container;
}
