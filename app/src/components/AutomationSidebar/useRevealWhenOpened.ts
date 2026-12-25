import { useEffect, type RefObject } from "react";
import { toLayoutPx } from "@/utils/interfaceZoom";

/**
 * Scroll an opened History entry so that its title row is on top of the list
 * (#6448): its details need the room a short window has, and the details
 * follow under the name they belong to. An entry taller than the list keeps its
 * title row pinned while the rest scrolls under it (`data-expanded` in
 * HistorySection.css), so the buttons at its end are reached with the name still
 * in view. Only the list itself scrolls.
 */
export function useRevealWhenOpened(row: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const entry = row.current;
    const list = entry?.closest<HTMLElement>(".automation-history__list");
    if (!open || !entry || !list) return;
    // Rects are viewport px, scrollTop layout px (#8728).
    list.scrollTop += toLayoutPx(
      entry.getBoundingClientRect().top - list.getBoundingClientRect().top
    );
  }, [row, open]);
}
