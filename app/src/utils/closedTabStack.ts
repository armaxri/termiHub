/**
 * The tabs that can be reopened (#6161): each closed tab — by its X, a
 * shortcut, Close others, a panel or a tab group close — newest last, up to
 * {@link CLOSED_TAB_LIMIT}. "Reopen closed tab" takes the newest; the undo
 * toast's Reopen takes its own tabs out, so neither reopens a tab twice.
 *
 * Every tab kind that can be opened again from its definition is kept
 * (#9149): terminals, file editors (by path and connection, never an unsaved
 * buffer), file browsers, remote desktops, network tools, transfer views,
 * Settings and the log viewer. Each keeps where it was (panel, place, tab
 * group), its colour and its pin. A tab that cannot come back leaves a marker
 * instead, so Reopen says it cannot rather than reopening an older tab.
 */
import { useSyncExternalStore } from "react";
import type {
  BackgroundSessionRef,
  EditorTabMeta,
  PanelNode,
  ReopenTabOrigin,
  ReopenTabPayload,
  ReopenableTab,
  TerminalTab,
} from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";

/** How many closed tabs are remembered. */
export const CLOSED_TAB_LIMIT = 20;

/** A closed tab that cannot come back (#9149): Reopen names it instead. */
export interface UnreopenableClosedTab {
  title: string;
  unreopenable: true;
  /** Why it cannot come back (#10178), from {@link cannotReopenReason}. */
  why?: string;
}

/** One remembered close. */
export type ClosedTabEntry = ReopenTabPayload | UnreopenableClosedTab;

/** Whether `entry` is a marker for a tab that cannot come back. */
export function isUnreopenable(entry: ClosedTabEntry): entry is UnreopenableClosedTab {
  return "unreopenable" in entry;
}

/**
 * What Reopen reads for a close (#9149, #10159): "Reopen “build”", naming the
 * tab that comes back. The empty panel's button, the tab menu's row and the
 * palette row all use it.
 */
export function reopenTabLabel(title: string): string {
  return `Reopen “${title}”`;
}

/**
 * Why a closed tab did not come back (#9149): its kind cannot be opened again.
 * With `why` (#10178) it says the reason too: "“Output” can't be reopened: it
 * had no file to open again".
 */
export function cannotReopenMessage(title: string, why?: string): string {
  return why ? `“${title}” can't be reopened: ${why}` : `“${title}” can't be reopened`;
}

/**
 * Why a closed tab of `tab`'s kind cannot come back (#10178): a scratch buffer
 * or unsaved editor had no file, a remote file's session is gone, and any
 * other kind holds nothing to open again.
 */
export function cannotReopenReason(tab: ClosedTabSource): string {
  if (tab.contentType === "editor") {
    const meta = tab.editorMeta;
    if (meta?.filePath && meta.isRemote && !meta.scratch) {
      return "the session its file came from is gone";
    }
    return "it had no file to open again";
  }
  return "it holds nothing to open again";
}

/** Why a closed background session's tab did not come back (#10158): the session stopped. */
export function backgroundSessionEndedMessage(title: string): string {
  return `“${title}” is no longer running`;
}

/** Whether a background session still runs; set by `reopenTab`, which reads the store. */
let backgroundSessionRuns: (session: BackgroundSessionRef) => boolean = () => true;

/**
 * Set how {@link reopenUnavailableReason} tells whether a background session
 * still runs (#10158), so this module reads no store.
 */
export function setBackgroundSessionCheck(check: (session: BackgroundSessionRef) => boolean): void {
  backgroundSessionRuns = check;
}

/**
 * Why Reopen cannot bring `entry` back (#10159): "“x” can't be reopened: <why>"
 * for a marker (#10178), "“x” is no longer running" for a background session's tab whose
 * session stopped (#10158), `null` for a tab that comes back or for no close
 * at all. Every entry point greys itself with it instead of offering a click
 * that only says so.
 */
export function reopenUnavailableReason(entry: ClosedTabEntry | null): string | null {
  if (!entry) return null;
  if (isUnreopenable(entry)) return cannotReopenMessage(entry.title, entry.why);
  if (entry.background && !backgroundSessionRuns(entry.background)) {
    return backgroundSessionEndedMessage(entry.title);
  }
  return null;
}

let stack: readonly ClosedTabEntry[] = [];
const listeners = new Set<() => void>();

function commit(next: readonly ClosedTabEntry[]): void {
  stack = next;
  for (const listener of listeners) listener();
}

/**
 * Remember a close. A marker for a tab that cannot come back stands only on
 * top: the next close replaces it, so it never hides the tabs below for long.
 */
function push(entry: ClosedTabEntry): void {
  const kept = stack.filter((e) => !isUnreopenable(e));
  commit([...kept, entry].slice(-CLOSED_TAB_LIMIT));
}

