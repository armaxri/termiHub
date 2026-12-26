/**
 * Hook for horizontal resizing of the sidebar, by pointer drag or keyboard.
 *
 * Returns the current sidebar width, the props for the resize handle,
 * and whether a drag is in progress.
 */

import { useCallback, useRef, useState, useEffect } from "react";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { layoutRectOf, toLayoutPx } from "@/utils/interfaceZoom";
import {
  SIDEBAR_MIN_WIDTH,
  clampStoredSidebarWidth,
  contentMinWidthFor,
  displayedSidebarWidth,
  isNarrowWindow,
  maxSidebarWidthFor,
} from "./sidebarWidthCap";

export { SIDEBAR_MIN_WIDTH };
const MIN_WIDTH = SIDEBAR_MIN_WIDTH;
/** Pixels one arrow-key press moves the sidebar edge (#4329). */
export const SIDEBAR_KEYBOARD_STEP = 16;
/** Fallbacks of `--activity-bar-width` and `--resize-handle-width` (no layout). */
const ACTIVITY_BAR_FALLBACK = 48;
const RESIZE_HANDLE_FALLBACK = 4;

const clampWidth = clampStoredSidebarWidth;

/** A length CSS variable of `<html>` in px, or `fallback` when unset. */
function cssLengthVar(name: string, fallback: number): number {
  const value = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(name)
  );
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The window and the fixed parts beside the sidebar, in layout px. */
interface WindowLayout {
  /** The window's width; `null` where there is no layout (jsdom). */
  width: number | null;
  /** The activity bar's width when it stands beside the sidebar. */
  activityBar: number;
  /** The resize handle's width. */
  handle: number;
}

/** `<html>`'s rect is viewport px, which the interface zoom scales (#8762). */
function readWindowLayout(): WindowLayout {
  const width = layoutRectOf(document.documentElement).width;
  return {
    width: width > 0 ? width : null,
    activityBar: cssLengthVar("--activity-bar-width", ACTIVITY_BAR_FALLBACK),
    handle: cssLengthVar("--resize-handle-width", RESIZE_HANDLE_FALLBACK),
  };
}

/**
 * The window's layout width, re-read on window resize and when the interface
 * size changes (the zoom is applied by `useWebviewZoom`, whose effect runs
 * before this one in `App`).
 */
function useWindowLayout(): WindowLayout {
  const zoomLevel = useAppStore((s) => s.zoomLevel);
  const [layout, setLayout] = useState<WindowLayout>(readWindowLayout);
  useEffect(() => {
    const read = () =>
      setLayout((prev) => {
        const next = readWindowLayout();
        return prev.width === next.width &&
          prev.activityBar === next.activityBar &&
          prev.handle === next.handle
          ? prev
          : next;
      });
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [zoomLevel]);
  return layout;
}

interface UseSidebarResizeResult {
  /**
   * The width the sidebar is drawn at, in layout px: the stored width, capped
   * so the terminal keeps its minimum (#8762). The stored width is unchanged.
   */
  sidebarWidth: number;
  /**
   * Props to spread on the resize handle element: pointer drag plus a focusable
   * `role="separator"` that ArrowLeft/ArrowRight/Home/End resize (#4329).
   */
  handleProps: {
    onMouseDown: React.MouseEventHandler;
    onKeyDown: React.KeyboardEventHandler;
    role: "separator";
    tabIndex: 0;
    "aria-orientation": "vertical";
    "aria-label": string;
    "aria-valuenow": number;
    "aria-valuemin": number;
    "aria-valuemax": number;
  };
  /** Whether a resize drag is currently active. */
  isResizing: boolean;
  /**
   * The window is too narrow for the sidebar beside the terminal (#8770), or
   * beside the transfer view's side-by-side panes when it is the active tab
   * (#9054): the sidebar opens as a drawer over it. Also published to the store as
   * `sidebarNarrow`, for the activity bar and the toolbar.
   */
  narrow: boolean;
}

/**
 * Manages horizontal drag-to-resize for the sidebar.
 *
 * @param sidebarPosition Whether the sidebar is on the "left" or "right".
 */
export function useSidebarResize(sidebarPosition: "left" | "right"): UseSidebarResizeResult {
  const storedWidth = useAppStore((s) => s.sidebarWidth);
  const activityBarPosition = useAppStore((s) => s.layoutConfig.activityBarPosition);
  const windowLayout = useWindowLayout();
  // The activity bar beside the sidebar and the handle take width too.
  const besideBar = activityBarPosition === "left" || activityBarPosition === "right";
  const chromeWidth = (besideBar ? windowLayout.activityBar : 0) + windowLayout.handle;
  const maxWidth = maxSidebarWidthFor(windowLayout.width, chromeWidth);
  const sidebarWidth = displayedSidebarWidth(storedWidth, windowLayout.width, chromeWidth);
  // A transfer view needs more room than a terminal: beside one, the sidebar
  // leaves the row while it would stack the view's panes (#9054).
  const contentMinWidth = useAppStore((s) => contentMinWidthFor(getActiveTab(s)?.contentType));
  const narrow = isNarrowWindow(windowLayout.width, chromeWidth, contentMinWidth);
  const setSidebarNarrow = useAppStore((s) => s.setSidebarNarrow);
  useEffect(() => setSidebarNarrow(narrow), [narrow, setSidebarNarrow]);
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth);
  const [isResizing, setIsResizing] = useState(false);

  const dragRef = useRef<{
    startX: number;
    startWidth: number;
  } | null>(null);

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      const state = dragRef.current;
      if (!state) return;

      // Pointer px are viewport px; the width is layout px, which the
      // interface zoom scales (#8728): converted, the edge stays under the pointer.
      const deltaX = toLayoutPx(e.clientX - state.startX);
      // When sidebar is on the right, dragging left (negative delta) should widen it.
      const direction = sidebarPosition === "left" ? 1 : -1;
      // Dragged, the edge stops where the terminal keeps its minimum (#8762).
      setSidebarWidth(Math.min(maxWidth, clampWidth(state.startWidth + deltaX * direction)));
    },
    [sidebarPosition, setSidebarWidth, maxWidth]
  );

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
      dragRef.current = {
        startX: e.clientX,
        startWidth: sidebarWidth,
      };
      setIsResizing(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [sidebarWidth, handleMouseMove, handleMouseUp]
  );

  // Keyboard resizing (#4329). Arrows move the handle the way they
  // point, so with the sidebar on the right ArrowLeft widens it.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const direction = sidebarPosition === "left" ? 1 : -1;
      let next: number;
      if (e.key === "ArrowRight") next = sidebarWidth + SIDEBAR_KEYBOARD_STEP * direction;
      else if (e.key === "ArrowLeft") next = sidebarWidth - SIDEBAR_KEYBOARD_STEP * direction;
      else if (e.key === "Home") next = MIN_WIDTH;
      else if (e.key === "End") next = maxWidth;
      else return;
      e.preventDefault();
      setSidebarWidth(Math.min(maxWidth, clampWidth(next)));
    },
    [sidebarPosition, sidebarWidth, setSidebarWidth, maxWidth]
  );

  // Cleanup listeners on unmount.
  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [handleMouseMove, handleMouseUp]);

  return {
    sidebarWidth,
    handleProps: {
      onMouseDown: handleMouseDown,
      onKeyDown: handleKeyDown,
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical",
      "aria-label": "Resize sidebar",
      "aria-valuenow": sidebarWidth,
      "aria-valuemin": MIN_WIDTH,
      "aria-valuemax": maxWidth,
    },
    isResizing,
    narrow,
  };
}
