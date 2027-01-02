/**
 * Closing the gap after a middle-truncated label's "…" (#6405).
 *
 * A middle-truncated label is a head with `text-overflow: ellipsis` and a
 * tail beside it. The browser drops whole characters to make room for the
 * "…", so the drawn ellipsis usually ends short of the head's box — by up to
 * a character's width — and the tail starts after that blank space
 * (`Nightly backup…  replica`). The head's box keeps its width (it is what the
 * row's layout gives it), so the tail is moved back over the blank space
 * instead, with a transform that does not touch the layout.
 *
 * Where the browser draws the "…" is worked out the way it places it: after
 * the longest prefix of the head's text that leaves room for the ellipsis.
 */

import { layoutRectOf, rectToLayoutScale } from "./interfaceZoom";
import { firstTailWithHeadRoom, tailLeavesHeadRoom } from "./middleTruncation";
import { ceilToLayoutUnit, textMeasurer, textWidthIn } from "./textMeasure";

export { textWidthIn } from "./textMeasure";

/**
 * How much wider than a laid-out "…" the shaped one may be (#6484: about
 * 0.1px); more means the canvas measured another font (#7426).
 */
const MAX_SHAPED_ELLIPSIS_EXTRA = 0.5;

/** Ellipsis widths by font, measured once each (#6484). */
const ellipsisWidths = new Map<string, number>();

/**
 * The width the browser reserves for the "…" of `text-overflow: ellipsis` in
 * `el`'s font, in CSS pixels (#6484). Chromium shapes that "…" apart from the
 * text, at its unrounded advance rounded up to a layout unit (1/64 px) — about
 * 0.1px wider than a "…" laid out in a span (7.4375px, not 7.328px, at 13px
 * Geist). A head that leaves room for the span's "…" only loses its last
 * character to the ellipsis and leaves that character's width blank before
 * its tail (`Kubernete…  production cluster`). Measured with a canvas, which
 * shapes the way the ellipsis is shaped; never narrower than the span's "…".
 */
export function ellipsisWidthIn(el: HTMLElement): number {
  const laidOut = textWidthIn(el, "…");
  if (typeof OffscreenCanvas === "undefined") return laidOut;
  const style = getComputedStyle(el);
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  let shaped = ellipsisWidths.get(font);
  if (shaped === undefined) {
    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
    if (!ctx) return laidOut;
    ctx.font = font;
    shaped = ceilToLayoutUnit(ctx.measureText("…").width);
    // A font still loading measures in its fallback: measure it again later.
    if (document.fonts?.status === "loaded") ellipsisWidths.set(font, shaped);
  }
  // A canvas that cannot draw the page's font (a web font WebKitGTK's
  // OffscreenCanvas does not see, #7426) measures some other face's "…": the
  // shaped "…" is only ever a fraction of a pixel wider than the laid-out one.
  if (shaped - laidOut > MAX_SHAPED_ELLIPSIS_EXTRA) return laidOut;
  return Math.max(laidOut, shaped);
}

/** The end of each code point in `text`, so a surrogate pair is never measured in half. */
function codePointEnds(text: string): number[] {
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    i += (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
    ends.push(i);
  }
  return ends;
}

/**
 * How far a head's text may reach past its box and still count as fitting
 * (#7426): a few layout units, the rounding of a box sized to its text.
 */
const OVERFLOW_SLACK = 4 / 64;

/**
 * Whether `head`'s text really overflows its box (#7426). `scrollWidth` and
 * `clientWidth` are whole pixels, rounded each its own way: WebKitGTK reports
 * a head sized to its text (37.4px) as 38 scrolled in 37, so a whole name
 * read as overflowing and was cut (`report.txt` drawn `repo…txt`) in a pane
 * with room to spare. Where the layout can be measured, the text's own
 * extent decides, to the fraction of a pixel; elsewhere (jsdom) the integer
 * widths do.
 */
export function headOverflows(head: HTMLElement): boolean {
  if (head.scrollWidth <= head.clientWidth) return false;
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return true;
  if (typeof document.createRange !== "function") return true;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return true;
  const length = node.textContent?.length ?? 0;
  if (length === 0) return true;
  range.setStart(node, 0);
  range.setEnd(node, length);
  const scale = rectToLayoutScale();
  const box = layoutRectOf(head, scale);
  return layoutRectOf(range, scale).right - box.left > box.width + OVERFLOW_SLACK;
}

