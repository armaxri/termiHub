import { useCallback } from "react";
import { Hand, Keyboard, ListOrdered, Play, ZapOff } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, Tooltip, type InlineRenameInputProps, StopIcon } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TREE_ROW_MARK_WORD_CLASS } from "@/components/Sidebar/TreeListRow";
import { RowReasonLine, rowReasonDescription } from "@/components/Sidebar/RowReasonLine";
import { TreeItemRenameRow, TreeRowMenu } from "@/components/Sidebar/TreeRowMenu";
import { TreeRowActions } from "@/components/Sidebar/TreeRowActions";
import { TreeRowMark } from "@/components/Sidebar/TreeListRow";
import { BLOCKED_WORD, blockedMark, warningGlyph } from "@/components/Sidebar/wordMark";
import {
  TreeItemRow,
  treeItemPaddingLeft,
  treeItemRowClassName,
  treeRowPaddingLeft,
} from "@/components/Sidebar/TreeRow";
import { TreeMatchLabel, searchHitLabelProps } from "@/components/Sidebar/TreeMatchLabel";
import { NO_SEARCH_HIT, type SearchHit } from "@/utils/searchHighlight";
import type { FlatRovingRowProps } from "@/hooks/useFlatRovingNav";
import { useReorderRow } from "@/hooks/useListReorder";
import { t, tf } from "@/i18n/catalog";
import { describeLeftOut } from "@/services/automationFileIo";
import { localKeyShortcut } from "@/services/localKeys";
import { isMacroShaped } from "@/store/slices/automationViews";
import type { Automation } from "@/types/generated/Automation";
import { runToneClass } from "@/utils/automationRunTone";
import {
  blockedByMissingCallee,
  blockedReasonParts,
  missingCalleeStep,
  type BlockingSettingCategory,
} from "@/utils/runBlocked";
import {
  automationRowTooltip,
  triggerState,
  type AutomationRunSummary,
  type ConnectionName,
  type TriggerState,
} from "./automationRowInfo";
import { BulkRowMenuItems } from "@/components/Sidebar/BulkRowMenuItems";
import { AutomationRowMenu, type AutomationRowActions } from "./AutomationRowMenu";
import {
  automationRowReason,
  type AutomationReasonKind,
  type AutomationReasonStepId,
} from "./automationRowReason";
import { runStateGlyph } from "./runStateGlyph";
import { AUTOMATION_REORDER_TYPE } from "./useAutomationTree";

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
  /**
   * The Settings category of the switch that blocks it (#9092), `null` when
   * none does: it runs, or a step keeps it from running.
   */
  blockingSetting: BlockingSettingCategory | null;
  /** Open Settings where the switch that blocks it is (#6492). */
  onOpenBlockingSetting: () => void;
  /** Every other action. */
  actions: AutomationRowActions;
  /**
   * The size of the multi-selection the row is in, 0 for none (#9685): its
   * menu then offers the bulk Move to folder and Delete.
   */
  bulkCount?: number;
  /** It was just saved: tint the row briefly (#5687). */
  justSaved?: boolean;
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingRowProps<HTMLElement>;
  /** The list's automation names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** The inline rename field while the row is being renamed (#7908). */
  rename?: InlineRenameInputProps;
  /** Its depth in the folder tree (#7907); 0 at the top level. */
  depth?: number;
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
}

/**
 * The one mark a row may show after its name (#8097), most urgent first. The
 * last is not live: its triggers are off (#8110), said in a word at rest, since
 * whether it may type into a terminal by itself must read at a glance.
 */
type RowMark = "waiting" | "running" | "failed" | "blocked" | "attention" | "triggers-off";

/**
 * A mark's state in one word, for a tooltip under whose row a reason line says
 * the rest (#9304): "Blocked", "Failed"; nothing for a look it needs.
 */
function stateWord(mark: RowMark, markText: string): string | null {
  if (mark === "blocked") return t(BLOCKED_WORD);
  return mark === "failed" ? markText : null;
}

/**
 * The icon an automation row leads with (#8097), as a connection row leads
 * with its type: a bolt for one that starts by itself, a struck bolt for one
 * whose triggers are off (#8110), else what it is made of (typed keys or steps).
 */
