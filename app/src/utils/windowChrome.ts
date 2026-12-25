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
 * A window's native title (#7187, #8681): "<active tab> — termiHub", or the
 * active workspace when the window has no tab, so Alt+Tab, the taskbar, the
 * macOS Window menu and Mission Control tell windows apart. Plain "termiHub"
 * when there is neither.
 *
 * With more than one window open, pass `windowName` (the name the window
 * pickers and the status bar use) and it goes before the app name:
 * "build-server — Window 2 — termiHub". The active tab comes first because it
 * is what changes and what the user scans for; the window name ties the title
 * to the pickers. With one window there is nothing to tell apart, so leave it
 * out.
 */
export function windowTitle(
  activeTabTitle: string | null | undefined,
  workspaceName: string | null | undefined,
  windowName: string | null = null
): string {
  const parts = [activeTabTitle?.trim() || workspaceName?.trim(), windowName?.trim(), APP_TITLE];
  return parts.filter((part): part is string => !!part).join(" — ");
}
