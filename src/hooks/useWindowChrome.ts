import { useEffect } from "react";
import { setWindowAppearance, setWindowTitle } from "@/services/api";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { getCurrentTheme, onThemeChange, themeFollowsSystem } from "@/themes/engine";
import { isMac } from "@/utils/platform";
import { windowColorScheme, windowTitle } from "@/utils/windowChrome";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/** Tell the backend this window's title bar theme and background (#7187). */
function applyAppearance(last: { key: string | null }): void {
  const theme = getCurrentTheme();
  const scheme = windowColorScheme(theme, themeFollowsSystem());
  const background = theme.colors.bgPrimary;
  const key = `${scheme ?? "system"}|${background}`;
  if (key === last.key) return;
  last.key = key;
  setWindowAppearance(scheme, background).catch((err) => {
    last.key = null;
    frontendLog("window_chrome", `setWindowAppearance failed: ${errorMessage(err)}`);
  });
}

/**
 * Windows and Linux window chrome (#7187), mounted once per window:
 *
 * - the native title bar follows the app theme (and the OS for "System"),
 *   re-applied on every theme change;
 * - the window title names the active tab, or the active workspace, and
 *   updates live.
 *
 * macOS keeps its own chrome and the plain "termiHub" title.
 */
export function useWindowChrome(): void {
  const enabled = !isMac();
  const title = useAppStore((s) =>
    windowTitle(getActiveTab(s)?.title ?? null, s.activeWorkspaceName)
  );

  useEffect(() => {
    if (!enabled) return;
    const last = { key: null as string | null };
    applyAppearance(last);
    return onThemeChange(() => applyAppearance(last));
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    setWindowTitle(title).catch((err) => {
      frontendLog("window_chrome", `setWindowTitle failed: ${errorMessage(err)}`);
    });
  }, [enabled, title]);
}
