import { useEffect, useMemo, useState } from "react";
import { Braces, ChevronDown, ChevronRight, Eye, Trash2 } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, toast, EmptyState } from "@/components/ui";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { NetworkHistoryTool, NetworkToolRun } from "@/types/network";
import { exportNetworkResults } from "./exportResults";
import { ClearNetworkToolHistoryDialog } from "./ClearNetworkToolHistoryDialog";
import { NetworkRunDetailDialog } from "./NetworkRunDetailDialog";
import { runsToJson } from "./runHistory";
import { RunStatusBadge } from "./ResultStateBadge";
import { formatRunTime, runFailureReason, runLocationLabel } from "./runHistoryFormat";

import { ICON_SIZE } from "@/components/ui/iconSize";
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
 * with the same params, and deletable; plus export-all (JSON) and clear.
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

  const runs = useMemo(() => allRuns.filter((r) => r.tool === tool), [allRuns, tool]);
  const agentNames = useMemo(
    () => Object.fromEntries(remoteAgents.map((a) => [a.id, a.name])),
    [remoteAgents]
  );

  const handleDelete = async (run: NetworkToolRun) => {
    try {
      await remove(run.id);
    } catch (err) {
      toast.failure({
        title: "Couldn't delete the run",
        reason: err,
        retry: () => void handleDelete(run),
      });
    }
  };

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
            <ul className="network-history__list">
              {runs.map((run) => {
                // A failed run says why in place of its summary (#8435), in the
                // words the tool panel used for the same failure.
                const reason = runFailureReason(run);
                const summary = reason ?? (run.summary || "—");
                return (
                  <li
                    key={run.id}
                    className="network-history__row"
                    data-testid="network-history-row"
                    data-status={run.status}
                  >
                    <span className="network-history__status">
                      <RunStatusBadge status={run.status} />
                    </span>
                    <span
                      className="network-history__summary"
                      title={reason ? (run.error ?? reason) : run.summary || undefined}
                      data-testid="network-history-summary"
                    >
                      {summary}
                    </span>
                    <span className="network-history__meta">
                      <span className="network-history__time">{formatRunTime(run.startedAt)}</span>
                      <span className="network-history__location">
                        {runLocationLabel(run.runLocation, agentNames)}
                      </span>
                    </span>
                    <span className="network-history__actions">
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        icon={<Eye size={ICON_SIZE.xs} />}
                        aria-label="View run"
                        title="View run"
                        onClick={() => setViewing(run)}
                        data-testid="network-history-view"
                      />
                      {onRerun && (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          icon={<MEANING_ICONS.runAgain size={ICON_SIZE.xs} />}
                          aria-label="Re-run with the same parameters"
                          title="Re-run with the same parameters"
                          disabled={rerunDisabled}
                          onClick={() => onRerun(run)}
                          data-testid="network-history-rerun"
                        />
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        icon={<Trash2 size={ICON_SIZE.xs} />}
                        aria-label="Delete run"
                        title="Delete run"
                        errorToast={false}
                        onClick={() => handleDelete(run)}
                        data-testid="network-history-delete"
                      />
                    </span>
                  </li>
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
