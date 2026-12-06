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
