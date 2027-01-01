/**
 * Hook for resizable sidebar sections.
 *
 * Manages flex ratios between expandable sections. The separator between two
 * of them is the app's shared resize handle ({@link useDragResize}, #10050):
 * its value is the upper section's share of the pair, in percent, so it drags,
 * steps, clamps and double-clicks like every other docked edge.
 */

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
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
 * Manages drag-to-resize between sidebar sections.
 *
 * @param expandedCount Number of currently expanded sections.
 * @param handleIndex The section above the separator (default the first);
 *   a negative index, or one with no section below it, gives no handle.
 */
export function useSectionResize(expandedCount: number, handleIndex = 0): UseSectionResizeResult {
  const [flexValues, setFlexValues] = useState<number[]>(() => Array(expandedCount).fill(1));
  const sectionRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Reset flex values when the number of expanded sections changes.
  useEffect(() => {
    setFlexValues(Array(expandedCount).fill(1));
  }, [expandedCount]);

  // Normalise the returned array to always be exactly `expandedCount` long,
  // defaulting any missing slot to an even `1`. `flexValues` state lags
  // `expandedCount` for one render whenever the section count grows (the reset
  // effect above runs only after that render): the desktop sidebar's Remote
  // Agents sections appear after settings + agents load asynchronously, so
  // without this guard a section reads `flexValues[i] === undefined` on that
  // transient render and lays out as `flex: 0 1 auto` (size-to-content) instead
  // of flex-filling its slot. On WebKit that mis-sized first paint sticks until
  // a manual resize forces a reflow — the #1828 glitch. Deriving the value at
  // render time keeps every paint correctly sized.
  const normalizedFlexValues = useMemo(
    () => Array.from({ length: expandedCount }, (_, i) => flexValues[i] ?? 1),
    [flexValues, expandedCount]
  );

  const hasPair = handleIndex >= 0 && handleIndex + 1 < expandedCount;
  const above = normalizedFlexValues[handleIndex] ?? 1;
  const below = normalizedFlexValues[handleIndex + 1] ?? 1;
  const share = (above / (above + below)) * 100;

  // Give the upper section `nextShare` percent of the pair, keeping the pair's
  // total flex, so the sections beside it keep their size.
  const setShare = useCallback(
    (nextShare: number) => {
      setFlexValues((prev) => {
        const next = Array.from({ length: expandedCount }, (_, i) => prev[i] ?? 1);
        const total = next[handleIndex] + next[handleIndex + 1];
        next[handleIndex] = (total * nextShare) / 100;
        next[handleIndex + 1] = total - next[handleIndex];
        return next;
      });
    },
    [expandedCount, handleIndex]
  );

  // A percent of the pair spans its laid-out length / 100; layout px, as the
  // shared hook converts the pointer through the interface zoom (#8728).
  const pxPerUnit = useCallback(() => {
    const a = sectionRefs.current[handleIndex];
    const b = sectionRefs.current[handleIndex + 1];
    if (!a || !b) return 0;
    return (layoutRectOf(a).height + layoutRectOf(b).height) / 100;
  }, [handleIndex]);

  const evenOut = useCallback(() => setShare(50), [setShare]);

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
    flexValues: normalizedFlexValues,
    handleProps: hasPair ? handleProps : null,
    isResizing,
    sectionRefs,
  };
}
