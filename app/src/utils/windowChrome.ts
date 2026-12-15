import type { ThemeDefinition } from "@/themes/types";

/** The app name every window title ends with. */
export const APP_TITLE = "termiHub";

/**
 * The native title bar theme for the active app theme (#7187): the theme's own
 * color scheme, or `null` for the "System" theme so the title bar follows the
 * OS together with the app.
 */
export function windowColorScheme(
  theme: Pick<ThemeDefinition, "colorScheme">,
  followsSystem: boolean
): "dark" | "light" | null {
  return followsSystem ? null : theme.colorScheme;
}

/**
 * A window's title (#7187): "<active tab> — termiHub", or the active workspace
 * when the window has no tab, so Alt+Tab, the taskbar and the window list tell
 * windows apart. Plain "termiHub" when there is neither.
 */
export function windowTitle(
  activeTabTitle: string | null | undefined,
  workspaceName: string | null | undefined
): string {
  const subject = activeTabTitle?.trim() || workspaceName?.trim();
  return subject ? `${subject} — ${APP_TITLE}` : APP_TITLE;
}
