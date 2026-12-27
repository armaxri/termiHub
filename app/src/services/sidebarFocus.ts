/**
 * Keyboard focus for a sidebar view shown by a command (#7171).
 *
 * "Show file browser" from the palette, the Services shortcut and Toggle
 * sidebar move focus into the view they show, through the same entry point F6
 * uses ({@link focusLandmarkRegion}). Hiding the sidebar with Toggle sidebar
 * hands focus back to the terminal area. Only these deliberate commands call in
 * here: an activity-bar click keeps focus on the bar, and a view shown by
 * something the user did not trigger never takes focus.
 */
import { useAppStore, type SidebarView } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { focusLandmarkRegion } from "@/services/landmarkFocus";
import { modalIsOpen, onEachFrame } from "@/services/frameFocus";
import { focusActivePanelWhenShown } from "@/services/panelFocus";
import { getActivePanelId } from "@/store/layoutSelectors";

/**
 * Move focus into the sidebar once it renders `view` (or whatever view it
 * shows, when `view` is omitted). Gives up when the sidebar is hidden or
 * switched to another view in the meantime.
 */
export function focusSidebarWhenShown(view?: SidebarView): void {
  onEachFrame(() => {
    const state = useAppStore.getState();
    if (!sidebarShown(state) || (view !== undefined && state.sidebarView !== view)) return true;
    const root = document.querySelector("aside.sidebar");
    if (!root || root.getAttribute("data-view") !== state.sidebarView) return false;
    // The palette still closing: its focus trap would pull focus straight back.
    if (modalIsOpen()) return false;
    if (root.contains(document.activeElement)) return true;
    return focusLandmarkRegion("sidebar", root);
  });
}

/** Return focus to the terminal area once the sidebar is gone. */
function focusTerminalWhenHidden(): void {
  onEachFrame(() => {
    if (sidebarShown(useAppStore.getState())) return true;
    const main = document.querySelector("main.terminal-view");
    if (!main) return true;
    if (modalIsOpen()) return false;
    if (main.contains(document.activeElement)) return true;
    return focusLandmarkRegion("terminal", main);
  });
}

/**
 * Show `view` in the sidebar without moving focus. Unlike an activity-bar
 * click, a view that already shows stays open.
 */
export function revealSidebarView(view: SidebarView): void {
  const state = useAppStore.getState();
  if (state.sidebarView !== view || !sidebarShown(state)) state.setSidebarView(view);
}

/**
 * Show `view` beside a tab just opened in the active panel, without moving
 * focus into the view (#9597). Focus held in the sidebar — on the control that
 * opened the tab, which the switch removes — goes into the active panel (the
 * new tab) rather than back to the activity bar, so the tab's own focused next
 * step can take it, as a terminal opened from the sidebar takes focus.
 */
export function revealSidebarViewBesideTab(view: SidebarView): void {
  const fromSidebar = document.activeElement?.closest("aside.sidebar") != null;
  revealSidebarView(view);
  const panelId = getActivePanelId();
  if (fromSidebar && panelId) focusActivePanelWhenShown(panelId);
}

/**
 * Show `view` in the sidebar and focus it. Unlike an activity-bar click, a view
 * that already shows stays open, so "Show X" always means "go to X".
 */
export function showSidebarView(view: SidebarView): void {
  revealSidebarView(view);
  focusSidebarWhenShown(view);
}

/**
 * Toggle sidebar as a command: focus the view when it opens, the terminal when
 * it closes.
 */
export function toggleSidebarFocused(): void {
  useAppStore.getState().toggleSidebar();
  if (!sidebarShown(useAppStore.getState())) focusTerminalWhenHidden();
  else focusSidebarWhenShown();
}
