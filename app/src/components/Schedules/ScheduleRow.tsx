import { forwardRef } from "react";
import { Pencil } from "lucide-react";
import {
  Button,
  CutName,
  DeleteMenuItem,
  EditMenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  RowMenu,
  ShowInHistoryMenuItem,
  StatusDot,
  Toggle,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { SidebarListItem } from "@/components/SidebarListItem";
import { useReorderRow } from "@/hooks/useListReorder";
import { MiddleEllipsis } from "@/components/ServiceListItem/MiddleEllipsis";
import { t, tf } from "@/i18n/catalog";
import type { ScheduleView } from "@/types/schedule";
import { describeRule } from "./scheduleForm";
import { attemptTone, lastRunText, scheduleState, summarizeAttempt } from "./scheduleStatus";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link ScheduleRow}. */
export interface ScheduleRowProps {
  schedule: ScheduleView;
  paused: boolean;
  /** The automation's name. */
  action: string;
  /** The connections' names, or the group's. */
  targets: string;
  /**
   * The automations the list's schedules run, for the action's sibling-aware
   * cut (#6494): two that share their start keep the word they part at.
   */
  actionSiblings?: readonly string[];
  /** The list's schedule names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** Why it will not run, or `null`. */
  blocked: string | null;
  /** Choosing another connection would let it run. */
  repairable?: boolean;
  onRepair?: () => void;
  /** It was just saved: tint the row briefly. */
  justSaved?: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onShowHistory: () => void;
  /** Rename it in place (F2, the menu's Rename). */
  onRename: () => void;
  onDelete: () => void;
  /** The list's roving-focus props for this row (without its ref). */
  rovingProps?: Omit<FlatRovingItemProps<HTMLDivElement>, "ref">;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** Move it one row up (`-1`) or down (`1`) in the user's order (#7906). */
  onMove?: (delta: -1 | 1) => void;
  /** Whether it can move up / down (the first / last row cannot). */
  canMove?: (delta: -1 | 1) => boolean;
}

/** The drag type of a schedule row (#7906). */
export const SCHEDULE_REORDER_TYPE = "schedule";

/**
 * One schedule in the list (#6024). Unlike other rows it shows more than names:
 * when it next runs, what it runs where, and how its last run ended and why are
 * the questions the list exists to answer, and nothing else in the app answers
 * them. None of that text is cut. The switch is the only sign of on and off; a
 * coloured dot always means an outcome.
 */
