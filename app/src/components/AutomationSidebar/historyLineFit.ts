import { useLayoutEffect, useState, type RefObject } from "react";

import { textMeasurer } from "@/utils/textMeasure";

/** How a part of a history row's second line shows: whole, cut, or left out. */
export type HistoryPartFit = "full" | "cut" | "hidden";

/** One part of the second line, as {@link fitHistoryLine} weighs it. */
export interface HistoryLinePart<K extends string = string> {
  key: K;
  /** Its width, whole, with the separator before it, in px. */
  full: number;
  /** The least of it worth showing when cut, in px; omitted: never cut, only left out. */
  min?: number;
}

/**
 * How each part of a history row's second line shows in `room` px (#8076).
 * The line never wraps. `giveWay` lists the parts' keys in the order they give
 * way, first to go first: each in turn is cut to its `min` when it has one,
 * then left out, until the rest fits. The last part (the outcome) is never
 * left out: when it alone is too long, it is cut with its "…". A part left
 * out or cut is still in the line's tooltip. With `room` unknown (no layout),
 * every part shows whole.
 */
export function fitHistoryLine<K extends string>(
  room: number,
  parts: readonly HistoryLinePart<K>[],
  giveWay: readonly K[]
): Record<K, HistoryPartFit> {
  const fit = Object.fromEntries(parts.map((p) => [p.key, "full"])) as Record<K, HistoryPartFit>;
  if (room <= 0) return fit;
  const width = () =>
    parts.reduce(
      (sum, p) => sum + (fit[p.key] === "full" ? p.full : fit[p.key] === "cut" ? (p.min ?? 0) : 0),
      0
    );
  const order = giveWay.filter((key) => parts.some((p) => p.key === key));
  const last = order[order.length - 1];
  for (const key of order) {
    if (width() <= room + 0.5) break;
    const part = parts.find((p) => p.key === key)!;
    if (key === last) {
      fit[key] = "cut";
      break;
    }
    if (part.min !== undefined && part.min < part.full) {
      fit[key] = "cut";
      if (width() <= room + 0.5) break;
    }
    fit[key] = "hidden";
  }
  return fit;
}

/**
 * The least of a trigger worth showing (#8076): its fixed words ("by",
 * "by schedule “…”"), the first three letters of its name and "…". A trigger
 * without a name is shown whole or not at all.
 */
export function historyTagMin(parts: { before: string; name: string; after: string }): string {
  if (!parts.name) return `${parts.before}${parts.after}`;
  return `${parts.before}${Array.from(parts.name).slice(0, 3).join("")}…${parts.after}`;
}

/**
 * The least of a terminal worth showing (#7246, #8076): "on", "…" and the end
 * of its name that tells it apart (`on …auto-ssh`).
 */
export function historyTargetMin(
  parts: { before: string; name: string; after: string },
  keepEnd: number
): string {
  const chars = Array.from(parts.name);
  if (chars.length <= keepEnd) return `${parts.before}${parts.name}${parts.after}`;
  return `${parts.before}…${chars.slice(-keepEnd).join("")}${parts.after}`;
}

/** A part to measure: its key, its whole text, and the least of it when cut. */
export interface HistoryLineText<K extends string = string> {
  key: K;
  text: string;
  min?: string;
}

/**
 * Fit a history row's second line to its width (#8076; {@link fitHistoryLine}),
 * again whenever the line is resized (the sidebar dragged, the row's "…"
 * shown) and once the fonts have loaded. Each part is measured in the line's
 * font with the separator before it.
 */
export function useHistoryLineFit<K extends string>(
  line: RefObject<HTMLElement | null>,
  texts: readonly HistoryLineText<K>[],
  giveWay: readonly K[]
): Record<K, HistoryPartFit> | null {
  const [fit, setFit] = useState<Record<K, HistoryPartFit> | null>(null);
  // One key for the inputs, so the effect runs only when they change.
  const key = JSON.stringify([texts, giveWay]);

  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return undefined;
    const [parts, order] = JSON.parse(key) as [HistoryLineText<K>[], K[]];
    const measure = () => {
      if (el.clientWidth <= 0) return;
      const width = textMeasurer(el);
      const sep = 1.25 * (parseFloat(getComputedStyle(el).fontSize) || 0);
      // The parts sit one separator to the left: the first one's is clipped.
      const next = fitHistoryLine(
        el.clientWidth + sep,
        parts.map((p) => ({
          key: p.key,
          full: width(p.text) + sep,
          min: p.min === undefined ? undefined : width(p.min) + sep,
        })),
        order
      );
      setFit((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts?.ready?.then(measure);
    return () => observer.disconnect();
  }, [line, key]);

  return fit;
}
