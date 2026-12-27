import { useRef, type HTMLAttributes } from "react";
import { ChevronRight, Pencil, Play } from "lucide-react";
import {
  BreakableToken,
  Button,
  DetailsList,
  DetailsRow,
  MenuItem,
  RowMenu,
  rowActionsClassName,
  rowClassName,
  TruncatedText,
} from "@/components/ui";
import { attemptLabel, attemptTone } from "@/components/Schedules/scheduleStatus";
import { t, tf } from "@/i18n/catalog";
import { HistoryDetailsMenuItem } from "./HistoryRunMenuItems";
import { formatAbsoluteTime, formatDayTime } from "@/utils/formatters";
import { openRunPicker } from "@/services/contextCommands";
import { useAppStore } from "@/store/appStore";
import { nextStepAfterGap } from "./historyFormat";
import { RunOutcomeIcon } from "./RunOutcomeIcon";
import { useRevealWhenOpened } from "./useRevealWhenOpened";
import type { ScheduleGap } from "./historyEntries";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link HistoryGapRow}. */
export interface HistoryGapRowProps {
  gap: ScheduleGap;
  expanded: boolean;
  onToggle: (id: string) => void;
  /** Roving-tabindex ref wiring the row into the history's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus). */
  rowProps?: HTMLAttributes<HTMLDivElement>;
}

/**
 * A scheduled time at which nothing ran (#6024), in the History between the runs:
 * the row says so in a word, and opens to which schedule it was and why. Its
 * row menu (#7967) shows or hides that, edits the schedule or runs the
 * automation now. It is not a record of its own, so nothing removes it.
 */
export function HistoryGapRow({ gap, expanded, onToggle, rowRef, rowProps }: HistoryGapRowProps) {
  const { summary } = gap;
  const detailsId = `automation-gap-details-${gap.id}`;
  const label = attemptLabel(summary.kind);
  const next = nextStepAfterGap(summary);
  const openScheduleEditor = useAppStore((s) => s.openScheduleEditor);
  const row = useRef<HTMLDivElement>(null);
  useRevealWhenOpened(row, expanded);
  return (
    <div
      ref={row}
      className="automation-history__run"
      role="none"
      data-testid={`automation-gap-${gap.id}`}
      data-kind={summary.kind}
      data-expanded={expanded ? "true" : "false"}
    >
      <RowMenu
        items={
          <>
            <HistoryDetailsMenuItem id={gap.id} expanded={expanded} onToggle={onToggle} />
            <MenuItem
              icon={<Pencil size={ICON_SIZE.sm} />}
              onSelect={() => openScheduleEditor({ scheduleId: gap.scheduleId })}
              data-testid={`automation-gap-menu-edit-${gap.id}`}
            >
              Edit schedule
            </MenuItem>
            <MenuItem
              icon={<Play size={ICON_SIZE.sm} />}
              onSelect={() => openRunPicker(gap.automationId)}
              data-testid={`automation-gap-menu-run-${gap.id}`}
            >
              Run now…
            </MenuItem>
          </>
        }
        label={tf("rowMenu.more", { name: gap.automationName })}
        buttonTestId={`automation-gap-more-${gap.id}`}
        buttonSize="xs"
      >
        {(more) => (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a roving-tabindex tree row: its role, tabIndex and focus come with rowProps, and the tree's onKeyDown handles its keys (Enter shows or hides the details)
          <div
            ref={rowRef}
            {...rowProps}
            className={`${rowClassName({ reveal: true })} automation-history__row`}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            data-testid={`automation-gap-toggle-${gap.id}`}
            onClick={() => onToggle(gap.id)}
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
            <span className="automation-history__main">
              <TruncatedText className="automation-history__name" keepEnd={8}>
                {gap.automationName}
              </TruncatedText>
              {/* The run rows' second line (#6318): "Missed · today 02:00", each part
              with its own separator, the leading one clipped. */}
              <span
                className="automation-history__line"
                title={`${label} · ${formatDayTime(summary.when)}`}
              >
                <span className="automation-history__parts">
                  <span className="automation-history__part" data-part="outcome">
                    <span className="automation-history__sep" aria-hidden="true">
                      ·
                    </span>
                    <RunOutcomeIcon tone={attemptTone(summary.kind)} />
                    <span className="automation-history__outcome">{label}</span>
                  </span>
                  <span className="automation-history__part" data-part="time">
                    <span className="automation-history__sep" aria-hidden="true">
                      ·
                    </span>
                    <time
                      className="automation-history__time"
                      dateTime={summary.when}
                      title={formatAbsoluteTime(summary.when)}
                      data-testid={`automation-gap-time-${gap.id}`}
                    >
                      {formatDayTime(summary.when)}
                    </time>
                  </span>
                </span>
              </span>
            </span>
            <span className={`automation-history__more ${rowActionsClassName()}`}>{more}</span>
          </div>
        )}
      </RowMenu>
      {expanded ? (
        <div className="automation-history__details" id={detailsId} data-testid={detailsId}>
          <DetailsList density="compact" className="automation-history__facts">
            <DetailsRow label={t("automationHistory.schedule")}>{gap.scheduleName}</DetailsRow>
            <DetailsRow label="Outcome">{label}</DetailsRow>
            <DetailsRow label={summary.kind === "missed" ? t("automationHistory.due") : "When"}>
              {formatDayTime(summary.when)}
            </DetailsRow>
            <DetailsRow
              label={t("automationHistory.reason")}
              data-testid={`automation-gap-reason-${gap.id}`}
            >
              <BreakableToken text={summary.reason ?? t("schedule.last.unknownReason")} />
            </DetailsRow>
            {next !== null ? (
              <DetailsRow label="What to do" data-testid={`automation-gap-next-${gap.id}`}>
                {next}
              </DetailsRow>
            ) : null}
          </DetailsList>
          <div className="automation-history__actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<Pencil size={ICON_SIZE.xs} />}
              onClick={() => openScheduleEditor({ scheduleId: gap.scheduleId })}
              data-testid={`automation-gap-edit-${gap.id}`}
            >
              Edit schedule
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Play size={ICON_SIZE.xs} />}
              onClick={() => openRunPicker(gap.automationId)}
              data-testid={`automation-gap-run-${gap.id}`}
            >
              Run now…
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