/** Remember a closed tab; the oldest falls off past the limit. */
export function recordClosedTab(payload: ReopenTabPayload | null): void {
  if (!payload) return;
  push(payload);
}

/**
 * Remember the close of `tab` (#9149): what reopens it, or a marker when its
 * kind cannot come back. A background session's tab reattaches (#10158). A
 * tab whose close undoes nothing (one still waiting for its confirmation)
 * leaves nothing.
 */
export function recordTabClose(
  tab: ClosedTabSource,
  place: { origin?: ReopenTabOrigin; color?: string } = {}
): void {
  const payload = reopenPayloadForTab(tab, place);
  if (payload) {
    push(payload);
    return;
  }
  if (cannotReopen(tab)) {
    push({ title: tab.title, unreopenable: true, why: cannotReopenReason(tab) });
  }
}

/** Whether there is a close to answer: a tab to reopen, or one that cannot be. */
export function hasClosedTab(): boolean {
  return stack.length > 0;
}

/** The newest close, without taking it, or `null`. */
export function peekClosedTab(): ClosedTabEntry | null {
  return stack[stack.length - 1] ?? null;
}

/** Take the newest close, or `null`. */
export function takeLastClosedTab(): ClosedTabEntry | null {
  const last = stack[stack.length - 1] ?? null;
  if (last) commit(stack.slice(0, -1));
  return last;
}

/**
 * Take the remembered closes of these ids out (reopened another way), and
 * return them by id: the toast's Reopen restores the place they recorded.
 */
export function takeClosedTabs(
  tabIds: readonly (string | undefined)[]
): Map<string, ReopenTabPayload> {
  const ids = new Set(tabIds.filter((id): id is string => !!id));
  const taken = new Map<string, ReopenTabPayload>();
  if (ids.size === 0) return taken;
  const rest: ClosedTabEntry[] = [];
  for (const entry of stack) {
    if (!isUnreopenable(entry) && entry.closedTabId && ids.has(entry.closedTabId)) {
      taken.set(entry.closedTabId, entry);
    } else {
      rest.push(entry);
    }
  }
  if (taken.size > 0) commit(rest);
  return taken;
}

/** Forget the closed tabs with these ids (reopened another way). */
export function forgetClosedTabs(tabIds: readonly (string | undefined)[]): void {
  takeClosedTabs(tabIds);
}

/** What "Reopen closed tab" runs; set by `reopenTab` when it loads. */
let reopenHandler: (() => void) | null = null;

/**
 * Set what {@link reopenClosedTab} runs (#9149). `reopenTab` registers its
 * reopen here, so a menu can offer it without importing the store.
 */
export function setReopenClosedTabHandler(handler: (() => void) | null): void {
  reopenHandler = handler;
}

/** Run "Reopen closed tab", as its shortcut does (#9149). */
export function reopenClosedTab(): void {
  reopenHandler?.();
}

