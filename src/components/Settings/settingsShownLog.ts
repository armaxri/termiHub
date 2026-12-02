import { frontendDurableInfo } from "@/utils/frontendLog";

/** Log target of {@link logSettingsShown}; the durable line reads `[settings] …`. */
export const SETTINGS_LOG_TARGET = "settings";

/** The message {@link logSettingsShown} writes. */
export const SETTINGS_SHOWN_MESSAGE = "settings view shown";

/**
 * Record in the durable `termihub.log` that the Settings view was shown.
 *
 * The release install smokes drive the shipped binary, which has no test
 * bridge, with real keys (#6152): this line is how they see that the
 * "open-settings" shortcut opened Settings. Once per show, so it is low volume.
 * Logging must never break the panel, so a failure here is swallowed.
 */
export function logSettingsShown(): void {
  try {
    frontendDurableInfo(SETTINGS_LOG_TARGET, SETTINGS_SHOWN_MESSAGE);
  } catch {
    /* best effort: the panel renders whether or not the line was written */
  }
}
