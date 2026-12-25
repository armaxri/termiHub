import { useEffect, useState } from "react";
import { loadWorkspace } from "@/services/workspaceApi";
import { countHeldImports } from "@/services/workspaceImportTrust";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { WorkspaceSummary } from "@/types/workspace";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";

/** How many held imported items each workspace still carries, by id. */
export type HeldImportCounts = Readonly<Record<string, number>>;

const NONE: HeldImportCounts = {};

/**
 * How many imported commands and connections each listed workspace still holds
 * until they are confirmed on this machine (#8545), so its row can say so after
 * the import notice is gone. Read again when the list or the confirmations
 * change. A workspace that fails to load counts as holding none.
 */
export function useHeldImports(workspaces: readonly WorkspaceSummary[]): HeldImportCounts {
  const allowlist = useProjectedSettings().workspaceImportAllowlist;
  const [counts, setCounts] = useState<HeldImportCounts>(NONE);

  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      workspaces.map(async (summary) => {
        try {
          const definition = await loadWorkspace(summary.id);
          if (!definition?.tabGroups) return [summary.id, 0] as const;
          return [summary.id, await countHeldImports(definition.tabGroups, allowlist)] as const;
        } catch (err) {
          frontendLog(
            "workspace_sidebar",
            `Held imports: failed to load workspace ${summary.id}: ${errorMessage(err)}`
          );
          return [summary.id, 0] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      const held = pairs.filter(([, count]) => count > 0);
      setCounts(held.length === 0 ? NONE : Object.fromEntries(held));
    });
    return () => {
      cancelled = true;
    };
  }, [workspaces, allowlist]);

  return counts;
}