/** Forget every closed tab (tests). */
export function resetClosedTabs(): void {
  commit([]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The newest close, kept current as tabs close and reopen (#9149). */
export function useNewestClosedTab(): ClosedTabEntry | null {
  const entries = useSyncExternalStore(subscribe, () => stack);
  return entries[entries.length - 1] ?? null;
}

/**
 * Where tab `tabId` sits in `root` (#9149): its panel and place there, with
 * the tab group given, and its colour from `tabColors`. `undefined` when the
 * tab is not in `root`.
 */
export function closedTabPlace(
  root: PanelNode,
  tabId: string,
  tabColors: Readonly<Record<string, string>>,
  tabGroupId?: string | null
): { origin?: ReopenTabOrigin; color?: string } {
  const color = tabColors[tabId];
  for (const leaf of getAllLeaves(root)) {
    const index = leaf.tabs.findIndex((t) => t.id === tabId);
    if (index < 0) continue;
    return {
      origin: { panelId: leaf.id, index, ...(tabGroupId ? { tabGroupId } : {}) },
      ...(color ? { color } : {}),
    };
  }
  return color ? { color } : {};
}

/** The fields of a live tab a close reads. */
export type ClosedTabSource = Pick<
  TerminalTab,
  "title" | "connectionType" | "config" | "contentType" | "persistentConnectionId"
> &
  Partial<
    Pick<
      TerminalTab,
      | "id"
      | "pendingImportedConnection"
      | "connectionId"
      | "pinned"
      | "editorMeta"
      | "networkDiagnosticMeta"
      | "transferViewMeta"
    >
  >;

/** Kinds opened again from a connection; they connect once shown. */
const CONNECTION_KINDS: ReadonlySet<string> = new Set(["remote-desktop", "file-browser"]);

/** Kinds that hold nothing of their own: one opens again as it was. */
const PLAIN_KINDS: ReadonlySet<string> = new Set(["settings", "log-viewer"]);

/** Whether `tab` is a kind or state that cannot be opened again (#9149). */
function cannotReopen(tab: ClosedTabSource): boolean {
  if (tab.contentType === "terminal") return false;
  if (CONNECTION_KINDS.has(tab.contentType)) return false;
  return reopenableTab(tab) === null;
}

/** What reopens an editor: its file, never its buffer; `null` for a scratch buffer. */
function reopenableEditorMeta(meta: EditorTabMeta | undefined): EditorTabMeta | null {
  if (!meta || meta.scratch || !meta.filePath) return null;
  if (!meta.isRemote) {
    return {
      filePath: meta.filePath,
      isRemote: false,
      ...(meta.permissions !== undefined ? { permissions: meta.permissions } : {}),
    };
  }
  // A remote file of a saved connection opens again by that connection, as a
  // restart does (#7070); otherwise on the session it was read from.
  if (meta.connectionId) {
    return { filePath: meta.filePath, isRemote: true, connectionId: meta.connectionId };
  }
  if (!meta.sessionBrowser) return null;
  return {
    filePath: meta.filePath,
    isRemote: true,
    sessionBrowser: meta.sessionBrowser,
    ...(meta.sessionKey ? { sessionKey: meta.sessionKey } : {}),
    ...(meta.permissions !== undefined ? { permissions: meta.permissions } : {}),
  };
}

/** The non-terminal tab to open again, or `null` when its kind cannot come back. */
function reopenableTab(tab: ClosedTabSource): ReopenableTab | null {
  const base = {
    sessionId: null,
    title: tab.title,
    connectionType: tab.connectionType,
    contentType: tab.contentType,
    config: tab.config,
  };
  if (CONNECTION_KINDS.has(tab.contentType)) {
    if (tab.pendingImportedConnection) return null;
    return {
      ...base,
      ...(tab.connectionId ? { connectionId: tab.connectionId } : {}),
      connectOnShow: true,
    };
  }
  if (PLAIN_KINDS.has(tab.contentType)) return base;
  if (tab.contentType === "editor") {
    const editorMeta = reopenableEditorMeta(tab.editorMeta);
    return editorMeta ? { ...base, editorMeta } : null;
  }
  if (tab.contentType === "network-diagnostic") {
    const meta = tab.networkDiagnosticMeta;
    if (!meta) return null;
    const { hasRun: _hasRun, edited: _edited, ...definition } = meta;
    return { ...base, networkDiagnosticMeta: definition };
  }
  if (tab.contentType === "transfer-view") {
    return tab.transferViewMeta ? { ...base, transferViewMeta: tab.transferViewMeta } : null;
  }
  return null;
}

/**
 * The background session `tab` is attached to (#10158), or `undefined`. An
 * agent's session is keyed `<agentId>:<definitionId>`; the tab's config names
 * the agent.
 */
function backgroundSessionOf(tab: ClosedTabSource): BackgroundSessionRef | undefined {
  const connectionId = tab.persistentConnectionId;
  if (!connectionId) return undefined;
  const inner = tab.config?.config as Record<string, unknown> | undefined;
  const agentId = tab.config?.type === "remote-session" ? inner?.agentId : undefined;
  if (typeof agentId === "string" && connectionId.startsWith(`${agentId}:`)) {
    return { connectionId, agentId, definitionId: connectionId.slice(agentId.length + 1) };
  }
  return { connectionId };
}

/**
 * Build the {@link ReopenTabPayload} for a tab, or `null` when the tab cannot be
 * meaningfully reopened: a kind that cannot be opened again from its
 * definition (#9149). A tab attached to a background session carries that
 * session (#10158): closing it only detached, so reopening attaches a tab to
 * the same session again. `place` is where it was and its colour, restored
 * on reopen.
 */
export function reopenPayloadForTab(
  tab: ClosedTabSource,
  place: { origin?: ReopenTabOrigin; color?: string } = {}
): ReopenTabPayload | null {
  const background = backgroundSessionOf(tab);
  // A tab that waited for its connection to be confirmed never ran it here:
  // reopening must not connect it unasked (#6065).
  if (tab.pendingImportedConnection) return null;
  let reopened: ReopenableTab | undefined;
  if (tab.contentType !== "terminal") {
    const built = reopenableTab(tab);
    if (!built) return null;
    reopened = built;
  }
  return {
    title: tab.title,
    connectionType: tab.connectionType,
    config: tab.config,
    ...(tab.id ? { closedTabId: tab.id } : {}),
    ...(reopened ? { tab: reopened } : {}),
    ...(place.origin ? { origin: place.origin } : {}),
    ...(place.color ? { color: place.color } : {}),
    ...(tab.pinned ? { pinned: true } : {}),
    ...(background ? { background } : {}),
  };
}
