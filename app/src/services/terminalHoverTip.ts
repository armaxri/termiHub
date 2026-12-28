/**
 * The terminal's hover tip (#9861).
 *
 * Links and decorations in terminal output live in xterm's own DOM, outside
 * React, so they cannot wrap themselves in the shared `Tooltip`. They report
 * what they would say here instead: the text, which terminal it belongs to,
 * and where it points on screen. `TerminalHoverTooltip`, mounted once in the
 * app, draws it in the shared Tooltip over an anchor that takes neither the
 * pointer nor the focus, so the terminal keeps its keys and its clicks. There
 * is one pointer, so there is at most one tip.
 *
 * A tip closes when its source is left or blurred, and when its terminal
 * scrolls, since the anchor no longer sits on what it described.
 */
import { create } from "zustand";

/** Where a tip points, in viewport pixels. */
export interface TerminalTipAnchor {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The tip a terminal shows now. */
export interface TerminalHoverTip {
  /** The terminal it belongs to (an xterm instance). */
  owner: object;
  /** What it says. */
  text: string;
  /** Where it points. */
  anchor: TerminalTipAnchor;
  /** What showed it (a link token, a decoration element), so only that hides it. */
  source: unknown;
}

interface TerminalHoverTipState {
  tip: TerminalHoverTip | null;
}

/** The one terminal hover tip, or `null` while nothing in a terminal is hovered. */
export const useTerminalHoverTipStore = create<TerminalHoverTipState>(() => ({ tip: null }));

/** The part of xterm the tip watches: its scroll. */
interface Scrollable {
  onScroll?: (listener: () => void) => { dispose(): void };
}

/** Terminals whose scroll already closes their tip. */
const watched = new WeakSet<object>();

function closeOnScroll(owner: object & Scrollable): void {
  if (watched.has(owner) || typeof owner.onScroll !== "function") return;
  watched.add(owner);
  owner.onScroll(() => hideTerminalHoverTip(owner));
}

/** Show `text` for terminal `owner`, pointing at `anchor`. */
export function showTerminalHoverTip(
  owner: object & Scrollable,
  text: string,
  anchor: TerminalTipAnchor,
  source?: unknown
): void {
  closeOnScroll(owner);
  useTerminalHoverTipStore.setState({ tip: { owner, text, anchor, source } });
}

/**
 * Hide terminal `owner`'s tip; with `source`, only when that source showed
 * it, so leaving a mark does not close a link's tip shown since.
 */
export function hideTerminalHoverTip(owner: object, source?: unknown): void {
  const tip = useTerminalHoverTipStore.getState().tip;
  if (!tip || tip.owner !== owner) return;
  if (source !== undefined && tip.source !== source) return;
  useTerminalHoverTipStore.setState({ tip: null });
}

/** The text terminal `owner`'s tip shows, or `null` when it shows none. */
export function terminalHoverTipText(owner: object): string | null {
  const tip = useTerminalHoverTipStore.getState().tip;
  return tip && tip.owner === owner ? tip.text : null;
}

/** What each element with a tip says, and for which terminal. */
const tipped = new WeakMap<HTMLElement, { owner: object; text: string }>();

function anchorOf(el: HTMLElement): TerminalTipAnchor {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/**
 * Give an element in terminal `owner`'s output (a decoration) the tip `text`,
 * shown on hover and on focus. Safe to call on every render of the element:
 * the newest text wins and the listeners are added once.
 */
export function attachTerminalHoverTip(el: HTMLElement, owner: object, text: string): void {
  const known = tipped.has(el);
  tipped.set(el, { owner, text });
  if (known) return;
  const show = () => {
    const tip = tipped.get(el);
    if (tip) showTerminalHoverTip(tip.owner, tip.text, anchorOf(el), el);
  };
  const hide = () => {
    const tip = tipped.get(el);
    if (tip) hideTerminalHoverTip(tip.owner, el);
  };
  el.addEventListener("mouseenter", show);
  el.addEventListener("focus", show);
  el.addEventListener("mouseleave", hide);
  el.addEventListener("blur", hide);
}
