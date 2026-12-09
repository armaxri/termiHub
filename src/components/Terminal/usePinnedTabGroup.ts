import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { pinnedGroupCompact, pinnedScrollLeftToReveal } from "@/utils/pinnedTabs";

/** Props for {@link usePinnedTabGroup}. */
interface PinnedTabGroupOptions {
  /** The pinned tabs' group, left of the scrolling strip. */
  groupRef: RefObject<HTMLElement | null>;
  /** The whole strip (pinned group plus scroller), whose width the group shares. */
  stripRef: RefObject<HTMLElement | null>;
  /** The panel's active tab: when pinned, it is kept in view in its group. */
  activeTabId: string | null;
  /** Changes whenever the pinned tabs or their titles change. */
  pinnedKey: string;
}

/**
 * Pinned tabs stay at the start of the strip while the others scroll (#7073).
 * When they would leave no room for an unpinned tab (and take more than half
 * the strip), they go icon-only
 * (`compact`); their titles stay in the accessibility tree and the tooltip. If
 * even icon-only they do not fit, the group scrolls on its own and keeps the
 * active pinned tab in view.
 *
 * The width the titled tabs need is measured while they show titles, and only
 * a strip wide enough for that brings them back, so the group never flips back
 * and forth. A change to the pinned tabs measures afresh.
 */
export function usePinnedTabGroup({
  groupRef,
  stripRef,
  activeTabId,
  pinnedKey,
}: PinnedTabGroupOptions): { compact: boolean } {
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(false);
  compactRef.current = compact;
  // The width the pinned tabs need with their titles, measured while they show them.
  const fullWidth = useRef(0);
  const lastKey = useRef(pinnedKey);

  const revealActive = useCallback(() => {
    const group = groupRef.current;
    if (!group || !activeTabId) return;
    const el = group.querySelector<HTMLElement>(`[data-testid="tab-${activeTabId}"]`);
    if (!el || group.scrollWidth <= group.clientWidth) return;
    const origin = group.getBoundingClientRect().left - group.scrollLeft;
    const r = el.getBoundingClientRect();
    const left = pinnedScrollLeftToReveal(
      { scrollLeft: group.scrollLeft, clientWidth: group.clientWidth },
      { left: r.left - origin, right: r.right - origin }
    );
    if (Math.abs(left - group.scrollLeft) > 0.5) group.scrollLeft = left;
  }, [groupRef, activeTabId]);

  const measure = useCallback(() => {
    const group = groupRef.current;
    const strip = stripRef.current;
    if (!group || !strip) return;
    if (!compactRef.current) fullWidth.current = group.scrollWidth;
    // Room for one unpinned tab, as `.tab-bar__pinned`'s max-width keeps.
    const reserve = parseFloat(getComputedStyle(strip).getPropertyValue("--tab-min-width")) || 0;
    const next = pinnedGroupCompact(fullWidth.current, strip.clientWidth, reserve);
    if (next !== compactRef.current) {
      compactRef.current = next;
      setCompact(next);
    }
    revealActive();
  }, [groupRef, stripRef, revealActive]);

  // Before paint: a new pinned set is measured with its titles first.
  useLayoutEffect(() => {
    if (lastKey.current !== pinnedKey) {
      lastKey.current = pinnedKey;
      if (compactRef.current) {
        compactRef.current = false;
        setCompact(false);
        return;
      }
    }
    measure();
  }, [pinnedKey, compact, measure]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(strip);
    return () => observer.disconnect();
  }, [stripRef, measure, pinnedKey]);

  return { compact };
}
