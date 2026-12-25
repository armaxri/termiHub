import type { MouseEvent } from "react";
import { HeartPulse, Pause, Play } from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  Spinner,
  Tooltip,
  type InlineRenameInputProps,
  StopIcon,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { RowReasonLine } from "@/components/Sidebar/RowReasonLine";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { failureGlyph, warningGlyph } from "@/components/Sidebar/wordMark";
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
  monitorMarkWord,
  monitorRunActions,
  type MonitorNextStep,
  type MonitorReasonStepId,
  type MonitorStateKind,
} from "./monitorRow";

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
 * The mark of each state: an icon, a word that must read at rest, or both
 * (#8333); none when up. Down, stopped and stopped after a failed check each
 * look their own way: the failure octagon, a grey stop square with "Stopped",
 * and the red octagon with "Stopped".
 */
function markOf(kind: MonitorStateKind): {
  tone: "muted" | "error" | "warning" | "strong";
  icon: "spinner" | "error" | "warning" | "stop" | null;
} | null {
  switch (kind) {
    case "up":
      return null;
    case "checking":
    case "starting":
    case "stopping":
      return { tone: "strong", icon: "spinner" };
    case "down":
    case "lastCheckFailed":
    case "notStarted":
      return { tone: "error", icon: "error" };
    // Stopped by the user: the stop glyph, neutral, with its word (#8245, #8333).
    case "stopped":
      return { tone: "muted", icon: "stop" };
    case "overdue":
      return { tone: "warning", icon: "warning" };
    // A word (monitorMarkWord): its agent is gone, the word a service under
    // that agent shows (#8146), and its tooltip starts with it (#8163).
    case "agentOffline":
    case "paused":
      return { tone: "muted", icon: null };
  }
}

/**
 * One HTTP monitor in the sidebar, on the shared tree row (#8114): its icon,
 * its name (its URL when it has none) and at most one mark: "Stopped" with
 * the stop square, "Paused", a spinner while it checks or starts, the failure
 * mark when its check fails ("Stopped" beside it once it stopped, #8333), a
 * warning when its reading is overdue. Its one run control (Start, Pause or
 * Stop) and "…" show on hover, focus and selection. A failed one says why
 * under the row, with Edit… and Start, on the sidebar's one failed-row line
 * (#8333); where it runs and its last reading are its tooltip. A click opens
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
  const look = markOf(marker.kind);
  // A word mark says its word first (#8163): "Offline: …", "Paused"; the
  // tooltip's state line is the same text (#8199).
  const word = monitorMarkWord(marker.kind);
  const markText = monitorMarkText(monitor, now) ?? "";
  const said = word ? { word, text: markText } : { text: markText };
  const mark =
    look === null ? null : (
      <TreeRowMark
        {...said}
        tone={look.tone}
        testId={marker.kind === "overdue" ? `monitor-stale-${id}` : `monitor-marker-${id}`}
        dataAttributes={{ "data-kind": marker.kind }}
      >
        {look.icon === "spinner" ? (
          <Spinner size={ICON_SIZE.xs} label={null} />
        ) : look.icon === "error" ? (
          failureGlyph()
        ) : look.icon === "warning" ? (
          warningGlyph()
        ) : look.icon === "stop" ? (
          <MEANING_ICONS.stop size={ICON_SIZE.xs} aria-hidden="true" data-icon="stop" />
        ) : null}
      </TreeRowMark>
    );

  /** Run a row action without the click also opening the monitor. */
  const act = (fn: (id: string) => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn(id);
  };

  // The row's one hover action, as Connect is on a connection: Start a
  // stopped one (also after a failed check), Pause a running one, Stop one
  // that starts or whose agent is gone.
  const run = runs.resume
    ? {
        // A paused one resumes; a stopped one starts.
        label: monitor.paused ? "Resume monitor" : tf("monitor.action.startNamed", { name: label }),
        tip: monitor.paused ? "Resume monitor" : t("service.action.start"),
        icon: <Play size={ROW_ACTION_ICON_SIZE} />,
        testId: `monitor-start-${id}`,
        on: onResume,
      }
    : runs.pause
      ? {
          label: "Pause monitor",
          tip: "Pause monitor",
          icon: <Pause size={ROW_ACTION_ICON_SIZE} />,
          testId: `monitor-pause-${id}`,
          on: onPause,
        }
      : runs.stop
        ? {
            label: "Stop monitor",
            tip: "Stop monitor",
            icon: <StopIcon size={ROW_ACTION_ICON_SIZE} />,
            testId: `monitor-stop-${id}`,
            on: onStop,
          }
        : null;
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
          onSelect={() => onResume(id)}
          data-testid={`monitor-menu-start-${id}`}
        >
          {monitor.paused ? "Resume" : t("service.action.start")}
        </MenuItem>
      )}
      {runs.pause && (
        <MenuItem
          icon={<Pause size={ICON_SIZE.sm} />}
          onSelect={() => onPause(id)}
          data-testid={`monitor-menu-pause-${id}`}
        >
          Pause
        </MenuItem>
      )}
      {runs.stop && (
        <MenuItem
          icon={<StopIcon size={ICON_SIZE.sm} />}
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
        testId={`monitor-reason-${id}`}
        stepsTestId={`monitor-reason-steps-${id}`}
        stepTestId={(step) => `monitor-reason-step-${step}-${id}`}
      />
    </>
  );
}
