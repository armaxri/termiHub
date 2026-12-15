import type { PanelNode } from "@/types/terminal";

/**
 * Evening out split panels and their size floor (#7062).
 *
 * A double-click on a divider evens out the two panels beside it; the
 * "Even out panels" command evens out every split of the active tab group.
 * Both reach the live `react-resizable-panels` groups through
 * {@link EVEN_OUT_PANELS_EVENT}, since a group only reads its sizes on mount.
 */

/** A group's layout: each panel id's share of the group, in percent. */
export type PanelLayout = Record<string, number>;

/**
 * Smallest size of a split panel, in pixels, by the group's orientation: wide
 * enough for a tab strip and a few terminal columns side by side, tall enough
 * for a tab strip and two terminal rows stacked. A percentage floor shrinks
 * with the window (10 % of an 800 px window is an unusable 50 px panel).
 */
export const PANEL_MIN_SIZE = {
  horizontal: "160px",
  vertical: "96px",
} as const;

/** Window event asking the splits named in its detail to even out their panels. */
export const EVEN_OUT_PANELS_EVENT = "termihub:even-out-panels";

/** The detail of {@link EVEN_OUT_PANELS_EVENT}. */
export interface EvenOutPanelsDetail {
  /** Ids of the splits to even out. */
  splitIds: string[];
}

/** Sizes closer than this (in percent) count as already even. */
const EVEN_TOLERANCE = 0.5;

/**
 * The layout with the two panels beside a divider given the same size, their
 * combined share split in half; the other panels keep theirs. `null` when a
 * panel is missing or the two are already even.
 */
export function evenNeighbours(
  layout: PanelLayout,
  beforeId: string,
  afterId: string
): PanelLayout | null {
  const before = layout[beforeId];
  const after = layout[afterId];
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  if (Math.abs(before - after) < EVEN_TOLERANCE) return null;
  const half = (before + after) / 2;
  return { ...layout, [beforeId]: half, [afterId]: half };
}

/**
 * The layout with every panel of the group the same size. `null` when it is
 * already even or has no panels.
 */
export function evenLayout(layout: PanelLayout): PanelLayout | null {
  const ids = Object.keys(layout);
  if (ids.length === 0) return null;
  const share = 100 / ids.length;
  if (ids.every((id) => Math.abs(layout[id] - share) < EVEN_TOLERANCE)) return null;
  return Object.fromEntries(ids.map((id) => [id, share]));
}

/** Ids of every split in `root`, outermost first. */
export function splitIds(root: PanelNode): string[] {
  if (root.type === "leaf") return [];
  return [root.id, ...root.children.flatMap(splitIds)];
}

/** Ask the given splits to even out their panels. */
export function requestEvenOutPanels(ids: string[]): void {
  if (ids.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<EvenOutPanelsDetail>(EVEN_OUT_PANELS_EVENT, { detail: { splitIds: ids } })
  );
}
