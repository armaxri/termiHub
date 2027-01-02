/**
 * `layoutSelectors` — the single region-derived read surface for the layout
 * structure (`rootPanel` / `tabGroups` / `activePanelId` / `activeTabGroupId`).
 *
 * Since #2562 the four fields no longer exist on `appStore`; the rich layout is
 * composed on demand from the raw `layout@<clientId>` view + `tabContent` +
 * `layoutSplitMarks` via {@link import("./appStore").getComposedLayout}, which
 * memoizes on those inputs' identities so an unrelated store change never
 * re-renders these consumers. Every component / hook / util reads through the
 * accessors here (PR-A funnelled the ~19 call sites; PR-B deleted the fields).
 */

import { getComposedLayout, useAppStore, type AppState } from "@/store/appStore";
import { useLayoutRenderTree } from "@/store/useLayoutRenderTree";
import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import { findLeafByTab, getAllLeaves, isWindowEmpty } from "@/utils/panelTree";

/** The minimal slice of `appStore` state these selectors read: the raw region
 * view + the by-id content + the relocated split marks (#2562). The rich layout
 * is composed from it via {@link getComposedLayout}. Kept explicit so the
 * state-in helpers can be called against `useAppStore.getState()` (effects /
 * handlers) and inside reactive `useAppStore((s) => …)` selectors alike. */
export type LayoutStateSlice = Pick<AppState, "layoutView" | "tabContent" | "layoutSplitMarks">;

// Re-export so callers have a single import surface for the layout render tree.
export { useLayoutRenderTree };

// ── Reactive hooks (component render reads) ────────────────────────────────────
//
// Each selector reads the memoized composition (`getComposedLayout`), whose result
// is a stable reference while the underlying `layoutView` / `tabContent` /
// `layoutSplitMarks` are unchanged — so an unrelated store change never re-renders
// these consumers.

/** The active tab group's tab groups list (region-derived). */
export function useLayoutTabGroups(): TabGroup[] {
  return useAppStore((s) => getComposedLayout(s).tabGroups);
}

/** The id of the active tab group (region-derived). */
export function useActiveTabGroupId(): string {
  return useAppStore((s) => getComposedLayout(s).activeTabGroupId);
}

/** The id of the focused panel in the active group, or null (region-derived). */
export function useActivePanelId(): string | null {
  return useAppStore((s) => getComposedLayout(s).activePanelId);
}

/**
 * Whether this window holds zero tabs across every tab group (#1902), so the
 * main area shows the empty-window state. The sidebar's first-run card reads
 * it to leave the one primary button to that state (#6578).
 */
export function useWindowEmpty(): boolean {
  const rootPanel = useLayoutRenderTree();
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  return isWindowEmpty(rootPanel, tabGroups, activeTabGroupId);
}

// ── Non-reactive accessors (getState reads in effects / handlers / services) ──

/** The active group's render tree, read once (non-reactive). */
export function getLayoutRenderTree(): PanelNode {
  return getComposedLayout(useAppStore.getState()).rootPanel;
}

/** The tab groups list, read once (non-reactive). */
export function getLayoutTabGroups(): TabGroup[] {
  return getComposedLayout(useAppStore.getState()).tabGroups;
}

/** The active tab group id, read once (non-reactive). */
export function getActiveTabGroupId(): string {
  return getComposedLayout(useAppStore.getState()).activeTabGroupId;
}

/** The focused panel id, read once (non-reactive). */
export function getActivePanelId(): string | null {
  return getComposedLayout(useAppStore.getState()).activePanelId;
}

// ── Derived helpers (funnel the recurring group-tree / all-tabs idioms) ────────

/**
 * The render tree for `group`: the active group is served the live `activeTree`
 * (always up to date), every other group its own `rootPanel`. Pure — pass the
 * current active tree + active group id. (Post-#2562 the composed active group's
 * entry already equals `activeTree`, so this is an identity for it, but the shape
 * is kept for callers that pass a group list + a separately-held active tree.)
 */
export function groupRenderTree(
  group: TabGroup,
  activeTree: PanelNode,
  activeGroupId: string
): PanelNode {
  return group.id === activeGroupId ? activeTree : group.rootPanel;
}

/** {@link groupRenderTree} over every group of a state slice (state-in). */
export function groupRenderTreesOf(s: LayoutStateSlice): PanelNode[] {
  const c = getComposedLayout(s);
  return c.tabGroups.map((g) => groupRenderTree(g, c.rootPanel, c.activeTabGroupId));
}

/** The tabs of the active group's render tree (state-in — usable inside a
 * reactive `useAppStore((s) => …)` selector). */
export function activeTreeTabs(s: LayoutStateSlice): TerminalTab[] {
  return getAllLeaves(getComposedLayout(s).rootPanel).flatMap((l) => l.tabs);
}

/**
 * Whether `tabId` sits in a split pane of the active group that is not the
 * active pane (state-in). Focus entering a pane makes it the active one
 * (#10044), so a terminal shown there must not take focus on its own: a
 * restored workspace would otherwise hand focus to whichever pane's terminal
 * mounted first, not to the pane saved as focused (#7057). False for a single
 * pane, a tab of another group, or a tab not in the layout.
 */
export function isTabInBackgroundPane(s: LayoutStateSlice, tabId: string): boolean {
  const c = getComposedLayout(s);
  if (c.rootPanel.type === "leaf") return false;
  const leaf = findLeafByTab(c.rootPanel, tabId);
  return leaf !== null && leaf.id !== c.activePanelId;
}

/**
 * Every tab reachable across **every** group's composed tree. The title-resolution
 * `.find()` sites use this union so they match a tab mid-transition. Non-reactive.
 */
export function getAllTabsAcrossGroupTrees(): TerminalTab[] {
  const c = getComposedLayout(useAppStore.getState());
  return c.tabGroups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((l) => l.tabs));
}

/** The ids of every tab open in this window, to re-check after an await (#6804). Non-reactive. */
export function openTabIds(): Set<string> {
  return new Set(getAllTabsAcrossGroupTrees().map((t) => t.id));
}
