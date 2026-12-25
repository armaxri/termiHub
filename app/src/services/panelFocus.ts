/**
 * Keyboard focus for a panel a command makes active (#8592).
 *
 * The panel with the active frame must be the panel that holds focus. A split
 * (the shortcut, the palette, the toolbar or the terminal's context menu) makes
 * the new, empty panel active, and Focus panel left/right/up/down makes a
 * neighbour active. Each moves focus into the now-active panel through the
 * entry point F6 uses ({@link focusLandmarkRegion}): its terminal, else its
 * selected tab, else its empty state's first next step ("New terminal").
 *
 * A split is also announced politely ("Split right. The new panel is empty."):
 * nothing else tells a screen-reader user that a panel appeared.
 */
import { announce } from "@/services/announcer";
import { modalIsOpen, onEachFrame } from "@/services/frameFocus";
import { focusLandmarkRegion } from "@/services/landmarkFocus";
import { useAppStore } from "@/store/appStore";
import { getActivePanelId } from "@/store/layoutSelectors";

/** A split's direction, as `splitPanel` takes it. */
export type SplitDirection = "horizontal" | "vertical";

/** What a split that made a new, empty panel active announces. */
export function splitAnnouncement(direction: SplitDirection): string {
  return `${direction === "vertical" ? "Split down" : "Split right"}. The new panel is empty.`;
}

/** The rendered content element of panel `panelId`, if it is on screen. */
function panelElement(main: Element, panelId: string): Element | undefined {
  return Array.from(main.querySelectorAll("[data-testid^='panel-content-']")).find(
    (el) => el.getAttribute("data-testid") === `panel-content-${panelId}`
  );
}

/**
 * Move focus into panel `panelId` once it is rendered, while it is still the
 * active panel. Gives up when another panel becomes active in the meantime, and
 * waits while a modal (a closing palette) still owns focus.
 */
export function focusActivePanelWhenShown(panelId: string): void {
  onEachFrame(() => {
    if (getActivePanelId() !== panelId) return true;
    const main = document.querySelector("main.terminal-view");
    if (!main) return true;
    const panel = panelElement(main, panelId);
    if (!panel) return false;
    if (modalIsOpen()) return false;
    if (panel.contains(document.activeElement)) return true;
    return focusLandmarkRegion("terminal", main);
  });
}

/**
 * Split the active panel and, when the split makes a new panel active, move
 * focus into it and announce the split. A blocked split (the pane is too small
 * to split) changes nothing; its own toast says why. Returns whether a new panel
 * became active.
 */
export function splitActivePanel(direction: SplitDirection): boolean {
  const before = getActivePanelId();
  useAppStore.getState().splitPanel(direction);
  const after = getActivePanelId();
  if (!after || after === before) return false;
  announce(splitAnnouncement(direction));
  focusActivePanelWhenShown(after);
  return true;
}
