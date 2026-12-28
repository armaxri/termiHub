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
 * Hovering a link shows its target in the terminal's shared hover tooltip
 * (#9861, `services/terminalHoverTip`), never a native title.
 *
 * A link opens only on Cmd+click (macOS) or Ctrl+click (Windows, Linux), the
 * convention of VS Code, iTerm2 and Windows Terminal (#8494): a plain click
 * keeps its terminal meaning (focus, start a selection). The hover tooltip
 * names the modifier, and the link under the pointer is remembered per tab so
 * the terminal's context menu can offer Open link and Copy link address.
 *
 * File paths (#8834, #8872): an OSC 8 `file://` link naming the tab's machine,
 * and a plain path the path link provider finds
 * ({@link import("./terminalPathLinks")}), open in termiHub's own editor at
 * their line and column (a folder in the file browser), never through the OS
 * opener. In an SSH or agent tab they are read through that session. Their
 * context-menu rows are Open file, Reveal in file browser and Copy path.
 */

import type { IBufferRange, ILinkHandler, ILinkProvider, Terminal as XTerm } from "@xterm/xterm";
import { create } from "zustand";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { isAllowedExternalUrl, safeOpenExternal } from "@/utils/safeOpenExternal";
import { isMac } from "@/utils/platform";
import {
  createPathLinkProvider,
  fileTargetFromUri,
  formatFileTarget,
  openTerminalFileTarget,
  osc8LinkAllowed,
  statPathKind,
} from "./terminalPathLinks";
import type { PathLinkContext, TerminalFileTarget } from "./terminalPathMatch";
import {
  hideTerminalHoverTip,
  showTerminalHoverTip,
  type TerminalTipAnchor,
} from "@/services/terminalHoverTip";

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

/**
 * Where a Cmd/Ctrl+click on a terminal link takes the user (#9036): a web
 * link to the browser (a `mailto:` link to the mail app), a file to
 * termiHub's editor, a folder to the File Browser sidebar.
 */
export type LinkDestination = "browser" | "mail" | "editor" | "fileBrowser";

/** The hover wording per destination. */
const DESTINATION_ACTION: Record<LinkDestination, string> = {
  browser: "open in browser",
  mail: "open in mail app",
  editor: "open in editor",
  fileBrowser: "show in file browser",
};

/**
 * The hover tooltip of a terminal link: its real target, the key that opens
 * it and where it opens (#9036), for example
 * `/src/a.ts:12 · Cmd+click to open in editor`. Without a `destination`
 * (a file link whose kind is not known yet) it only says "to open".
 */
export function linkHoverTitle(uri: string, destination?: LinkDestination): string {
  const action = destination ? DESTINATION_ACTION[destination] : "open";
  return `${uri} · ${linkOpenModifierLabel()}+click to ${action}`;
}

/**
 * Where a Cmd/Ctrl+click on a web link goes: the mail app for `mailto:`, the
 * browser for http(s); `undefined` for any other scheme, which never opens.
 */
function webLinkDestination(uri: string): LinkDestination | undefined {
  if (/^mailto:/i.test(uri)) return "mail";
  if (/^https?:/i.test(uri)) return "browser";
  return undefined;
}

/** Where a Cmd/Ctrl+click on a file link of `kind` goes; `undefined` while the kind is unknown. */
function fileLinkDestination(kind: TerminalFileTarget["kind"]): LinkDestination | undefined {
  if (kind === "dir") return "fileBrowser";
  if (kind === "file") return "editor";
  return undefined;
}

/** The link under the pointer in a terminal. */
export interface HoveredTerminalLink {
  /** Where the link really goes (the whole URL, also when it wraps). */
  uri: string;
  /** What the terminal shows for it; equals `uri` for a plain URL. */
  text: string;
  /**
   * Set when the link names a file or folder (#8834, #8872): a path in the
   * output or an OSC 8 `file://` link. The menu then offers Open file (for a
   * file), Reveal in file browser and Copy path.
   */
  file?: TerminalFileTarget;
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

/** The link whose tooltip each terminal shows, so a late stat cannot title a link left since. */
const titledLinks = new WeakMap<XTerm, HoveredTerminalLink>();

/** What shows a link's tip, so leaving a decoration never closes it (#9861). */
const LINK_TIP = "terminal-link";

/**
 * Where a link's tooltip points (#9861): the hovered row, at the pointer, so
 * it opens above the line the link is on and never over the text it names.
 * Without a laid-out screen (no size yet), the pointer itself.
 */
function linkTipAnchor(term: XTerm, event: MouseEvent | undefined): TerminalTipAnchor {
  const x = event?.clientX ?? 0;
  const y = event?.clientY ?? 0;
  const screen = term.element?.querySelector(".xterm-screen") ?? term.element;
  const rect = screen?.getBoundingClientRect();
  if (!rect || rect.height <= 0 || term.rows <= 0) return { left: x, top: y, width: 1, height: 1 };
  const cell = rect.height / term.rows;
  const row = Math.min(term.rows - 1, Math.max(0, Math.floor((y - rect.top) / cell)));
  return { left: x, top: rect.top + row * cell, width: 1, height: cell };
}

function showLinkHover(
  term: XTerm,
  tabId: string | undefined,
  link: HoveredTerminalLink,
  event?: MouseEvent
): void {
  titledLinks.set(term, link);
  if (tabId !== undefined) rememberHoveredTerminalLink(tabId, link);
  const anchor = linkTipAnchor(term, event);
  const show = (text: string) => showTerminalHoverTip(term, text, anchor, LINK_TIP);
  const file = link.file;
  if (!file) {
    show(linkHoverTitle(link.uri, webLinkDestination(link.uri)));
    return;
  }
  const shown = formatFileTarget(file);
  const known = fileLinkDestination(file.kind);
  if (known) {
    show(linkHoverTitle(shown, known));
    return;
  }
  // An OSC 8 `file://` link is not stat'ed when it is made: look first, so the
  // tooltip says whether the click opens the editor or the File Browser. Until
  // then no tooltip, rather than an earlier link's.
  hideTerminalHoverTip(term, LINK_TIP);
  void statPathKind(file.path, file.session).then((kind) => {
    if (titledLinks.get(term) !== link) return;
    show(linkHoverTitle(shown, kind === "missing" ? undefined : fileLinkDestination(kind)));
  });
}

function hideLinkHover(term: XTerm, tabId: string | undefined): void {
  titledLinks.delete(term);
  hideTerminalHoverTip(term, LINK_TIP);
  if (tabId !== undefined) hoveredLinks.delete(tabId);
}

/**
 * Open a file link in termiHub's editor (#8834), a folder link in the file
 * browser (#8872); never the OS opener.
 */
export function activateTerminalFileLink(target: TerminalFileTarget): void {
  fireAndForget(openTerminalFileTarget(target), "open terminal file link");
}

/**
 * The xterm `linkHandler` for OSC 8 links in `term`. Activation needs
 * Cmd/Ctrl+click. A web link goes through {@link activateTerminalLink}, never
 * `window.open`; a `file://` link naming this machine (#8834) opens in the
 * editor. Hover shows the real target and the modifier in the terminal's hover
 * tooltip, and remembers the link for `tabId`'s context menu.
 * `getPathContext` gives the tab's path context (`null` when its files cannot
 * be opened). Links of other schemes never reach it: {@link createOsc8LinkFilter}
 * keeps them plain text.
 */
export function createTerminalLinkHandler(
  term: XTerm,
  tabId?: string,
  getPathContext: () => PathLinkContext | null = () => null
): ILinkHandler {
  const fileTarget = (uri: string) =>
    tabId === undefined ? null : fileTargetFromUri(uri, tabId, getPathContext());
  return {
    allowNonHttpProtocols: true,
    activate: (event, uri, range) => {
      if (!isLinkOpenClick(event)) return;
      if (/^file:/i.test(uri)) {
        const target = fileTarget(uri);
        if (target) activateTerminalFileLink(target);
        return;
      }
      fireAndForget(activateTerminalLink(uri, readRangeText(term, range)), "open terminal link");
    },
    hover: (event, uri, range) => {
      const text = readRangeText(term, range);
      const target = /^file:/i.test(uri) ? fileTarget(uri) : null;
      showLinkHover(
        term,
        tabId,
        target ? { uri: target.path, text, file: target } : { uri, text },
        event
      );
    },
    leave: () => {
      hideLinkHover(term, tabId);
    },
  };
}

/**
 * An OSC 8 handler that runs before xterm's own: it swallows a link that may
 * not become one in tab `tabId` (a `file://` link from another host, a file
 * link in a tab whose files cannot be opened, any scheme but http(s) and
 * file), so its text stays plain. Returns `true` when it swallowed the
 * sequence. Closing sequences (`8;;`) always pass.
 */
export function createOsc8LinkFilter(
  tabId: string,
  getPathContext: () => PathLinkContext | null
): (data: string) => boolean {
  return (data) => {
    const sep = data.indexOf(";");
    const uri = sep === -1 ? "" : data.slice(sep + 1);
    if (uri === "") return false;
    return !osc8LinkAllowed(uri, tabId, getPathContext());
  };
}

/**
 * The xterm link provider for plain file paths in `term` (#8834). Same rules
 * as other links: Cmd/Ctrl+click opens (in the editor), hover names the
 * modifier and remembers the path for `tabId`'s context menu.
 */
export function createTerminalPathLinkProvider(
  term: XTerm,
  tabId: string,
  getPathContext: () => PathLinkContext | null
): ILinkProvider {
  return createPathLinkProvider(term, getPathContext, {
    activate: (event, target) => {
      if (!isLinkOpenClick(event)) return;
      activateTerminalFileLink(target);
    },
    hover: (event, target, text) =>
      showLinkHover(term, tabId, { uri: target.path, text, file: target }, event),
    leave: () => hideLinkHover(term, tabId),
  });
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
      hover: (event, uri) => showLinkHover(term, tabId, { uri, text: uri }, event),
      leave: () => hideLinkHover(term, tabId),
    },
  };
}
