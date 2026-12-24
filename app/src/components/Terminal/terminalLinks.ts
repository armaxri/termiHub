/**
 * Links in terminal output (#7759).
 *
 * A program can print an OSC 8 hyperlink (`ESC ] 8 ; ; <target> ST <text>
 * ESC ] 8 ; ; ST`) whose visible text differs freely from its target: a link
 * labelled `https://github.com/...` can point anywhere. Without a
 * `linkHandler`, xterm activates such a link with a native `confirm()` and
 * `window.open()`, which skips the app's scheme allowlist and, on WebView2,
 * can open the page in a popup webview owned by termiHub.
 *
 * {@link createTerminalLinkHandler} replaces that path. Every OSC 8 link goes
 * through {@link safeOpenExternal}, like the plain URLs the web-links addon
 * finds. A link whose text is not its target first asks the user in an app
 * dialog that shows the real target ({@link TerminalLinkConfirmDialog}).
 * Hovering a link shows its target as the terminal's tooltip.
 *
 * A link opens only on Cmd+click (macOS) or Ctrl+click (Windows, Linux), the
 * convention of VS Code, iTerm2 and Windows Terminal (#8494): a plain click
 * keeps its terminal meaning (focus, start a selection). The hover tooltip
 * names the modifier, and the link under the pointer is remembered per tab so
 * the terminal's context menu can offer Open link and Copy link address.
 */

import type { IBufferRange, ILinkHandler, Terminal as XTerm } from "@xterm/xterm";
import { create } from "zustand";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { isAllowedExternalUrl, safeOpenExternal } from "@/utils/safeOpenExternal";
import { isMac } from "@/utils/platform";

/** A link waiting for the user to confirm it. */
export interface PendingTerminalLink {
  /** Where the link really goes. */
  uri: string;
  /** What the terminal shows for it. */
  text: string;
}

interface TerminalLinkConfirmState {
  /** The link the dialog asks about, or `null` when it is closed. */
  pending: PendingTerminalLink | null;
  /** Settles the open question; `null` when nothing is asked. */
  settle: ((open: boolean) => void) | null;
}

/** The one open "Open this link?" question (#7759). */
export const useTerminalLinkConfirmStore = create<TerminalLinkConfirmState>(() => ({
  pending: null,
  settle: null,
}));

/**
 * Ask the user whether to open `uri`, shown as `text` in the terminal.
 * Resolves `true` when they choose Open. A newer question replaces an older
 * one, which then resolves `false`.
 */
export function requestTerminalLinkConfirm(uri: string, text: string): Promise<boolean> {
  useTerminalLinkConfirmStore.getState().settle?.(false);
  return new Promise<boolean>((resolve) => {
    const settle = (open: boolean) => {
      if (useTerminalLinkConfirmStore.getState().settle === settle) {
        useTerminalLinkConfirmStore.setState({ pending: null, settle: null });
      }
      resolve(open);
    };
    useTerminalLinkConfirmStore.setState({ pending: { uri, text }, settle });
  });
}

/** Answer the open question (the dialog's Open / Cancel). */
export function answerTerminalLinkConfirm(open: boolean): void {
  useTerminalLinkConfirmStore.getState().settle?.(open);
}

/** `url` in the WHATWG parser's normal form, or `null` when it does not parse. */
function normalizeUrl(url: string): string | null {
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

/**
 * Whether a link's visible `text` names something other than its `uri`.
 * Text that parses to the same URL (`https://example.com` for
 * `https://example.com/`) counts as the same.
 */
export function linkTextDiffersFromTarget(text: string, uri: string): boolean {
  const shown = text.trim();
  if (shown === uri) return false;
  const a = normalizeUrl(shown);
  return a === null || a !== normalizeUrl(uri);
}

/**
 * Open a terminal link through the app's own path. A disallowed scheme
 * (`javascript:`, `file:`, ...) is refused before anything is asked. A link
 * whose text differs from its target opens only after the user confirms it.
 * Resolves `true` when the link was handed to the opener.
 */
export async function activateTerminalLink(uri: string, text: string): Promise<boolean> {
  if (!isAllowedExternalUrl(uri)) {
    frontendLog("open_external", `refused terminal link with disallowed scheme: ${uri}`);
    return false;
  }
  if (linkTextDiffersFromTarget(text, uri)) {
    const confirmed = await requestTerminalLinkConfirm(uri, text);
    if (!confirmed) return false;
  }
  return safeOpenExternal(uri);
}

/** The text xterm shows in `range` (1-based, end inclusive; OSC 8 links are one row). */
function readRangeText(term: XTerm, range: IBufferRange): string {
  const buffer = term.buffer.active;
  const parts: string[] = [];
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = buffer.getLine(y - 1);
    if (!line) continue;
    const start = y === range.start.y ? range.start.x - 1 : 0;
    const end = y === range.end.y ? range.end.x : undefined;
    parts.push(line.translateToString(true, start, end));
  }
  return parts.join("");
}

