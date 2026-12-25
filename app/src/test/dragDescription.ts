import { expect } from "vitest";
import { DND_KEYBOARD_ROUTE } from "@/components/ui/dndSetup";

/** The text of the element(s) `el`'s `aria-describedby` points at, trimmed. */
export function accessibleDescription(el: Element): string {
  const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
}

/**
 * Assert that `el` is a pointer-draggable row, tab or chip as #8589 wants it:
 * it keeps its own role (no dnd-kit `aria-roledescription`) and its
 * description names the real keyboard route, never "press the space bar".
 */
export function expectPointerDraggable(el: Element, route: string = DND_KEYBOARD_ROUTE.menu): void {
  expect(el.getAttribute("aria-roledescription")).toBeNull();
  const description = accessibleDescription(el);
  expect(description).toBe(route);
  expect(description).not.toMatch(/space bar|press space/i);
}
