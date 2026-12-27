import { useEffect, useMemo, useState } from "react";
import { Braces, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenNetworkToolRuns } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/hiddenItems";
import { Button, toast, EmptyState } from "@/components/ui";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { NetworkHistoryTool, NetworkToolRun } from "@/types/network";
import { exportNetworkResults } from "./exportResults";
import { ClearNetworkToolHistoryDialog } from "./ClearNetworkToolHistoryDialog";
import { NetworkRunDetailDialog } from "./NetworkRunDetailDialog";
import { runsToJson } from "./runHistory";
import { NetworkToolHistoryRow } from "./NetworkToolHistoryRow";
import { formatRunTime, runTargetHost } from "./runHistoryFormat";

import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * A run's name in its menu label, its type-ahead and its Undo toast: the host
 * it targeted and when, else when alone.
 */
function runName(run: NetworkToolRun): string {
  const time = formatRunTime(run.startedAt);
  const host = runTargetHost(run);
  return host ? `${host}, ${time}` : time;
}

interface NetworkToolHistoryProps {
  tool: NetworkHistoryTool;
  /**
   * Re-run a past invocation with its recorded params. Omit for a panel that
   * cannot re-run (the Re-run actions are then hidden).
   */
  onRerun?: (run: NetworkToolRun) => void;
  /** Disable Re-run while the panel is already running. */
  rerunDisabled?: boolean;
}

/**
 * Collapsible "History" section at the foot of a network-tool panel:
 * the tool's recorded runs, newest first, each openable read-only, re-runnable
 * with the same params, and removable with Undo (#9687); plus export-all (JSON) and clear.
 *
 * History is stored locally only (it can contain hostnames and IP addresses);
 * recording can be turned off in Settings → Sessions.
 */
export function NetworkToolHistory({ tool, onRerun, rerunDisabled }: NetworkToolHistoryProps) {
  const allRuns = useNetworkToolHistoryStore((s) => s.runs);
  const loaded = useNetworkToolHistoryStore((s) => s.loaded);
  const load = useNetworkToolHistoryStore((s) => s.load);
  const remove = useNetworkToolHistoryStore((s) => s.remove);
  const enabled = useProjectedSettings().networkToolHistoryEnabled !== false;
  const { remoteAgents } = useProjectedAgents();

  const [expanded, setExpanded] = useState(false);
  const [viewing, setViewing] = useState<NetworkToolRun | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  // A run removed from the history is gone at once, and back on Undo (#9687).
  const shownRuns = useWithoutHidden(hiddenNetworkToolRuns, allRuns, itemId);
  const runs = useMemo(() => shownRuns.filter((r) => r.tool === tool), [shownRuns, tool]);
  const agentNames = useMemo(
    () => Object.fromEntries(remoteAgents.map((a) => [a.id, a.name])),
    [remoteAgents]
  );

  // The one delete flow (#7909), without the confirmation: the row going
  // away is the confirmation (#5859), and the toast offers Undo (#9687), as
  // in Recent and the automation history.
  const runRemoval = useUndoableDelete<NetworkToolRun>({
    entity: "historyEntry",
    confirm: false,
    describe: (run) => ({ name: runName(run) }),
    removal: {
      hidden: hiddenNetworkToolRuns,
      id: (run) => run.id,
      commit: (run) => remove(run.id),
      toastTestId: "network-history-remove-undo-toast",
    },
  });
  const handleRemove = runRemoval.request;
  // Enter views a run; Delete removes it from the history. A run has no name
  // of its own to change: no F2.
  const nav = useFlatRovingNav<NetworkToolRun, HTMLLIElement>(runs, runName, setViewing, {
    onDelete: (run) => handleRemove(run),
  });

  const handleClearError = (message: string) => {
    toast.failure({ title: "Couldn't clear the history", reason: message });
  };

  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <section className="network-history" data-testid={`network-history-${tool}`}>
      <div className="network-history__header">
        <button
          type="button"
          className="ui-section-label network-history__toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          data-testid="network-history-toggle"
        >
          <Chevron size={ICON_SIZE.sm} aria-hidden="true" />
          History ({runs.length})
        </button>
        {expanded && runs.length > 0 && (
          <div className="network-panel__actions">
            <Button
              variant="ghost"
              size="xs"
              icon={<Braces size={ICON_SIZE.xs} />}
              onClick={() => exportNetworkResults(`${tool}-history`, runsToJson(runs), "json")}
              data-testid="network-history-export"
            >
              Export
            </Button>
            <Button
              variant="ghost"
              size="xs"
              icon={<Trash2 size={ICON_SIZE.xs} />}
              onClick={() => setConfirmClear(true)}
              data-testid="network-history-clear"
            >
              Clear
            </Button>
          </div>
        )}
      </div>

      {expanded && (
        <>
          {!enabled && (
            <div className="network-panel__info" data-testid="network-history-disabled">
              Run history is off — new runs are not recorded. Turn it on in Settings ▸ Sessions.
            </div>
          )}
          {runs.length === 0 ? (
            <EmptyState
              variant="panel"
              title="No recorded runs yet. Finished runs are kept here (stored only on this computer)."
              data-testid="network-history-empty"
            />
          ) : (
            <ul
              className="network-history__list"
              role="tree"
              aria-label="Recorded runs"
              onKeyDown={nav.onKeyDown}
              data-testid="network-history-list"
            >
              {runs.map((run, index) => {
                const { ref, ...rovingProps } = nav.getItemProps(index);
                return (
                  <NetworkToolHistoryRow
                    key={run.id}
                    run={run}
                    name={runName(run)}
                    agentNames={agentNames}
                    onView={setViewing}
                    onRerun={onRerun}
                    rerunDisabled={rerunDisabled}
                    onRemove={handleRemove}
                    rowRef={ref}
                    rowProps={rovingProps}
                  />
                );
              })}
            </ul>
          )}
        </>
      )}

      <NetworkRunDetailDialog
        run={viewing}
        agentNames={agentNames}
        onClose={() => setViewing(null)}
        onRerun={onRerun && !rerunDisabled ? onRerun : undefined}
      />

      <ClearNetworkToolHistoryDialog
        open={confirmClear}
        tool={tool}
        testIdBase="network-history-clear"
        onClose={() => setConfirmClear(false)}
        onError={handleClearError}
      />
    </section>
  );
}
