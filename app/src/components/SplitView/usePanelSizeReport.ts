import { useCallback, useEffect, useRef } from "react";
import { usePanelSizeStore } from "@/utils/panelSplitFit";

/**
 * Report a leaf panel's rendered size to the split check (#9034), so the
 * toolbar, the menus, the palette and the drop zones judge a split by the
 * panel's real pixels. Returns the ref for the panel's root element; the size
 * is forgotten when the panel unmounts or is hidden.
 */
export function usePanelSizeReport(panelId: string): (el: HTMLElement | null) => void {
  const observerRef = useRef<ResizeObserver | null>(null);

  const ref = useCallback(
    (el: HTMLElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!el) return;
      const { setSize, clearSize } = usePanelSizeStore.getState();
      const report = () => {
        const rect = el.getBoundingClientRect();
        // A hidden panel (another tab group, not laid out yet) has no size to
        // judge by; the check then falls back to its share of the window.
        if (rect.width <= 0 || rect.height <= 0) clearSize(panelId);
        else setSize(panelId, { width: rect.width, height: rect.height });
      };
      report();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(report);
      observer.observe(el);
      observerRef.current = observer;
    },
    [panelId]
  );

  useEffect(
    () => () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      usePanelSizeStore.getState().clearSize(panelId);
    },
    [panelId]
  );

  return ref;
}
