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

/**
 * Resizing the active panel from the keyboard (#8865).
 *
 * "Grow / Shrink panel width / height" act on the nearest split around the
 * active panel that lays its children out along that axis. Like evening out,
 * they reach the live group through a window event ({@link RESIZE_PANEL_EVENT})
 * and its `setLayout` handle; the group then reports the settled layout to
 * `onLayoutChanged`, which persists it through `setPanelSizes`.
 */

/** Which size of the active panel a resize command changes. */
export type ResizeAxis = "width" | "height";

/** One keyboard resize step, in pixels: about two terminal columns or one row. */
export const PANEL_RESIZE_STEP_PX = 24;

/** The step in percent when the group's size is unknown (no layout yet). */
const FALLBACK_STEP_PERCENT = 5;

/** Window event asking one split to grow or shrink one of its children. */
export const RESIZE_PANEL_EVENT = "termihub:resize-panel";

/** The detail of {@link RESIZE_PANEL_EVENT}. */
export interface ResizePanelDetail {
  /** The split whose layout changes. */
  splitId: string;
  /** The split's child that holds the active panel. */
  childId: string;
  /** `true` to grow the child, `false` to shrink it. */
  grow: boolean;
}

/** The split a resize along `axis` changes, and its child holding the panel. */
export interface PanelResizeTarget {
  splitId: string;
  childId: string;
}

/** The split direction that lays children out along `axis`. */
function directionFor(axis: ResizeAxis): "horizontal" | "vertical" {
  return axis === "width" ? "horizontal" : "vertical";
}

/**
 * The innermost split around `panelId` whose children sit along `axis` (side
 * by side for width, stacked for height), with its child that holds the panel.
 * `null` when the panel is missing or no such split encloses it.
 */
export function panelResizeTarget(
  root: PanelNode,
  panelId: string | null | undefined,
  axis: ResizeAxis
): PanelResizeTarget | null {
  if (!panelId) return null;
  const direction = directionFor(axis);
  const walk = (node: PanelNode): PanelResizeTarget | null | undefined => {
    if (node.type === "leaf") return node.id === panelId ? null : undefined;
    for (const child of node.children) {
      const inner = walk(child);
      if (inner === undefined) continue;
      if (inner) return inner;
      return node.direction === direction && node.children.length > 1
        ? { splitId: node.id, childId: child.id }
        : null;
    }
    return undefined;
  };
  return walk(root) ?? null;
}

/** Ask a split to grow or shrink its child holding the active panel. */
export function requestResizePanel(target: PanelResizeTarget, grow: boolean): void {
  window.dispatchEvent(
    new CustomEvent<ResizePanelDetail>(RESIZE_PANEL_EVENT, { detail: { ...target, grow } })
  );
}

/**
 * The step and floor of a keyboard resize in percent of a group `groupPx`
 * pixels long: {@link PANEL_RESIZE_STEP_PX} and the orientation's
 * {@link PANEL_MIN_SIZE}. Without a size, a 5 % step and no floor.
 */
export function resizeStepPercent(
  groupPx: number,
  orientation: "horizontal" | "vertical"
): { step: number; min: number } {
  if (!Number.isFinite(groupPx) || groupPx <= 0) {
    return { step: FALLBACK_STEP_PERCENT, min: 0 };
  }
  const minPx = parseFloat(PANEL_MIN_SIZE[orientation]);
  return { step: (PANEL_RESIZE_STEP_PX / groupPx) * 100, min: (minPx / groupPx) * 100 };
}

/** Sizes closer than this (in percent) count as no change. */
const RESIZE_EPSILON = 0.01;

/**
 * The layout with `childId` grown (`delta` > 0) or shrunk (`delta` < 0) by
 * `|delta|` percent, no panel going below `min` percent. Growing takes space
 * from the panels after it, nearest first, then from those before it; shrinking
 * gives it to the next panel, or the previous one when it is the last. `order`
 * is the children's order. `null` when nothing can change.
 */
export function resizeLayout(
  layout: PanelLayout,
  order: readonly string[],
  childId: string,
  delta: number,
  min: number
): PanelLayout | null {
  const index = order.indexOf(childId);
  if (index < 0 || order.length < 2 || delta === 0) return null;
  if (!order.every((id) => Number.isFinite(layout[id]))) return null;
  const next: PanelLayout = { ...layout };
  if (delta > 0) {
    const donors = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
    let wanted = delta;
    for (const id of donors) {
      if (wanted <= 0) break;
      const give = Math.min(wanted, Math.max(0, next[id] - min));
      next[id] -= give;
      wanted -= give;
    }
    const gained = delta - wanted;
    if (gained < RESIZE_EPSILON) return null;
    next[childId] += gained;
    return next;
  }
  const give = Math.min(-delta, Math.max(0, next[childId] - min));
  if (give < RESIZE_EPSILON) return null;
  const receiver = index + 1 < order.length ? order[index + 1] : order[index - 1];
  next[childId] -= give;
  next[receiver] += give;
  return next;
}
