/**
 * Whether an HTTP monitor is on screen (#9228), so its down and recovered
 * toasts stay quiet: its row and status already say it, and #9169's rule is
 * to toast only while the surface that shows the outcome is off screen.
 *
 * A monitor shows in two places: its row in the Network tools sidebar's
 * Monitors section, and the HTTP monitor page (its one tab), which lists
 * every monitor with its state.
 */
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { getComposedLayout } from "@/store/layoutHelpers";
import { getAllLeaves } from "@/utils/panelTree";
import { sectionOpen, useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { NETWORK_SECTIONS } from "./networkSidebarSections";

/** Whether this window is hidden: then nothing in it is on screen. */
function windowHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** Whether the Network tools sidebar shows its Monitors section, open, listing `id`. */
function sidebarRowShowing(id: string): boolean {
  const state = useAppStore.getState();
  if (!state.layoutConfig.sidebarVisible || state.sidebarView !== "network-tools") return false;
  if (!sidebarShown(state)) return false;
  if (!sectionOpen(useSidebarSections.getState().choices, NETWORK_SECTIONS.monitors, true)) {
    return false;
  }
  return state.httpMonitors.some((m) => m.config.id === id);
}

/**
 * Whether the HTTP monitor page is on screen: the active tab of its panel,
 * and, while a panel is maximized, the maximized one.
 */
function monitorPageShowing(): boolean {
  const state = useAppStore.getState();
  for (const leaf of getAllLeaves(getComposedLayout(state).rootPanel)) {
    const tab = leaf.tabs.find((t) => t.networkDiagnosticMeta?.tool === "http-monitor");
    if (!tab) continue;
    if (state.zoomedTabId !== null) return state.zoomedTabId === tab.id;
    return leaf.activeTabId === tab.id;
  }
  return false;
}

/** Whether monitor `id` is on screen in this window, so a toast would say it twice. */
export function monitorShowing(id: string): boolean {
  if (windowHidden()) return false;
  return sidebarRowShowing(id) || monitorPageShowing();
}
