import { useMemo } from "react";
import { t } from "@/i18n/catalog";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { useAutomationSections } from "./automationSections";
import {
  gapOutcome,
  historyOutcomeCounts,
  runOutcome,
  type HistoryOutcome,
  type ScheduleGap,
} from "./historyEntries";
import { runsOfAutomation } from "./historyFormat";

/** What an empty History says, worded for its filters (#9308). */
export function historyEmptyTitle(filtered: boolean, outcome: HistoryOutcome | null): string {
  if (outcome === "problems") {
    return t(
      filtered ? "automationHistory.empty.problemsFiltered" : "automationHistory.empty.problems"
    );
  }
  if (outcome === "stopped") {
    return t(
      filtered ? "automationHistory.empty.stoppedFiltered" : "automationHistory.empty.stopped"
    );
  }
  return filtered ? t("automationHistory.empty.filtered") : t("runHistory.empty");
}

/**
 * The History's runs and missed times, narrowed to one automation and to the
 * outcome its "Show only" chips picked (#9308), with those chips counted over
 * the automation's entries. `runsOf` and `gapsOf` are the automation's, every
 * outcome of them: what Clear clears. Narrowed before the runs are nested, so a called
 * run whose caller the outcome hides stands on its own.
 */
export function useHistoryOutcome(
  automationRuns: readonly AutomationRun[],
  allGaps: readonly ScheduleGap[],
  automationId: string | null
) {
  const outcome = useAutomationSections((s) => s.historyOutcome);
  const setOutcome = useAutomationSections((s) => s.setHistoryOutcome);
  const runsOf = useMemo(
    () => runsOfAutomation(automationRuns, automationId),
    [automationRuns, automationId]
  );
  const gapsOf = useMemo(
    () => (automationId ? allGaps.filter((g) => g.automationId === automationId) : [...allGaps]),
    [allGaps, automationId]
  );
  const runs = useMemo(
    () => (outcome ? runsOf.filter((r) => runOutcome(r) === outcome) : runsOf),
    [runsOf, outcome]
  );
  const gaps = useMemo(
    () => (outcome ? gapsOf.filter((g) => gapOutcome(g) === outcome) : gapsOf),
    [gapsOf, outcome]
  );
  const chips = useMemo(
    () => historyOutcomeCounts(runsOf, gapsOf, outcome),
    [runsOf, gapsOf, outcome]
  );
  return { outcome, setOutcome, runs, gaps, runsOf, gapsOf, chips };
}
