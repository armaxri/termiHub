/**
 * Hook for resizable sidebar sections.
 *
 * Manages flex ratios between expandable sections. The separator between two
 * of them is the app's shared resize handle ({@link useDragResize}, #10050):
 * its value is the upper section's share of the pair, in percent, so it drags,
 * steps, clamps and double-clicks like every other docked edge.
 */

import { useState, useCallback, useRef, useMemo } from "react";
import { useDragResize, type DragResizeHandleProps } from "./useDragResize";
import { layoutRectOf } from "@/utils/interfaceZoom";

interface UseSectionResizeResult {
  /** Flex-grow value for each expanded section. */
  flexValues: number[];
  /**
   * Props to spread on the separator between section `handleIndex` and the
   * next one, or `null` when there is no such pair.
   */
  handleProps: DragResizeHandleProps | null;
  /** Whether a resize drag is currently active. */
  isResizing: boolean;
  /** Refs to attach to each expanded section's DOM element. */
  sectionRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
}

/** The smallest share either section of a pair keeps, in percent. */
export const SECTION_MIN_SHARE_PERCENT = 5;
/**
 * Percent of the pair one arrow-key press moves the separator (#4329): the
 * split view's dividers step by the same 5 %.
 */
export const SECTION_KEYBOARD_STEP_PERCENT = 5;

/**
 * Where the pair's share is kept (#10157): the owner's store, so it is saved
 * and survives the sections being collapsed and expanded again.
 */
export interface SectionShareStore {
  /** The upper section's share of the pair, in percent; `null` splits it evenly. */
  share: number | null;
  /** Called with the next share, or `null` when the pair is evened out. */
  onShareChange: (share: number | null) => void;
}

/** The pair's share before the user drags the separator, in percent. */
const EVEN_SHARE = 50;

/**
 * Manages drag-to-resize between sidebar sections.
 *
 * The state is the upper section's share of the pair, not per-section flex
 * values, so it does not depend on how many sections are expanded: collapsing
 * a section and expanding it again brings the separator back where it was
 * (#10157). Every section outside the pair keeps flex `1`, and the pair keeps a
 * total flex of `2`, so it takes the same room as two unsized sections.
 *
 * @param expandedCount Number of currently expanded sections.
 * @param handleIndex The section above the separator (default the first);
 *   a negative index, or one with no section below it, gives no handle.
 * @param store Where the share is kept; without it, in component state.
 */
export function useSectionResize(
  expandedCount: number,
  handleIndex = 0,
  store?: SectionShareStore
): UseSectionResizeResult {
  const [localShare, setLocalShare] = useState<number | null>(null);
  const sectionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const storedShare = store ? store.share : localShare;
  const onShareChange = store?.onShareChange ?? setLocalShare;

  const hasPair = handleIndex >= 0 && handleIndex + 1 < expandedCount;
  const share = storedShare ?? EVEN_SHARE;

  // Derived at render time, so the array is always exactly `expandedCount`
  // long, also on the render right after the count grows: a missing slot lays
  // a section out as `flex: 0 1 auto` (size-to-content), the WebKit first-paint
  // glitch of #1828.
  const flexValues = useMemo(() => {
    const values = Array.from({ length: expandedCount }, () => 1);
    if (hasPair) {
      values[handleIndex] = (2 * share) / 100;
      values[handleIndex + 1] = 2 - values[handleIndex];
    }
    return values;
  }, [expandedCount, handleIndex, hasPair, share]);

  const setShare = useCallback((nextShare: number) => onShareChange(nextShare), [onShareChange]);

  // A percent of the pair spans its laid-out length / 100; layout px, as the
  // shared hook converts the pointer through the interface zoom (#8728).
  const pxPerUnit = useCallback(() => {
    const a = sectionRefs.current[handleIndex];
    const b = sectionRefs.current[handleIndex + 1];
    if (!a || !b) return 0;
    return (layoutRectOf(a).height + layoutRectOf(b).height) / 100;
  }, [handleIndex]);

  // Evened out, the pair is back at its default, which is saved as such.
  const evenOut = useCallback(() => onShareChange(null), [onShareChange]);

  const { handleProps, isResizing } = useDragResize({
    axis: "y",
    // ArrowDown and a drag down grow the section above the separator.
    direction: 1,
    value: share,
    min: SECTION_MIN_SHARE_PERCENT,
    max: 100 - SECTION_MIN_SHARE_PERCENT,
    step: SECTION_KEYBOARD_STEP_PERCENT,
    pxPerUnit,
    onResize: setShare,
    label: "Resize sidebar sections",
    // Like a split divider (#7062): a double-click evens out the two sections.
    onDoubleClick: evenOut,
  });

  return {
    flexValues,
    handleProps: hasPair ? handleProps : null,
    isResizing,
    sectionRefs,
  };
}