/** The key that, held while clicking, opens a terminal link: "Cmd" on macOS, else "Ctrl". */
export function linkOpenModifierLabel(): string {
  return isMac() ? "Cmd" : "Ctrl";
}

/**
 * Whether `event` is a link-opening click (#8494): Cmd held on macOS, Ctrl
 * held elsewhere. A plain click is not, so it can focus the terminal or start
 * a selection without opening a web page. (Ctrl+click on macOS is a
 * right-click, which is why macOS uses Cmd.)
 */
export function isLinkOpenClick(event: MouseEvent | undefined): boolean {
  if (!event) return false;
  return isMac() ? event.metaKey : event.ctrlKey;
}

/** The hover tooltip of a terminal link: its real target and how to open it. */
export function linkHoverTitle(uri: string): string {
  return `${uri} · ${linkOpenModifierLabel()}+click to open`;
}

/** The link under the pointer in a terminal. */
export interface HoveredTerminalLink {
  /** Where the link really goes (the whole URL, also when it wraps). */
  uri: string;
  /** What the terminal shows for it; equals `uri` for a plain URL. */
  text: string;
}

/** The link under the pointer, per terminal tab (#8494). */
const hoveredLinks = new Map<string, HoveredTerminalLink>();

/** The link under the pointer in tab `tabId`, or `null` when there is none. */
export function getHoveredTerminalLink(tabId: string): HoveredTerminalLink | null {
  return hoveredLinks.get(tabId) ?? null;
}

/** Remember `link` as the one under the pointer in tab `tabId`. */
export function rememberHoveredTerminalLink(tabId: string, link: HoveredTerminalLink): void {
  hoveredLinks.set(tabId, link);
}

/** Forget the hovered link of tab `tabId` (on leave and when its terminal goes). */
export function clearHoveredTerminalLink(tabId: string): void {
  hoveredLinks.delete(tabId);
}

function showLinkHover(term: XTerm, tabId: string | undefined, uri: string, text: string): void {
  if (term.element) term.element.title = linkHoverTitle(uri);
  if (tabId !== undefined) rememberHoveredTerminalLink(tabId, { uri, text });
}

function hideLinkHover(term: XTerm, tabId: string | undefined): void {
  if (term.element) term.element.removeAttribute("title");
  if (tabId !== undefined) hoveredLinks.delete(tabId);
}

/**
 * The xterm `linkHandler` for OSC 8 links in `term`. Activation needs
 * Cmd/Ctrl+click and goes through {@link activateTerminalLink}, never
 * `window.open`. Hover sets the terminal's tooltip to the real target and the
 * modifier, and remembers the link for `tabId`'s context menu. Only http(s)
 * links reach it.
 */
export function createTerminalLinkHandler(term: XTerm, tabId?: string): ILinkHandler {
  return {
    allowNonHttpProtocols: false,
    activate: (event, uri, range) => {
      if (!isLinkOpenClick(event)) return;
      fireAndForget(activateTerminalLink(uri, readRangeText(term, range)), "open terminal link");
    },
    hover: (_event, uri, range) => {
      showLinkHover(term, tabId, uri, readRangeText(term, range));
    },
    leave: () => {
      hideLinkHover(term, tabId);
    },
  };
}

/**
 * The handler and options for the web-links addon in `term` (plain URLs in
 * output). Same rules as OSC 8 links: Cmd/Ctrl+click opens through
 * {@link activateTerminalLink}, hover names the modifier and remembers the
 * link for `tabId`'s context menu.
 */
export function createWebLinkCallbacks(
  term: XTerm,
  tabId?: string
): {
  activate: (event: MouseEvent, uri: string) => void;
  options: {
    hover: (event: MouseEvent, uri: string) => void;
    leave: (event: MouseEvent, uri: string) => void;
  };
} {
  return {
    activate: (event, uri) => {
      if (!isLinkOpenClick(event)) return;
      fireAndForget(activateTerminalLink(uri, uri), "open terminal web link");
    },
    options: {
      hover: (_event, uri) => showLinkHover(term, tabId, uri, uri),
      leave: () => hideLinkHover(term, tabId),
    },
  };
}
