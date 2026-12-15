/**
 * This window's geometry for the `windowGeometry` bridge verb (#7064).
 *
 * Takes the window and monitor reads injected, so it is testable without
 * Tauri; the live {@link import("./TestBridge").TestBridge} passes
 * `getCurrentWindow()` and `availableMonitors()`.
 */
import type { MonitorGeometry, ScreenRectPx, WindowGeometry } from "./protocol";

interface XY {
  x: number;
  y: number;
}

interface WH {
  width: number;
  height: number;
}

/** The window reads `windowGeometry` needs (a subset of Tauri's `Window`). */
export interface GeometryWindow {
  label: string;
  scaleFactor(): Promise<number>;
  outerPosition(): Promise<XY>;
  outerSize(): Promise<WH>;
  innerPosition(): Promise<XY>;
  innerSize(): Promise<WH>;
}

/** One monitor as Tauri's `availableMonitors()` reports it. */
export interface GeometryMonitor {
  name: string | null;
  scaleFactor: number;
  position: XY;
  size: WH;
  workArea: { position: XY; size: WH };
}

function rect(position: XY, size: WH): ScreenRectPx {
  return { x: position.x, y: position.y, width: size.width, height: size.height };
}

function monitorGeometry(m: GeometryMonitor): MonitorGeometry {
  return {
    name: m.name,
    scaleFactor: m.scaleFactor,
    bounds: rect(m.position, m.size),
    workArea: rect(m.workArea.position, m.workArea.size),
  };
}

/** Read `win`'s outer/inner rect and scale, and every monitor, in physical pixels. */
export async function readWindowGeometry(
  win: GeometryWindow,
  monitors: () => Promise<GeometryMonitor[]>
): Promise<WindowGeometry> {
  const [scaleFactor, outerPos, outerSize, innerPos, innerSize, all] = await Promise.all([
    win.scaleFactor(),
    win.outerPosition(),
    win.outerSize(),
    win.innerPosition(),
    win.innerSize(),
    monitors(),
  ]);
  return {
    label: win.label,
    scaleFactor,
    outer: rect(outerPos, outerSize),
    inner: rect(innerPos, innerSize),
    monitors: all.map(monitorGeometry),
  };
}