/**
 * How far the drawn "…" in `head` ends short of the head's box, in CSS
 * pixels: `0` when the head is not ellipsized or the layout cannot be
 * measured (jsdom). `head` must hold a single text node.
 */
export function ellipsisGap(head: HTMLElement): number {
  if (!headOverflows(head)) return 0;
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return 0;
  if (typeof document.createRange !== "function") return 0;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return 0;
  const scale = rectToLayoutScale();
  const box = layoutRectOf(head, scale);
  const ellipsis = ellipsisWidthIn(head);
  const room = box.width - ellipsis;
  if (room <= 0) return 0;
  const text = node.textContent ?? "";
  const ends = codePointEnds(text);
  const prefixWidth = (end: number) => {
    range.setStart(node, 0);
    range.setEnd(node, end);
    return layoutRectOf(range, scale).right - box.left;
  };
  // Binary search: the longest prefix whose width leaves room for "…".
  let lo = 0;
  let hi = ends.length - 1;
  let fits = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const width = prefixWidth(ends[mid]);
    if (width <= room + 0.01) {
      fits = width;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, room - fits);
}

/**
 * Whether a cut `head` is too narrow to draw its first character and "…"
 * (#7247). The browser never ellipsizes a line's first character, so such a
 * head shows that character clipped and no "…" at all: `pr-file-browser-menu`
 * read as `pbrowser-menu`, a name that does not exist. `false` when the head
 * is not cut or the layout cannot be measured (jsdom).
 */
export function headTooNarrowForEllipsis(head: HTMLElement): boolean {
  if (!headOverflows(head)) return false;
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return false;
  if (typeof document.createRange !== "function") return false;
  if (typeof document.createRange().getBoundingClientRect !== "function") return false;
  const text = node.textContent ?? "";
  if (text === "") return false;
  const first = codePointEnds(text)[0];
  const width = layoutRectOf(head).width;
  return prefixMeter(head, node)(first) + ellipsisWidthIn(head) > width + 0.01;
}

/** A joint a name may be cut at: a space or a separator (#6413). */
const JOINT = /[\s./:_-]/u;

/**
 * The shortest prefix (in UTF-16 units) a name's head keeps when cut (#6413):
 * its first word up to {@link MIN_HEAD_WORD_CHARS} characters, else
 * {@link MIN_HEAD_CHARS} — never just `Depl…`.
 */
export function minHeadEnd(text: string): number {
  const firstSpace = text.search(/\s/u);
  // A head with no space is one token: keeping all of it would never cut it.
  if (firstSpace > 0 && firstSpace <= MIN_HEAD_WORD_CHARS) return firstSpace;
  return Math.min(MIN_HEAD_CHARS, text.length);
}

/** A first word up to this long is kept whole by a cut head (#6413). */
export const MIN_HEAD_WORD_CHARS = 10;
/** A cut head never shows fewer characters than this (#6413). */
export const MIN_HEAD_CHARS = 6;
/** How far back a cut may move to land at a joint (#6413). */
export const SNAP_CHARS = 4;

/**
 * Where a name's head should end when the browser would end it after `fits`
 * characters (#6413): moved back by at most {@link SNAP_CHARS} to the end of a
 * word or segment (before a space or a separator: `api.staging…`), or by twice
 * that to the end of a whole word (`Edge…`, never `Edge gatewa…`), never after a space (`Production…`, not `Production …`),
 * and never before {@link minHeadEnd}. Offsets are UTF-16 units of `text`.
 */
export function snapHeadEnd(text: string, fits: number): number {
  const min = minHeadEnd(text);
  if (fits <= min) return min;
  const wordEnd = (end: number, joint: RegExp) =>
    joint.test(text[end] ?? "") && !JOINT.test(text[end - 1] ?? "");
  // A joint within reach; a space (a whole word) a little further.
  for (const [reach, joint] of [
    [SNAP_CHARS, JOINT],
    [SNAP_CHARS * 2, /\s/u],
  ] as const) {
    for (let end = fits; end >= Math.max(min, fits - reach); end--) {
      if (wordEnd(end, joint)) return end;
    }
  }
  let end = fits;
  while (end > min && /\s/u.test(text[end - 1] ?? "")) end--;
  return end;
}

/**
 * The width of `node`'s text up to each end, from `head`'s left edge: one
 * range, the head's position read once. Reads layout, never writes it.
 */
