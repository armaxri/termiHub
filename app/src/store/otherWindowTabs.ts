/**
 * The open tabs of the app's other windows (#8683).
 *
 * Each window's tabs live in its own JS context. Every window reports its
 * layout slice to the backend (`report_window_layout`, #1925), and
 * `collect_window_layouts` hands all of them back. {@link otherWindowTabPlaces}
 * turns the other windows' slices into the same {@link OpenTabPlace} rows this
 * window lists for its own tabs, so the command palette's "Open tabs" and
 * "Go to tab…" find a tab wherever it is, and a saved connection open in
 * another window goes there instead of opening a second session.
 *
 * Choosing such a tab sends a "show tab" request to its window
 * ({@link ShowTabTarget}), which {@link resolveShowTab} answers from that
 * window's live layout.
 */
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { getAllLeaves } from "@/utils/panelTree";
import { buildTabGroupsFromWorkspace } from "@/utils/workspaceLayout";
import { findSavedConnection } from "@/utils/workspaceTabKinds";
import { windowDisplayName } from "@/utils/windowPicker";
import type { ComposedLayoutState } from "./layoutBridge";
import { openSessionIn, openTabPlacesIn, type OpenTabPlace } from "./openTabPlaces";

/**
 * A tab of another window, by where it is in that window's reported layout:
 * its group, its panel (depth-first) and its place in the panel's strip. The
 * title and saved connection check the place, which may have moved since the
 * report.
 */
export interface WindowTabTarget {
  groupIndex: number;
  panelIndex: number;
  tabIndex: number;
  title: string;
  connectionId?: string;
}

/**
 * A file's editor (#9229): a local file by its path, a remote file by its path
 * and the saved connection of its session.
 */
export interface EditorFileTarget {
  filePath: string;
  isRemote: boolean;
  connectionId?: string;
}

/**
 * The tab to show: the one holding a session, the editor of a file, or one at
 * a reported place. An editor target may carry the line (1-based) to put the
 * cursor on, as a terminal path link does (#9257).
 */
export type ShowTabTarget =
  | { sessionId: string }
  | { editor: EditorFileTarget; reveal?: { line: number; col?: number } }
  | WindowTabTarget;

/**
 * Whether `tab` edits the file `target` names. A remote file matches only on
 * the same saved connection, since a path alone does not name a host.
 */
export function isEditorOfTarget(tab: TerminalTab, target: EditorFileTarget): boolean {
  const meta = tab.editorMeta;
  if (tab.contentType !== "editor" || !meta || meta.scratch) return false;
  if (meta.filePath !== target.filePath || meta.isRemote !== target.isRemote) return false;
  if (!target.isRemote) return true;
  return !!target.connectionId && meta.connectionId === target.connectionId;
}

/**
 * The editor of `target` in another window (#9229), from that window's
 * reported layout; `null` when no other window has the file open, or when a
 * remote file has no saved connection to tell its host by.
 */
export function otherWindowEditorOf(
  reports: readonly WindowLayoutReport[],
  ownLabel: string,
  connections: readonly SavedConnection[],
  defaultShell: string,
  target: EditorFileTarget
): OpenTabPlace | null {
  if (target.isRemote && !target.connectionId) return null;
  return (
    otherWindowTabPlaces(reports, ownLabel, connections, defaultShell).find((place) =>
      isEditorOfTarget(place.tab, target)
    ) ?? null
  );
}

/** The saved connection a tab was opened from, by its id or its config. */
function connectionOf(
  tab: TerminalTab,
  connections: readonly SavedConnection[]
): string | undefined {
  return tab.connectionId ?? findSavedConnection(tab, [...connections])?.id;
}

/**
 * The open tabs of every window but `ownLabel`, in window order, each named
 * with its window first: "Window 2 · Prod · Right panel". Each place's tab is
 * a stand-in built from the report the way a restore builds it; it is never
 * part of this window's store.
 */
export function otherWindowTabPlaces(
  reports: readonly WindowLayoutReport[],
  ownLabel: string,
  connections: readonly SavedConnection[],
  defaultShell: string
): OpenTabPlace[] {
  return reports
    .filter((report) => report.label !== ownLabel)
    .flatMap((report) => {
      const groups = buildTabGroupsFromWorkspace(report.tabGroups, [...connections], defaultShell);
      if (groups.length === 0) return [];
      for (const group of groups) {
        for (const leaf of getAllLeaves(group.rootPanel)) {
          for (const tab of leaf.tabs) {
            const id = connectionOf(tab, connections);
            if (id) tab.connectionId = id;
          }
        }
      }
      const name = windowDisplayName(report.label);
      const places = openTabPlacesIn({
        tabGroups: groups,
        activeTabGroupId: "",
        activePanelId: null,
        rootPanel: groups[0].rootPanel,
      });
      return places.map((place): OpenTabPlace => {
        const groupIndex = groups.findIndex((g) => g.id === place.groupId);
        const leaves = getAllLeaves(groups[groupIndex].rootPanel);
        const panelIndex = leaves.findIndex((l) => l.id === place.panelId);
        const tabIndex = leaves[panelIndex].tabs.indexOf(place.tab);
        return {
          ...place,
          where: [name, place.where].filter(Boolean).join(" · "),
          window: {
            label: report.label,
            name,
            target: {
              groupIndex,
              panelIndex,
              tabIndex,
              title: place.tab.title,
              ...(place.tab.connectionId ? { connectionId: place.tab.connectionId } : {}),
            },
          },
        };
      });
    });
}

/**
 * The tab of this window a show-tab request means, or `null` when it has none:
 * the tab holding the session; or the tab at the reported place when its title
 * and connection still match, else the matching tab nearest that place, else
 * one anywhere, else the connection's open session.
 */
export function resolveShowTab(
  layout: ComposedLayoutState,
  target: ShowTabTarget,
  connections: readonly SavedConnection[]
): string | null {
  const leavesOf = layout.tabGroups.map((g) => getAllLeaves(g.rootPanel));
  if ("sessionId" in target) {
    const tab = leavesOf
      .flat()
      .flatMap((l) => l.tabs)
      .find((t) => t.sessionId === target.sessionId);
    return tab?.id ?? null;
  }
  if ("editor" in target) {
    const tab = leavesOf
      .flat()
      .flatMap((l) => l.tabs)
      .find((t) => isEditorOfTarget(t, target.editor));
    return tab?.id ?? null;
  }
  const matches = (tab: TerminalTab) =>
    tab.title === target.title &&
    (!target.connectionId || connectionOf(tab, connections) === target.connectionId);
  const leaf = leavesOf[target.groupIndex]?.[target.panelIndex];
  if (leaf) {
    const nearest = leaf.tabs
      .map((tab, index) => ({ tab, distance: Math.abs(index - target.tabIndex) }))
      .filter(({ tab }) => matches(tab))
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest) return nearest.tab.id;
  }
  const anywhere = leavesOf
    .flat()
    .flatMap((l) => l.tabs)
    .find(matches);
  if (anywhere) return anywhere.id;
  if (!target.connectionId) return null;
  return (
    openSessionIn(openTabPlacesIn(layout), layout.activeTabGroupId, target.connectionId)?.tab.id ??
    null
  );
}
