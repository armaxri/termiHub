/**
 * Window-dimension persistence helpers (#1905, epic #1899).
 *
 * Workspace save/restore and last-session restore capture `tabGroups[]` with a
 * layout tree but historically had **no window field** — a restored layout had
 * nowhere to record "this group is in window 2". These pure helpers add that
 * dimension on top of the existing capture/restore utilities:
 *
 * - {@link stampWindowId} / {@link buildWindowsMeta} record which window owns
 *   each captured group (the **save** side).
 * - {@link planWindowRestore} partitions saved groups back into per-window
 *   restore entries (the **restore** side).
 *
 * The persisted `windowId` is a **logical grouping key**, not a runtime window
 * label: the primary window uses the {@link MAIN_WINDOW_LABEL} sentinel and its
 * groups omit the field, so a single-window save is byte-identical to the legacy
 * schema and a legacy save (no window dimension) restores entirely into the main
 * window. See
 * `docs/architecture/frontend.md#multiple-windows`.
 */

import { MAIN_WINDOW_LABEL } from "@/types/window";
import type {
  WorkspaceTabGroupDef,
  WorkspaceWindowDef,
  WorkspaceWindowGeometry,
} from "@/types/workspace";

/** One native window's captured layout slice, for assembly on save (#1925). */
export interface CapturedWindowLayout {
  /** Runtime window label (`MAIN_WINDOW_LABEL` for the primary window). */
  windowId: string;
  /** The tab groups captured from that window, in order. */
  tabGroups: WorkspaceTabGroupDef[];
  /** Where that window is and how big it is (#7057), when it could be read. */
  geometry?: WorkspaceWindowGeometry;
  /** This window had focus last (#8684). */
  focused?: boolean;
}

/** One native window's slice of a restored layout. */
export interface WindowRestorePlanEntry {
  /** Logical window id (`MAIN_WINDOW_LABEL` for the primary window). */
  windowId: string;
  /** Whether this is the primary window (reused rather than spawned on restore). */
  isMain: boolean;
  /** The tab groups assigned to this window, in their saved order. */
  tabGroups: WorkspaceTabGroupDef[];
  /** Where the window was and how big it was (#7057), when saved. */
  geometry?: WorkspaceWindowGeometry;
  /** The window had focus when the session was saved (#8684). */
  focused?: boolean;
}

/** The logical window a group is assigned to, defaulting an absent id to main. */
function groupWindowId(group: WorkspaceTabGroupDef): string {
  return group.windowId ?? MAIN_WINDOW_LABEL;
}

/**
 * Stamp a `windowId` onto each captured group so a multi-window layout records
 * which window owns it.
 *
 * The main window's id is deliberately **omitted** (left `undefined`): this
 * keeps single-window and primary-window saves identical to the legacy schema,
 * and pairs with {@link planWindowRestore} treating an absent id as the main
 * window. Any existing `windowId` is overwritten so re-capturing a group after a
 * cross-window move records its new owner.
 */
export function stampWindowId(
  groups: WorkspaceTabGroupDef[],
  windowId: string
): WorkspaceTabGroupDef[] {
  const isMain = windowId === MAIN_WINDOW_LABEL;
  return groups.map((group) => {
    if (isMain) {
      // Drop any stale windowId so a group moved back to main serializes clean.
      const { windowId: _omit, ...rest } = group;
      return rest;
    }
    return { ...group, windowId };
  });
}

/**
 * The distinct logical window ids across a set of captured groups, in a stable
 * order: the main window first, then every secondary window in first-appearance
 * order. Groups with no `windowId` count as the main window.
 */
export function collectWindowIds(groups: WorkspaceTabGroupDef[]): string[] {
  const ordered: string[] = [];
  let sawMain = false;
  for (const group of groups) {
    const id = groupWindowId(group);
    if (id === MAIN_WINDOW_LABEL) {
      sawMain = true;
      continue;
    }
    if (!ordered.includes(id)) ordered.push(id);
  }
  // Main is listed first whenever any group lives in it (or nothing is secondary).
  if (sawMain || ordered.length === 0) return [MAIN_WINDOW_LABEL, ...ordered];
  return ordered;
}

/**
 * Build the `windows[]` metadata for a captured layout, or `undefined` when the
 * layout is a single main window with no saved geometry (the legacy shape — no
 * window dimension is written).
 *
 * `extraWindowIds` records windows that own **no** tab groups (the #1902
 * empty-window state); without it an empty window would vanish because no group
 * carries its id. Empty windows are appended after the windows that do own
 * groups, in the given order.
 *
 * `geometries` holds each window's position and size by window id (#7057). A
 * single main window with a geometry is written as `[{ id: "main", geometry }]`
 * so its size and position survive a restart too.
 *
 * `focusedId` is the window that had focus (#8684); its entry is marked
 * `focused` so the restore focuses it again. A single main window needs no
 * mark: the restore focuses the main window by default.
 */
export function buildWindowsMeta(
  groups: WorkspaceTabGroupDef[],
  extraWindowIds: string[] = [],
  geometries: ReadonlyMap<string, WorkspaceWindowGeometry> = new Map(),
  focusedId?: string
): WorkspaceWindowDef[] | undefined {
  const ids = collectWindowIds(groups);
  for (const id of extraWindowIds) {
    if (id !== MAIN_WINDOW_LABEL && !ids.includes(id)) ids.push(id);
  }
  // Only main and nothing else → legacy single-window layout; omit the dimension
  // unless there is a geometry to keep.
  const onlyMain = ids.length === 1 && ids[0] === MAIN_WINDOW_LABEL;
  if (onlyMain && !geometries.has(MAIN_WINDOW_LABEL)) return undefined;
  return ids.map((id) => {
    const geometry = geometries.get(id);
    return {
      id,
      ...(geometry ? { geometry } : {}),
      ...(id === focusedId ? { focused: true } : {}),
    };
  });
}