function prefixMeter(head: HTMLElement, node: Node): (end: number) => number {
  const range = document.createRange();
  const scale = rectToLayoutScale();
  const left = layoutRectOf(head, scale).left;
  return (end) => {
    if (end === 0) return 0;
    range.setStart(node, 0);
    range.setEnd(node, end);
    return layoutRectOf(range, scale).right - left;
  };
}

/**
 * The longest prefix (whole code points, ending at one of `ends`) that leaves
 * room for "…" in a box `width` wide: where the browser draws it. A binary
 * search (#6584), as in {@link ellipsisGap}: a prefix only grows.
 */
function fitsIn(
  ends: readonly number[],
  prefixWidth: (end: number) => number,
  ellipsisWidth: number,
  width: number
): number {
  let lo = 0;
  let hi = ends.length - 1;
  let fits = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (prefixWidth(ends[mid]) + ellipsisWidth > width + 0.01) {
      hi = mid - 1;
    } else {
      fits = ends[mid];
      lo = mid + 1;
    }
  }
  return fits;
}

/** A name's head cut at a word's end (#6413), measured before it is written. */
interface HeadCut {
  head: HTMLElement;
  node: Node;
  text: string;
  ends: number[];
  ellipsisWidth: number;
  /** The width the head needs for its snapped prefix and "…". */
  needed: number;
  /** Narrowed to its prefix, or widened to its minimum (`false`). */
  narrowed: boolean;
}

/**
 * Where a name's head is cut at a word's end (#6413), so the browser draws
 * the "…" exactly there and the tail follows it with no gap. Reads layout,
 * never writes it: the head's own widths must already be reset, so it asks
 * for its whole text. `null` when the head is not cut or cannot be measured
 * (jsdom).
 */
function measureHeadCut(head: HTMLElement): HeadCut | null {
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return null;
  if (typeof document.createRange !== "function") return null;
  if (typeof document.createRange().getBoundingClientRect !== "function") return null;
  if (!headOverflows(head)) return null;
  const text = node.textContent ?? "";
  const ends = codePointEnds(text);
  const prefixWidth = prefixMeter(head, node);
  const ellipsisWidth = ellipsisWidthIn(head);
  const fits = fitsIn(ends, prefixWidth, ellipsisWidth, layoutRectOf(head).width);
  // A label too narrow for the head's first word and the whole tail gives the
  // head less (#6439): the tail, the name's distinguishing end (a file's
  // extension), is never pushed out of the label.
  const tail = head.nextElementSibling;
  const room = head.parentElement?.clientWidth ?? 0;
  const tailWidth = tail instanceof HTMLElement ? layoutRectOf(tail).width : 0;
  const squeezed = prefixWidth(minHeadEnd(text)) + ellipsisWidth + tailWidth > room + 0.5;
  const end = squeezed ? snapHeadEnd(text.slice(0, fits), fits) : snapHeadEnd(text, fits);
  const needed = ceilToLayoutUnit(prefixWidth(end) + ellipsisWidth);
  return { head, node, text, ends, ellipsisWidth, needed, narrowed: end <= fits };
}

/**
 * Write a {@link HeadCut}: exactly the prefix and "…", no blank space before
 * the tail either (#6405). A narrowed box keeps half a pixel to spare; a
 * widened one, which pushes into the tail's room, takes only what the "…"
 * needs (#6484).
 */
function writeHeadCut(cut: HeadCut): void {
  if (cut.narrowed) cut.head.style.maxWidth = `${(cut.needed + 0.5).toFixed(6)}px`;
  else cut.head.style.minWidth = `${cut.needed.toFixed(6)}px`;
}

/**
 * #6484: the row may still give a written head less than it needs, a
 * fraction of a pixel short (a flex row squeezed by its tail). The browser
 * would then drop the last character for its "…" and leave its width blank
 * before the tail (`Kubernete…  production cluster`). Returns the max-width
 * that cuts the head again at the width it really got, or `null` when it got
 * enough. Reads layout, never writes it.
 */
function headRecut(cut: HeadCut): string | null {
  const given = layoutRectOf(cut.head).width;
  if (cut.needed <= given + 0.01) return null;
  const prefixWidth = prefixMeter(cut.head, cut.node);
  const refit = fitsIn(cut.ends, prefixWidth, cut.ellipsisWidth, given);
  const again = snapHeadEnd(cut.text.slice(0, refit), refit);
  return `${ceilToLayoutUnit(prefixWidth(again) + cut.ellipsisWidth).toFixed(6)}px`;
}

