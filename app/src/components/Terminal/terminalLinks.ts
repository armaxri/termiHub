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
 */

import type { IBufferRange, ILinkHandler, Terminal as XTerm } from "@xterm/xterm";
import { create } from "zustand";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { isAllowedExternalUrl, safeOpenExternal } from "@/utils/safeOpenExternal";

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

/**
 * The xterm `linkHandler` for OSC 8 links in `term`. Activation goes through
 * {@link activateTerminalLink}, never `window.open`. Hover sets the terminal's
 * tooltip to the real target. Only http(s) links reach it.
 */
export function createTerminalLinkHandler(term: XTerm): ILinkHandler {
  return {
    allowNonHttpProtocols: false,
    activate: (_event, uri, range) => {
      fireAndForget(activateTerminalLink(uri, readRangeText(term, range)), "open terminal link");
    },
    hover: (_event, uri) => {
      if (term.element) term.element.title = uri;
    },
    leave: () => {
      if (term.element) term.element.removeAttribute("title");
    },
  };
}
