import { CalendarClock, ListChecks, Play, Plus, Settings, ZapOff } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  ShowInHistoryMenuItem,
  StopIcon,
} from "@/components/ui";
import { MoveToFolderSubmenu } from "@/components/Sidebar/MoveToFolderSubmenu";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { t, tf } from "@/i18n/catalog";
import { EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import type { BlockingSettingCategory } from "@/utils/runBlocked";
import { editStepLabel, type FailedStep } from "@/store/slices/automationRunActions";
import type { AutomationRunTarget } from "./AutomationRow";
import type { AutomationReasonStepId, AutomationRowReason } from "./automationRowReason";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { localKeyShortcut } from "@/services/localKeys";
/** Everything a row's menus can do with one automation. */
export interface AutomationRowActions {
  /** Run on the active terminal (or ask where, without one). */
  onRun: (automationId: string) => void;
  /** Stop every run of the automation. */
  onStop: (automationId: string) => void;
  /** Open the run picker. */
  onRunOn: (automationId: string) => void;
  /** Open its editor, at `step` when given (a failed run's, #9304). */
  onEdit: (automationId: string, step?: FailedStep) => void;
  /** Rename it in place (F2). */
  onRename: (automationId: string) => void;
  /** Open the schedule editor with it picked. */
  onSchedule: (automationId: string) => void;
  /** Show its runs in the History section. */
  onShowHistory: (automationId: string) => void;
  /** Save a copy. */
  onDuplicate: (automationId: string) => void;
  /** Start a new step-by-step automation that runs this one. */
  onUseInNew: (automationId: string) => void;
  /** Ask, then delete it. */
  onDelete: (automationId: string) => void;
  /** Move it one row up (`-1`) or down (`1`) in the user's order (#7906). */
  onMove: (automationId: string, delta: -1 | 1) => void;
  /** Whether it can move up / down (the first / last row cannot). */
  canMove: (automationId: string, delta: -1 | 1) => boolean;
  /** Every folder by its path, for Move to folder (#7907). */
  folderTargets: readonly FolderMoveTarget[];
  /** Put it into a folder; `null` is the top level (#7907). */
  onMoveToFolder: (automationId: string, folderId: string | null) => void;
}

/**
 * How far a run is, without the "in <terminal>, " its Show entry already names:
 * the row menu and the status bar's Automations chip (#9552) say it alike.
 */
export function howFar(target: AutomationRunTarget): string {
  const where = `in ${target.label}, `;
  return target.progress.startsWith(where) ? target.progress.slice(where.length) : target.progress;
}

interface AutomationRowMenuProps {
  automationId: string;
  /** Its name, for the per-terminal entries. */
  name: string;
  /** The folder it is in; `null` at the top level. */
  folderId: string | null;
  /** The terminals it runs on right now (#8097): each one to show or stop. */
  targets: readonly AutomationRunTarget[];
  /**
   * Why it cannot run (the row's tooltip says it too), or `null` when it can.
   * Run and Run on… are off with this reason (#9023).
   */
  blockedReason: string | null;
  /**
   * What its reason line says (#9304), `null` without one: its steps lead the
   * menu, as a service's menu lists its reason's steps first (#8787).
   */
  reason: AutomationRowReason | null;
  /** The Settings category its Open settings step opens, which the item names. */
  blockingSetting: BlockingSettingCategory | null;
  /** Take one of the reason's steps, as the reason line does. */
  onReasonStep: (step: AutomationReasonStepId) => void;
  /** Its triggers' switch (#5674); `null` when nothing could start it. */
  triggersOn: boolean | null;
  onSetTriggers: (on: boolean) => void;
  /** Whether "New automation from this…" applies (typed keystrokes only). */
  canUseInNew: boolean;
  actions: AutomationRowActions;
}

/** Why Run on… is off while the automation runs (#9023). */
const ALREADY_RUNNING = "It is already running";

/**
 * The entries of a row's "…" menu and of its right-click menu: every action as
 * text, so nothing depends on recognising an icon. What the row used to show
 * as controls (#8097) is here too: the terminals it runs on, its triggers'
 * switch and the setting that keeps it from running.
 */
export function AutomationRowMenu({
  automationId: id,
  name,
  folderId,
  targets,
  blockedReason,
  reason,
  blockingSetting,
  onReasonStep,
  triggersOn,
  onSetTriggers,
  canUseInNew,
  actions,
}: AutomationRowMenuProps) {
  const running = targets.length > 0;
  const steps = reason?.steps ?? [];
  const leads = (step: AutomationReasonStepId) => steps.some((s) => s.id === step);
  return (
    <>
      {targets.map((target) => (
        <MenuItem
          key={`show-${target.key}`}
          onSelect={target.onShow}
          data-testid={`automation-target-show-${target.key}`}
        >
          {`${tf("automation.running.show", { tab: target.label })} (${howFar(target)})`}
        </MenuItem>
      ))}
      {targets.length > 1
        ? targets.map((target) => (
            <MenuItem
              key={`stop-${target.key}`}
              icon={<StopIcon size={ICON_SIZE.sm} />}
              onSelect={target.onStop}
              data-testid={`automation-target-stop-${target.key}`}
            >
              {tf("automation.stop.target", { target: target.label })}
            </MenuItem>
          ))
        : null}
      {steps.map((step) => (
        <ReasonStepItem
          key={step.id}
          automationId={id}
          step={step.id}
          label={step.label}
          editStep={reason?.editStep}
          setting={blockingSetting}
          onSelect={() => onReasonStep(step.id)}
        />
      ))}
      {running || steps.length > 0 ? <MenuSeparator /> : null}
      {running ? (
        <MenuItem
          icon={<StopIcon size={ICON_SIZE.sm} />}
          shortcut={localKeyShortcut("listRow", "run")}
          onSelect={() => actions.onStop(id)}
          data-testid={`automation-menu-stop-${id}`}
        >
          {targets.length > 1 ? tf("automation.stop.allLabel", { name }) : "Stop"}
        </MenuItem>
      ) : (
        <MenuItem
          icon={<Play size={ICON_SIZE.sm} />}
          disabledReason={blockedReason}
          shortcut={localKeyShortcut("listRow", "run")}
          onSelect={() => actions.onRun(id)}
          data-testid={`automation-menu-run-${id}`}
        >
          Run
        </MenuItem>
      )}
      <MenuItem
        icon={<ListChecks size={ICON_SIZE.sm} />}
        disabledReason={running ? ALREADY_RUNNING : blockedReason}
        onSelect={() => actions.onRunOn(id)}
        data-testid={`automation-menu-run-on-${id}`}
      >
        Run on…
      </MenuItem>
      <MenuItem
        icon={<CalendarClock size={ICON_SIZE.sm} />}
        onSelect={() => actions.onSchedule(id)}
        data-testid={`automation-menu-schedule-${id}`}
      >
        Schedule…
      </MenuItem>
      {triggersOn !== null ? (
        <MenuItem
          icon={
            triggersOn ? (
              <ZapOff size={ICON_SIZE.sm} />
            ) : (
              <MEANING_ICONS.automation size={ICON_SIZE.sm} />
            )
          }
          onSelect={() => onSetTriggers(!triggersOn)}
          data-testid={`automation-menu-triggers-${id}`}
          data-armed={triggersOn ? "true" : "false"}
        >
          {t(triggersOn ? "automation.menu.triggersOff" : "automation.menu.triggersOn")}
        </MenuItem>
      ) : null}
      {leads("history") ? null : (
        <ShowInHistoryMenuItem
          onSelect={() => actions.onShowHistory(id)}
          testId={`automation-menu-history-${id}`}
        />
      )}
      <MenuSeparator />
      {leads("edit") ? null : (
        <EditMenuItem
          onSelect={() => actions.onEdit(id)}
          enterOpens
          testId={`automation-menu-edit-${id}`}
        />
      )}
      <RenameMenuItem
        onSelect={() => actions.onRename(id)}
        testId={`automation-menu-rename-${id}`}
      />
      <DuplicateMenuItem
        onSelect={() => actions.onDuplicate(id)}
        testId={`automation-menu-duplicate-${id}`}
      />
      {canUseInNew ? (
        <MenuItem
          icon={<Plus size={ICON_SIZE.sm} />}
          onSelect={() => actions.onUseInNew(id)}
          data-testid={`automation-menu-use-in-new-${id}`}
        >
          New automation from this…
        </MenuItem>
      ) : null}
      <MoveToFolderSubmenu
        currentFolderId={folderId}
        targets={actions.folderTargets}
        onMove={(target) => actions.onMoveToFolder(id, target)}
        testIdPrefix={`automation-menu-move-folder-${id}`}
      />
      <MoveMenuItems
        onMove={(delta) => actions.onMove(id, delta)}
        canMoveUp={actions.canMove(id, -1)}
        canMoveDown={actions.canMove(id, 1)}
        testIdOf={(d) => `automation-menu-move-${d}-${id}`}
      />
      <DeleteMenuItem
        onSelect={() => actions.onDelete(id)}
        testId={`automation-menu-delete-${id}`}
      />
    </>
  );
}

/** Props of {@link ReasonStepItem}. */
interface ReasonStepItemProps {
  automationId: string;
  step: AutomationReasonStepId;
  /** The step's words on the reason line. */
  label: string;
  /** The step Edit opens the editor on, as the History's row menu names it. */
  editStep?: FailedStep;
  /** The Settings category Open settings opens. */
  setting: BlockingSettingCategory | null;
  onSelect: () => void;
}

/**
 * One step of the row's reason line as a menu item (#9304): the same steps,
 * in the same order, as the line under the row, worded as the History's run
 * menu words them. A menu has no line above it to say which switch, so the
 * setting's item names it in full.
 */
function ReasonStepItem({
  automationId: id,
  step,
  label,
  editStep,
  setting,
  onSelect,
}: ReasonStepItemProps) {
  switch (step) {
    case "history":
      return <ShowInHistoryMenuItem onSelect={onSelect} testId={`automation-menu-history-${id}`} />;
    case "edit":
      return (
        <EditMenuItem
          onSelect={onSelect}
          label={editStep ? `${editStepLabel(editStep)}…` : undefined}
          enterOpens={!editStep}
          testId={`automation-menu-edit-${id}`}
        />
      );
    case "again":
      return (
        <MenuItem
          icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
          onSelect={onSelect}
          data-testid={`automation-menu-again-${id}`}
        >
          {label}
        </MenuItem>
      );
    case "openSettings":
      return (
        <MenuItem
          icon={<Settings size={ICON_SIZE.sm} />}
          onSelect={onSelect}
          data-testid={`automation-menu-turn-on-${id}`}
        >
          {setting === "general"
            ? tf("automation.blocked.turnOnLabelGeneral", { setting: EXPERIMENTAL_SETTING_LABEL })
            : tf("automation.blocked.turnOnLabel", { setting: LOCAL_PROGRAMS_SETTING_LABEL })}
        </MenuItem>
      );
  }
}
