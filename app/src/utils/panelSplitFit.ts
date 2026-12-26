import { create } from "zustand";
import type { PanelNode } from "@/types/terminal";
import { PANEL_MIN_SIZE, requestEvenOutPanels, splitIds } from "@/components/SplitView/evenPanels";
import { toast } from "@/components/ui";
import { canSplitLeaf, findLeaf, getAllLeaves } from "@/utils/panelTree";

/**
 * Whether a panel can be split one way (#9034).
 *
 * A split halves the panel along one axis, so the check is per direction and in
 * rendered pixels: "Split right" needs both halves at least as wide as the
 * split's pixel floor ({@link PANEL_MIN_SIZE}), "Split down" both halves at
 * least as tall. One check serves the toolbar buttons, the terminal menu, the
 * palette, the tab drag's edge drop zones and the store's own guard, so no
 * surface offers a split another one refuses.
 */

/** A split's direction, as `splitPanel` takes it: horizontal is "Split right". */
export type SplitDirection = "horizontal" | "vertical";

/** A panel's rendered size, in CSS pixels. */
export interface PanelPixelSize {
  width: number;
  height: number;
}

/** The divider a split adds between the halves (`--resize-handle-width`). */
export const SPLIT_DIVIDER_PX = 4;

/** Smallest extent, along the split's axis, a panel needs to split that way. */
export function minSplittableExtent(direction: SplitDirection): number {
  return parseFloat(PANEL_MIN_SIZE[direction]) * 2 + SPLIT_DIVIDER_PX;
}

/** Whether a panel of `size` leaves both halves of a `direction` split usable. */
export function sizeFitsSplit(size: PanelPixelSize, direction: SplitDirection): boolean {
  const extent = direction === "horizontal" ? size.width : size.height;
  return extent >= minSplittableExtent(direction);
}

/**
 * Whether panel `panelId` of `root` can be split `direction`. A measured panel
 * is judged by its pixels; one not rendered yet (another tab group, the first
 * frame) falls back to its share of the window, which only refuses slivers;
 * one that is neither rendered nor in `root` cannot be split.
 */
export function canSplitPanel(
  root: PanelNode,
  panelId: string,
  direction: SplitDirection,
  size: PanelPixelSize | undefined
): boolean {
  if (size) return sizeFitsSplit(size, direction);
  return findLeaf(root, panelId) !== null && canSplitLeaf(root, panelId);
}

/** Why a panel cannot be split `direction`: the tooltip and menu line. */
export function splitRefusalReason(direction: SplitDirection): string {
  return direction === "horizontal"
    ? "This panel is too narrow to split right"
    : "This panel is too short to split down";
}

// ── Rendered panel sizes ──────────────────────────────────────────────────

interface PanelSizeStore {
  /** Each rendered leaf panel's size, by panel id. */
  sizes: Record<string, PanelPixelSize>;
  /** Record a panel's rendered size; a no-op when it did not change. */
  setSize: (panelId: string, size: PanelPixelSize) => void;
  /** Forget a panel that is no longer rendered. */
  clearSize: (panelId: string) => void;
}

/** The rendered size of each leaf panel, reported by the split view. */
export const usePanelSizeStore = create<PanelSizeStore>((set) => ({
  sizes: {},
  setSize: (panelId, size) =>
    set((state) => {
      const width = Math.round(size.width);
      const height = Math.round(size.height);
      const prev = state.sizes[panelId];
      if (prev && prev.width === width && prev.height === height) return state;
      return { sizes: { ...state.sizes, [panelId]: { width, height } } };
    }),
  clearSize: (panelId) =>
    set((state) => {
      if (!(panelId in state.sizes)) return state;
      const sizes = { ...state.sizes };
      delete sizes[panelId];
      return { sizes };
    }),
}));

/** Panel `panelId`'s last rendered size, or `undefined` when it is not rendered. */
export function panelPixelSize(panelId: string): PanelPixelSize | undefined {
  return usePanelSizeStore.getState().sizes[panelId];
}

/** {@link canSplitPanel} against the panel's last rendered size. */
export function canSplitRenderedPanel(
  root: PanelNode,
  panelId: string,
  direction: SplitDirection
): boolean {
  return canSplitPanel(root, panelId, direction, panelPixelSize(panelId));
}

/**
 * Why panel `panelId` cannot be split `direction`, or `null` when it can
 * (reactive: follows the panel's size and the layout).
 */
export function useSplitRefusal(
  root: PanelNode,
  panelId: string | null | undefined,
  direction: SplitDirection
): string | null {
  const size = usePanelSizeStore((s) => (panelId ? s.sizes[panelId] : undefined));
  if (!panelId) return null;
  return canSplitPanel(root, panelId, direction, size) ? null : splitRefusalReason(direction);
}

// ── A refusal that still happens ──────────────────────────────────────────

/** One refusal notice at a time: a repeated key replaces it. */
export const SPLIT_REFUSED_TOAST_ID = "split-refused";

/**
 * Say a split did nothing because the panel is too small. The buttons, menus,
 * palette and drop zones never offer a refused split, so this is reached by a
 * shortcut key (or a panel not yet measured); it offers "Even out panels" when
 * there is a split to even out.
 */
export function notifySplitRefused(root: PanelNode, direction: SplitDirection): void {
  const canEvenOut = getAllLeaves(root).length > 1;
  // toast-policy: explains-outcome — a split key did nothing; this says why and offers a way out
  toast.info("This panel is too small to split", {
    id: SPLIT_REFUSED_TOAST_ID,
    description: `${splitRefusalReason(direction)}.`,
    ...(canEvenOut
      ? {
          action: {
            label: "Even out panels",
            onClick: () => requestEvenOutPanels(splitIds(root)),
          },
        }
      : {}),
  });
}
