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
import { focusLandmarkRegion } from "@/services/landmarkFocus";

/**
 * How many animation frames to wait for the view to render and for a closing
 * palette to let go of focus before giving up (about half a second).
 */
const MAX_FRAMES = 30;

/** Whether a modal surface is open: it owns focus, so nothing is moved. */
function modalIsOpen(): boolean {
  return (
    document.querySelector("[role='dialog'][aria-modal='true'], [role='alertdialog']") !== null
  );
}

/** Retry `attempt` once per frame until it reports done or the frames run out. */
function onEachFrame(attempt: () => boolean): void {
  let frames = 0;
  const step = (): void => {
    if (attempt()) return;
    if (++frames < MAX_FRAMES) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * Move focus into the sidebar once it renders `view` (or whatever view it
 * shows, when `view` is omitted). Gives up when the sidebar is hidden or
 * switched to another view in the meantime.
 */
export function focusSidebarWhenShown(view?: SidebarView): void {
  onEachFrame(() => {
    const { sidebarCollapsed, sidebarView } = useAppStore.getState();
    if (sidebarCollapsed || (view !== undefined && sidebarView !== view)) return true;
    const root = document.querySelector("aside.sidebar");
    if (!root || root.getAttribute("data-view") !== sidebarView) return false;
    // The palette still closing: its focus trap would pull focus straight back.
    if (modalIsOpen()) return false;
    if (root.contains(document.activeElement)) return true;
    return focusLandmarkRegion("sidebar", root);
  });
}

/** Return focus to the terminal area once the sidebar is gone. */
function focusTerminalWhenHidden(): void {
  onEachFrame(() => {
    if (!useAppStore.getState().sidebarCollapsed) return true;
    const main = document.querySelector("main.terminal-view");
    if (!main) return true;
    if (modalIsOpen()) return false;
    if (main.contains(document.activeElement)) return true;
    return focusLandmarkRegion("terminal", main);
  });
}

/**
 * Show `view` in the sidebar and focus it. Unlike an activity-bar click, a view
 * that already shows stays open, so "Show X" always means "go to X".
 */
export function showSidebarView(view: SidebarView): void {
  const { sidebarView, sidebarCollapsed, setSidebarView } = useAppStore.getState();
  if (sidebarView !== view || sidebarCollapsed) setSidebarView(view);
  focusSidebarWhenShown(view);
}

/**
 * Toggle sidebar as a command: focus the view when it opens, the terminal when
 * it closes.
 */
export function toggleSidebarFocused(): void {
  useAppStore.getState().toggleSidebar();
  if (useAppStore.getState().sidebarCollapsed) focusTerminalWhenHidden();
  else focusSidebarWhenShown();
}
