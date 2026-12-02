/**
 * Honest annotations for schema-driven connection fields whose backend feature
 * is not implemented on the current platform (audit PROD-019).
 *
 * Some connection settings can map to an OS-specific capability that simply does
 * nothing on other platforms. Rather than let the user toggle a control that has
 * no effect, the form disables such a field on the unsupported platform and
 * shows a short note explaining why.
 *
 * This is a small, explicit lookup keyed by the schema field key — not a new
 * capability system. Platform detection reuses the app's existing frontend OS
 * detection ({@link getPlatform}, `src/utils/platform.ts`).
 *
 * The table is currently empty: RDP audio output redirection (rdpsnd), the
 * field this was built for, plays on macOS, Windows and Linux since the sidecar
 * gained its ALSA backend (#1772, enabled in the form by #6293).
 */

import { getPlatform, type Platform } from "@/utils/platform";

/** Per-field platform limitations: field key → platform → user-facing note. */
const PLATFORM_LIMITATIONS: Readonly<Record<string, Partial<Readonly<Record<Platform, string>>>>> =
  {};

/**
 * The note to show for `fieldKey` on `platform` when its backend feature is
 * unavailable there, or `null` when the field is fully supported.
 *
 * A non-null result means the control should also be rendered disabled — the
 * feature does nothing on this platform, so the toggle must not be flippable.
 */
export function fieldPlatformLimitation(
  fieldKey: string,
  platform: Platform = getPlatform()
): string | null {
  if (!Object.prototype.hasOwnProperty.call(PLATFORM_LIMITATIONS, fieldKey)) return null;
  return PLATFORM_LIMITATIONS[fieldKey][platform] ?? null;
}
