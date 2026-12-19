import {
  AlertTriangle,
  CalendarClock,
  CalendarOff,
  Link2Off,
  Power,
  PowerOff,
  TriangleAlert,
} from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  ShowInHistoryMenuItem,
  Spinner,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { blockedMark, wordMark } from "@/components/Sidebar/wordMark";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { useReorderRow } from "@/hooks/useListReorder";
import { t, tf } from "@/i18n/catalog";
import type { ScheduleView } from "@/types/schedule";
import { rowTooltip } from "@/utils/rowTooltip";
import { describeRule } from "./scheduleForm";
import { lastRunAttention, lastRunText, scheduleState, summarizeAttempt } from "./scheduleStatus";

/** Props of {@link ScheduleRow}. */
export interface ScheduleRowProps {
  schedule: ScheduleView;
  paused: boolean;
  /** The automation's name. */
  action: string;
  /** The connections' names, or the group's. */
  targets: string;
  /** The list's schedule names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** Why it is blocked ("Blocked · …"), or `null`. */
  blocked: string | null;
  /** Choosing another connection would let it run. */
  repairable?: boolean;
  onRepair?: () => void;
  /** It was just saved: the shared just-saved mark (#7954). */
  justSaved?: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onShowHistory: () => void;
  /** Rename it in place (F2, the menu's Rename). */
  onRename: () => void;
  onDelete: () => void;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: TreeListRowRoving;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** Move it one row up (`-1`) or down (`1`) in the user's order (#7906). */
  onMove?: (delta: -1 | 1) => void;
  /** Whether it can move up / down (the first / last row cannot). */
  canMove?: (delta: -1 | 1) => boolean;
}

/** What {@link scheduleRowTooltip} says. */
export interface ScheduleRowTooltipInput {
  description?: string | null;
  /** Its state: "Next run …", "Running now", "Off". */
  state: string;
  /** Its rule in words. */
  rule: string;
  /** What it runs where. */
  what: string;
  /** Why it will not run, with how to fix it. */
  blocked?: string | null | false;
  /** How its last run ended. */
  last?: string | null;
}

/**
 * The schedule row's tooltip lines under its name (#6024, #8199), the shared
 * recipe: its state with its rule (what an "Off" or "Paused" mark says), then
 * its description, what it runs where, why it will not run and how its last
 * run ended.
 */
export function scheduleRowTooltip({
  description,
  state,
  rule,
  what,
  blocked,
  last,
}: ScheduleRowTooltipInput): string[] {
  return rowTooltip({
    state: `${state} · ${rule}`,
    facts: [description?.trim(), what, blocked, last],
  });
}

/** The drag type of a schedule row (#7906). */
export const SCHEDULE_REORDER_TYPE = "schedule";

/**
 * One schedule in the list (#6024), on the shared tree row (#8114): its icon
 * (a struck calendar while it is off), its name and at most one mark: running,
 * cannot run, the last run failed or did not happen, or the word "Off" or
 * "Paused" that must read at rest. Its Switch off (or on) icon button and
 * "…" show on hover, focus and selection. When it runs next, what it runs where and how its last run
 * ended are its tooltip and accessible description; Edit, Choose a
 * connection and Show in History are in its menu.
 */
