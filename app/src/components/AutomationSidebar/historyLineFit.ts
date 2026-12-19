import { useLayoutEffect, useState, type RefObject } from "react";

import {
  minCutHead,
  nameSplitLadder,
  splitNameAmongSiblings,
  splitNameForMiddleTruncation,
} from "@/utils/middleTruncation";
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
 * A name this short is not cut: its readable start and "…" take about its
 * whole width (`hotkey`), so it shows whole or not at all (#8076).
 */
const MIN_WHOLE_CHARS = 6;

/**
 * The least of a name the row's `TruncatedText` shows when cut: the readable
 * start every cut name keeps (`minCutHead`, four letters and "…", #6861) and,
 * cut in its middle (`keepEnd`), the shortest end its split ladder keeps
 * (`Nigh…replica`). Measuring less lets the line squeeze the name to a stub
 * or to its end alone (#8100).
 */
function cutNameMin(name: string, keepEnd: number): string {
  const ladder =
    keepEnd > 0
      ? nameSplitLadder(name, splitNameForMiddleTruncation(name, keepEnd), keepEnd)
      : [{ head: name, tail: "" }];
  const { head, tail } = ladder[ladder.length - 1];
  if (!head || (!tail && Array.from(head).length <= MIN_WHOLE_CHARS)) return name;
  return `${minCutHead(head)}${tail}`;
}

/**
 * The least of a trigger worth showing (#8076): its fixed words ("by",
 * "by schedule “…”") and its name cut as the row cuts it ({@link cutNameMin};
 * a calling automation's name keeps its end, `keepEnd`). A trigger without a
 * name is shown whole or not at all.
 */
export function historyTagMin(
  parts: { before: string; name: string; after: string },
  keepEnd = 0
): string {
  if (!parts.name) return `${parts.before}${parts.after}`;
  return `${parts.before}${cutNameMin(parts.name, keepEnd)}${parts.after}`;
}

/**
 * The least of a terminal worth showing (#7246, #8076): "on" and its name cut
 * in its middle as the row cuts it, its readable start and the end that tells
 * terminals apart. Among `siblings`, the terminals of runs it is told apart
 * from only by its terminal (#8118), the cut keeps the part where the names
 * part (`pr-a…local-1` beside `pr-a…ssh-1`), as the row's name does with the
 * same siblings; never less, or the two would read the same. A terminal's
 * name is a name (#6413): one too short to cut in its middle shows whole or
 * not at all, never cut at its end.
 */
export function historyTargetMin(
  parts: { before: string; name: string; after: string },
  keepEnd: number,
  siblings?: readonly string[]
): string {
  const { name } = parts;
  const ladder =
    siblings && siblings.length > 1
      ? [splitNameAmongSiblings(name, siblings, keepEnd)]
      : nameSplitLadder(name, splitNameForMiddleTruncation(name, keepEnd), keepEnd);
  const { head, tail } = ladder[ladder.length - 1];
  const least = head && tail ? `${minCutHead(head)}${tail}` : name;
  return `${parts.before}${least}${parts.after}`;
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