/** Let a head ask for its whole text again: its cut widths are cleared. */
function resetHeadWidths(head: HTMLElement): void {
  if (head.style.maxWidth !== "") head.style.maxWidth = "";
  if (head.style.minWidth !== "") head.style.minWidth = "";
}

/**
 * The tails a cut name may keep and who hears which one its label has room
 * for ({@link onTailRoom}, #6471, #6861).
 */
export interface TailRoom {
  /** The tails, longest first; read on each measure. */
  tails: () => readonly string[];
  /** Hears the index of the longest tail that leaves the head room. */
  listener: (index: number) => void;
  /**
   * Whether the first tail keeps the word where the name parts from a
   * sibling (#6461); read on each measure ({@link tailWithHeadRoom}).
   */
  parting?: () => boolean;
}

/** Who hears which of a cut name's tails fit, keyed by its tail element. */
const tailRoomListeners = new WeakMap<HTMLElement, TailRoom>();

/**
 * Each time `tail` is re-measured, tell `room`'s listener which of its tails
 * (longest first) is the longest that leaves the head room for a readable
 * start and "…" (#6471, #6861: `minCutHead`); `null` stops it. A label too
 * narrow for its sibling-aware tail (`production cluster`) gives way to the
 * plain one, and one too narrow for that to whole words of no more than its
 * tail's length (`replica`, not `database replica`).
 */
export function onTailRoom(tail: HTMLElement, room: TailRoom | null): void {
  if (room) tailRoomListeners.set(tail, room);
  else tailRoomListeners.delete(tail);
}

/**
 * The room (px) a cut label gives up while its row shows an action over its
 * end (#8135): `--ui-truncate-hover-reserve`, set by the row at rest too, so
 * the tail is chosen for the narrower label and the head keeps a readable
 * start beside the action. `0` when unset or unmeasurable.
 */