export const ScheduleRow = forwardRef<HTMLDivElement, ScheduleRowProps>(function ScheduleRow(
  {
    schedule: s,
    paused,
    action,
    targets,
    actionSiblings,
    siblingNames,
    blocked,
    repairable = false,
    onRepair,
    justSaved = false,
    onToggle,
    onEdit,
    onShowHistory,
    onRename,
    onDelete,
    rovingProps,
    rename,
    onMove,
    canMove,
  },
  ref
) {
  // The shared reorder row (#7906): drag it onto another schedule to put it
  // there, as in Connections. Not while its name is being edited.
  const reorder = useReorderRow({
    id: s.id,
    type: SCHEDULE_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  const state = scheduleState(s, paused, blocked !== null);
  const last = s.lastResult ? summarizeAttempt(s.lastResult) : null;
  const what = tf("schedule.row.what", { action, targets });
  // The words around the action ("on"): the action itself is cut on its own.
  const [beforeAction, afterAction] = t("schedule.row.whatPrefix").split("{action}");
  // One item list for the right-click menu, the "…" button and Shift+F10 (#7908).
  const menu = (
    <>
      <ShowInHistoryMenuItem onSelect={onShowHistory} testId={`schedule-menu-history-${s.id}`} />
      <MenuSeparator />
      <EditMenuItem onSelect={onEdit} enterOpens testId={`schedule-menu-edit-${s.id}`} />
      <RenameMenuItem onSelect={onRename} testId={`schedule-menu-rename-${s.id}`} />
      {onMove && (
        <MoveMenuItems
          onMove={onMove}
          canMoveUp={canMove?.(-1) ?? true}
          canMoveDown={canMove?.(1) ?? true}
          testIdOf={(d) => `schedule-menu-move-${d}-${s.id}`}
        />
      )}
      <DeleteMenuItem onSelect={onDelete} testId={`schedule-menu-delete-${s.id}`} />
    </>
  );
  return (
    <RowMenu
      items={menu}
      label={tf("schedule.menu.label", { name: s.name })}
      buttonTestId={`schedule-more-${s.id}`}
      disabled={rename !== undefined}
    >
      {(more) => (
        <SidebarListItem
          ref={ref}
          {...rovingProps}
          reorder={reorder}
          rename={rename}
          testId={`schedule-item-${s.id}`}
          className={justSaved ? "automation-item--just-saved" : undefined}
          name={s.name}
          nameSiblings={siblingNames}
          nameTestId={`schedule-name-${s.id}`}
          description={s.description}
          descriptionTestId={`schedule-description-${s.id}`}
          tooltip={[what]}
          actionsVisible
          actions={
            <>
              <Tooltip content="Edit" side="top">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={`Edit ${s.name}`}
                  data-testid={`schedule-edit-${s.id}`}
                  icon={<Pencil size={ICON_SIZE.xs} />}
                  onClick={onEdit}
                />
              </Tooltip>
              {more}
            </>
          }
          details={
            <>
              {/* The switch sits on the state line it changes, so the name keeps the
              header's width beside only Edit and More (#6327, rows-1). */}
              <span className="schedules__line schedules__line--state">
                {/* The state and the cadence each wrap whole: never "Every" at a
                line's end and "minute" alone on the next (#6342, rows-3), and
                never a "·" opening the cadence's line (#6448): each part carries
                the "·" before it, and the line clips the one leading a line. */}
                <span className="schedules__parts-line">
                  <span className="schedules__parts">
                    <span
                      className="schedules__part schedules__state"
                      data-state={!s.enabled ? "off" : paused ? "paused" : "on"}
                      data-testid={`schedule-status-${s.id}`}
                    >
                      {state}
                    </span>{" "}
                    <span className="schedules__part schedules__rule">
                      <span data-testid={`schedule-rule-${s.id}`}>{describeRule(s.rule)}</span>
                    </span>
                  </span>
                </span>
                <Toggle
                  checked={s.enabled}
                  onCheckedChange={onToggle}
                  aria-label={tf(s.enabled ? "schedule.toggle.off" : "schedule.toggle.on", {
                    name: s.name,
                  })}
                  data-testid={`schedule-enable-${s.id}`}
                />
              </span>
              {/* One line: a long automation or connection name is cut in its
              middle, never wrapped inside it; the whole line is in the row's
              tooltip. The automation is cut against the list's others, so two
              that share their start keep the word they part at (#6494). */}
              <span
                className="schedules__line schedules__line--what"
                data-testid={`schedule-what-${s.id}`}
              >
                {beforeAction.trim() && <span>{beforeAction.trim()} </span>}
                <span
                  className="schedules__what-action"
                  data-testid={`schedule-what-action-${s.id}`}
                >
                  <CutName text={action} siblings={actionSiblings} tooltip />
                </span>{" "}
                {afterAction?.trim() && (
                  <span className="schedules__what-joint">{afterAction.trim()}</span>
                )}{" "}
                <MiddleEllipsis text={targets} />
              </span>
              {blocked ? (
                <span
                  className="schedules__line schedules__line--warning"
                  data-testid={`schedule-blocked-${s.id}`}
                >
                  {blocked}
                  {repairable && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="schedules__link"
                        onClick={onRepair}
                        data-testid={`schedule-repair-${s.id}`}
                      >
                        {t("schedule.repair")}
                      </button>
                    </>
                  )}
                </span>
              ) : null}
              {last ? (
                <span
                  className="schedules__line schedules__line--last"
                  data-kind={last.kind}
                  data-testid={`schedule-last-${s.id}`}
                >
                  <StatusDot tone={attemptTone(last.kind)} size="sm" ariaHidden />
                  <span>
                    {lastRunText(last)}
                    {last.kind !== "completed" && (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="schedules__link"
                          onClick={onShowHistory}
                          data-testid={`schedule-last-history-${s.id}`}
                        >
                          {t("rowMenu.showInHistory")}
                        </button>
                      </>
                    )}
                  </span>
                </span>
              ) : null}
            </>
          }
        />
      )}
    </RowMenu>
  );
});
