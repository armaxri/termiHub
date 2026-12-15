/**
 * The live window and store operations behind a tab tear-off (#7059); see
 * `tearOffTab.ts`, which takes them injected so it is testable without Tauri.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { moveWindowToDropPoint, windowAtDropPoint } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { collectWindowTabs } from "@/store/layoutHelpers";
import { currentWindowLabel } from "@/store/windowHelpers";
import { MAIN_WINDOW_LABEL } from "@/types/window";
import type { TearOffOps } from "./tearOffTab";

/** The tear-off operations of this window. */
export function liveTearOffOps(): TearOffOps {
  return {
    windowAtDropPoint,
    moveTabToWindow: (tabId, fromPanelId, target) =>
      useAppStore.getState().moveTabToWindow(tabId, fromPanelId, target),
    moveWindowToDropPoint,
    isSecondaryWindow: () => currentWindowLabel() !== MAIN_WINDOW_LABEL,
    windowTabCount: () => collectWindowTabs(useAppStore.getState()).length,
    // The normal close path: an empty window closes without a prompt.
    closeWindow: () => getCurrentWindow().close(),
  };
}
