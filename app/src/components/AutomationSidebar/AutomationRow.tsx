import { AlertTriangle, Ban, Hand, Pencil, Play, Square } from "lucide-react";
import { blockedByMissingCallee, missingCalleeStep } from "@/utils/runBlocked";
import {
  Button,
  RowMenu,
  Spinner,
  Tooltip,
  rowActionsClassName,
  type InlineRenameInputProps,
} from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { t, tf } from "@/i18n/catalog";
import { modKeyAccelerator } from "@/services/keybindings";
import { isMacroShaped } from "@/store/slices/automationViews";
import type { Automation } from "@/types/generated/Automation";
import {
  automationRowTooltip,
  triggerState,
  type AutomationRunSummary,
  type ConnectionName,
} from "./automationRowInfo";
import { keepOffRow, RowLines } from "./AutomationRowLines";
import { AutomationRowMenu, type AutomationRowActions } from "./AutomationRowMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { useReorderRow } from "@/hooks/useListReorder";
import { treeItemPaddingLeft } from "@/components/Sidebar/TreeRow";
import { AUTOMATION_REORDER_TYPE } from "./useAutomationTree";

/**
 * How long a row stays marked after it is saved from an editor (#5687). The
 * `.automation-item--just-saved` fade in AutomationSidebar.css runs as long.
 */
export const AUTOMATION_JUST_SAVED_MS = 3000;

/** One terminal an automation is running on. */
export interface AutomationRunTarget {
  /** Stable key: the run id, or the tab id of a keystroke playback. */
  key: string;
  /** The terminal's name. */
  label: string;
  /** Where it runs and how far it is, e.g. "in bash, step 5 of 12". */
  progress: string;
  /** It waits for the user (#6025). */
  waiting: boolean;
  /** Bring the terminal to the front. */
  onShow: () => void;
  /** Stop the run on this terminal only. */
  onStop: () => void;
}

/** Props of {@link AutomationRow}. */
export interface AutomationRowProps {
  automation: Automation;
  /** The terminals it runs on right now; empty when it is not running. */
  targets: AutomationRunTarget[];
  /** What the run history says about it. */
  runs?: AutomationRunSummary;
  /** The active terminal's name, which Run types into; `null` without one. */
  runTarget: string | null;
  /** The sidebar is too narrow for marker words: markers show as icons. */
  compact?: boolean;
  /** Why it cannot run at all; `null` when it can (#6026). */
  blocked: string | null;
  /** When a schedule runs it next; `null` without one that is on. */
  nextRun: string | null;
  /** Resolves a saved connection id to its name, for triggers. */
  connectionName: ConnectionName;
  /** Finds an automation by id. */
  resolve: (id: string) => Automation | undefined;
  /** Turn its triggers, hotkeys included, on or off (#5674). */
  onSetTriggers: (automationId: string, on: boolean) => void;
  /** Every other action. */
  actions: AutomationRowActions;
  /** It was just saved: tint the row briefly (#5687). */
  justSaved?: boolean;
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLDivElement>;
  /** The list's automation names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** The inline rename field while the row is being renamed (#7908). */
  rename?: InlineRenameInputProps;
  /** Its depth in the folder tree (#7907); 0 at the top level. */
  depth?: number;
}

/**
 * One automation in the sidebar: the name (what users scan and search for,
 * #5519), the user's description when there is one, and Run, always visible,
 * which becomes Stop while it runs (#5636). Under them the row says, in
 * words, what no icon can (#6026): what starts it by itself, with the triggers'
 * switch, or what does not start it while they are off; when a schedule runs it
 * next; where it runs and at which step; and why it cannot run. What it types and
 * when it last ran are in the name's tooltip (#5757). The selected row shows
 * Edit; Edit and "…" lie on the name's tail while the row is pointed at
 * or focused, as on the Services rows, so the name keeps its room (#6723).
 * Right-click opens the same menu as "…". Double-click
 * opens the editor: only Run types into a terminal.
 */