/**
 * Whether a saved layout carries a window dimension worth acting on (more than
 * the implicit main window).
 */
export function hasWindowDimension(
  groups: WorkspaceTabGroupDef[],
  windows?: WorkspaceWindowDef[]
): boolean {
  if (windows && windows.some((w) => w.id !== MAIN_WINDOW_LABEL)) return true;
  return groups.some((g) => g.windowId != null && g.windowId !== MAIN_WINDOW_LABEL);
}

/**
 * Give the saving window the main role in the saved document when no `main`
 * window is open (#7303).
 *
 * The persisted `windowId` is a logical key and a restore always reuses the
 * primary window for the `main` entry. Once the window labelled `main` is gone
 * (closed while others stayed open, or replaced by a macOS Dock reopen), saving
 * the runtime labels as they are would leave the document without a main entry:
 * the next start would show an empty primary window and spawn every saved
 * window beside it. So the saving window (`ownWindowId`) is recorded as main
 * and listed first. With a `main` slice present the layouts are returned as is.
 */
export function promoteSaverToMain(
  layouts: CapturedWindowLayout[],
  ownWindowId: string
): CapturedWindowLayout[] {
  if (layouts.some((l) => l.windowId === MAIN_WINDOW_LABEL)) return layouts;
  const own = layouts.find((l) => l.windowId === ownWindowId);
  if (!own) return layouts;
  return [
    { ...own, windowId: MAIN_WINDOW_LABEL },
    ...layouts.filter((l) => l.windowId !== ownWindowId),
  ];
}

/**
 * Assemble every open window's captured layout slice into the single windowed
 * document persisted to a workspace / last session (#1925).
 *
 * Each slice's groups are stamped with its window's logical id (the main
 * window's id is omitted, keeping a single-window save byte-identical to the
 * legacy schema), then concatenated in the given order — which the backend
 * authority returns main-window-first. A window that reports **no** groups is
 * still recorded in `windows[]` (an empty secondary window, #1902), so the
 * empty-window state round-trips. When only the main window is present with no
 * secondary windows, `windows` is `undefined` (the legacy shape).
 */
export function assembleWindowedGroups(layouts: CapturedWindowLayout[]): {
  tabGroups: WorkspaceTabGroupDef[];
  windows: WorkspaceWindowDef[] | undefined;
} {
  const stampedGroups: WorkspaceTabGroupDef[] = [];
  const emptyWindowIds: string[] = [];
  const geometries = new Map<string, WorkspaceWindowGeometry>();
  let focusedId: string | undefined;
  for (const layout of layouts) {
    if (layout.geometry) geometries.set(layout.windowId, layout.geometry);
    if (layout.focused) focusedId = layout.windowId;
    const stamped = stampWindowId(layout.tabGroups, layout.windowId);
    stampedGroups.push(...stamped);
    // A secondary window that owns no groups would otherwise vanish (no group
    // carries its id), so record it as an explicit empty window.
    if (stamped.length === 0 && layout.windowId !== MAIN_WINDOW_LABEL) {
      emptyWindowIds.push(layout.windowId);
    }
  }
  return {
    tabGroups: stampedGroups,
    windows: buildWindowsMeta(stampedGroups, emptyWindowIds, geometries, focusedId),
  };
}

/**
 * Partition saved tab groups into per-window restore entries so the restore
 * lifecycle can recreate the saved windows and re-parent each group into its
 * window.
 *
 * Ordering: the main window is always first; secondary windows follow the
 * explicit `windows[]` order when present, then any window seen only on a group
 * (not in `windows[]`) in first-appearance order. An entry from `windows[]` that
 * owns no groups is preserved as an **empty** window so the #1902 empty-window
 * state round-trips. A layout with no window dimension yields a single main
 * entry holding every group — the legacy/back-compat path.
 */
export function planWindowRestore(
  groups: WorkspaceTabGroupDef[],
  windows?: WorkspaceWindowDef[]
): WindowRestorePlanEntry[] {
  // Group the saved tab groups by their logical window id.
  const byWindow = new Map<string, WorkspaceTabGroupDef[]>();
  for (const group of groups) {
    const id = groupWindowId(group);
    const bucket = byWindow.get(id);
    if (bucket) bucket.push(group);
    else byWindow.set(id, [group]);
  }

  // Establish the window order: main first, then declared windows, then any
  // window that only appears on a group.
  const order: string[] = [MAIN_WINDOW_LABEL];
  const pushUnique = (id: string) => {
    if (!order.includes(id)) order.push(id);
  };
  if (windows) {
    for (const w of windows) pushUnique(w.id);
  }
  for (const id of byWindow.keys()) pushUnique(id);

  return order.map((windowId) => {
    const saved = windows?.find((w) => w.id === windowId);
    return {
      windowId,
      isMain: windowId === MAIN_WINDOW_LABEL,
      tabGroups: byWindow.get(windowId) ?? [],
      ...(saved?.geometry ? { geometry: saved.geometry } : {}),
      ...(saved?.focused ? { focused: true } : {}),
    };
  });
}

/**
 * The logical id of the window a restore focuses once every window is open
 * (#8684): the one saved as focused, else the main window. A session saved
 * before the focus was recorded has no focused window, so it gets the main
 * window.
 */
export function restoreFocusWindowId(plan: WindowRestorePlanEntry[]): string {
  return plan.find((entry) => entry.focused)?.windowId ?? MAIN_WINDOW_LABEL;
}
