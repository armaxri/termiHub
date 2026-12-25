import { useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { floatingZoomCompensation } from "@/utils/interfaceZoom";

/** The CSS variables ui.css reads to undo the zoom on floating surfaces (#8722). */
export const FLOATING_ZOOM_VAR = "--floating-zoom";
export const FLOATING_UNZOOM_VAR = "--floating-unzoom";

/** Width of the probe used to read how the engine reports zoomed rects. */
const PROBE_WIDTH = 100;

/**
 * How many viewport px one layout px of `<body>` spans under the current root
 * zoom, measured with a hidden probe (see {@link floatingZoomCompensation}).
 */
function measureFloatingCompensation(): number {
  const probe = document.createElement("div");
  probe.style.cssText = `position:absolute;left:0;top:0;width:${PROBE_WIDTH}px;height:0;visibility:hidden;pointer-events:none;`;
  document.body.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return floatingZoomCompensation(width, PROBE_WIDTH);
}

function clearFloatingCompensation(root: HTMLElement): void {
  root.style.removeProperty(FLOATING_ZOOM_VAR);
  root.style.removeProperty(FLOATING_UNZOOM_VAR);
}

/**
 * Applies the store's zoomLevel as CSS zoom on the root element.
 *
 * CSS zoom keeps pointer hit-testing and DOM coordinates in one space, which
 * Radix context menus and dnd-kit drag detection rely on. Tauri's native
 * webview zoom did not: in WKWebView right-clicks landed on the wrong element
 * (#635).
 *
 * Under CSS zoom floating-ui places menus, popovers and tooltips at the right
 * viewport position but writes it as a translate that the zoom scales again
 * (#8722). So the hook also measures that scale and publishes it, and ui.css
 * undoes it on every Radix popper wrapper and re-applies it to the content.
 */
export function useWebviewZoom() {
  const zoomLevel = useAppStore((s) => s.zoomLevel);

  useEffect(() => {
    const root = document.documentElement;
    root.style.zoom = zoomLevel === 1 ? "" : String(zoomLevel);
    const compensation = zoomLevel === 1 ? 1 : measureFloatingCompensation();
    if (compensation === 1) {
      clearFloatingCompensation(root);
    } else {
      root.style.setProperty(FLOATING_ZOOM_VAR, String(compensation));
      root.style.setProperty(FLOATING_UNZOOM_VAR, String(1 / compensation));
    }
    return () => {
      root.style.zoom = "";
      clearFloatingCompensation(root);
    };
  }, [zoomLevel]);
}
