import type { ScaleMode } from "@/types/remoteDesktop";

/**
 * HiDPI-aware sizing math for the remote-desktop canvas (#6928).
 *
 * The visible canvas's bitmap is sized in **device pixels** (CSS size ×
 * `devicePixelRatio`), so a Retina screen shows the remote at full resolution
 * instead of stretching a CSS-pixel bitmap 2×. All geometry below is in device
 * pixels; only the pointer mapping converts from CSS pixels.
 */

/** A framebuffer region in remote pixels. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Draw geometry mapping framebuffer pixels ↔ canvas bitmap (device) pixels.
 * `srcX`/`srcY` are the shown region's origin in the framebuffer; `fbW`/`fbH`
 * its size.
 */
export interface Geometry {
  srcX: number;
  srcY: number;
  fbW: number;
  fbH: number;
  drawX: number;
  drawY: number;
  scaleX: number;
  scaleY: number;
}

/** What {@link canvasLayout} needs to know. */
export interface CanvasLayoutInput {
  scaleMode: ScaleMode;
  /** The container's size in CSS pixels. */
  containerWidth: number;
  containerHeight: number;
  /** `window.devicePixelRatio`, already normalized. */
  devicePixelRatio: number;
  /** The framebuffer region to show. */
  region: Region;
}

/** The visible canvas's size and draw geometry. */
export interface CanvasLayout {
  /** `canvas.width` / `canvas.height`: device pixels. */
  bitmapWidth: number;
  bitmapHeight: number;
  /**
   * An explicit CSS size for the canvas (1:1 mode, where the canvas is not
   * stretched to the container), or `null` when the stylesheet sizes it.
   */
  cssSize: { width: number; height: number } | null;
  geometry: Geometry;
  /**
   * Whether to smooth the blit: on for a downscale (nearest-neighbour drops
   * whole rows and aliases text), off at 1:1 and integer scales.
   */
  smoothing: boolean;
}

/** The lowest and highest desktop scale factor RDP accepts (MS-RDPBCGR). */
const MIN_SCALE_PERCENT = 100;
const MAX_SCALE_PERCENT = 500;

/** A usable device pixel ratio: a positive finite number, else 1. */
export function normalizeDevicePixelRatio(ratio: number | undefined): number {
  return typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

/** The current window's device pixel ratio (1 where unknown). */
export function currentDevicePixelRatio(): number {
  return normalizeDevicePixelRatio(
    typeof window === "undefined" ? undefined : window.devicePixelRatio
  );
}

/**
 * Call `onChange` whenever the window's device pixel ratio changes (it moved
 * to a display with another scale, or the page zoom changed). Returns the
 * unsubscribe function; a no-op where `matchMedia` is unavailable.
 */
export function watchDevicePixelRatio(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  let query: MediaQueryList | null = null;
  const listen = () => {
    // A resolution query matches only the current ratio, so it fires once on
    // the next change; re-arm it for the new ratio each time.
    query = window.matchMedia(`(resolution: ${currentDevicePixelRatio()}dppx)`);
    query.addEventListener("change", handle, { once: true });
  };
  const handle = () => {
    listen();
    onChange();
  };
  listen();
  return () => query?.removeEventListener("change", handle);
}

/** The display scale in whole percent, clamped to RDP's 100–500 % range. */
export function displayScalePercent(devicePixelRatio: number): number {
  const percent = Math.round(normalizeDevicePixelRatio(devicePixelRatio) * 100);
  return Math.min(MAX_SCALE_PERCENT, Math.max(MIN_SCALE_PERCENT, percent));
}

/**
 * The resolution Match Window asks the remote for: the container's size in
 * device pixels, plus the display scale so an RDP server can scale its UI.
 */
export function matchWindowSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number
): { width: number; height: number; scalePercent: number } {
  const dpr = normalizeDevicePixelRatio(devicePixelRatio);
  return {
    width: Math.round(cssWidth * dpr),
    height: Math.round(cssHeight * dpr),
    scalePercent: displayScalePercent(dpr),
  };
}

/** Whether a scale factor is a whole number (within float noise). */
function isWhole(scale: number): boolean {
  return Math.abs(scale - Math.round(scale)) < 1e-9;
}

/** The draw geometry for a scale mode inside a `width × height` device box. */
function drawGeometry(scaleMode: ScaleMode, width: number, height: number, region: Region) {
  const base = { srcX: region.x, srcY: region.y, fbW: region.width, fbH: region.height };
  if (scaleMode === "pixel") {
    return { ...base, drawX: 0, drawY: 0, scaleX: 1, scaleY: 1 };
  }
  if (scaleMode === "match") {
    // Stretch to fill; a debounced resize request keeps the remote in step.
    return {
      ...base,
      drawX: 0,
      drawY: 0,
      scaleX: width / region.width,
      scaleY: height / region.height,
    };
  }
  // Fit to Tab: uniform scale, letterboxed and centered.
  const s = Math.min(width / region.width, height / region.height);
  return {
    ...base,
    drawX: (width - region.width * s) / 2,
    drawY: (height - region.height * s) / 2,
    scaleX: s,
    scaleY: s,
  };
}

/** Size the visible canvas and its draw geometry in device pixels. */
export function canvasLayout(input: CanvasLayoutInput): CanvasLayout {
  const { scaleMode, region } = input;
  const dpr = normalizeDevicePixelRatio(input.devicePixelRatio);
  if (scaleMode === "pixel") {
    // Native 1:1 in device pixels; the canvas is the region size and the
    // container scrolls.
    return {
      bitmapWidth: region.width,
      bitmapHeight: region.height,
      cssSize: { width: region.width / dpr, height: region.height / dpr },
      geometry: drawGeometry(scaleMode, region.width, region.height, region),
      smoothing: false,
    };
  }
  const bitmapWidth = Math.round(input.containerWidth * dpr);
  const bitmapHeight = Math.round(input.containerHeight * dpr);
  const geometry = drawGeometry(scaleMode, bitmapWidth, bitmapHeight, region);
  const downscale = geometry.scaleX < 1 || geometry.scaleY < 1;
  const integral = isWhole(geometry.scaleX) && isWhole(geometry.scaleY);
  return {
    bitmapWidth,
    bitmapHeight,
    cssSize: null,
    geometry,
    smoothing: downscale && !integral,
  };
}

/**
 * Reverse-map a pointer offset (CSS pixels from the canvas's top-left) to
 * full-framebuffer pixels. `bitmapPerCssX`/`Y` is how many bitmap pixels one CSS
 * pixel spans (normally the device pixel ratio). `null` when the point is
 * outside the drawn framebuffer (e.g. in a letterbox bar).
 */
export function toFramebufferPoint(
  geom: Geometry,
  cssX: number,
  cssY: number,
  bitmapPerCssX: number,
  bitmapPerCssY: number
): { x: number; y: number } | null {
  if (geom.scaleX === 0 || geom.scaleY === 0) return null;
  const x = (cssX * bitmapPerCssX - geom.drawX) / geom.scaleX;
  const y = (cssY * bitmapPerCssY - geom.drawY) / geom.scaleY;
  if (x < 0 || y < 0 || x >= geom.fbW || y >= geom.fbH) return null;
  // Back to full-framebuffer coordinates (a monitor viewport is offset, #3696).
  return { x: Math.floor(x) + geom.srcX, y: Math.floor(y) + geom.srcY };
}
