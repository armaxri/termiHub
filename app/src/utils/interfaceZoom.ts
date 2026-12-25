/**
 * Interface zoom bounds and conversions (#6550). The zoom shortcuts and
 * Settings ▸ Accessibility ▸ Interface size change the same persisted
 * `AppSettings.interfaceZoom` factor (1.0 = 100 %).
 */

/** Smallest zoom factor (50 %). */
export const MIN_INTERFACE_ZOOM = 0.5;
/** Largest zoom factor (300 %). */
export const MAX_INTERFACE_ZOOM = 3.0;
/** The default zoom factor (100 %). */
export const DEFAULT_INTERFACE_ZOOM = 1.0;

/** Clamp `value` into the zoom range, rounded to two decimals; junk → 1.0. */
export function normalizeInterfaceZoom(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_INTERFACE_ZOOM;
  }
  const clamped = Math.min(Math.max(value, MIN_INTERFACE_ZOOM), MAX_INTERFACE_ZOOM);
  return parseFloat(clamped.toFixed(2));
}

/** A zoom factor as a whole percentage (1.1 → 110). */
export function zoomToPercent(zoom: number): number {
  return Math.round(normalizeInterfaceZoom(zoom) * 100);
}

/** A percentage as a zoom factor (125 → 1.25), clamped into range. */
export function percentToZoom(percent: number): number {
  return normalizeInterfaceZoom(percent / 100);
}

/** The value to store: `undefined` at the default, so "unset" means 100 %. */
export function zoomToSetting(zoom: number): number | undefined {
  const normalized = normalizeInterfaceZoom(zoom);
  return normalized === DEFAULT_INTERFACE_ZOOM ? undefined : normalized;
}

/**
 * The scale a floating surface (menu, popover, tooltip) must undo under
 * interface zoom (#8722), from a probe element of `layoutWidth` CSS px that
 * measured `rectWidth` px with `getBoundingClientRect()`.
 *
 * The interface size is CSS `zoom` on `<html>`. floating-ui (under Radix)
 * reads positions with `getBoundingClientRect()` and writes them back as a
 * `translate()`. Where the engine reports rects in viewport px (Chromium and
 * WebKit do since zoom was standardised) but still scales the translate by the
 * zoom, every surface lands at its position times the zoom: below or past its
 * trigger. The ratio here is how many viewport px one layout px spans. It is
 * the zoom factor in such an engine and 1 where rects stay in layout px, so the
 * fix follows the engine rather than assuming either behaviour.
 *
 * Returns 1 for junk input (no layout, as in jsdom) and for ratios within
 * 0.1 % of 1; otherwise the ratio rounded to four decimals.
 */
export function floatingZoomCompensation(rectWidth: number, layoutWidth: number): number {
  if (!Number.isFinite(rectWidth) || !Number.isFinite(layoutWidth)) return 1;
  if (rectWidth <= 0 || layoutWidth <= 0) return 1;
  const ratio = rectWidth / layoutWidth;
  if (Math.abs(ratio - 1) < 0.001) return 1;
  return parseFloat(ratio.toFixed(4));
}

/** The CSS variables ui.css reads to undo the zoom on floating surfaces (#8722). */
export const FLOATING_ZOOM_VAR = "--floating-zoom";
export const FLOATING_UNZOOM_VAR = "--floating-unzoom";

/** A point in viewport or layout px. */
export interface PxPoint {
  x: number;
  y: number;
}

/** The edges of a box, as `getBoundingClientRect()` gives them (size optional). */
export interface PxBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
}

/** A box converted by {@link toLayoutPx}: its edges, and its size when it had one. */
export type LayoutBox<T extends PxBox> = Pick<T, Extract<keyof T, keyof PxBox>>;

/**
 * How many viewport px one layout px spans under the interface zoom (#8728):
 * the ratio `useWebviewZoom` measured and published as `--floating-zoom` on
 * `<html>` ({@link floatingZoomCompensation}). 1 at 100 %, before the hook ran,
 * and in engines that report rects in layout px. Reads an inline style, so it
 * forces no layout.
 */
export function rectToLayoutScale(root: HTMLElement = document.documentElement): number {
  const value = Number.parseFloat(root.style.getPropertyValue(FLOATING_ZOOM_VAR));
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * A length, point or box read from `getBoundingClientRect()` or a pointer
 * event (viewport px), in the layout px that `left`, `top`, `width`,
 * `translate` and `scrollTop` use inside the zoomed root (#8728).
 *
 * The interface size is CSS `zoom` on `<html>`: written back as-is, a rect's
 * value is scaled by the zoom again and the surface lands at its place times
 * the zoom. Every hand-positioned surface converts through here, so they all
 * agree with each other and with the Radix poppers (#8722).
 *
 * `scale` defaults to {@link rectToLayoutScale}; pass it when converting many
 * values in one pass. A `DOMRect` converts as a box (its edges and size).
 */
export function toLayoutPx(value: number, scale?: number): number;
export function toLayoutPx<T extends PxBox>(value: T, scale?: number): LayoutBox<T>;
export function toLayoutPx(value: PxPoint, scale?: number): PxPoint;
export function toLayoutPx(
  value: number | PxPoint | PxBox,
  scale: number = rectToLayoutScale()
): number | PxPoint | PxBox {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (typeof value === "number") return value / s;
  if ("left" in value) {
    const box: PxBox = {
      left: value.left / s,
      top: value.top / s,
      right: value.right / s,
      bottom: value.bottom / s,
    };
    if (typeof value.width === "number") box.width = value.width / s;
    if (typeof value.height === "number") box.height = value.height / s;
    return box;
  }
  return { x: value.x / s, y: value.y / s };
}

/** The inverse of {@link toLayoutPx} for a length: layout px in viewport px. */
export function toViewportPx(value: number, scale: number = rectToLayoutScale()): number {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return value * s;
}

/** Anything with a `getBoundingClientRect()`: an element or a text `Range`. */
export interface RectSource {
  getBoundingClientRect(): DOMRect;
}

/**
 * `target`'s `getBoundingClientRect()` in layout px (#8738): the units of
 * `clientWidth`, `scrollWidth`, a ResizeObserver size, a computed length and a
 * width written as CSS. Code that fits content compares a rect with those, so
 * it reads the rect through here: zoomed, a raw rect reads too wide and the
 * content collapses or is cut before its box is full.
 */
export function layoutRectOf(target: RectSource, scale?: number): LayoutBox<DOMRect> {
  const rect = target.getBoundingClientRect();
  const s = scale ?? rectToLayoutScale();
  // Each edge and size on its own, so a partial rect (a stub) converts too:
  // a field it lacks stays missing.
  const px = (v: number) => (typeof v === "number" ? toLayoutPx(v, s) : v);
  return {
    left: px(rect.left),
    top: px(rect.top),
    right: px(rect.right),
    bottom: px(rect.bottom),
    width: px(rect.width),
    height: px(rect.height),
  };
}
