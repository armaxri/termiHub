import { ellipsisWidthIn } from "@/utils/ellipsisGap";
import { layoutRectOf, rectToLayoutScale } from "@/utils/interfaceZoom";

/** A half-open `[start, end)` range of UTF-16 offsets into a string. */
export interface MatchRange {
  start: number;
  end: number;
}

/**
 * Name of the CSS custom highlight that paints a filter's match in a tree row
 * (#6840), styled with `::highlight(tree-filter-match)`.
 */
export const FILTER_MATCH_HIGHLIGHT = "tree-filter-match";

/** The ranges each label contributes to the shared highlight. */
const rangesByOwner = new Map<object, Range[]>();

/** The `CSS.highlights` registry, when the engine has one (not jsdom). */
function highlightRegistry(): HighlightRegistry | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return null;
  if (typeof Highlight === "undefined") return null;
  return CSS.highlights;
}

/** Rebuild the shared highlight from every owner's ranges. */
function publish(registry: HighlightRegistry): void {
  const all = Array.from(rangesByOwner.values()).flat();
  if (all.length === 0) registry.delete(FILTER_MATCH_HIGHLIGHT);
  else registry.set(FILTER_MATCH_HIGHLIGHT, new Highlight(...all));
}

/**
 * The DOM ranges covering `[match.start, match.end)` of the text spread over
 * `root`'s text nodes, in document order (#6840). A name cut in its middle
 * keeps its head and tail as separate text nodes, so a match across the cut
 * becomes two ranges. Empty when the text is shorter than the match.
 */
export function textRangesIn(root: Node, match: MatchRange): Range[] {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Range[] = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    const from = Math.max(match.start, offset);
    const to = Math.min(match.end, offset + length);
    if (from < to) {
      const range = doc.createRange();
      range.setStart(node, from - offset);
      range.setEnd(node, to - offset);
      out.push(range);
    }
    offset += length;
    if (offset >= match.end) break;
  }
  return out;
}

/**
 * Paint `match` in `root`'s text with the shared filter-match highlight
 * (#6840), replacing what `owner` painted before; `null` clears it. Uses the
 * CSS Custom Highlight API, so the label's DOM is untouched: a name cut in
 * its middle keeps its single-text-node head, which the cut measures. Engines
 * without the API simply show no highlight.
 */
export function paintMatch(owner: object, root: Node | null, match: MatchRange | null): void {
  const registry = highlightRegistry();
  const ranges = registry && root && match ? textRangesIn(root, match) : [];
  if (ranges.length === 0) {
    // Forgotten even without a registry, so no stale range outlives its label.
    if (!rangesByOwner.delete(owner)) return;
  } else {
    rangesByOwner.set(owner, ranges);
  }
  if (registry) publish(registry);
}

/**
 * Whether part of `match` lies in the hidden middle of a name cut there
 * (#6847): `head` is the cut's ellipsized head (its text starts at offset 0),
 * and a match character drawn past the room its "…" leaves is not on screen.
 * `false` when the head is not ellipsized, the match is all in the tail, or
 * the layout cannot be measured (jsdom).
 */
export function matchHiddenInHead(head: HTMLElement, match: MatchRange): boolean {
  if (head.scrollWidth <= head.clientWidth) return false;
  const ranges = textRangesIn(head, match);
  if (ranges.length === 0 || typeof ranges[0].getBoundingClientRect !== "function") return false;
  // Rects in layout px, the units of the "…" width (#8738).
  const scale = rectToLayoutScale();
  const room = layoutRectOf(head, scale).right - ellipsisWidthIn(head);
  return ranges.some((range) => layoutRectOf(range, scale).right > room + 0.5);
}

/**
 * Where a cut name's tail starts so that `match` shows in it (#6847): at the
 * start of the word the match begins in, so `Production database replica in
 * the Frankfurt datacenter` filtered by "furt" reads `Production…Frankfurt
 * datacenter`. `null` when the match is in the first word, which the head
 * always keeps.
 */
export function tailStartForMatch(text: string, match: MatchRange): number | null {
  let start = Math.min(match.start, text.length);
  while (start > 0 && !/\s/u.test(text[start - 1])) start--;
  return start > 0 ? start : null;
}
