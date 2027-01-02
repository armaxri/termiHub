/**
 * The Transfers panel's top edge (#10046): the shared resize handle
 * ({@link useDragResize}) sizing the panel's list between the old cap and
 * about half the window. The height is kept in the store and saved in the
 * layout (#10157), so it comes back after a restart.
 */

import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { useDragResize, type DragResizeHandleProps } from "@/hooks/useDragResize";
import { layoutRectOf } from "@/utils/interfaceZoom";
import {
  TRANSFER_LIST_KEYBOARD_STEP,
  defaultTransferListHeight,
  displayedTransferListHeight,
  maxTransferListHeight,
  nextTransferListHeightOnDoubleClick,
} from "./transferPanelHeight";

/** `<html>`'s layout height, or `null` where there is no layout (jsdom). */
function readWindowHeight(): number | null {
  const height = layoutRectOf(document.documentElement).height;
  return height > 0 ? height : null;
}

/** The window's layout height, re-read on resize and when the interface size changes. */
function useWindowHeight(): number | null {
  const zoomLevel = useAppStore((s) => s.zoomLevel);
  const [height, setHeight] = useState<number | null>(readWindowHeight);
  useEffect(() => {
    const read = () => setHeight(readWindowHeight());
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [zoomLevel]);
  return height;
}

interface TransferPanelResize {
  /** The list's `max-height` in px, or `undefined` to keep the stylesheet's default cap. */
  listMaxHeight: number | undefined;
  handleProps: DragResizeHandleProps;
  isResizing: boolean;
}

/** Drag, keyboard and double-click sizing of the Transfers list. */
export function useTransferPanelResize(): TransferPanelResize {
  const stored = useAppStore((s) => s.transferPanelHeight);
  const setStored = useAppStore((s) => s.setTransferPanelHeight);
  const windowHeight = useWindowHeight();
  const toggle = useCallback(
    () => setStored(nextTransferListHeightOnDoubleClick(stored, windowHeight)),
    [stored, windowHeight, setStored]
  );
  const { handleProps, isResizing } = useDragResize({
    axis: "y",
    // The panel sits below its edge: dragging the edge up grows it.
    direction: -1,
    value: displayedTransferListHeight(stored, windowHeight),
    min: defaultTransferListHeight(windowHeight),
    max: maxTransferListHeight(windowHeight),
    step: TRANSFER_LIST_KEYBOARD_STEP,
    onResize: setStored,
    label: "Resize transfers panel",
    onDoubleClick: toggle,
  });
  return {
    listMaxHeight: stored === null ? undefined : displayedTransferListHeight(stored, windowHeight),
    handleProps,
    isResizing,
  };
}
