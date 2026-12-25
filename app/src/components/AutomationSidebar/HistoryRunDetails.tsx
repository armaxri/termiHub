import { useSyncExternalStore } from "react";
import { Pencil } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { BreakableToken, Button, TruncatedText } from "@/components/ui";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { useAutomationEditor } from "@/components/AutomationEditor";
import { collectLiveTabs, getActiveTab, useAppStore } from "@/store/appStore";
import { openRunPicker } from "@/services/contextCommands";
import { editStepLabel } from "@/store/slices/automationRunActions";
import { t } from "@/i18n/catalog";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { formatDayTime } from "@/utils/formatters";
import { showTerminal } from "@/utils/showTerminal";
import type { RunSchedule } from "./historyEntries";
import { showRunOutputInSidebar } from "./automationSections";
import { RunOutputLines } from "@/components/WorkflowSidebar/WorkflowRunOutput";
import { historyRunOutputHeld, onWorkflowOutputContent } from "@/store/workflowRunBridge";
import {
  automationRunOriginDetail,
  automationRunOutcome,
  automationRunProgress,
  automationRunStarter,
  automationRunStatusLabel,
  automationRunTargets,
  automationRunTook,
  failedStepOf,
  nextStepAfter,
  whyRunEnded,
} from "./historyFormat";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link HistoryRunDetails}. */
export interface HistoryRunDetailsProps {
  /** The run record to show. */
  run: AutomationRun;
  /** The schedule that started it, when one did. */
  schedule?: RunSchedule;
  id: string;
  /** Open the run that started this one, when it is in the list (#6183, history-2). */
  onShowRun?: (runId: string) => void;
}

/**
 * What a run says when its row is open (#5818, #6026): how it ended and at which
 * step of what kind (only when that says more than the row's outcome word,
 * #6247), why, what to do next, who started it, when to the second and how long
 * it took, its terminal, and the ways on: its automation, its terminal, another
 * run (which asks where).
 *
 * A value that names something (who started it, when, its terminal) stays on
 * one line and is cut, never wrapped mid-name: a name keeps its end, the part
 * that tells it apart, and the whole value is in its tooltip (#8076). Only the
 * sentences (why, what to do) wrap, between words.
 */
