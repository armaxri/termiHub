import { useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { ClearSessionHistoryDialog } from "@/components/RecentSessionsSidebar/ClearSessionHistoryDialog";
import { ClearNetworkToolHistoryDialog } from "@/components/NetworkTools/ClearNetworkToolHistoryDialog";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { countOf } from "./storedData";
import { StoredDataRow } from "./StoredDataRow";

/** Props for the history clear rows: only the test id differs per page. */
interface HistoryClearRowProps {
  /** Base for the row's test ids (button, `-hint`, `-status`, `-confirm`). */
  testId: string;
  /** The row's `data-settings-anchor` (#8736), e.g. `settingAnchor("storedDataSshHostKeys")`. */
  anchor?: string;
}

/**
 * "Clear session history" (#8405): the one row Settings ▸ Sessions and
 * Settings ▸ Stored data both render, so the action, its label, its count and
 * its confirmation are the same on both pages.
 */
export function SessionHistoryClearRow({ testId, anchor }: HistoryClearRowProps) {
  const history = useAppStore((s) => s.sessionHistory);
  const pinned = history.filter((e) => e.pinned).length;
  return (
    <StoredDataRow
      label="Session history"
      hint={
        history.length === 0
          ? "No recorded sessions."
          : `${countOf(history.length, "recorded session")}, ${pinned} pinned.`
      }
      actionLabel={CLEAR_ACTION_LABELS.sessionHistory}
      disabled={history.length === 0}
      successMessage="Session history cleared"
      testId={testId}
      anchor={anchor}
      renderDialog={(control) => <ClearSessionHistoryDialog {...control} />}
    />
  );
}

/**
 * "Clear network tool history" (#8405): shared by Settings ▸ Sessions and
 * Settings ▸ Stored data like {@link SessionHistoryClearRow}.
 */
export function NetworkToolHistoryClearRow({ testId, anchor }: HistoryClearRowProps) {
  const runs = useNetworkToolHistoryStore((s) => s.runs);
  const runsLoaded = useNetworkToolHistoryStore((s) => s.loaded);
  const loadRuns = useNetworkToolHistoryStore((s) => s.load);

  useEffect(() => {
    if (!runsLoaded) void loadRuns();
  }, [runsLoaded, loadRuns]);

  return (
    <StoredDataRow
      label="Network tool history"
      hint={`${countOf(runs.length, "recorded run")}, plus each HTTP monitor's checks.`}
      actionLabel={CLEAR_ACTION_LABELS.networkToolHistory}
      successMessage="Network tool history cleared"
      testId={testId}
      anchor={anchor}
      renderDialog={(control) => (
        <ClearNetworkToolHistoryDialog {...control} testIdBase={`${testId}-confirm`} />
      )}
    />
  );
}
