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

import { siblingTailLeavesHeadRoom } from "./middleTruncation";

/** The width of `text` in `el`'s font (and letter-spacing), in CSS pixels. */
export function textWidthIn(el: HTMLElement, text: string): number {
  const probe = document.createElement("span");
  probe.textContent = text;
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:pre;left:0;top:0;pointer-events:none";
  el.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

/**
 * How far the drawn "…" in `head` ends short of the head's box, in CSS
 * pixels: `0` when the head is not ellipsized or the layout cannot be
 * measured (jsdom). `head` must hold a single text node.
 */
export function ellipsisGap(head: HTMLElement): number {
  if (head.scrollWidth <= head.clientWidth) return 0;
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return 0;
  if (typeof document.createRange !== "function") return 0;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return 0;
  const box = head.getBoundingClientRect();
  const ellipsis = textWidthIn(head, "…");
  const room = box.width - ellipsis;
  if (room <= 0) return 0;
  const text = node.textContent ?? "";
  // Code point offsets, so a surrogate pair is never measured in half.
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    i += (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
    ends.push(i);
  }
  const prefixWidth = (end: number) => {
    range.setStart(node, 0);
    range.setEnd(node, end);
    return range.getBoundingClientRect().right - box.left;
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
 * Cut a name's head at a word's end (#6413): the head's box is narrowed to the
 * snapped prefix plus "…" (or widened to its minimum), so the browser draws
 * the "…" exactly there and the tail follows it with no gap. Returns `false`
 * when the head is not cut or cannot be measured (jsdom).
 */
function snapHead(head: HTMLElement): boolean {
  head.style.maxWidth = "";
  head.style.minWidth = "";
  const node = head.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE || node.nextSibling) return false;
  if (typeof document.createRange !== "function") return false;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return false;
  const text = node.textContent ?? "";
  const prefixWidth = (end: number) => {
    if (end === 0) return 0;
    range.setStart(node, 0);
    range.setEnd(node, end);
    return range.getBoundingClientRect().right - head.getBoundingClientRect().left;
  };
  if (head.scrollWidth <= head.clientWidth) return false;
  const box = head.getBoundingClientRect();
  const ellipsisWidth = textWidthIn(head, "…");
  // The longest prefix (whole code points) that leaves room for "…".
  let fits = 0;
  for (let i = 0; i < text.length; ) {
    const next = i + ((text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
    if (prefixWidth(next) > box.width - ellipsisWidth + 0.01) break;
    fits = next;
    i = next;
  }
  // A label too narrow for the head's first word and the whole tail gives the
  // head less (#6439): the tail, the name's distinguishing end (a file's
  // extension), is never pushed out of the label.
  const tail = head.nextElementSibling;
  const room = head.parentElement?.clientWidth ?? 0;
  const tailWidth = tail instanceof HTMLElement ? tail.getBoundingClientRect().width : 0;
  const squeezed = prefixWidth(minHeadEnd(text)) + ellipsisWidth + tailWidth > room + 0.5;
  const end = squeezed ? snapHeadEnd(text.slice(0, fits), fits) : snapHeadEnd(text, fits);
  const width = `${(prefixWidth(end) + ellipsisWidth + 0.5).toFixed(2)}px`;
  // Exactly the prefix and "…": no blank space before the tail either (#6405).
  if (end <= fits) head.style.maxWidth = width;
  else head.style.minWidth = width;
  return true;
}

/**
 * Who hears whether a tail's sibling-aware split leaves its head room
 * (#6471), keyed by the tail; see {@link onSiblingTailRoom}.
 */
const siblingRoomListeners = new WeakMap<HTMLElement, (fits: boolean) => void>();

/**
 * Tell `listener` whether the sibling-aware tail named by `tail`'s
 * `data-sibling-tail` leaves its head room for its first character and "…"
 * (#6471), each time the tail is re-measured; `null` stops it. The label
 * shows the plain cut while it does not.
 */
export function onSiblingTailRoom(
  tail: HTMLElement,
  listener: ((fits: boolean) => void) | null
): void {
  if (listener) siblingRoomListeners.set(tail, listener);
  else siblingRoomListeners.delete(tail);
}

/**
 * Whether a label with `head` cut in it has room for `siblingTail` and at
 * least the head's first character and "…" (#6471). The head's own widths
 * must be reset, so it asks for its whole text and its label gives the room
 * it really has. `true` when the head is not cut (the whole name shows,
 * whichever its split) or the layout cannot be measured (jsdom).
 */
export function siblingTailHasRoom(head: HTMLElement, siblingTail: string): boolean {
  if (head.scrollWidth <= head.clientWidth) return true;
  const room = head.parentElement?.clientWidth ?? 0;
  if (room <= 0) return true;
  return siblingTailLeavesHeadRoom(head.textContent ?? "", siblingTail, room, (text) =>
    textWidthIn(head, text)
  );
}

/**
 * Move `tail` back over the blank space after its head's "…" (the head is the
 * tail's previous sibling). Clears the shift when there is no gap. A tail
 * marked `data-cut="word"` (a name, #6413) has its head cut at a word's end
 * instead, which leaves no gap to close. A tail with `data-sibling-tail` tells
 * its {@link onSiblingTailRoom} listener whether that tail fits first.
 */
export function closeEllipsisGap(tail: HTMLElement): void {
  const head = tail.previousElementSibling;
  // A sibling-aware tail gives way to the plain one when it would leave the
  // head no room for its "…" (#6471).
  const siblingTail = tail.dataset.siblingTail;
  const listener = siblingRoomListeners.get(tail);
  if (siblingTail !== undefined && listener && head instanceof HTMLElement) {
    head.style.maxWidth = "";
    head.style.minWidth = "";
    listener(siblingTailHasRoom(head, siblingTail));
  }
  if (tail.dataset.cut === "word" && head instanceof HTMLElement && snapHead(head)) {
    if (tail.style.transform !== "") tail.style.transform = "";
    return;
  }
  const gap = head instanceof HTMLElement ? ellipsisGap(head) : 0;
  const transform = gap > 0.25 ? `translateX(${-gap.toFixed(2)}px)` : "";
  if (tail.style.transform !== transform) tail.style.transform = transform;
}

/** How many characters a cut name keeps before its "…" when it gives way (#6452). */
export const GIVE_WAY_HEAD_CHARS = 4;

/**
 * The narrowest a label holding a cut name (`CutName`) may get when it gives
 * way to its neighbours (#6452, tab group chips): its whole tail, the "…" and
 * the first {@link GIVE_WAY_HEAD_CHARS} characters of its head (`Prod…datacenter
 * A`), so the tail is never clipped by the label and the head never shrinks to
 * a stub. `0` when the name is not cut or cannot be measured (jsdom).
 */
export function cutNameMinWidth(label: HTMLElement): number {
  const head = label.querySelector<HTMLElement>(".ui-truncate__head");
  const tail = head?.nextElementSibling;
  if (!head || !(tail instanceof HTMLElement)) return 0;
  const tailWidth = tail.getBoundingClientRect().width;
  if (tailWidth <= 0) return 0;
  const start = Array.from(head.textContent ?? "")
    .slice(0, GIVE_WAY_HEAD_CHARS)
    .join("")
    .trimEnd();
  return Math.ceil(textWidthIn(head, `${start}…`) + tailWidth + 1);
}