function rowIcon(automation: Automation, triggers: TriggerState | null) {
  if (triggers?.effective === true) {
    return <MEANING_ICONS.automation size={ICON_SIZE.md} aria-hidden="true" data-icon="triggers" />;
  }
  if (triggers?.on === false) {
    return <ZapOff size={ICON_SIZE.md} aria-hidden="true" data-icon="triggers-off" />;
  }
  return isMacroShaped(automation) ? (
    <Keyboard size={ICON_SIZE.md} aria-hidden="true" data-icon="keys" />
  ) : (
    <ListOrdered size={ICON_SIZE.md} aria-hidden="true" data-icon="steps" />
  );
}

/**
 * One automation in the sidebar (#8097): the Connections tree row — its icon,
 * its name and at most one mark for a live state (waiting, running, failed,
 * cannot run, needs a look) — at the tree's density. Run (Stop while it runs)
 * and "…" show on hover and focus, as Connect and "…" do on a connection.
 * Everything else is said by the row's tooltip and accessible name (what starts
 * it, its next scheduled run, where it runs, why it cannot), done from its menu
 * (triggers on or off, the terminals it runs on, the blocking setting) or in its
 * editor. Double-click and Enter open the editor; Space runs it, or stops it
 * while it runs (#9554), and Ctrl/Cmd+Enter runs it too.
 */
