import { useRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { CalendarClock, ChevronRight, CornerDownRight, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Badge,
  DeleteMenuItem,
  NewMark,
  RowMenu,
  rowActionsClassName,
  rowClassName,
  TruncatedText,
} from "@/components/ui";
import { tf } from "@/i18n/catalog";
import { HistoryRunMenuItems } from "./HistoryRunMenuItems";
import { RunOutcomeIcon } from "./RunOutcomeIcon";
import type { RunSchedule } from "./historyEntries";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { formatAbsoluteTime } from "@/utils/formatters";
import { useRevealWhenOpened } from "./useRevealWhenOpened";
import { historyTagMin, historyTargetMin, useHistoryLineFit } from "./historyLineFit";
import { HistoryRunDetails } from "./HistoryRunDetails";
import {
  automationRunLineOutcome,
  automationRunRowOutcome,
  automationRunRowTone,
  automationRunTargetParts,
  automationRunTargetText,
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
  /**
   * Another run of its automation, started the same way, ended in the same
   * minute on another terminal (#7246, #8118): the terminals those rows show,
   * this one's included. Line 2 then keeps the terminal longer than the time,
   * cut so the part where the names part stays.
   */
  twinTargets?: readonly string[];
  /**
   * It ended after the History was last open (#9308): the shared "New" mark
   * stands after its name until the History has been open and closed again.
   */
  unseen?: boolean;
  /** How deep it sits under the run that started it (#6342); `0` = a top-level run. */
  depth?: number;
  /** Remove the run from the history, with Undo (Delete, the menu's last item). */
  onRemove: (run: AutomationRun) => void;
  /** Roving-tabindex ref wiring the row into the history's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus). */
  rowProps?: HTMLAttributes<HTMLDivElement>;
}

/**
 * The order in which line 2's parts give way when it is short of room (#8076):
 * the trigger first, then the terminal, which tells runs of one automation
 * apart (#8118), then the time; the outcome word stays.
 */
const GIVE_WAY = ["tag", "target", "time", "outcome"];
/**
 * A twin run's (#7246, #8118): only its terminal tells it from a run that
 * ended with it, so the terminal is the part that stays. The time and the
 * outcome word give way first; the outcome icon, of its own shape (#6214),
 * still says how it ended, and the word is in the tooltip.
 */
const TWIN_GIVE_WAY = ["tag", "time", "outcome", "target"];

/** The mark of who started a run, beside its dot; `null` for you (#6183, macro-3). */
function originMark(origin: AutomationRun["origin"]): {
  kind: "schedule" | "trigger" | "automation";
  label: string;
  Icon: LucideIcon;
} | null {
  switch (origin) {
    case "scheduled":
      return { kind: "schedule", label: "Started by a schedule", Icon: CalendarClock };
    case "on-connect":
    case "on-disconnect":
    case "on-output-match":
      return { kind: "trigger", label: "Started by a trigger", Icon: MEANING_ICONS.automation };
    case "run-by-automation":
      return { kind: "automation", label: "Started by another automation", Icon: CornerDownRight };
    default:
      return null;
  }
}

/**
 * One row of the Automation history (#5818, slice 9), a shared two-line row
 * (#8076): its outcome icon, then on exactly two lines the automation's name,
 * and how it started, where, when and how it ended (#6247). The name has the row's full width; a long
 * one is cut so the part that tells it apart from the other names stays
 * (`nameKeepEnd`), and shows in full in a tooltip. Filtered or not, the row
 * reads the same (#6318): the name, then how it started ("by you", "from
 * palette", "by History caller") · the terminal it ran on ("on pr-auto-ssh",
 * #7246) · time · outcome, so rows that all completed still read apart
 * (#6700), and so do two runs of one automation on two terminals that ended
 * together (#7246). Line 2 never wraps: when it is too long, the trigger gives
 * way before the terminal (#8118), the time and the outcome word stay whole,
 * and the whole line is in its tooltip (#8076). Every outcome is a
 * word with an
 * icon of its own shape, so colour is never the only signal (#6214);
 * runs of one minute in the whole history show seconds. The rest is in the
 * details the row discloses.
 *
 * The row is a tree row with the one row menu (#7967): right-click, "…" and
 * Shift+F10 show or hide its details, open its automation, run it again or
 * show its terminal, and "Remove from history" last (Delete). Enter shows or
 * hides the details.
 */
export function HistoryRunRow({
  run,
  schedule,
  expanded,
  onToggle,
  onShowRun,
  showSeconds = false,
  twinTargets,
  depth = 0,
  unseen = false,
  nameKeepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
  onRemove,
  rowRef,
  rowProps,
}: HistoryRunRowProps) {
  const detailsId = `automation-run-details-${run.id}`;
  const row = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  useRevealWhenOpened(row, expanded);
  const mark = originMark(run.origin);
  // How it started, on every row, filtered or not: one row model (#6318).
  const trigger = automationRunTrigger(run, schedule?.name);
  const triggerParts = automationRunTriggerParts(run, schedule?.name);
  // A caller's name keeps its end, the part that tells callers apart.
  const tagKeepEnd = run.origin === "run-by-automation" ? MIDDLE_TRUNCATION_TAIL_CHARS : 0;
  // Completed with failed steps is a warning, in words and by its icon (#6492):
  // the tone picks the outcome's glyph, as on every History line (#8585).
  const tone = automationRunRowTone(run);
  const outcome = automationRunRowOutcome(run);
  // Short on line 2, so a warning run keeps its time and terminal (#9095); the
  // tooltip and a reader of the icon get the whole outcome.
  const lineOutcome = automationRunLineOutcome(run);
  // The terminal it typed into (#7246); an older record without one has no part.
  const target = automationRunTargetParts(run);

  // Today's runs by their time alone: the trigger needs the room more (#6326).
  const time = historyRowTime(run.endedAt, undefined, showSeconds);
  // The parts of the second line that have something to say, joined by one
  // separator each: an empty part never leaves a doubled "· ·" (#6318). How it
  // started leads: every row read "Completed" first, the one word that did not
  // tell them apart (#6700); the outcome's icon leads the row anyway.
  const lineParts = presentRowParts<{ key: string; text: string | null; node: ReactNode }>(
    [
      {
        key: "tag",
        text: trigger,
        node: (
          // When the line is too long, only the name in it is cut, with an
          // ellipsis, never "by" / "from" (#6326, #8076).
          // A caller's name keeps its end, the part that tells callers apart.
          <Badge className="automation-history__tag" data-testid={`automation-run-tag-${run.id}`}>
            <span
              className="automation-history__tag-fixed"
              data-testid={`automation-run-tag-prefix-${run.id}`}
            >
              {triggerParts.before}
            </span>
            {triggerParts.name && (
              <TruncatedText className="automation-history__tag-name" keepEnd={tagKeepEnd}>
                {triggerParts.name}
              </TruncatedText>
            )}
            {triggerParts.after && (
              <span className="automation-history__tag-fixed">{triggerParts.after}</span>
            )}
          </Badge>
        ),
      },
      {
        key: "target",
        text: automationRunTargetText(run),
        node: target ? (
          // Cut like the trigger: only the name, in its middle, so the end
          // that tells terminals apart ("…-ssh-1" / "…-ssh-2") stays (#7246);
          // a twin's keeps where its name parts from its twins' (#8118).
          <span
            className="automation-history__terminal"
            data-testid={`automation-run-row-target-${run.id}`}
          >
            <span className="automation-history__terminal-fixed">{target.before}</span>
            <TruncatedText
              className="automation-history__terminal-name"
              keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
              siblings={twinTargets}
            >
              {target.name}
            </TruncatedText>
            {target.after && (
              <span className="automation-history__terminal-fixed">{target.after}</span>
            )}
          </span>
        ) : null,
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
        key: "outcome",
        text: lineOutcome,
        node: (
          // Always in words: an icon's colour alone says nothing to many (#6214).
          <span
            className="automation-history__outcome"
            data-status={run.status}
            data-testid={`automation-run-outcome-${run.id}`}
          >
            {lineOutcome}
          </span>
        ),
      },
    ],
    (part) => part.text
  );

  // Line 2 never wraps (#8076): the trigger is cut in its name, then goes;
  // then the terminal, cut in its middle (#8118); then the time. The outcome
  // word stays, except on a twin run (#7246), whose terminal stays instead.
  const fit = useHistoryLineFit(
    line,
    lineParts.map((part) => ({
      key: part.key,
      text: part.text ?? "",
      min:
        part.key === "tag"
          ? historyTagMin(triggerParts, tagKeepEnd)
          : part.key === "target" && target
            ? historyTargetMin(target, MIDDLE_TRUNCATION_TAIL_CHARS, twinTargets)
            : undefined,
    })),
    twinTargets ? TWIN_GIVE_WAY : GIVE_WAY
  );

  return (
    <div
      ref={row}
      className="automation-history__run"
      role="none"
      data-testid={`automation-run-${run.id}`}
      data-origin={run.origin}
      data-status={run.status}
      data-expanded={expanded ? "true" : "false"}
      data-unseen={unseen ? "true" : undefined}
      data-depth={depth}
      style={depth > 0 ? ({ "--automation-history-depth": depth } as CSSProperties) : undefined}
    >
      <RowMenu
        items={
          <>
            <HistoryRunMenuItems run={run} expanded={expanded} onToggle={onToggle} />
            <DeleteMenuItem
              kind="historyEntry"
              onSelect={() => onRemove(run)}
              testId={`automation-run-menu-remove-${run.id}`}
            />
          </>
        }
        label={tf("rowMenu.more", { name: run.automationName })}
        buttonTestId={`automation-run-more-${run.id}`}
        buttonSize="xs"
      >
        {(more) => (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a roving-tabindex tree row: its role, tabIndex and focus come with rowProps, and the tree's onKeyDown handles its keys (Enter shows or hides the details)
          <div
            ref={rowRef}
            {...rowProps}
            className={`${rowClassName({ reveal: true, density: "two-line" })} automation-history__row`}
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
            <RunOutcomeIcon
              tone={tone}
              // The word gave way on a twin run (#8118): the icon says it instead.
              {...(fit?.outcome === "hidden" ? { role: "img", "aria-label": outcome } : {})}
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
                {unseen ? <NewMark data-testid={`automation-run-new-${run.id}`} /> : null}
              </span>
              {/* The second line: trigger · terminal · time · outcome, so the name keeps the width
              (#6247). It never wraps (#8076): the trigger's and the terminal's names
              give way, the time and the outcome stay whole. Each part carries its own
              separator; the line clips the one that would lead it (#6318). All of it
              is in the tooltip, however much is cut (#6326). */}
              <span
                ref={line}
                className="automation-history__line"
                title={lineParts
                  .map((part) => (part.key === "outcome" ? outcome : part.text))
                  .join(" · ")}
              >
                <span className="automation-history__parts">
                  {lineParts.map((part) => (
                    <span
                      key={part.key}
                      className="automation-history__part"
                      data-part={part.key}
                      data-fit={fit?.[part.key]}
                      hidden={fit?.[part.key] === "hidden"}
                    >
                      <span className="automation-history__sep" aria-hidden="true">
                        ·
                      </span>
                      {part.node}
                    </span>
                  ))}
                </span>
              </span>
            </span>
            <span className={`automation-history__more ${rowActionsClassName()}`}>{more}</span>
          </div>
        )}
      </RowMenu>
      {expanded ? (
        <HistoryRunDetails run={run} schedule={schedule} id={detailsId} onShowRun={onShowRun} />
      ) : null}
    </div>
  );
}