export function ScheduleRow({
  schedule: s,
  paused,
  action,
  targets,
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
  rowProps,
  rename,
  onMove,
  canMove,
}: ScheduleRowProps) {
  // The shared reorder row (#7906): drag it onto another schedule to put it
  // there, as in Connections. Not while its name is being edited.
  const reorder = useReorderRow({
    id: s.id,
    type: SCHEDULE_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  const state = scheduleState(s, paused, blocked !== null);
  const rule = describeRule(s.rule);
  const last = s.lastResult ? summarizeAttempt(s.lastResult) : null;
  const lastText = last ? lastRunText(last) : null;
  const attention = lastRunAttention(s);
  const what = tf("schedule.row.what", { action, targets });
  const toggleLabel = tf(s.enabled ? "schedule.toggle.off" : "schedule.toggle.on", {
    name: s.name,
  });

  // The one mark, most urgent first; the rest is in the tooltip.
  const mark = s.running ? (
    <TreeRowMark text={state} tone="strong" testId={`schedule-running-${s.id}`}>
      <Spinner size={ICON_SIZE.xs} label={null} />
    </TreeRowMark>
  ) : blocked && repairable ? (
    <TreeRowMark text={blocked} tone="warning" testId={`schedule-blocked-${s.id}`}>
      <Link2Off size={ICON_SIZE.xs} aria-hidden="true" />
    </TreeRowMark>
  ) : blocked ? (
    // Held back until something changes: the one "Blocked" mark of every list (#8205).
    <TreeRowMark {...blockedMark(blocked)} testId={`schedule-blocked-${s.id}`} />
  ) : attention && lastText ? (
    <TreeRowMark
      text={lastText}
      tone={attention}
      testId={`schedule-attention-${s.id}`}
      dataAttributes={{ "data-kind": last?.kind }}
    >
      {attention === "error" ? (
        <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
      ) : (
        <TriangleAlert size={ICON_SIZE.xs} aria-hidden="true" />
      )}
    </TreeRowMark>
  ) : !s.enabled || paused ? (
    <TreeRowMark
      {...wordMark(!s.enabled ? "schedule.state.off" : "schedule.state.paused", state, rule)}
      testId={`schedule-status-${s.id}`}
      dataAttributes={{ "data-state": !s.enabled ? "off" : "paused" }}
    />
  ) : null;

  // One item list for the right-click menu, the "…" button and Shift+F10 (#7908).
  const menu = (
    <>
      <MenuItem
        icon={s.enabled ? <PowerOff size={ICON_SIZE.sm} /> : <Power size={ICON_SIZE.sm} />}
        onSelect={() => onToggle(!s.enabled)}
        data-testid={`schedule-menu-toggle-${s.id}`}
      >
        {t(s.enabled ? "schedule.menu.switchOff" : "schedule.menu.switchOn")}
      </MenuItem>
      <ShowInHistoryMenuItem onSelect={onShowHistory} testId={`schedule-menu-history-${s.id}`} />
      <MenuSeparator />
      <EditMenuItem onSelect={onEdit} enterOpens testId={`schedule-menu-edit-${s.id}`} />
      {repairable && onRepair && (
        <MenuItem onSelect={onRepair} data-testid={`schedule-repair-${s.id}`}>
          {t("schedule.repair")}
        </MenuItem>
      )}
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

  // The row's one hover action, as Pause is on a monitor (#8146): an icon
  // button that switches it off or on, the menu's first item. Pointer-only:
  // the menu and the row's keys reach it too. The editor keeps the switch.
  const toggle = (
    <Tooltip
      content={t(s.enabled ? "schedule.menu.switchOff" : "schedule.menu.switchOn")}
      side="top"
    >
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={toggleLabel}
        aria-hidden="true"
        tabIndex={-1}
        errorToast={false}
        data-testid={`schedule-enable-${s.id}`}
        data-enabled={s.enabled ? "true" : "false"}
        icon={
          s.enabled ? (
            <PowerOff size={ROW_ACTION_ICON_SIZE} />
          ) : (
            <Power size={ROW_ACTION_ICON_SIZE} />
          )
        }
        onClick={(e) => {
          e.stopPropagation();
          onToggle(!s.enabled);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  return (
    <TreeListRow
      menu={menu}
      name={s.name}
      siblingNames={siblingNames}
      icon={
        s.enabled ? (
          <CalendarClock size={ICON_SIZE.md} aria-hidden="true" data-icon="on" />
        ) : (
          <CalendarOff size={ICON_SIZE.md} aria-hidden="true" data-icon="off" />
        )
      }
      mark={mark}
      action={toggle}
      details={scheduleRowTooltip({
        description: s.description,
        state,
        rule,
        what,
        blocked: blocked && (repairable ? `${blocked} ${t("schedule.repairHint")}` : blocked),
        last: lastText,
      })}
      ariaLabel={[s.name, state].join(", ")}
      rowProps={rowProps}
      justSaved={justSaved}
      indentPx={treeRowPaddingLeft(0)}
      unavailable={blocked !== null}
      reorder={reorder}
      rename={rename}
      onDoubleClick={onEdit}
      className="schedule-item"
      wrapperTestId={`schedule-row-${s.id}`}
      testId={`schedule-item-${s.id}`}
      nameTestId={`schedule-name-${s.id}`}
      moreTestId={`schedule-more-${s.id}`}
      renameTestId={`schedule-rename-${s.id}`}
      dataAttributes={{
        "data-enabled": s.enabled ? "true" : "false",
        "data-last": last?.kind,
      }}
    />
  );
}
