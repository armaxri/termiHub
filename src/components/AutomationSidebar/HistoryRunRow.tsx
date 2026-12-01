import { useRef } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  CircleStop,
  CornerDownRight,
  XCircle,
  Zap,
} from "lucide-react";
import { TruncatedText } from "@/components/ui";
import type { RunSchedule } from "./historyEntries";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { formatAbsoluteTime, formatDayTime } from "@/utils/formatters";
import { useRevealWhenOpened } from "./useRevealWhenOpened";
import { HistoryRunDetails } from "./HistoryRunDetails";
import {
  automationRunOriginTag,
  automationRunStartTitle,
  automationRunStatusLabel,
  automationRunTone,
} from "./historyFormat";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link HistoryRunRow}. */
export interface HistoryRunRowProps {
  /** The run record to show. */
  run: AutomationRun;
  /** The schedule that started it, when one did. */
  schedule?: RunSchedule;
  /** Whether the run's details are shown. */
  expanded: boolean;
  /** Show or hide the run's details. */
  onToggle: (runId: string) => void;
  /** Open another run of the list, by id (the one that started this run). */
  onShowRun?: (runId: string) => void;
  /**
   * The list shows one automation's runs: its name is in the filter, so the
   * row is titled by how the run started instead (#6247, history-2).
   */
  oneAutomation?: boolean;
  /**
   * How many end characters of the name stay visible when it is cut: the
   * part that tells it apart from the other names in the list (#6247). `0`
   * cuts at the end, keeping the start.
   */
  nameKeepEnd?: number;
  /**
   * Another run of the list ended in the same minute: the time shows seconds,
   * so the two rows can be told apart (#6214).
   */
  showSeconds?: boolean;
}

/** The icon beside a run's outcome word: its shape, not only its colour, differs (#6214). */
const OUTCOME_ICON: Record<AutomationRun["status"], typeof Zap> = {
  completed: CheckCircle2,
  failed: XCircle,
  cancelled: CircleStop,
};

/** The mark of who started a run, beside its dot; `null` for you (#6183, macro-3). */
function originMark(origin: AutomationRun["origin"]): {
  kind: "schedule" | "trigger" | "automation";
  label: string;
  Icon: typeof Zap;
} | null {
  switch (origin) {
    case "scheduled":
      return { kind: "schedule", label: "Started by a schedule", Icon: CalendarClock };
    case "on-connect":
    case "on-disconnect":
    case "on-output-match":
      return { kind: "trigger", label: "Started by a trigger", Icon: Zap };
    case "run-by-automation":
      return { kind: "automation", label: "Started by another automation", Icon: CornerDownRight };
    default:
      return null;
  }
}

/**
 * One row of the Automation history (#5818, slice 9): its outcome icon, who
 * started it, and on two lines the automation's name, then its outcome in
 * words and when it ended (#6247). The name has the row's full width; a long
 * one is cut so the part that tells it apart from the other names stays
 * (`nameKeepEnd`), and shows in full in a tooltip. Filtered to one automation,
 * the row is titled by how the run started, else a palette or hotkey run says
 * so after its time (#6259). Every outcome is a word with an
 * icon of its own shape, so colour is never the only signal (A-038, #6214);
 * runs of one minute show seconds. The terminal and the rest are in the
 * details the row discloses.
 */
export function HistoryRunRow({
  run,
  schedule,
  expanded,
  onToggle,
  onShowRun,
  oneAutomation = false,
  showSeconds = false,
  nameKeepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
}: HistoryRunRowProps) {
  const detailsId = `automation-run-details-${run.id}`;
  const row = useRef<HTMLDivElement>(null);
  useRevealWhenOpened(row, expanded);
  const title = oneAutomation ? automationRunStartTitle(run, schedule?.name) : run.automationName;
  const mark = originMark(run.origin);
  // Filtered, the title says how it started already (#6259).
  const tag = oneAutomation ? null : automationRunOriginTag(run.origin);
  const OutcomeIcon = OUTCOME_ICON[run.status];
  const outcome = `${automationRunStatusLabel(run.status)}${
    // Short on the row, which shares a line; the details say the rest.
    run.continuedFailures ? ` · ${run.continuedFailures} failed` : ""
  }`;

  return (
    <div
      ref={row}
      className="automation-history__run"
      role="listitem"
      data-testid={`automation-run-${run.id}`}
      data-origin={run.origin}
      data-status={run.status}
    >
      <button
        type="button"
        className="automation-history__row"
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        data-testid={`automation-run-toggle-${run.id}`}
        onClick={() => onToggle(run.id)}
      >
        <ChevronRight
          size={ICON_SIZE.xs}
          aria-hidden="true"
          className={
            expanded
              ? "automation-history__chevron automation-history__chevron--open"
              : "automation-history__chevron"
          }
        />
        <OutcomeIcon
          size={ICON_SIZE.xs}
          aria-hidden="true"
          className="automation-history__outcome-icon"
          data-tone={automationRunTone(run.status)}
          data-testid={`automation-run-outcome-icon-${run.id}`}
        />
        {mark ? (
          <mark.Icon
            size={ICON_SIZE.xs}
            className="automation-history__origin"
            role="img"
            aria-label={mark.label}
            data-kind={mark.kind}
            data-testid={`automation-run-origin-icon-${run.id}`}
          />
        ) : null}
        <span className="automation-history__main">
          <TruncatedText
            className="automation-history__name"
            data-testid={`automation-run-name-${run.id}`}
            // A title of how it started keeps its words and cuts its end, the
            // caller's id, not "caller" in "Started by History caller 3fbc…" (#6259).
            keepEnd={oneAutomation ? 0 : nameKeepEnd}
          >
            {title}
          </TruncatedText>
          {/* The second line: outcome and time, so the name keeps the width (#6247). */}
          <span className="automation-history__line">
            {/* Always in words: an icon's colour alone says nothing to many (A-038, #6214). */}
            <span
              className="automation-history__outcome"
              data-status={run.status}
              data-testid={`automation-run-outcome-${run.id}`}
            >
              {outcome}
            </span>
            <span className="automation-history__sep" aria-hidden="true">
              ·
            </span>
            <time
              className="automation-history__time"
              dateTime={run.endedAt}
              title={formatAbsoluteTime(run.endedAt)}
              data-testid={`automation-run-time-${run.id}`}
            >
              {formatDayTime(run.endedAt, undefined, { seconds: showSeconds })}
            </time>
            {tag ? (
              <>
                <span className="automation-history__sep" aria-hidden="true">
                  ·
                </span>
                <span
                  className="automation-history__tag"
                  data-testid={`automation-run-tag-${run.id}`}
                >
                  {tag}
                </span>
              </>
            ) : null}
          </span>
        </span>
      </button>
      {expanded ? (
        <HistoryRunDetails run={run} schedule={schedule} id={detailsId} onShowRun={onShowRun} />
      ) : null}
    </div>
  );
}
