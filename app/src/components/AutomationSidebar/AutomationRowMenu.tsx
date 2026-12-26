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
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import type { AutomationRunTarget } from "./AutomationRow";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Everything a row's menus can do with one automation. */
export interface AutomationRowActions {
  /** Run on the active terminal (or ask where, without one). */
  onRun: (automationId: string) => void;
  /** Stop every run of the automation. */
  onStop: (automationId: string) => void;
  /** Open the run picker. */
  onRunOn: (automationId: string) => void;
  /** Open its editor. */
  onEdit: (automationId: string) => void;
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

/** How far a run is, without the "in <terminal>, " its Show entry already names. */
function howFar(target: AutomationRunTarget): string {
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
  /** A setting keeps it from running, which the menu can open (#6492). */
  blockingSetting: boolean;
  onOpenBlockingSetting: () => void;
  /** Its last run failed: Show in History leads the menu. */
  failed: boolean;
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
  blockingSetting,
  onOpenBlockingSetting,
  failed,
  triggersOn,
  onSetTriggers,
  canUseInNew,
  actions,
}: AutomationRowMenuProps) {
  const running = targets.length > 0;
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
      {failed ? (
        <ShowInHistoryMenuItem
          onSelect={() => actions.onShowHistory(id)}
          testId={`automation-menu-history-${id}`}
        />
      ) : null}
      {blockingSetting ? (
        <MenuItem
          icon={<Settings size={ICON_SIZE.sm} />}
          onSelect={onOpenBlockingSetting}
          data-testid={`automation-menu-turn-on-${id}`}
        >
          {tf("automation.blocked.turnOnLabel", { setting: LOCAL_PROGRAMS_SETTING_LABEL })}
        </MenuItem>
      ) : null}
      {running || failed || blockingSetting ? <MenuSeparator /> : null}
      {running ? (
        <MenuItem
          icon={<StopIcon size={ICON_SIZE.sm} />}
          onSelect={() => actions.onStop(id)}
          data-testid={`automation-menu-stop-${id}`}
        >
          {targets.length > 1 ? tf("automation.stop.allLabel", { name }) : "Stop"}
        </MenuItem>
      ) : (
        <MenuItem
          icon={<Play size={ICON_SIZE.sm} />}
          disabledReason={blockedReason}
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
      {failed ? null : (
        <ShowInHistoryMenuItem
          onSelect={() => actions.onShowHistory(id)}
          testId={`automation-menu-history-${id}`}
        />
      )}
      <MenuSeparator />
      <EditMenuItem
        onSelect={() => actions.onEdit(id)}
        enterOpens
        testId={`automation-menu-edit-${id}`}
      />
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
