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
