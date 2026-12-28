import type { LayoutConfig } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { getComposedLayout, type LayoutViewState } from "./layoutHelpers";
import { sidebarShown, type UiChromeSlice } from "./slices/uiChromeSlice";

/**
 * Whether a subject's outcome is on screen in place already (#5859, #9820,
 * #9845): its sidebar row or its tab. The services and the plugins read the
 * same checks, so a change switched from a row says it on the row alone.
 */

/** What decides whether a sidebar row or a tab is on screen. */
export type InPlaceScreen = LayoutViewState &
  Pick<UiChromeSlice, "sidebarCollapsed" | "sidebarNarrow" | "sidebarDrawerOpen"> & {
    sidebarView: string;
    layoutConfig: Pick<LayoutConfig, "sidebarVisible">;
  };

/** Whether the window is hidden (minimised, another space): nothing in it is seen. */
export function windowHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Whether the sidebar shows view `view`. In a narrow window the sidebar is a
 * drawer, shown only while it is open (#8770, #8777).
 */
export function sidebarViewShown(screen: InPlaceScreen, view: string): boolean {
  return screen.layoutConfig.sidebarVisible && sidebarShown(screen) && screen.sidebarView === view;
}

/** Whether some panel's active tab is one `matches` accepts. */
export function activeTabShown(
  screen: InPlaceScreen,
  matches: (tab: TerminalTab) => boolean
): boolean {
  return getAllLeaves(getComposedLayout(screen).rootPanel).some((leaf) => {
    const tab = leaf.tabs.find((t) => t.id === leaf.activeTabId);
    return tab !== undefined && matches(tab);
  });
}

/**
 * Whether plugin `pluginId`'s state is on screen in place (#9845): the Plugins
 * sidebar (its row and mark) or the plugin's detail tab. A failure to switch
 * it on or off is then recorded quietly, as a service's is (#9820).
 */
export function pluginShownInPlace(screen: InPlaceScreen, pluginId: string): boolean {
  if (windowHidden()) return false;
  return (
    sidebarViewShown(screen, "plugins") ||
    activeTabShown(
      screen,
      (tab) => tab.contentType === "plugin-detail" && tab.pluginDetailMeta?.pluginId === pluginId
    )
  );
}
