import { Fragment, useRef, type ReactNode } from "react";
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
import { formatAbsoluteTime } from "@/utils/formatters";
import { useRevealWhenOpened } from "./useRevealWhenOpened";
import { HistoryRunDetails } from "./HistoryRunDetails";
import {
  automationRunStatusLabel,
  automationRunTone,
  automationRunTrigger,
  automationRunTriggerParts,
  historyRowTime,
  presentRowParts,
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

/** A trigger's name up to this long is never cut: its stub would be no shorter. */
const TAG_STUB_CHARS = 4;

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
 * (`nameKeepEnd`), and shows in full in a tooltip. Filtered or not, the row
 * reads the same (#6318): the name, then outcome · time · how it started
 * ("by you", "from palette", "by History caller"), on one line whose last
 * part is cut rather than wrapped. Every outcome is a word with an
 * icon of its own shape, so colour is never the only signal (A-038, #6214);
 * runs of one minute in the whole history show seconds. The terminal and the rest are in the
 * details the row discloses.
 */
export function HistoryRunRow({
  run,
  schedule,
  expanded,
  onToggle,
  onShowRun,
  showSeconds = false,
  nameKeepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
}: HistoryRunRowProps) {
  const detailsId = `automation-run-details-${run.id}`;
  const row = useRef<HTMLDivElement>(null);
  useRevealWhenOpened(row, expanded);
  const mark = originMark(run.origin);
  // How it started, on every row, filtered or not: one row model (#6318).
  const trigger = automationRunTrigger(run, schedule?.name);
  const triggerParts = automationRunTriggerParts(run, schedule?.name);
  const OutcomeIcon = OUTCOME_ICON[run.status];
  const outcome = `${automationRunStatusLabel(run.status)}${
    // Short on the row, which shares a line; the details say the rest.
    run.continuedFailures ? ` · ${run.continuedFailures} failed` : ""
  }`;

  // Today's runs by their time alone: the trigger needs the room more (#6326).
  const time = historyRowTime(run.endedAt, undefined, showSeconds);
  // The parts of the second line that have something to say, joined by one
  // separator each: an empty part never leaves a doubled "· ·" (#6318).
  const lineParts = presentRowParts<{ key: string; text: string | null; node: ReactNode }>(
    [
      {
        key: "outcome",
        text: outcome,
        node: (
          // Always in words: an icon's colour alone says nothing to many (A-038, #6214).
          <span
            className="automation-history__outcome"
            data-status={run.status}
            data-testid={`automation-run-outcome-${run.id}`}
          >
            {outcome}
          </span>
        ),
      },
      {
        key: "time",
        text: time,
        node: (
          <time
            className="automation-history__time"
            dateTime={run.endedAt}
            title={formatAbsoluteTime(run.endedAt)}
            data-testid={`automation-run-time-${run.id}`}
          >
            {time}
          </time>
        ),
      },
      {
        key: "tag",
        text: trigger,
        node: (
          // The part that gives way when the line is narrow: it is cut, never
          // wrapped onto a line of its own after a dangling "·" (#6318). Only
          // the name in it is cut, with an ellipsis, never "by" / "from"
          // (#6326); a caller's name keeps its end, which tells callers apart.
          <span className="automation-history__tag" data-testid={`automation-run-tag-${run.id}`}>
            <span
              className="automation-history__tag-fixed"
              data-testid={`automation-run-tag-prefix-${run.id}`}
            >
              {triggerParts.before}
            </span>
            {triggerParts.name && (
              <TruncatedText
                className={
                  Array.from(triggerParts.name).length > TAG_STUB_CHARS
                    ? "automation-history__tag-name automation-history__tag-name--long"
                    : "automation-history__tag-name"
                }
                keepEnd={run.origin === "run-by-automation" ? MIDDLE_TRUNCATION_TAIL_CHARS : 0}
              >
                {triggerParts.name}
              </TruncatedText>
            )}
            {triggerParts.after && (
              <span className="automation-history__tag-fixed">{triggerParts.after}</span>
            )}
          </span>
        ),
      },
    ],
    (part) => part.text
  );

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
        <span className="automation-history__main">
          {/* Who started it is a mark after the name, not a column before it,
              so every row's text starts at the same x (#6326, hist-r2). */}
          <span className="automation-history__name-line">
            <TruncatedText
              className="automation-history__name"
              data-testid={`automation-run-name-${run.id}`}
              keepEnd={nameKeepEnd}
            >
              {run.automationName}
            </TruncatedText>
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
          </span>
          {/* The second line: outcome and time, so the name keeps the width (#6247);
              all of it in the tooltip, however much is cut (#6326). */}
          <span
            className="automation-history__line"
            title={lineParts.map((part) => part.text).join(" · ")}
          >
            {lineParts.map((part, i) => {
              const sep =
                i > 0 ? (
                  <span className="automation-history__sep" aria-hidden="true">
                    ·
                  </span>
                ) : null;
              // The trigger takes its "·" along when it moves under the rest, at
              // the narrowest sidebar: no line ever ends in a dangling "·" (#6326).
              return part.key === "tag" ? (
                <span key={part.key} className="automation-history__trigger">
                  {sep}
                  {part.node}
                </span>
              ) : (
                <Fragment key={part.key}>
                  {sep}
                  {part.node}
                </Fragment>
              );
            })}
          </span>
        </span>
      </button>
      {expanded ? (
        <HistoryRunDetails run={run} schedule={schedule} id={detailsId} onShowRun={onShowRun} />
      ) : null}
    </div>
  );
}
