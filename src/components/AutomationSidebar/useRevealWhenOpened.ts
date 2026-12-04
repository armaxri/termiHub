import { useEffect, type RefObject } from "react";

/**
 * Scroll an opened History entry so that its name is on top of the list (B-034): its
 * details need the room a short window has. When the whole entry still does not
 * fit, its end comes into view instead, above the list's bottom fade: what to do
 * next (Edit schedule, Show in terminal) is in its last line, and half a button
 * cannot be pressed (#6431). Only the list itself scrolls.
 */
export function useRevealWhenOpened(row: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const entry = row.current;
    const list = entry?.closest<HTMLElement>(".automation-history__list");
    if (!open || !entry || !list) return;
    const view = list.getBoundingClientRect();
    const box = entry.getBoundingClientRect();
    // The fade that marks more below lies on the list's last pixels: the list's
    // scroll padding says how many.
    const fade = parseFloat(getComputedStyle(list).scrollPaddingBottom) || 0;
    const bottom = view.bottom - fade;
    // The name on top; further down only as far as the entry's end needs.
    list.scrollTop += Math.max(box.top - view.top, box.bottom - bottom);
  }, [row, open]);
}