export function hoverReserve(label: Element): number {
  if (typeof getComputedStyle !== "function") return 0;
  const value = parseFloat(getComputedStyle(label).getPropertyValue("--ui-truncate-hover-reserve"));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Which of `tails` (longest first) leaves a label with `head` cut in it room
 * for the head's readable start and "…" (#6471, #6861). The head's own widths
 * must be reset, so it asks for its whole text and its label gives the room
 * it really has. `0` when the head is not cut (the whole name shows,
 * whichever its split) or the layout cannot be measured (jsdom).
 *
 * A first tail that keeps the word where the name parts from a sibling
 * (`parting`, #6461: `production cluster` beside `staging cluster`) is what
 * tells the rows apart. The hover reserve (#8135) does not cost it that word
 * while the head keeps its readable start at rest and still draws
 * {@link GIVE_WAY_HEAD_CHARS} characters and "…" beside the shown action, as
 * a crowded strip's chip does (`Ku…production cluster`). Linux, which hints
 * glyphs to whole pixels, lost the word at the default width (run
 * 50455569215).
 */
export function tailWithHeadRoom(
  head: HTMLElement,
  tails: readonly string[],
  parting = false
): number {
  if (tails.length < 2) return 0;
  const label = head.parentElement;
  // A label with no width (not laid out: jsdom, a hidden view) has no room
  // for any tail: answer before computing its style, which costs a style
  // read per row of a large tree (run 50443824971).
  if (!label || label.clientWidth <= 0) return 0;
  const reserve = hoverReserve(label);
  // A head that fits at rest but not beside the shown action is cut too.
  const overflows =
    headOverflows(head) || (reserve > 0 && head.scrollWidth > head.clientWidth - reserve);
  if (!overflows) return 0;
  const room = label.clientWidth - reserve;
  if (room <= 0) return 0;
  const text = head.textContent ?? "";
  const measure = textMeasurer(head);
  if (parting && reserve > 0 && partingTailFits(text, tails[0], label.clientWidth, room, measure))
    return 0;
  return firstTailWithHeadRoom(text, tails, room, measure);
}

/**
 * Whether a sibling's parting tail fits ({@link tailWithHeadRoom}): the head
 * keeps its readable start in the label at rest (`rest` wide), and
 * {@link GIVE_WAY_HEAD_CHARS} characters and "…" beside the shown action
 * (`beside` wide).
 */
function partingTailFits(
  text: string,
  tail: string,
  rest: number,
  beside: number,
  measure: (text: string) => number
): boolean {
  if (!tailLeavesHeadRoom(text, tail, rest, measure)) return false;
  const start = Array.from(text).slice(0, GIVE_WAY_HEAD_CHARS).join("").trimEnd();
  return measure(`${start}…`) + measure(tail) <= beside + 0.5;
}

/** How a batch of tails is re-measured ({@link closeEllipsisGaps}). */
export interface CloseEllipsisGapsOptions {
  /**
   * Called for each tail once its cut is written and laid out, during a pass
   * that only reads layout: it may read sizes for free, and must not write.
   */
  measured?: (tail: HTMLElement) => void;
  /**
   * Runs the tail-room listeners ({@link onTailRoom}) of the whole batch,
   * after every cut is written; by default they are just called.
   */
  notify?: (run: () => void) => void;
}

/**
 * Mark a head that draws "…" alone (#7247), or clear the mark (`null`). Its
 * label's CSS hides the clipped first character and draws the "…" in its
 * place; the head keeps at least that "…"'s width, so it is never clipped.
 * The tail's gap transform already starts it right after that "…".
 */
function writeEllipsisOnly(head: HTMLElement, width: number | null): void {
  const minWidth = width === null ? "" : `${width.toFixed(6)}px`;
  if (head.hasAttribute("data-ellipsis-only") !== (width !== null)) {
    head.toggleAttribute("data-ellipsis-only", width !== null);
  }
  if (head.style.minWidth !== minWidth) head.style.minWidth = minWidth;
}

/** One tail of a batch, between its passes. */
interface TailMeasure {
  tail: HTMLElement;
  head: HTMLElement | null;
  /** The tails it may keep, when it asks which fits ({@link onTailRoom}). */
  tails?: readonly string[];
  /** Its first tail keeps a sibling's parting word (#6461). */
  parting?: boolean;
  fitting?: number;
  cut: HeadCut | null;
  transform: string;
  recut: string | null;
  /**
   * The head draws "…" alone (#7247): set for a tail that opts in with
   * `data-bare-head="ellipsis"`; the width that "…" takes.
   */
  ellipsisOnly?: number | null;
}

/**
 * Measure the gap-closing tails of `batch` again once its names are cut
 * (#10306). A name cut at a word's end is reset to its whole width while it is
 * measured, and in a row laid out on shared columns (a Transfers row: the
 * name's column, then the folder's) that squeezes every other label of the
 * row for the moment: the folder's head was measured narrower than it ends
 * up, and its tail moved too far back over its "…". One more read and write,
 * only in a batch that reset a name.
 */
function closeGapsAfterCuts(batch: readonly TailMeasure[]): void {
  if (!batch.some((m) => m.cut)) return;
  const plain = batch.filter(
    (m) => m.head && !m.cut && m.tail.dataset.cut !== "word" && !m.tail.dataset.bareHead
  );
  for (const m of plain) {
    const gap = ellipsisGap(m.head as HTMLElement);
    m.transform = gap > 0.25 ? `translateX(${-gap.toFixed(2)}px)` : "";
  }
  for (const m of plain) {
    if (m.tail.style.transform !== m.transform) m.tail.style.transform = m.transform;
  }
}

/**
 * {@link closeEllipsisGap} for many tails at once (#6584), with every layout
 * read of the batch before its writes: the heads' widths are reset, every
 * cut is measured, every cut written, every written head checked (#6484) and
 * cut again where needed. A batch costs two forced reflows however many
 * tails it has, where one tail after another cost several each.
 */
export function closeEllipsisGaps(
  tails: readonly HTMLElement[],
  options: CloseEllipsisGapsOptions = {}
): void {
  const batch: TailMeasure[] = tails.map((tail) => {
    const head = tail.previousElementSibling;
    return {
      tail,
      head: head instanceof HTMLElement ? head : null,
      cut: null,
      transform: "",
      recut: null,
    };
  });
  for (const m of batch) {
    const room = tailRoomListeners.get(m.tail);
    const tails = room?.tails();
    if (tails && tails.length > 1) {
      m.tails = tails;
      m.parting = room?.parting?.() ?? false;
    }
  }
  // Writes: a head cut at a word's end, or asked which of its tails leaves it
  // room (#6471), asks for its whole text again.
  for (const m of batch) {
    if (m.head && (m.tail.dataset.cut === "word" || m.tails)) resetHeadWidths(m.head);
  }
  // Reads.
  for (const m of batch) {
    if (!m.head) continue;
    if (m.tails) m.fitting = tailWithHeadRoom(m.head, m.tails, m.parting);
    if (m.tail.dataset.cut === "word") m.cut = measureHeadCut(m.head);
    if (m.cut) continue;
    if (m.tail.dataset.bareHead === "ellipsis") {
      m.ellipsisOnly = headTooNarrowForEllipsis(m.head) ? ellipsisWidthIn(m.head) : null;
    }
    const gap = ellipsisGap(m.head);
    m.transform = gap > 0.25 ? `translateX(${-gap.toFixed(2)}px)` : "";
  }
  // Writes.
  for (const m of batch) {
    if (m.cut) writeHeadCut(m.cut);
    if (m.head && m.ellipsisOnly !== undefined) writeEllipsisOnly(m.head, m.ellipsisOnly);
    if (m.tail.style.transform !== m.transform) m.tail.style.transform = m.transform;
  }
  // Reads: what each written head really got.
  for (const m of batch) {
    if (m.cut) {
      m.recut = headRecut(m.cut);
      // #9979: a row that gives the head less than its first character and
      // "…" would draw a sliver of that character and no "…".
      m.ellipsisOnly = headTooNarrowForEllipsis(m.cut.head) ? m.cut.ellipsisWidth : null;
    }
    options.measured?.(m.tail);
  }
  // Writes.
  for (const m of batch) {
    if (m.cut && m.recut !== null) {
      m.cut.head.style.minWidth = "";
      m.cut.head.style.maxWidth = m.recut;
    }
    if (!m.head || m.tail.dataset.cut !== "word" || m.tail.dataset.bareHead === "ellipsis")
      continue;
    // Its widths were reset above: only the mark may be left from before.
    if (m.cut && m.ellipsisOnly) writeEllipsisOnly(m.head, m.ellipsisOnly);
    else if (m.head.hasAttribute("data-ellipsis-only"))
      m.head.removeAttribute("data-ellipsis-only");
  }
  closeGapsAfterCuts(batch);
  // A listener re-renders its label: only once every cut is written.
  const asked = batch.filter((m) => m.fitting !== undefined);
  if (asked.length === 0) return;
  const run = () => {
    for (const m of asked) tailRoomListeners.get(m.tail)?.listener(m.fitting ?? 0);
  };
  if (options.notify) options.notify(run);
  else run();
}

/**
 * Move `tail` back over the blank space after its head's "…" (the head is the
 * tail's previous sibling). Clears the shift when there is no gap. A tail
 * marked `data-cut="word"` (a name, #6413) has its head cut at a word's end
 * instead, which leaves no gap to close. A tail with an {@link onTailRoom}
 * listener hears which of its name's tails fits. A tail marked
 * `data-bare-head="ellipsis"` has a head too narrow for its first character
 * and "…" marked `data-ellipsis-only` (#7247), for its CSS to draw "…" alone.
 * Many tails are measured together with {@link closeEllipsisGaps}.
 */
export function closeEllipsisGap(tail: HTMLElement): void {
  closeEllipsisGaps([tail]);
}

/**
 * How many characters a cut name keeps before its "…" when it gives way
 * (#6452): two, so a crowded strip keeps every chip's whole tail (#6491).
 */
export const GIVE_WAY_HEAD_CHARS = 2;

/**
 * The narrowest a label holding a cut name (`CutName`) may get when it gives
 * way to its neighbours (#6452, tab group chips): its whole tail, the "…" and
 * the first {@link GIVE_WAY_HEAD_CHARS} characters of its head (`Pr…datacenter
 * A`), so the tail is never clipped by the label and the head never shrinks to
 * a stub. `0` when the name is not cut or cannot be measured (jsdom).
 */
export function cutNameMinWidth(label: HTMLElement): number {
  const head = label.querySelector<HTMLElement>(".ui-truncate__head");
  const tail = head?.nextElementSibling;
  if (!head || !(tail instanceof HTMLElement)) return 0;
  const tailWidth = layoutRectOf(tail).width;
  if (tailWidth <= 0) return 0;
  const start = Array.from(head.textContent ?? "")
    .slice(0, GIVE_WAY_HEAD_CHARS)
    .join("")
    .trimEnd();
  return Math.ceil(textWidthIn(head, `${start}…`) + tailWidth + 1);
}
