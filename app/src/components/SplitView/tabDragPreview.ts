import type { Modifier } from "@dnd-kit/core";
import type { DropEdge } from "@/types/terminal";

/** The panel zone a dragged tab is over: one of its edges, or its centre. */
export type DropZone = DropEdge | "center";

/**
 * What dropping a tab on each zone does, in the words the tab and terminal
 * menus use ("Split right", "Split down"), so the drop preview says it (#7936).
 */
const DROP_ZONE_LABELS: Record<DropZone, string> = {
  left: "Split left",
  right: "Split right",
  top: "Split up",
  bottom: "Split down",
  center: "Move here",
};

/** The short label the drop preview shows for `zone`. */
export function dropZoneLabel(zone: DropZone): string {
  return DROP_ZONE_LABELS[zone];
}

/** A rectangle in viewport coordinates. */
export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * The drag transform `transform`, shifted so `rect` moved by it stays inside
 * `bounds` with `margin` pixels to spare on every side. When `rect` is larger
 * than the bounds on an axis, its top/left edge wins.
 */
export function clampIntoBounds(
  transform: { x: number; y: number },
  rect: Box,
  bounds: Box,
  margin = 0
): { x: number; y: number } {
  const clampAxis = (offset: number, start: number, size: number, min: number, max: number) => {
    const lo = min + margin - start;
    const hi = max - margin - (start + size);
    return Math.max(lo, Math.min(offset, hi));
  };
  return {
    x: clampAxis(transform.x, rect.left, rect.width, bounds.left, bounds.left + bounds.width),
    y: clampAxis(transform.y, rect.top, rect.height, bounds.top, bounds.top + bounds.height),
  };
}

/** Space kept between the drag chip and the window edge, for its shadow. */
export const DRAG_CHIP_WINDOW_MARGIN = 4;

/**
 * dnd-kit modifier for the tab drag chip (`DragOverlay`): keep it fully inside
 * the window (#7936). Without it, a chip dragged to a panel's right or bottom
 * edge drop zone hangs past the window and is cut off.
 */
export const keepDragChipInWindow: Modifier = ({ transform, draggingNodeRect, windowRect }) => {
  if (!draggingNodeRect || !windowRect) return transform;
  return {
    ...transform,
    ...clampIntoBounds(transform, draggingNodeRect, windowRect, DRAG_CHIP_WINDOW_MARGIN),
  };
};
