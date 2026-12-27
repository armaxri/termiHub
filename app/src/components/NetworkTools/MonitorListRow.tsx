import type { MouseEvent } from "react";
import { HeartPulse, Pause, Play } from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  Tooltip,
  type InlineRenameInputProps,
  StopIcon,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { RowReasonLine } from "@/components/Sidebar/RowReasonLine";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { useReorderRow } from "@/hooks/useListReorder";
import { t, tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import type { HttpMonitorState } from "@/types/network";
import type { SearchHit } from "@/utils/searchHighlight";
import type { HostChoice } from "@/utils/hostChoice";
import {
  monitorNextSteps,
  monitorReasonLine,
  monitorRowMarker,
  monitorRowName,
  monitorRowTooltip,
  monitorMarkText,
  monitorRunActions,
  monitorRunControl,
  type MonitorNextStep,
  type MonitorRunControl,
  type MonitorReasonStepId,
} from "./monitorRow";
import { monitorMark } from "./monitorMark";

/** The drag type of a monitor row (#7977). */
export const MONITOR_REORDER_TYPE = "http-monitor";

/** Props of {@link MonitorRow}. */
export interface MonitorRowProps {
  monitor: HttpMonitorState;
  now: number;
  onStop: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onOpen: (id: string) => void;
  /** Open the monitor page with it in the form, to change it in place (#6343). */
  onEdit: (id: string) => void;
  /** The machine it checks from, by name; none for this computer (#6039). */
  runsOn?: string;
  /** Where it runs, as stored. */
  host: HostChoice;
  /** Whether the agent it runs on is connected. */
  agentConnected: boolean;
  onNextStep: (step: MonitorNextStep["id"], id: string) => void;
  /** The list's monitor names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** Rename it in place (F2, the menu's Rename, #7908). */
  onRename: (id: string) => void;
  /** Save a copy of it, as every saved-item list does (#9686). */
  onDuplicate: (id: string) => void;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: TreeListRowRoving;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** Move it one place up (`-1`) or down (`1`) in the user's order (#7977). */
  onMove?: (delta: -1 | 1) => void;
  /** Whether it can move that way among the shown rows. */
  canMove?: (delta: -1 | 1) => boolean;
  /** It was just saved from the monitor page: the shared just-saved mark (#8029). */
  justSaved?: boolean;
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
}

/**
 * One HTTP monitor in the sidebar, on the shared tree row (#8114): its icon,
 * its name (its URL when it has none) and at most one mark, a service row's
 * for the same state (#9039): the green dot while up, none once stopped, the
 * spinner with "Checking", "Starting" or "Stopping", "Paused", the failure mark
 * when its check fails ("Stopped" beside it once it stopped, #8333), the
 * warning mark when its reading is overdue. Its one run control (Start, Pause
 * or Stop) and "…" show on hover, focus and selection. A failed one says why
 * under the row, with Edit… and Start, on the sidebar's one failed-row line
 * (#8333), an overdue one since when it has not checked, in the warning tone;
 * where it runs and its last reading are its tooltip. A click opens
 * it; Edit…, the run controls and the next steps are also in its menu.
 */
export function MonitorRow({
  monitor,
  now,
  onStop,
  onPause,
  onResume,
  onRemove,
  onOpen,
  onEdit,
  runsOn,
  siblingNames,
  host,
  agentConnected,
  onNextStep,
  onRename,
  onDuplicate,
  rowProps,
  rename,
  onMove,
  canMove,
  justSaved = false,
  searchHit,
}: MonitorRowProps) {
  const { config } = monitor;
  const id = config.id;
  // The shared reorder row (#7977): drag it onto another monitor to put it
  // there, as in Connections. Not while its name is being edited.
  const reorder = useReorderRow({
    id,
    type: MONITOR_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  // Only what can be done now, and what helps with why it does not check.
  const runs = monitorRunActions(monitor, host);
  const nextSteps = monitorNextSteps(monitor, host, agentConnected);
  const reason = monitorReasonLine(monitor, now, host, agentConnected);
  const marker = monitorRowMarker(monitor, now);
  const label = monitorRowName(monitor);
  const where =
    runsOn ?? t(host.kind === "thisComputer" ? "monitor.where.here" : "monitor.where.unknown");
  // A word mark says its word first (#8163): "Offline: …", "Paused"; the
  // tooltip's state line is the same text (#8199).
  // A stop owed to an agent that is gone waits for it: "Pending" (#8414).
  const stopOwed = host.kind === "agent" && !agentConnected;
  const look = monitorMark(marker.kind, monitorMarkText(monitor, now), stopOwed);
  const mark =
    look === null ? null : (
      <TreeRowMark
        {...look}
        testId={marker.kind === "overdue" ? `monitor-stale-${id}` : `monitor-marker-${id}`}
        dataAttributes={{ "data-kind": marker.kind }}
      />
    );

  /** Run a row action without the click also opening the monitor. */
  const act = (fn: (id: string) => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn(id);
  };

  // The row's one hover action, as Connect is on a connection: Start a
  // stopped one (also after a failed check), Pause a running one, Stop one
  // that starts or whose agent is gone.
  const control = monitorRunControl(monitor, host);
  const run =
    control === "resume"
      ? {
          // A paused one resumes; a stopped one starts.
          label: monitor.paused
            ? "Resume monitor"
            : tf("monitor.action.startNamed", { name: label }),
          tip: monitor.paused ? "Resume monitor" : t("service.action.start"),
          icon: <Play size={ROW_ACTION_ICON_SIZE} />,
          testId: `monitor-start-${id}`,
          on: onResume,
        }
      : control === "pause"
        ? {
            label: "Pause monitor",
            tip: "Pause monitor",
            icon: <Pause size={ROW_ACTION_ICON_SIZE} />,
            testId: `monitor-pause-${id}`,
            on: onPause,
          }
        : control === "stop"
          ? {
              label: "Stop monitor",
              tip: "Stop monitor",
              icon: <StopIcon size={ROW_ACTION_ICON_SIZE} />,
              testId: `monitor-stop-${id}`,
              on: onStop,
            }
          : null;
  // Space on the row (the list's shared run key, #9580) does the same: its
  // menu item shows the key.
  const runKey = (which: MonitorRunControl) =>
    control === which ? localKeyShortcut("listRow", "run") : undefined;
  const runAction = run && (
    <Tooltip content={run.tip} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={run.label}
        // Pointer-only, as the tree's "…": the row menu has the same action.
        aria-hidden="true"
        tabIndex={-1}
        errorToast={false}
        data-testid={run.testId}
        icon={run.icon}
        onClick={act(run.on)}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  /** Take a step of the reason line under the row (#8333). */
  const onReasonStep = (step: MonitorReasonStepId) => {
    if (step === "edit") onEdit(id);
    else if (step === "start") onResume(id);
    else onNextStep(step, id);
  };

  // One item list for the right-click menu, "…" and Shift+F10 (#7908).
  const menu = (
    <>
      <MenuItem
        icon={<HeartPulse size={ICON_SIZE.sm} />}
        shortcut={localKeyShortcut("listRow", "activate")}
        onSelect={() => onOpen(id)}
        data-testid={`monitor-menu-open-${id}`}
      >
        {t("monitor.action.open")}
      </MenuItem>
      {runs.resume && (
        <MenuItem
          icon={<Play size={ICON_SIZE.sm} />}
          shortcut={runKey("resume")}
          onSelect={() => onResume(id)}
          data-testid={`monitor-menu-start-${id}`}
        >
          {monitor.paused ? "Resume" : t("service.action.start")}
        </MenuItem>
      )}
      {runs.pause && (
        <MenuItem
          icon={<Pause size={ICON_SIZE.sm} />}
          shortcut={runKey("pause")}
          onSelect={() => onPause(id)}
          data-testid={`monitor-menu-pause-${id}`}
        >
          Pause
        </MenuItem>
      )}
      {runs.stop && (
        <MenuItem
          icon={<StopIcon size={ICON_SIZE.sm} />}
          shortcut={runKey("stop")}
          onSelect={() => onStop(id)}
          data-testid={`monitor-menu-stop-${id}`}
        >
          Stop
        </MenuItem>
      )}
      {nextSteps.map((step) => (
        <MenuItem
          key={step.id}
          onSelect={() => onNextStep(step.id, id)}
          data-testid={`monitor-step-${step.id}-${id}`}
        >
          {step.label}
        </MenuItem>
      ))}
      <MenuSeparator />
      <EditMenuItem onSelect={() => onEdit(id)} testId={`monitor-menu-edit-${id}`} />
      <RenameMenuItem onSelect={() => onRename(id)} testId={`monitor-menu-rename-${id}`} />
      <DuplicateMenuItem onSelect={() => onDuplicate(id)} testId={`monitor-menu-duplicate-${id}`} />
      {onMove && (
        <MoveMenuItems
          onMove={onMove}
          canMoveUp={canMove?.(-1) ?? true}
          canMoveDown={canMove?.(1) ?? true}
          testIdOf={(d) => `monitor-menu-move-${d}-${id}`}
        />
      )}
      <DeleteMenuItem onSelect={() => onRemove(id)} testId={`monitor-menu-delete-${id}`} />
    </>
  );

  const row = (
    <TreeListRow
      menu={menu}
      name={label}
      siblingNames={siblingNames}
      searchHit={searchHit}
      icon={<HeartPulse size={ICON_SIZE.md} aria-hidden="true" />}
      mark={mark}
      action={runAction}
      details={monitorRowTooltip(monitor, now, host.kind !== "thisComputer" ? where : undefined)}
      ariaLabel={[label, marker.label].join(", ")}
      rowProps={rowProps}
      justSaved={justSaved}
      indentPx={treeRowPaddingLeft(0)}
      reorder={reorder}
      rename={rename}
      onClick={() => onOpen(id)}
      onDoubleClick={() => onOpen(id)}
      contextLabel={tf("monitor.menu", { name: label })}
      className="monitor-item"
      wrapperTestId={`monitor-item-${id}`}
      testId={`monitor-row-${id}`}
      nameTestId={`monitor-url-${id}`}
      moreTestId={`monitor-more-${id}`}
      renameTestId={`monitor-rename-${id}`}
      dataAttributes={{ "data-state": marker.kind }}
    />
  );
  // Not while its name is edited: the field stands alone, as on an agent's row.
  if (!reason || rename) return row;
  return (
    <>
      {row}
      <RowReasonLine
        reason={reason}
        onStep={onReasonStep}
        // Under a tree row (#9338): its menu lists every step, and its
        // description already says the reason, in its mark's words.
        inTree
        testId={`monitor-reason-${id}`}
        stepsTestId={`monitor-reason-steps-${id}`}
        stepTestId={(step) => `monitor-reason-step-${step}-${id}`}
      />
    </>
  );
}
