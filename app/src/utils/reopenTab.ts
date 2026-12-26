import { toast } from "@/components/ui";
import type { ConnectionConfig, ReopenTabOrigin, ReopenTabPayload } from "@/types/terminal";
import {
  isUnreopenable,
  setReopenClosedTabHandler,
  takeClosedTabs,
  takeLastClosedTab,
} from "@/utils/closedTabStack";
import { findLeaf, findLeafByTab, getAllLeaves } from "@/utils/panelTree";

export { reopenPayloadForTab } from "@/utils/closedTabStack";
import { getComposedLayout, useAppStore } from "@/store/appStore";

/**
 * The config a reopened tab starts with (#6161): the closed tab's, without the
 * command it ran at its start. Reopening a tab is not opening the connection
 * again, so it runs nothing by itself (#6065).
 */
export function reopenConfig(config: ConnectionConfig): ConnectionConfig {
  const inner = config.config as Record<string, unknown> | undefined;
  if (!inner || !("initialCommand" in inner)) return config;
  const { initialCommand: _dropped, ...rest } = inner;
  return { ...config, config: rest } as ConnectionConfig;
}

/** Why a closed tab did not come back (#9149): its kind cannot be opened again. */
export function cannotReopenMessage(title: string): string {
  return `“${title}” can't be reopened`;
}

/**
 * Reopen the newest closed tab (#6161); `false` when there is none. When the
 * newest is a tab that cannot come back (#9149), it says so instead of
 * reopening an older tab; the next Reopen takes the one before.
 */
export function reopenLastClosedTab(): boolean {
  const entry = takeLastClosedTab();
  if (!entry) return false;
  if (isUnreopenable(entry)) {
    // toast-policy: explains-outcome — the key reopened nothing, and says why
    toast.info(cannotReopenMessage(entry.title), { testId: "reopen-tab-unavailable" });
    return false;
  }
  reopenAll([entry]);
  return true;
}

// The tab menu offers it without importing the store (#9149).
setReopenClosedTabHandler(() => void reopenLastClosedTab());

/**
 * The one id every "Closed … / Reopen" toast shares (#5828), so closing several
 * tabs updates a single toast in place instead of stacking one per tab.
 */
export const REOPEN_TOAST_ID = "th-reopen-closed-tabs";

/**
 * How long the reopen toast stays up (#5828). Every close made while it is
 * still on offer joins it (#5919), and replacing it restarts its timer, so the
 * undo stays reachable for this long after the last close. Once it is gone,
 * the next close starts a fresh toast for just that tab. It is the shortest
 * lifetime of any toast with a button, `MIN_ACTION_TOAST_MS` (#6904).
 */
export const REOPEN_COALESCE_MS = 10_000;

/** At most this many tab titles are listed under a multi-tab toast. */
const MAX_LISTED_TITLES = 3;

/** The tabs the reopen toast on screen would restore, oldest close first. */
let closedBatch: readonly ReopenTabPayload[] = [];

/** Forget the pending batch (tests, and after Reopen). */
export function resetReopenToastBatch(): void {
  closedBatch = [];
}

/** The toast title for `closed`: the tab's name for one, a count for several. */
export function reopenToastMessage(closed: readonly ReopenTabPayload[]): string {
  if (closed.length === 1) return `Closed “${closed[0].title}”`;
  return `Closed ${closed.length} tabs`;
}

/**
 * The closed tabs' titles, told apart (#6693): a title already listed earlier
 * in the batch gets its place in it, "zsh, zsh (tab 2)", the order in which
 * "Reopen all" brings them back. Two tabs that read the same otherwise look
 * like one listed twice.
 */
export function distinctTabTitles(titles: readonly string[]): string[] {
  const seen = new Set<string>();
  return titles.map((title, i) => {
    if (!seen.has(title)) {
      seen.add(title);
      return title;
    }
    return `${title} (tab ${i + 1})`;
  });
}

/** The secondary line naming the closed tabs, `undefined` for a single tab. */
export function reopenToastDescription(closed: readonly ReopenTabPayload[]): string | undefined {
  if (closed.length < 2) return undefined;
  const listed = distinctTabTitles(closed.map((p) => p.title)).slice(0, MAX_LISTED_TITLES);
  const more = closed.length - listed.length;
  return more > 0 ? `${listed.join(", ")} +${more} more` : listed.join(", ");
}

/** A reopened tab, and whether it went back into the panel it closed from. */
interface Reopened {
  id: string;
  payload: ReopenTabPayload;
  home: boolean;
}

/**
 * The panel a closed tab goes back to (#9149): the one it closed from while it
 * still exists, its tab group brought to the front; `undefined` otherwise.
 */
function originPanel(origin: ReopenTabOrigin | undefined): string | undefined {
  if (!origin) return undefined;
  const state = useAppStore.getState();
  const layout = getComposedLayout(state);
  if (findLeaf(layout.rootPanel, origin.panelId)) return origin.panelId;
  const group = layout.tabGroups.find(
    (g) => g.id === origin.tabGroupId && g.id !== layout.activeTabGroupId
  );
  if (!group || !findLeaf(group.rootPanel, origin.panelId)) return undefined;
  state.setActiveTabGroup(group.id);
  return origin.panelId;
}

