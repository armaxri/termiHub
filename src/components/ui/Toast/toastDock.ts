/**
 * Where the toast stack goes while docked over a tall dialog (#5715) so it
 * keeps the dialog's head readable (#6797). Split from `toastAvoid.ts`, which
 * decides *whether* the stack docks; this module decides where on the head row
 * the one compact toast sits.
 */
import type { Box } from "./toastAvoid";

/**
 * Attribute marking a dialog's chrome the docked stack must keep clear of
 * (#6797): the head of every `Modal`, with its title, its hints (the zoom
 * overlay's "Shift+Esc … to close") and its close button. The docked toast sits
 * over the head, so the hub measures what is drawn there — the text and the
 * controls, not the flexible boxes around them — and moves the toast into the
 * widest gap between them, or just below the head when no gap is wide enough.
 */
export const TOAST_DOCK_CHROME_ATTR = "data-toast-dock-chrome";

/** Spread onto a dialog head to keep the docked toast off its text and buttons. */
export const TOAST_DOCK_CHROME_PROPS = { [TOAST_DOCK_CHROME_ATTR]: "" } as const;

/**
 * CSS custom property (on `<html>`) holding the docked toast's width while it
 * is moved off a dialog's chrome (#6797); unset when it sits top-centre.
 */
export const TOAST_DOCKED_WIDTH_VAR = "--app-toast-docked-width";

/**
 * Class on `<html>` while the docked toast is moved into a gap in a dialog
 * head (#6797), so toast.css applies {@link TOAST_DOCKED_WIDTH_VAR}.
 *
 * A class, never a `[style*=…]` attribute selector: a stylesheet that matches
 * on the `style` attribute makes WebKit re-serialize an element's inline style
 * on every inline-style write. The screenshot verb's DOM copy (html-to-image)
 * writes hundreds of properties per element, so one such selector made every
 * capture ~16x slower on WebKitGTK (Linux) and WKWebView (#6984).
 */
export const TOAST_DOCKED_GAP_CLASS = "th-toast-docked-gap";

/** Narrowest docked toast fitted into a gap in a dialog head (#6797). */
export const MIN_DOCKED_WIDTH = 200;

/** Room kept between the docked toast and the chrome it keeps clear of. */
const DOCK_CLEARANCE = 8;

/** Where the docked toast goes when its top-centre spot would hide chrome. */
export interface DockedSpan {
  /** Left edge, in px from the window's left edge. */
  left: number;
  /** Width of the toast column. */
  width: number;
  /** Top edge, in px from the window's top edge. */
  top: number;
}

/** The docked toast's spot: centred at `top`, `width` wide, `edge` from the sides. */
export interface DockZone {
  viewportWidth: number;
  /** Where the docked stack's top sits. */
  top: number;
  /** Height of one compact toast. */
  height: number;
  /** Width of the compact toast column. */
  width: number;
  /** Gap kept to the window's side edges. */
  edge: number;
}

/**
 * Keep the docked toast off a dialog's chrome (#6797). `chrome` are the boxes
 * of what is drawn in the dialog heads ({@link TOAST_DOCK_CHROME_ATTR}): text
 * runs, icons and buttons. Returns `null` when the top-centre spot hides none
 * of them. Otherwise the toast moves sideways into the widest free gap of its
 * row, as near the centre as that gap allows, narrowed down to
 * {@link MIN_DOCKED_WIDTH}; when no gap is that wide it drops below the
 * chrome in its row, centred.
 */
export function computeDockedSpan(chrome: readonly Box[], zone: DockZone): DockedSpan | null {
  const minLeft = zone.edge;
  const maxRight = zone.viewportWidth - zone.edge;
  const full = Math.max(0, Math.min(zone.width, maxRight - minLeft));
  const bottom = zone.top + zone.height;
  const inRow = chrome
    .filter((b) => b.right > b.left && b.bottom > b.top && b.bottom > zone.top && b.top < bottom)
    .map((b) => ({ left: b.left - DOCK_CLEARANCE, right: b.right + DOCK_CLEARANCE }))
    .sort((a, b) => a.left - b.left);
  const centreLeft = Math.round((zone.viewportWidth - full) / 2);
  const hits = (left: number, width: number) =>
    inRow.some((b) => b.right > left && b.left < left + width);
  if (!hits(centreLeft, full)) return null;

  // The free gaps of the row, between the window edges and the chrome.
  const gaps: { left: number; right: number }[] = [];
  let cursor = minLeft;
  for (const b of inRow) {
    if (b.left > cursor) gaps.push({ left: cursor, right: Math.min(b.left, maxRight) });
    cursor = Math.max(cursor, b.right);
  }
  if (cursor < maxRight) gaps.push({ left: cursor, right: maxRight });
  const centre = zone.viewportWidth / 2;
  let best: DockedSpan | null = null;
  let bestDistance = Infinity;
  for (const gap of gaps) {
    const width = Math.floor(Math.min(full, gap.right - gap.left));
    if (width < MIN_DOCKED_WIDTH) continue;
    const left = Math.round(Math.min(Math.max(centre - width / 2, gap.left), gap.right - width));
    const distance = Math.abs(left + width / 2 - centre);
    if (!best || width > best.width || (width === best.width && distance < bestDistance)) {
      best = { left, width, top: zone.top };
      bestDistance = distance;
    }
  }
  if (best) return best;

  const below = Math.max(
    ...chrome
      .filter((b) => b.right > b.left && b.bottom > zone.top && b.top < bottom)
      .map((b) => b.bottom)
  );
  return { left: centreLeft, width: full, top: Math.ceil(below + DOCK_CLEARANCE / 2) };
}

/**
 * What is drawn inside the marked dialog chrome ({@link TOAST_DOCK_CHROME_ATTR}):
 * a box per text run, icon and control, not the flexible boxes holding them,
 * which can span the whole head while their text takes a fraction of it.
 */
export function measureDockChrome(): Box[] {
  const out: Box[] = [];
  const push = (r: DOMRect | Box, clip: DOMRect) => {
    const box = {
      left: Math.max(r.left, clip.left),
      top: Math.max(r.top, clip.top),
      right: Math.min(r.right, clip.right),
      bottom: Math.min(r.bottom, clip.bottom),
    };
    if (box.right > box.left && box.bottom > box.top) out.push(box);
  };
  const walk = (node: Node, clip: DOMRect) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent?.trim()) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of Array.from(range.getClientRects())) push(r, clip);
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.matches("svg, img, button, input, select, textarea, [role='button']")) {
      push(node.getBoundingClientRect(), clip);
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child, clip);
  };
  for (const head of document.querySelectorAll<HTMLElement>(`[${TOAST_DOCK_CHROME_ATTR}]`)) {
    const clip = head.getBoundingClientRect();
    // A head with no box (closed, hidden) draws nothing to keep clear of.
    if (clip.width > 0 && clip.height > 0) walk(head, clip);
  }
  return out;
}
