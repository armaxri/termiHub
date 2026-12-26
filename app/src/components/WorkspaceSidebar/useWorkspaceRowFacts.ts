import { useEffect, useMemo, useState } from "react";
import { loadWorkspace } from "@/services/workspaceApi";
import { countHeldImports } from "@/services/workspaceImportTrust";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import type { WorkspaceSummary, WorkspaceTabGroupDef } from "@/types/workspace";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";

/** How many held imported items each workspace still carries, by id. */
export type HeldImportCounts = Readonly<Record<string, number>>;

/**
 * Why a workspace would open nothing (#9277): it has no tabs, or every tab
 * opens a saved connection that was deleted.
 */
export type OpensNothing = "empty" | "deleted";

/** Which listed workspaces would open nothing, by id; the rest are left out. */
export type OpensNothingMap = Readonly<Record<string, OpensNothing>>;

/** What the sidebar reads from each listed workspace's saved layout. */
export interface WorkspaceRowFacts {
  /** Held imported items (#8545), by workspace id; only those above zero. */
  held: HeldImportCounts;
  /** The workspaces that would open nothing (#9277). */
  opensNothing: OpensNothingMap;
}

const NONE: HeldImportCounts = {};
const NOTHING: OpensNothingMap = {};

/**
 * Each tab's saved connection id when that connection alone says what it
 * opens (no inline config to fall back on), else `null`: a local shell, an
 * agent tab, a local editor.
 */
export function savedConnectionRefsOf(groups: readonly WorkspaceTabGroupDef[]): (string | null)[] {
  return groups
    .flatMap((group) => getWorkspaceLeaves(group.layout))
    .flatMap((leaf) => leaf.tabs)
    .map((tab) => (tab.connectionRef && !tab.inlineConfig ? tab.connectionRef : null));
}

/**
 * Whether `summary` would open nothing (#9277): no tabs at all, or every tab
 * opens a saved connection that is not in `savedIds` any more. `tabRefs` is
 * {@link savedConnectionRefsOf} its layout; `undefined` while it loads.
 */
export function opensNothingOf(
  summary: WorkspaceSummary,
  tabRefs: readonly (string | null)[] | undefined,
  savedIds: ReadonlySet<string>
): OpensNothing | null {
  if (summary.connectionCount === 0) return "empty";
  if (!tabRefs || tabRefs.length === 0) return null;
  return tabRefs.every((ref) => ref !== null && !savedIds.has(ref)) ? "deleted" : null;
}

/** One workspace's layout facts, as loaded. */
interface LoadedFacts {
  held: number;
  tabRefs: readonly (string | null)[];
}

/** The loaded facts, only of workspaces with something to say. */
type LoadedMap = Readonly<Record<string, LoadedFacts>>;

const NOTHING_LOADED: LoadedMap = {};

/**
 * Whether `facts` can change a row: it holds imports, or every tab opens a
 * saved connection (so it opens nothing once those are deleted).
 */
function worthKeeping(facts: LoadedFacts): boolean {
  return facts.held > 0 || (facts.tabRefs.length > 0 && facts.tabRefs.every((r) => r !== null));
}

/** `next`, or `prev` when it says the same, so an unchanged load renders nothing. */
function sameOr(prev: LoadedMap, next: LoadedMap): LoadedMap {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * What each listed workspace's saved layout says for its row: how many imported
 * commands and connections it still holds until they are confirmed on this
 * machine (#8545), so its row can say so after the import notice is gone, and
 * whether it would open nothing (#9277), so its row warns before a launch.
 * Read again when the list or the confirmations change; "opens nothing"
 * follows the saved connections live. A workspace that fails to load counts as
 * holding none.
 */
export function useWorkspaceRowFacts(workspaces: readonly WorkspaceSummary[]): WorkspaceRowFacts {
  const allowlist = useProjectedSettings().workspaceImportAllowlist;
  const { connections } = useProjectedConnections();
  const [loaded, setLoaded] = useState<LoadedMap>(NOTHING_LOADED);

  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      workspaces.map(async (summary) => {
        try {
          const definition = await loadWorkspace(summary.id);
          if (!definition?.tabGroups) return [summary.id, { held: 0, tabRefs: [] }] as const;
          const held = await countHeldImports(definition.tabGroups, allowlist);
          return [
            summary.id,
            { held, tabRefs: savedConnectionRefsOf(definition.tabGroups) },
          ] as const;
        } catch (err) {
          frontendLog(
            "workspace_sidebar",
            `Held imports: failed to load workspace ${summary.id}: ${errorMessage(err)}`
          );
          return [summary.id, { held: 0, tabRefs: [] }] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      const kept = Object.fromEntries(pairs.filter(([, facts]) => worthKeeping(facts)));
      setLoaded((prev) => sameOr(prev, kept));
    });
    return () => {
      cancelled = true;
    };
  }, [workspaces, allowlist]);

  const held = useMemo<HeldImportCounts>(() => {
    const entries = Object.entries(loaded)
      .filter(([, facts]) => facts.held > 0)
      .map(([id, facts]) => [id, facts.held] as const);
    return entries.length === 0 ? NONE : Object.fromEntries(entries);
  }, [loaded]);

  const opensNothing = useMemo<OpensNothingMap>(() => {
    const savedIds = new Set(connections.map((c) => c.id));
    const entries = workspaces
      .map((summary) => [
        summary.id,
        opensNothingOf(summary, loaded[summary.id]?.tabRefs, savedIds),
      ])
      .filter((entry): entry is [string, OpensNothing] => entry[1] !== null);
    return entries.length === 0 ? NOTHING : Object.fromEntries(entries);
  }, [workspaces, loaded, connections]);

  return { held, opensNothing };
}