export function HistoryRunDetails({ run, schedule, id, onShowRun }: HistoryRunDetailsProps) {
  const automation = useAppStore((s) => s.automations.find((a) => a.id === run.automationId));
  const openEditor = useAutomationEditor((s) => s.open);
  // Its terminal, while it is open here and not the one in front already.
  const terminalOpen = useAppStore(
    (s) =>
      run.tabId !== undefined &&
      getActiveTab(s)?.id !== run.tabId &&
      collectLiveTabs(s).some((x) => x.id === run.tabId)
  );
  const via = automationRunOriginDetail(run.origin);
  const took = automationRunTook(run);
  const outcome = automationRunOutcome(run, automation);
  // The row already says the plain outcome word; repeat it only with more to say.
  const outcomeSaysMore = outcome !== automationRunStatusLabel(run.status);
  const targets = automationRunTargets(run);
  const why = whyRunEnded(run);
  const next = nextStepAfter(run);
  // A failed run's Edit opens the editor on the step that failed (#8295).
  const failedStep = failedStepOf(run, automation);
  // Its program's whole output, while the output panel still holds it (#8584).
  const outputHeld = useSyncExternalStore(onWorkflowOutputContent, () =>
    historyRunOutputHeld(run.id)
  );

  return (
    <div className="automation-history__details" id={id} data-testid={id}>
      <dl className="automation-history__facts">
        {outcomeSaysMore ? (
          <>
            <dt>Outcome</dt>
            <dd data-testid={`automation-run-status-${run.id}`}>{outcome}</dd>
          </>
        ) : null}
        {why !== null ? (
          <>
            <dt>Why</dt>
            <dd
              className="automation-history__error"
              data-testid={`automation-run-error-${run.id}`}
            >
              <BreakableToken text={why} />
            </dd>
          </>
        ) : null}
        {next !== null ? (
          <>
            <dt>What to do</dt>
            <dd data-testid={`automation-run-next-${run.id}`}>{next}</dd>
          </>
        ) : null}
        <dt>Started by</dt>
        <dd data-testid={`automation-run-origin-${run.id}`}>
          <span className="automation-history__value">
            <span className="automation-history__piece">
              {run.origin === "run-by-automation" && run.startedByName ? (
                // The automation that started it, by name; its run is a link (#6183).
                run.startedByRunId && onShowRun ? (
                  <button
                    type="button"
                    className="automation-history__link"
                    onClick={() => onShowRun(run.startedByRunId!)}
                    data-testid={`automation-run-caller-${run.id}`}
                  >
                    <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}>
                      {run.startedByName}
                    </TruncatedText>
                  </button>
                ) : (
                  <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}>
                    {run.startedByName}
                  </TruncatedText>
                )
              ) : (
                <TruncatedText>{automationRunStarter(run.origin, schedule?.name)}</TruncatedText>
              )}
            </span>
            {via ? (
              <span className="automation-history__piece automation-history__via">
                <span className="automation-history__value-sep">{" · "}</span>
                <TruncatedText>{via}</TruncatedText>
              </span>
            ) : null}
            {schedule?.leftOut ? (
              <span className="automation-history__piece">
                <span className="automation-history__value-sep">{" · "}</span>
                <TruncatedText data-testid={`automation-run-schedule-${run.id}`}>
                  {schedule.leftOut}
                </TruncatedText>
              </span>
            ) : null}
          </span>
        </dd>
        {run.status !== "failed" ? (
          <>
            <dt>Steps</dt>
            <dd data-testid={`automation-run-steps-${run.id}`}>
              {automationRunProgress(run, automation)}
            </dd>
          </>
        ) : null}
        <dt>Started</dt>
        <dd data-testid={`automation-run-when-${run.id}`}>
          <span className="automation-history__value">
            <span className="automation-history__piece">
              <TruncatedText>
                {formatDayTime(run.startedAt, undefined, { seconds: true })}
              </TruncatedText>
            </span>
            {took ? (
              <span className="automation-history__piece">
                <span className="automation-history__value-sep">{" · "}</span>
                <TruncatedText>{took}</TruncatedText>
              </span>
            ) : null}
          </span>
        </dd>
        {targets.length > 0 ? (
          <>
            <dt>{targets.length === 1 ? "Terminal" : "Terminals"}</dt>
            <dd data-testid={`automation-run-target-${run.id}`}>
              <span className="automation-history__value">
                <span className="automation-history__piece">
                  <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}>
                    {targets.join(", ")}
                  </TruncatedText>
                </span>
              </span>
            </dd>
          </>
        ) : null}
      </dl>
      {run.output && run.output.length > 0 ? (
        // What its program printed last (#8584), in the output panel's look.
        <div className="automation-history__output" data-testid={`automation-run-output-${run.id}`}>
          <span className="automation-history__output-label">Last output</span>
          <div className="automation-history__output-lines" role="log">
            <RunOutputLines lines={run.output} />
          </div>
        </div>
      ) : null}
      <div className="automation-history__actions">
        {automation ? (
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={<Pencil size={ICON_SIZE.xs} />}
              onClick={() =>
                openEditor(automation, false, failedStep ? { step: failedStep } : undefined)
              }
              data-testid={`automation-run-edit-${run.id}`}
            >
              {editStepLabel(failedStep)}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<MEANING_ICONS.runAgain size={ICON_SIZE.xs} />}
              onClick={() => openRunPicker(automation.id)}
              data-testid={`automation-run-again-${run.id}`}
            >
              Run again…
            </Button>
          </>
        ) : (
          <span className="automation-history__via">{t("automationHistory.deleted")}</span>
        )}
        {outputHeld ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<MEANING_ICONS.commandLine size={ICON_SIZE.xs} />}
            onClick={showRunOutputInSidebar}
            data-testid={`automation-run-show-output-${run.id}`}
          >
            Show output
          </Button>
        ) : null}
        {terminalOpen && run.tabId !== undefined ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<MEANING_ICONS.terminal size={ICON_SIZE.xs} />}
            onClick={() => showTerminal(run.tabId ?? "")}
            data-testid={`automation-run-show-${run.id}`}
          >
            Show terminal
          </Button>
        ) : null}
      </div>
    </div>
  );
}
