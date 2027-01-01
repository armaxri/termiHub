/**
 * The app's pixel resize handle, by pointer drag or keyboard (#4329, #10046).
 *
 * One implementation behind every docked panel edge: the sidebar's side edge
 * and the Transfers panel's top edge drag, step and clamp the same way. The
 * owner keeps the value (in layout px) and its bounds; the hook turns pointer
 * moves and key presses into a clamped next value.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toLayoutPx } from "@/utils/interfaceZoom";

/** What a resize handle resizes, and how. */
export interface DragResizeOptions {
  /** `x`: the handle moves left and right; `y`: up and down. */
  axis: "x" | "y";
  /**
   * `1`: the value grows as the handle moves right (x) or down (y); `-1`: as
   * it moves left or up (a panel on the right, or below its handle).
   */
  direction: 1 | -1;
  /** The current size, in layout px. */
  value: number;
  min: number;
  max: number;
  /** Layout px one arrow-key press moves the edge. */
  step: number;
  /** Called with the next size, already within `min`..`max`. */
  onResize: (next: number) => void;
  /** The handle's accessible name. */
  label: string;
  /** An optional double-click action (reset, toggle). */
  onDoubleClick?: () => void;
}

/** Props to spread on the handle: pointer drag plus a focusable `role="separator"`. */
export interface DragResizeHandleProps {
  onMouseDown: React.MouseEventHandler;
  onKeyDown: React.KeyboardEventHandler;
  onDoubleClick?: React.MouseEventHandler;
  role: "separator";
  tabIndex: 0;
  /** A separator lies across the axis it resizes along. */
  "aria-orientation": "vertical" | "horizontal";
  "aria-label": string;
  "aria-valuenow": number;
  "aria-valuemin": number;
  "aria-valuemax": number;
}

interface DragResizeResult {
  handleProps: DragResizeHandleProps;
  /** Whether a drag is in progress. */
  isResizing: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Drag and keyboard resizing for one panel edge. */
export function useDragResize(options: DragResizeOptions): DragResizeResult {
  const { axis, value, min, max, label, onDoubleClick } = options;
  const [isResizing, setIsResizing] = useState(false);
  const dragRef = useRef<{ start: number; startValue: number } | null>(null);
  // The latest options, so the document listeners a drag installed stay the
  // same functions while the owner re-renders with new bounds or callbacks.
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  const handleMouseMove = useCallback((e: MouseEvent) => {
    const state = dragRef.current;
    if (!state) return;
    const o = optionsRef.current;
    // Pointer px are viewport px; the size is layout px, which the
    // interface zoom scales (#8728): converted, the edge stays under the pointer.
    const delta = toLayoutPx((o.axis === "x" ? e.clientX : e.clientY) - state.start);
    o.onResize(clamp(state.startValue + delta * o.direction, o.min, o.max));
  }, []);

  const handleMouseUp = useCallback(() => {
    dragRef.current = null;
    setIsResizing(false);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    document.removeEventListener("mousemove", handleMouseMove);
    document.removeEventListener("mouseup", handleMouseUp);
  }, [handleMouseMove]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const o = optionsRef.current;
      dragRef.current = { start: o.axis === "x" ? e.clientX : e.clientY, startValue: o.value };
      setIsResizing(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = o.axis === "x" ? "col-resize" : "row-resize";
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [handleMouseMove, handleMouseUp]
  );

  // Arrows move the edge the way they point; Home and End jump to the bounds.
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const o = optionsRef.current;
    const forward = o.axis === "x" ? "ArrowRight" : "ArrowDown";
    const back = o.axis === "x" ? "ArrowLeft" : "ArrowUp";
    let next: number;
    if (e.key === forward) next = o.value + o.step * o.direction;
    else if (e.key === back) next = o.value - o.step * o.direction;
    else if (e.key === "Home") next = o.min;
    else if (e.key === "End") next = o.max;
    else return;
    e.preventDefault();
    o.onResize(clamp(next, o.min, o.max));
  }, []);

  // Unmounted mid-drag: drop the listeners and give the page its cursor back.
  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      if (dragRef.current) {
        dragRef.current = null;
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
    };
  }, [handleMouseMove, handleMouseUp]);

  return {
    handleProps: {
      onMouseDown: handleMouseDown,
      onKeyDown: handleKeyDown,
      ...(onDoubleClick ? { onDoubleClick: () => onDoubleClick() } : {}),
      role: "separator",
      tabIndex: 0,
      "aria-orientation": axis === "x" ? "vertical" : "horizontal",
      "aria-label": label,
      "aria-valuenow": value,
      "aria-valuemin": min,
      "aria-valuemax": max,
    },
    isResizing,
  };
}
