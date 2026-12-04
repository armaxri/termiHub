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

/**
 * Move `tail` back over the blank space after its head's "…" (the head is the
 * tail's previous sibling). Clears the shift when there is no gap.
 */
export function closeEllipsisGap(tail: HTMLElement): void {
  const head = tail.previousElementSibling;
  const gap = head instanceof HTMLElement ? ellipsisGap(head) : 0;
  const transform = gap > 0.25 ? `translateX(${-gap.toFixed(2)}px)` : "";
  if (tail.style.transform !== transform) tail.style.transform = transform;
}