export function AutomationRow({
  automation,
  targets,
  runs,
  runTarget,
  blocked,
  nextRun,
  connectionName,
  resolve,
  onSetTriggers,
  blockingSetting,
  onOpenBlockingSetting,
  actions,
  bulkCount = 0,
  justSaved = false,
  rowProps,
  siblingNames,
  rename,
  depth = 0,
  searchHit = NO_SEARCH_HIT,
}: AutomationRowProps) {
  const { id, name } = automation;
  const folderId = depth > 0 ? (automation.folderId ?? null) : null;
  const { ref, role: _role, "aria-level": _level, tabIndex, selected, ...rovingProps } = rowProps;
  // The shared reorder row (#7906): drag it onto another automation to put
  // it there, as in Connections. It reorders among the rows of its own folder;
  // dropped on a row of another folder it goes into that folder (#7907).
  const reorder = useReorderRow({
    id,
    type: AUTOMATION_REORDER_TYPE,
    data: { folderId },
    accepts: (dragged) => ((dragged.folderId as string | null | undefined) ?? null) === folderId,
    disabled: rename !== undefined,
  });
  const setReorderNode = reorder.setNodeRef;
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setReorderNode(el);
      ref(el);
    },
    [setReorderNode, ref]
  );

  const running = targets.length > 0;
  const waiting = targets.some((target) => target.waiting);
  const triggers = triggerState(automation, {
    connectionName,
    resolve,
    blocked: blocked !== null,
  });
  const failed = !running && runs?.failed === true;
  const importedInPart = automation.importedInPart ?? [];
  // A row held back by that very step says so in its "Blocked" reason, which
  // names the step: it is not said a second time (#8587).
  const calleeStep =
    blocked !== null && blockedByMissingCallee(automation, resolve)
      ? null
      : missingCalleeStep(automation, resolve);
  const mark: RowMark | null = waiting
    ? "waiting"
    : running
      ? "running"
      : failed
        ? "failed"
        : blocked !== null
          ? "blocked"
          : importedInPart.length > 0 || calleeStep !== null
            ? "attention"
            : triggers?.on === false
              ? "triggers-off"
              : null;

  const runningText = waiting
    ? t("automation.marker.waiting")
    : targets.length > 1
      ? tf("automation.marker.runningCount", { count: targets.length })
      : t("automation.marker.running");
  const attentionText = [
    importedInPart.length > 0
      ? tf("automation.importedInPart", { parts: describeLeftOut(importedInPart) })
      : null,
    calleeStep !== null ? tf("automation.missingCallee", { step: String(calleeStep) }) : null,
  ]
    .filter(Boolean)
    .join(" ");
  const blockedText = blocked === null ? null : blockedReasonParts(blocked).text;
  // Held back until something changes: the one "Blocked" mark of every list (#8200).
  const held = blocked === null ? null : blockedMark(blockedText);
  // Why it needs a look, said under it at rest with the step that fixes it
  // (#9304), the shared reason line of services, agents and plugins.
  const reason = automationRowReason({
    automation,
    running,
    blocked,
    blockingSetting,
    failedRun: failed ? runs?.failedRun : undefined,
    attention: attentionText,
    calleeStep,
  });
  const takeReasonStep = (step: AutomationReasonStepId) => {
    if (step === "openSettings") onOpenBlockingSetting();
    else if (step === "again") actions.onRunOn(id);
    else if (step === "history") actions.onShowHistory(id);
    else actions.onEdit(id, reason?.editStep);
  };

  // The row's own name says its state, so moving through the list reads
  // "Deploy prep, Running" instead of every line the row used to show.
  const rowLabel = [
    name,
    running ? runningText : null,
    blocked && !running ? t(BLOCKED_WORD) : null,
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

  const indentPx = depth > 0 ? treeItemPaddingLeft(depth) : treeRowPaddingLeft(0);
  const icon = rowIcon(automation, triggers);

  if (rename) {
    return (
      <TreeItemRenameRow
        indentPx={indentPx}
        icon={icon}
        rename={rename}
        testId={`automation-rename-${id}`}
      />
    );
  }

  const markText =
    mark === "waiting" || mark === "running"
      ? runningText
      : mark === "failed"
        ? t("automation.marker.failed")
        : mark === "blocked"
          ? (held?.text ?? "")
          : mark === "triggers-off"
            ? `${
                triggers?.triggersLength !== undefined
                  ? triggers.text
                  : t("automation.triggers.offState")
              }. ${t("automation.marker.triggersOffHint")}`
            : attentionText;
  // Everything the row no longer shows, in its tooltip (#8097) in the shared
  // recipe (#8199): what its mark says once, then the rest; also its description.
  // Under a reason line the tooltip says the state word only, not the reason
  // again (#9304), as a plugin row's does (#9055). The row's description keeps
  // it: moving through the tree reads the rows, not the line under one.
  const detailsSaying = (said: AutomationReasonKind | undefined) =>
    automationRowTooltip(automation, connectionName, {
      state: mark === null ? null : mark !== said ? markText : stateWord(mark, markText),
      progress: targets.map((target) => target.progress).join(" · ") || null,
      triggers: triggers?.text,
      nextRun,
      lastRun: runs?.last,
      notes: [
        // Held back but showing another mark: the one "Blocked · …" line (#8200).
        mark !== "blocked" && held && said !== "blocked" ? held.text : null,
        mark !== "attention" && said !== "attention" ? attentionText : null,
      ],
    });
  const description = detailsSaying(undefined);
  // The reason line is hidden from assistive tech under the tree row (#9338),
  // so the row's description says its sentence first, unless it says it already.
  const reasonText = rowReasonDescription(reason);
  const spoken =
    reasonText && !description.some((line) => line?.includes(reasonText))
      ? [reasonText, ...description]
      : description;
  const details = reason ? detailsSaying(reason.kind) : description;
  const title = [name, ...details].join("\n");
  const markNode =
    mark === null ? null : mark === "blocked" ? (
      held && (
        <TreeRowMark
          {...held}
          className="automation-item__mark automation-item__mark--blocked"
          testId={`automation-blocked-${id}`}
        />
      )
    ) : (
      <Tooltip content={markText} side="top">
        <span
          className={`automation-item__mark automation-item__mark--${mark}${
            mark === "running" || mark === "attention"
              ? ""
              : mark === "triggers-off"
                ? // A word: it yields a narrow row's room as every word mark does.
                  ` ${TREE_ROW_MARK_WORD_CLASS}`
                : ` ${runToneClass(mark)}`
          }`}
          role="img"
          aria-label={markText}
          data-waiting={mark === "waiting" ? "true" : undefined}
          data-testid={
            mark === "waiting" || mark === "running"
              ? `automation-running-${id}`
              : mark === "attention"
                ? `automation-attention-${id}`
                : `automation-${mark}-${id}`
          }
        >
          {mark === "waiting" ? (
            <Hand size={ICON_SIZE.xs} aria-hidden="true" />
          ) : mark === "running" || mark === "failed" ? (
            runStateGlyph(mark)
          ) : mark === "triggers-off" ? (
            <span aria-hidden="true">{t("automation.marker.triggersOff")}</span>
          ) : (
            warningGlyph()
          )}
        </span>
      </Tooltip>
    );

  // The row's one hover action, as Connect is on a connection: Run, or Stop
  // while it runs. One that cannot run has none: its menu says why.
  const runAction = running ? (
    <Tooltip content={tf("automation.stop.allLabel", { name })} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect automation-item__run ${rowActionsClassName()}`}
        aria-label={tf(targets.length > 1 ? "automation.stop.allLabel" : "automation.stop.label", {
          name,
        })}
        // Pointer-only, as the tree's "…": a tree owns only tree items, and the
        // row's Space reaches Run and Stop without it (#9554).
        aria-hidden="true"
        tabIndex={-1}
        data-testid={`automation-stop-${id}`}
        icon={<StopIcon size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          actions.onStop(id);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  ) : blocked ? null : (
    <Tooltip
      content={
        runTarget
          ? tf("automation.run.target", {
              target: runTarget,
              keys: localKeyShortcut("listRow", "run"),
            })
          : t("automation.run.noTarget")
      }
      side="top"
    >
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect automation-item__run ${rowActionsClassName()}`}
        aria-label={tf(runTarget ? "automation.run.label" : "automation.run.labelPick", { name })}
        // Pointer-only, as the tree's "…": a tree owns only tree items, and the
        // row's Space reaches Run and Stop without it (#9554).
        aria-hidden="true"
        tabIndex={-1}
        data-testid={`automation-start-${id}`}
        icon={<Play size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          actions.onRun(id);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  const row = (
    <TreeRowMenu
      items={
        bulkCount > 0 ? (
          <BulkRowMenuItems
            count={bulkCount}
            nouns="automations"
            folderTargets={actions.folderTargets}
            onMoveToFolder={(target) => actions.onMoveToFolder(id, target)}
            onDelete={() => actions.onDelete(id)}
            testIdPrefix="automation-bulk"
          />
        ) : (
          <AutomationRowMenu
            automationId={id}
            name={name}
            folderId={folderId}
            targets={targets}
            blockedReason={blockedText}
            reason={reason}
            blockingSetting={blockingSetting}
            onReasonStep={takeReasonStep}
            triggersOn={triggers === null ? null : triggers.on}
            onSetTriggers={(on) => onSetTriggers(id, on)}
            canUseInNew={isMacroShaped(automation)}
            actions={actions}
          />
        )
      }
      name={name}
      buttonTestId={`automation-more-${id}`}
    >
      {(more) => (
        <div
          className={`${treeItemRowClassName({ selected, justSaved })} automation-item`}
          data-just-saved={justSaved ? "true" : undefined}
          data-testid={`automation-row-${id}`}
          role="none"
        >
          <TreeItemRow
            {...rovingProps}
            buttonRef={setRowNode}
            indentPx={indentPx}
            ariaLevel={depth + 1}
            tabIndex={tabIndex}
            ariaSelected={selected}
            selected={selected}
            unavailable={blocked !== null && !running}
            described={searchHit.line !== null}
            dragging={reorder.dragging}
            reorderOver={reorder.reorderOver}
            dragAttributes={reorder.attributes}
            dragListeners={reorder.listeners}
            title={title}
            // The lines also as the row's description, as every sidebar row has (#5757).
            aria-description={spoken.join("\n")}
            testId={`automation-item-${id}`}
            aria-label={rowLabel}
            data-roving-index={rowProps["data-roving-index"]}
            data-triggers={triggers === null ? "none" : triggers.on ? "on" : "off"}
            data-mark={mark ?? undefined}
            onDoubleClick={() => actions.onEdit(id)}
          >
            {icon}
            <TreeMatchLabel
              name={name}
              siblings={siblingNames}
              testId={`automation-name-${id}`}
              {...searchHitLabelProps(searchHit)}
              lineTestId={`search-hit-automation-item-${id}`}
            />
            {markNode}
          </TreeItemRow>
          {/* Beside the row button, not in it: a button holds no other. */}
          <TreeRowActions action={runAction} more={more} />
        </div>
      )}
    </TreeRowMenu>
  );
  if (!reason) return row;
  return (
    <>
      {row}
      <RowReasonLine
        reason={reason}
        onStep={takeReasonStep}
        // Under a tree row: its description says it, its menu has the steps (#9338).
        inTree
        testId={`automation-reason-${id}`}
        stepsTestId={`automation-reason-steps-${id}`}
        stepTestId={(step) => `automation-reason-step-${step}-${id}`}
      />
    </>
  );
}
