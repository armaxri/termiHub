import { useEffect } from "react";
import { setWindowAppearance, setWindowTitle } from "@/services/api";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { getCurrentTheme, onThemeChange, themeFollowsSystem } from "@/themes/engine";
import { windowColorScheme, windowTitle } from "@/utils/windowChrome";
import { useWindowInfo } from "@/hooks/useWindowInfo";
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
 * Window chrome (#7187, #8681), mounted once per window:
 *
 * - Every platform: the native title bar follows the app theme (and the OS
 *   for "System"), re-applied on every theme change. On macOS the backend
 *   sets the window's own appearance (#9053).
 * - Every platform: the window title names the active tab, or the active
 *   workspace, and updates live. With more than one window open it also
 *   carries the window's name ("Window 2"), so the macOS Window menu, Mission
 *   Control, Alt+Tab and the taskbar list windows the pickers can be matched to.
 */
export function useWindowChrome(): void {
  const { name, count } = useWindowInfo();
  const title = useAppStore((s) =>
    windowTitle(getActiveTab(s)?.title ?? null, s.activeWorkspaceName, count > 1 ? name : null)
  );

  useEffect(() => {
    const last = { key: null as string | null };
    applyAppearance(last);
    return onThemeChange(() => applyAppearance(last));
  }, []);

  useEffect(() => {
    setWindowTitle(title).catch((err) => {
      frontendLog("window_chrome", `setWindowTitle failed: ${errorMessage(err)}`);
    });
  }, [title]);
}