/** The open Settings tab's id, if any: Settings is one tab. */
function openSettingsTabId(): string | undefined {
  const { rootPanel } = getComposedLayout(useAppStore.getState());
  for (const leaf of getAllLeaves(rootPanel)) {
    const tab = leaf.tabs.find((t) => t.contentType === "settings");
    if (tab) return tab.id;
  }
  return undefined;
}

/** Open `payload`'s tab again, in its own panel when that still exists. */
function reopenOne(payload: ReopenTabPayload): Reopened | null {
  const panelId = originPanel(payload.origin);
  const state = useAppStore.getState();
  if (payload.tab?.contentType === "settings" && openSettingsTabId()) {
    state.openSettingsTab();
    return null;
  }
  if (payload.tab) {
    const id = state.openReopenedTab(payload.tab, panelId);
    if (!id) return null;
    if (payload.color) state.setTabColor(id, payload.color);
    return { id, payload, home: !!panelId };
  }
  const id = state.addTab(payload.title, payload.connectionType, reopenConfig(payload.config), {
    contentType: "terminal",
    ...(panelId ? { panelId } : {}),
    ...(payload.color ? { terminalOptions: { color: payload.color } } : {}),
  });
  return { id, payload, home: !!panelId };
}

/** Pin a reopened tab again and move it back to its place in its panel (#9149). */
function restorePlace({ id, payload, home }: Reopened): void {
  const state = useAppStore.getState();
  if (payload.pinned) state.setTabPinned(id, true);
  if (!home || !payload.origin) return;
  const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, id);
  if (!leaf) return;
  const from = leaf.tabs.findIndex((t) => t.id === id);
  const to = Math.min(payload.origin.index, leaf.tabs.length - 1);
  if (from !== to) useAppStore.getState().reorderTabs(leaf.id, from, to);
}

/**
 * Open a fresh tab for each of `closed`, in the order they were closed. Each
 * returns to the panel, place, colour and pin it had (#9149), as the close
 * recorded them; the places are restored newest close first, which undoes
 * the closes in turn.
 */
function reopenAll(closed: readonly ReopenTabPayload[]): void {
  // The shortcut does not reopen them again (#6161); what their close
  // recorded (place, colour, pin) is used for the toast's Reopen too.
  const recorded = takeClosedTabs(closed.map((p) => p.closedTabId));
  const reopened: Reopened[] = [];
  for (const payload of closed) {
    const full = (payload.closedTabId && recorded.get(payload.closedTabId)) || payload;
    const tab = reopenOne(full);
    if (tab) reopened.push(tab);
  }
  for (const tab of [...reopened].reverse()) restorePlace(tab);
}

/**
 * Take the closed tabs titled `title` out of the reopen toast (#8116): a
 * canceled connect to that connection offers Retry, which starts it again just
 * as Reopen would, so one cancel shows one toast. The toast stays for the
 * other closed tabs and goes when none is left, also while a dialog hides it.
 * The "Reopen closed tab" shortcut keeps them.
 */
export function withdrawReopenOffer(title: string): void {
  if (!toast.isActive(REOPEN_TOAST_ID)) return;
  const rest = closedBatch.filter((p) => p.title !== title);
  if (rest.length === closedBatch.length) return;
  closedBatch = [];
  if (rest.length === 0) {
    toast.dismiss(REOPEN_TOAST_ID);
    return;
  }
  for (const payload of rest) showReopenToast(payload);
}

/**
 * Show an undo toast for a closed tab, with a Reopen action that opens a fresh
 * tab from the saved connection config. No-op when `payload` is null (nothing
 * reconnectable to offer). Like every undo offer it uses the neutral info
 * style (#5956): closing a tab is not a success to confirm.
 *
 * Closes made while the toast is still on offer share it (#5828, #5919): it
 * is replaced in place and reads "Closed 3 tabs" over the first three names
 * (then "+N more"), and its "Reopen all"
 * restores every one of them, in the order they were closed. A
 * dialog opening hides the toast and it comes back when the dialog closes
 * (#5914), so the undo is never lost to an unrelated dialog.
 */
export function showReopenToast(payload: ReopenTabPayload | null): void {
  if (!payload) return;
  // A close joins the toast while it is still on offer, however long after the
  // last close (#5919): hidden behind a slow confirm dialog (#5914) or paused
  // under the pointer, it outlives its 6 s, and replacing it with a fresh one
  // would lose the earlier tabs' undo. Once it is gone (timed out, dismissed,
  // its Reopen pressed), the next close starts afresh.
  if (!toast.isActive(REOPEN_TOAST_ID)) closedBatch = [];
  const closed = [...closedBatch, payload];
  closedBatch = closed;
  // toast-policy: undo — offers Reopen for the tabs just closed
  toast.info(reopenToastMessage(closed), {
    id: REOPEN_TOAST_ID,
    description: reopenToastDescription(closed),
    duration: REOPEN_COALESCE_MS,
    testId: "reopen-tab-toast",
    action: {
      label: closed.length === 1 ? "Reopen" : "Reopen all",
      testId: "reopen-tab-toast-action",
      // Bound to its window: Recent notifications says when it has passed (#9109).
      expires: true,
      onClick: () => {
        // Only this toast's tabs: a later close starts a new batch.
        if (closedBatch === closed) resetReopenToastBatch();
        reopenAll(closed);
      },
    },
  });
}