export function AutomationRow({
  automation,
  targets,
  runs,
  runTarget,
  compact = false,
  blocked,
  nextRun,
  connectionName,
  resolve,
  onSetTriggers,
  actions,
  justSaved = false,
  rowProps,
  siblingNames,
  rename,
  depth = 0,
}: AutomationRowProps) {
  const { id, name } = automation;
  const folderId = depth > 0 ? (automation.folderId ?? null) : null;
  const { ref, ...rovingProps } = rowProps;
  // The shared reorder row (#7906): drag it onto another automation to put
  // it there, as in Connections. Not while its name is being edited.
  // It reorders among the rows of its own folder; dropped on a row of another
  // folder it goes into that folder (#7907), as a connection row does.
  const reorder = useReorderRow({
    id,
    type: AUTOMATION_REORDER_TYPE,
    data: { folderId },
    accepts: (dragged) => ((dragged.folderId as string | null | undefined) ?? null) === folderId,
    disabled: rename !== undefined,
  });
  const running = targets.length > 0;
  const several = targets.length > 1;
  const waiting = targets.some((target) => target.waiting);
  const selected = rowProps.tabIndex === 0;
  const triggers = triggerState(automation, {
    connectionName,
    resolve,
    blocked: blocked !== null,
  });
  const failed = !running && runs?.failed === true;

  const runningText = waiting
    ? t("automation.marker.waiting")
    : several
      ? tf("automation.marker.runningCount", { count: targets.length })
      : t("automation.marker.running");
  // The line under the name says it in words, and the name keeps its room.
  const iconOnly = compact || several || waiting;
  // The row's own name says its state too, so moving through the list reads
  // "Deploy prep, Running" instead of every button inside the row.
  const rowLabel = [
    name,
    running ? runningText : null,
    blocked && !running ? t("automation.marker.blocked") : null,
    failed ? t("automation.marker.failed") : null,
    triggers
      ? t(
          !triggers.on
            ? "automation.triggers.offState"
            : triggers.effective
              ? "automation.triggers.onState"
              : "automation.triggers.noneState"
        )
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  const menu = (
    <AutomationRowMenu
      automationId={id}
      folderId={folderId}
      running={running}
      blocked={blocked !== null}
      canUseInNew={isMacroShaped(automation)}
      actions={actions}
    />
  );

  // A state in words (Running, Failed, Cannot run) takes the line under the
  // name, so the name keeps the header's room (#6413), and above the
  // description, so a list cut short never hides it (#6431). Only an
  // icon-only Running marker stays beside the name.
  const runningMarker = running ? (
    <Tooltip content={runningText} side="top" disabled={!iconOnly}>
      <span
        className={
          waiting
            ? "automation-item__marker automation-item__marker--waiting"
            : "automation-item__marker automation-item__marker--running"
        }
        data-waiting={waiting ? "true" : undefined}
        data-testid={`automation-running-${id}`}
        role={iconOnly ? "img" : undefined}
        aria-label={iconOnly ? runningText : undefined}
      >
        {waiting ? (
          <Hand size={ICON_SIZE.xs} aria-hidden="true" />
        ) : (
          <Spinner size={ICON_SIZE.xs} label={null} />
        )}
        {iconOnly ? null : runningText}
      </span>
    </Tooltip>
  ) : null;
  const blockedMarker =
    blocked && !running ? (
      <Tooltip content={tf("automation.blocked.label", { name })} side="top">
        <button
          type="button"
          className="automation-item__marker automation-item__marker--blocked"
          aria-label={tf("automation.blocked.label", { name })}
          data-testid={`automation-blocked-${id}`}
          {...keepOffRow}
          onClick={(e) => {
            e.stopPropagation();
            actions.onEdit(id);
          }}
        >
          <Ban size={ICON_SIZE.xs} aria-hidden="true" />
          {/* On its own line it has room for the words, however narrow (#6431):
              a bare icon beside the name said nothing. The line is there at
              every width, so the row is as tall wherever the pointer is. */}
          {t("automation.marker.blocked")}
        </button>
      </Tooltip>
    ) : null;
  const failedMarker = failed ? (
    <Tooltip content={tf("automation.marker.failedLabel", { name })} side="top">
      <button
        type="button"
        className="automation-item__marker automation-item__marker--failed"
        aria-label={tf("automation.marker.failedLabel", { name })}
        data-testid={`automation-failed-${id}`}
        {...keepOffRow}
        onClick={(e) => {
          e.stopPropagation();
          actions.onShowHistory(id);
        }}
      >
        <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
        {/* On its own line it has room for the word, however narrow (#6413). */}
        {t("automation.marker.failed")}
      </button>
    </Tooltip>
  ) : null;
  const runningOnLine = running && !iconOnly;
  // Failed and Cannot run always take the line under the name: beside it, even
  // as an icon, they left a narrow sidebar's name only "Nigh…" (#6413), and a
  // bare ⊘ said nothing (#6431).
  const lineMarkers =
    runningOnLine || failed || blockedMarker ? (
      <div
        className="automation-item__line automation-item__line--state"
        data-testid={`automation-state-${id}`}
      >
        {runningOnLine ? runningMarker : null}
        {blockedMarker}
        {failedMarker}
      </div>
    ) : null;
  const markers = runningOnLine ? null : runningMarker;

  // Several terminals: "Stop all (N)" heads their list under the name, so the
  // name keeps its own line (#7548). One terminal: Stop stays beside the name.
  const stopButton = (
    <Button
      variant="ghost"
      size={several ? "xs" : "sm"}
      iconOnly={!several}
      aria-label={tf(several ? "automation.stop.allLabel" : "automation.stop.label", { name })}
      data-testid={`automation-stop-${id}`}
      icon={<Square size={ICON_SIZE.xs} fill="currentColor" />}
      onClick={(e) => {
        e.stopPropagation();
        actions.onStop(id);
      }}
    >
      {/* It ends every line below, so it says so. */}
      {several ? tf("automation.stop.all", { count: targets.length }) : null}
    </Button>
  );
  const runControl = running ? (
    several ? null : (
      <Tooltip content="Stop" side="top">
        {stopButton}
      </Tooltip>
    )
  ) : blocked ? null : (
    <Tooltip
      content={
        runTarget
          ? tf("automation.run.target", { target: runTarget, keys: modKeyAccelerator("Enter") })
          : t("automation.run.noTarget")
      }
      side="top"
    >
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={tf(runTarget ? "automation.run.label" : "automation.run.labelPick", { name })}
        data-testid={`automation-start-${id}`}
        icon={<Play size={ICON_SIZE.xs} />}
        onClick={(e) => {
          e.stopPropagation();
          actions.onRun(id);
        }}
      />
    </Tooltip>
  );

  // Always in the same place: pressing it focuses and so selects the row, and a
  // button that moved between press and release would never be clicked. It
  // leads the row's run control, so it lies just before it on the name's tail
  // while pointed at and takes the same spot in the row once selected (#6723).
  const editButton = (
    <Tooltip content="Edit" side="top">
      <Button
        // The shared row-action reveal (#7915, #8008): shown on hover, focus and
        // selection; pinned on the selected row, where it sits in the line.
        className={`automation-item__edit ${rowActionsClassName({ pinned: selected })}`}
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={`Edit ${name}`}
        data-testid={`automation-edit-${id}`}
        icon={<Pencil size={ICON_SIZE.xs} />}
        onClick={(e) => {
          e.stopPropagation();
          actions.onEdit(id);
        }}
      />
    </Tooltip>
  );

  const details = (
    <>
      <RowLines
        id={id}
        name={name}
        targets={targets}
        stopAll={several ? stopButton : null}
        blocked={running || blockedByMissingCallee(automation, resolve) ? null : blocked}
        importedInPart={automation.importedInPart ?? []}
        missingCalleeStep={missingCalleeStep(automation, resolve)}
        onEdit={() => actions.onEdit(id)}
        triggers={triggers}
        nextRun={nextRun}
        onSetTriggers={(on) => onSetTriggers(id, on)}
      />
    </>
  );

  return (
    <RowMenu
      items={menu}
      label={tf("automation.more.label", { name })}
      buttonTestId={`automation-more-${id}`}
      disabled={rename !== undefined}
    >
      {(more) => (
        <SidebarListItem
          ref={ref}
          {...rovingProps}
          // Inside a folder it is indented like a connection in one (#7907).
          style={depth > 0 ? { paddingLeft: treeItemPaddingLeft(depth) } : undefined}
          reorder={reorder}
          rename={rename}
          aria-label={rowLabel}
          selected={selected}
          className={[
            "automation-item",
            selected ? "automation-item--selected" : "",
            justSaved ? "automation-item--just-saved" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          data-just-saved={justSaved ? "true" : undefined}
          testId={`automation-item-${id}`}
          name={name}
          nameSiblings={siblingNames}
          nameTestId={`automation-name-${id}`}
          description={automation.description}
          descriptionTestId={`automation-description-${id}`}
          tooltip={automationRowTooltip(automation, connectionName, runs?.last)}
          tooltipTestId={`automation-tooltip-${id}`}
          onDoubleClick={(e) => {
            // Only the row itself: not its buttons, and not its "…" menu, whose
            // events reach here through the React tree.
            const target = e.target as HTMLElement;
            if (!e.currentTarget.contains(target) || target.closest("button")) return;
            actions.onEdit(id);
          }}
          primaryActionTestId={`automation-primary-${id}`}
          // Edit and "…" lie on the name's tail, so its room never changes (#6723).
          moreOverlaysName
          primaryAction={
            <>
              {editButton}
              {markers}
              {runControl}
            </>
          }
          moreActionsLabel={tf("automation.more.label", { name })}
          moreActionsTestId={`automation-more-group-${id}`}
          actions={<>{more}</>}
          stateLine={lineMarkers}
          details={details}
        />
      )}
    </RowMenu>
  );
}
