import type React from "react";
import type { SearchHit } from "@/utils/searchHighlight";
import {
  ArrowRightLeft,
  Compass,
  Copy,
  FolderOpen,
  KeyRound,
  Link,
  LockOpen,
  type LucideIcon,
  Pencil,
  Play,
  RotateCcw,
  Trash2,
  Undo2,
  Users,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { openExternalUrl } from "@/services/openExternalUrl";
import {
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  StatusDot,
  StopIcon,
  type InlineRenameInputProps,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ServiceKindGlyph } from "./ServiceKindGlyph";
import { copyServiceAddress } from "./copyServiceAddress";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import {
  TreeListRow,
  TreeRowMark,
  type TreeListRowRoving,
  type TreeRowMarkWord,
} from "@/components/Sidebar/TreeListRow";
import { warningMark, wordMark } from "@/components/Sidebar/wordMark";
import { runStateMark } from "@/components/Sidebar/runStateMark";
import { TREE_ROW_SECOND_ACTION_CLASS } from "@/components/Sidebar/TreeRowActions";
import { treeItemPaddingLeft } from "@/components/Sidebar/TreeRow";
import { localKeyShortcut } from "@/services/localKeys";
import { fireAndForget } from "@/utils/frontendLog";
import { t, tf } from "@/i18n/catalog";
import {
  SERVICE_RUN_KEY,
  actionsBesideSteps,
  serviceFails,
  serviceFix,
  serviceRunControl,
  stepAction,
  type ServiceAction,
  type ServiceActionId,
  type ServiceModel,
  type ServiceNextStep,
  type ServiceNextStepId,
} from "@/utils/serviceModel";
import { RowReasonLine } from "@/components/Sidebar/RowReasonLine";
import { serviceItemKey } from "@/store/savedRows";
import { useServiceRowRun } from "./serviceRowRun";
import { MoveToFolderSubmenu } from "@/components/Sidebar/MoveToFolderSubmenu";
import {
  BulkRowMenuItems,
  type BulkRowMenuItemsProps,
} from "@/components/Sidebar/BulkRowMenuItems";
import type { ReorderRow } from "@/hooks/useListReorder";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { serviceRowTestIds, type ServiceReasonStepId } from "./serviceRowTestIds";
import { serviceRowReason } from "./serviceRowReason";
import { serviceRowTooltip, type ServiceKindTooltip } from "./serviceRowTooltip";
import "./ServiceListItem.css";

/** What the owner of the service does; the row copies and opens by itself. */
export type ServiceRowAction = Exclude<ServiceActionId, "copyAddress" | "openInBrowser">;

/** One more thing a row of one kind says and offers (a tunnel's redundant hop). */
export interface ServiceRowExtra {
  /** What it says: a tooltip line, and the row's warning mark when nothing is more urgent. */
  text: string;
  /** Its menu item, if it offers one. */
  action?: { label: string; testId: string; onSelect: () => void };
  /** Test hook of its mark. */
  testId?: string;
}

export interface ServiceListItemProps {
  model: ServiceModel;
  /** What its kind adds to the row's tooltip (#8199, docs/design-system.md -> "Rows"). */
  tooltip: ServiceKindTooltip;
  /** Run one of the row's actions. May be async: its button shows it. */
  onAction: (id: ServiceRowAction) => void | Promise<void>;
  /** Take one of the next steps the model names. May be async. */
  onNextStep?: (step: ServiceNextStep) => void | Promise<void>;
  /** What only one kind of row has to say. */
  extra?: ServiceRowExtra;
  /** The names of the rows beside it: the shared name cut keeps what parts them. */
  siblingNames?: readonly string[];
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
  /** A chained hop (#2597): its icon is the link. */
  hop?: boolean;
  className?: string;
  /** The list's roving props for the row (ref included). */
  rowProps?: TreeListRowRoving;
  /** Rename it in place (F2, the menu's Rename, #7908). */
  onRename?: () => void;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** It was just saved from its editor: the shared just-saved mark (#8029). */
  justSaved?: boolean;
  /** The shared reorder row, in a list with a user order (#9278). */
  reorder?: ReorderRow;
  /** Where its menu moves it: Move to folder, Move up and down (#9278). */
  place?: ServiceRowPlace;
  /**
   * The row is part of a multi-selection (#9698): its menu is the shared bulk
   * Move to folder and Delete, which act on the whole selection.
   */
  bulk?: BulkRowMenuItemsProps;
}

/**
 * The menu moves of a row in the user's order (#9278): the shared "Move to
 * folder ▸" and Move up / Move down, as an automation's row has them.
 */
export interface ServiceRowPlace {
  /** Whether it can move one row up (`-1`) or down (`1`) among its folder's rows. */
  canMove: (delta: -1 | 1) => boolean;
  /** Move it one row up or down and store the order. */
  onMove: (delta: -1 | 1) => void;
  /** The folder it shows in (`null` = the top level of its group). */
  folderId?: string | null;
  /** Its group's folders by their path; none without folders. */
  folderTargets?: readonly FolderMoveTarget[];
  /** Put it into a folder of its group (`null` = the top level). */
  onMoveToFolder?: (folderId: string | null) => void;
}

const ICONS: Record<ServiceActionId, LucideIcon> = {
  start: Play,
  stop: StopIcon,
  stopWaiting: StopIcon,
  retry: MEANING_ICONS.retry,
  copyAddress: Copy,
  // The browser's compass, not HTTP's kind glyph (#8198) nor the external-link
  // glyph; the trailing mark says it leaves termiHub (#9137).
  openInBrowser: Compass,
  activity: MEANING_ICONS.serviceActivity,
  edit: Pencil,
  restart: RotateCcw,
  duplicate: MEANING_ICONS.duplicate,
  delete: Trash2,
};

/**
 * The icon of each next step (#8415): a remedy in the menu lines up with the
 * actions below it, and the fix on the row's hover button says what it does.
 */
const STEP_ICONS: Record<ServiceNextStepId, LucideIcon> = {
  chooseConnection: Link,
  usePort: ArrowRightLeft,
  edit: Pencil,
  connectAgent: MEANING_ICONS.connect,
  checkAgain: MEANING_ICONS.retry,
  keepRunning: Undo2,
  letReach: Users,
  chooseMachine: MEANING_ICONS.host,
  unlock: LockOpen,
  editConnection: Pencil,
  retryNow: MEANING_ICONS.retry,
  openTerminal: MEANING_ICONS.terminal,
  reviewKey: KeyRound,
  chooseFolder: FolderOpen,
  chooseWho: Users,
  restart: RotateCcw,
};

/** The icon of a next step, as {@link ActionIcon} for an action. */
export function StepIcon({ id, size }: { id: ServiceNextStepId; size: number }) {
  const Icon = STEP_ICONS[id];
  return <Icon size={size} />;
}

/** The icon of `action`; Stop is the shared solid {@link StopIcon} (#6342, #8163). */
export function ActionIcon({ id, size }: { id: ServiceActionId; size: number }) {
  const Icon = ICONS[id];
  return <Icon size={size} />;
}

/** In the menu, a line goes before these. */
const GROUP_STARTS: ReadonlySet<ServiceActionId> = new Set(["copyAddress", "edit", "delete"]);

/** The word a running service's mark says first while saved changes wait (#8228). */
const RESTART_WORD = "treeRow.mark.restart" satisfies TreeRowMarkWord;

/**
 * Its saved changes wait for a restart (#6774, #8228): it runs, but not as saved.
 * The row draws the warning mark at rest; Restart is its run control.
 */
function waitsForRestart(model: ServiceModel): boolean {
  return model.state === "running" && !!model.restartPending;
}

/** The row's one mark for its state; none for a stopped one, as a closed connection. */
function stateMark(
  model: ServiceModel,
  ids: ReturnType<typeof serviceRowTestIds>,
  extra: ServiceRowExtra | undefined
): React.ReactNode {
  // A folder shared for now says so in every state (#8791), in its mark's tooltip.
  const says = [model.stateLabel, model.startsBy, model.reason, model.temporary];
  const said = says.filter(Boolean).join(" · ");
  const reasonId = model.reason ? ids.reasonTestId : ids.statusTestId;
  switch (model.state) {
    case "error":
      return <TreeRowMark {...runStateMark("failed", said)} testId={reasonId} />;
    case "stopping":
      // A stop that waits for its agent (#8414): nothing happens until it is back.
      if (model.stopPending) {
        return (
          <TreeRowMark
            {...runStateMark("stopPending", t("service.action.stop.whenAgentBack"), model.reason)}
            testId={ids.statusTestId}
          />
        );
      }
      return <OnItsWayMark model={model} said={says} testId={ids.statusTestId} />;
    // Each on its way with its own word (#8414): one spinner said all three.
    case "starting":
    case "reconnecting":
      return <OnItsWayMark model={model} said={says} testId={ids.statusTestId} />;
    // One word each at rest (#8146); the sentence ("Waiting for agent · until
    // 14:32", "Unlinked · Its SSH connection was deleted.") is the mark's tooltip.
    // Under its offline agent's line too (#9279): every row says its state.
    case "notReachable":
      return <TreeRowMark {...runStateMark("offline", ...says)} testId={reasonId} />;
    case "waiting":
      return (
        <TreeRowMark {...wordMark("service.state.waiting", ...says)} testId={ids.statusTestId} />
      );
    case "needsConnection":
      return (
        <TreeRowMark {...wordMark("treeRow.mark.unlinked", ...says)} testId={ids.statusTestId} />
      );
    case "running":
      if (waitsForRestart(model)) {
        // #8228: the change it waits for is said first, then anything else it warns of.
        const restart = t("service.reason.restartToApply");
        const said = wordMark(
          RESTART_WORD,
          restart,
          model.reason !== restart && model.reason,
          model.risk ?? extra?.text
        );
        return <TreeRowMark {...warningMark(said.text)} testId={ids.reasonTestId} />;
      }
      // It runs, but using it fails (#8414): what it reaches refuses, or a chained
      // pair does not work on this computer. The warning mark, never a dot; the
      // model's one `failing` state, as Activity, Open connections and counts (#8499).
      if (serviceFails(model)) {
        const warns = runStateMark("failing", model.reason, model.risk ?? extra?.text);
        return <TreeRowMark {...warns} testId={ids.reasonTestId} />;
      }
      if (model.risk || extra) {
        return (
          <TreeRowMark
            {...warningMark(model.risk ?? extra?.text ?? "")}
            testId={model.risk ? ids.riskTestId : extra?.testId}
          />
        );
      }
      // Shared for now (#8791): its dot and the word, so it never reads as a
      // permanent server at rest.
      if (model.temporary) {
        return (
          <TreeRowMark {...wordMark(TEMPORARY_WORD, ...says)} testId={ids.temporaryTestId}>
            <StatusDot {...model.dot} size="sm" ariaHidden />
          </TreeRowMark>
        );
      }
      return <TreeRowMark {...runStateMark("running", said)} testId={ids.statusTestId} />;
    case "stopped":
      if (extra) return <TreeRowMark {...warningMark(extra.text)} testId={extra.testId} />;
      // Shared for now (#8791): stopped, it is still removed when termiHub closes.
      if (model.temporary) {
        return <TreeRowMark {...wordMark(TEMPORARY_WORD, ...says)} testId={ids.temporaryTestId} />;
      }
      // It comes back by itself (#8414): "Auto", the sentence its tooltip.
      return model.startsBy ? (
        <TreeRowMark
          {...wordMark(AUTO_WORD, model.stateLabel, model.startsBy)}
          testId={ids.startsByTestId}
        />
      ) : null;
  }
}

/** The word of a stopped service that starts by itself (#8414). */
const AUTO_WORD = "service.mark.auto" satisfies TreeRowMarkWord;

/** The word of a folder shared for now, removed when termiHub closes (#8791). */
const TEMPORARY_WORD = "service.mark.temporary" satisfies TreeRowMarkWord;

interface OnItsWayMarkProps {
  model: ServiceModel;
  /** What the mark says after its word: the state, how it starts, why. */
  said: readonly (string | undefined)[];
  testId: string;
}

/**
 * The mark of a service on its way (#8414): the shared spinner and its own word,
 * "Starting", "Reconnecting" or "Stopping" (`runStateMark`, the one a monitor
 * on its way draws too, #9039); its tooltip keeps the detail ("Try 3 of 10 at
 * 14:32:08").
 */
function OnItsWayMark({ model, said, testId }: OnItsWayMarkProps) {
  const state = model.state as "starting" | "reconnecting" | "stopping";
  return <TreeRowMark {...runStateMark(state, ...said)} testId={testId} />;
}

/**
 * The row of a service, an SSH tunnel or a file server (#6028), on the shared
 * tree row (#8114): its icon, its name on one line and at most one mark for
 * its state (running, starting, failed, its agent gone). Its run control
 * (Start, Stop, Retry, or the fix for why it failed, #8415) and "…" show on
 * hover, focus and selection. What it is
 * for, where it runs, its address and why it does not run are its tooltip;
 * the fix for that reason, Copy address, Activity and the rest are its menu.
 * Everything it says and offers is in the {@link ServiceModel}.
 *
 * Keys on the focused row: Space runs the run control (the list's shared
 * `onRun`, which calls what the row registers, #9580), Delete deletes, Enter
 * edits, Shift+F10 opens the menu (the list's own navigation).
 */
export function ServiceListItem({
  model,
  tooltip,
  onAction,
  onNextStep,
  extra,
  hop = false,
  siblingNames,
  searchHit,
  className,
  rowProps = { tabIndex: 0 },
  onRename,
  rename,
  justSaved = false,
  reorder,
  place,
  bulk,
}: ServiceListItemProps) {
  const ids = serviceRowTestIds(model.kind, model.id);
  const { address } = model;
  // The run control (#8114, #8415): the row's hover action and its Space, as
  // Connect is on a connection. The step that clears its reason when one does
  // (Retry then waits in the menu), else Start, Stop, Retry or Restart.
  const control = serviceRunControl(model);
  const runStep = onNextStep ? control?.step : undefined;
  const run = runStep
    ? undefined
    : model.actions.find((action) => action.shortcut === SERVICE_RUN_KEY);

  /** Do `action`; rejects when it fails, after the user was told. */
  const perform = async (id: ServiceActionId): Promise<void> => {
    if (id === "copyAddress") {
      await copyServiceAddress(address);
    } else if (id === "openInBrowser") {
      const url = address?.copy;
      if (url) fireAndForget(openExternalUrl(url), `open ${url} in browser`);
    } else {
      await onAction(id);
    }
  };

  /** From a menu or a key there is no button to show the failure, which was shown. */
  const performQuietly = (id: ServiceActionId) =>
    fireAndForget(perform(id), `${id} service ${model.id}`);

  const take = (step: ServiceNextStep) => {
    if (onNextStep)
      fireAndForget(Promise.resolve(onNextStep(step)), `${step.id} service ${model.id}`);
  };

  // Space runs the run control through the list's shared row keys (#9580):
  // the row registers it, and the list's `onRun` calls it.
  useServiceRowRun(
    serviceItemKey(model.kind, model.id),
    runStep ? () => take(runStep) : run ? () => performQuietly(run.id) : undefined
  );

  // Delete, the row's own delete flow. Space never matches: its shortcut is
  // written "Space", and the list runs it (#9580).
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Enter") return;
    const action = model.actions.find((a) => a.shortcut === e.key);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) performQuietly(action.id);
  };

  // The row's one hover action: its run control (Start, Stop, Retry, Cancel), or
  // Restart while saved changes wait for it (#8228), or the fix (#8415).
  const runAction = runStep ? (
    <Tooltip content={runStep.label} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={runStep.label}
        // Pointer-only, as the tree's "…": Space and the menu reach it.
        aria-hidden="true"
        tabIndex={-1}
        data-testid={ids.fixTestId}
        data-step={runStep.id}
        icon={<StepIcon id={runStep.id} size={ROW_ACTION_ICON_SIZE} />}
        errorToast={false}
        onClick={(e) => {
          e.stopPropagation();
          take(runStep);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  ) : (
    run && (
      <Tooltip content={run.help ?? run.label} side="top">
        <Button
          variant="ghost"
          size={ROW_ACTION_BUTTON_SIZE}
          iconOnly
          className={`connection-tree__connect ${rowActionsClassName()}`}
          aria-label={run.label}
          // Pointer-only, as the tree's "…": Space and the menu reach it.
          aria-hidden="true"
          tabIndex={-1}
          {...ids.actionTestIds[run.id]}
          icon={<ActionIcon id={run.id} size={ROW_ACTION_ICON_SIZE} />}
          // Whoever acts shows its own failure.
          errorToast={false}
          onClick={(e) => {
            e.stopPropagation();
            return perform(run.id);
          }}
          // The run control starts, stops or restarts it, so this stays false.
          opensExternal={run.id === "openInBrowser"}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      </Tooltip>
    )
  );

  // A running row's second hover action (#8416, maintainer decision 2026-11-25):
  // Copy its address in one click, left of its run control, where a connection
  // shows its star. Only where the menu offers Copy: never where the address
  // would mislead (an agent-only localhost, a chained pair that fails here).
  const copyOffered =
    model.state === "running" && model.actions.some((a) => a.id === "copyAddress");
  const copyAction = copyOffered && address?.copy && (
    <Tooltip
      content={[
        tf("service.action.copyAddress.tip", { address: address.copy }),
        address.on ? tf("service.reach.onlyOn", { machine: address.on }) : address.reach,
      ]
        .filter(Boolean)
        .join(" · ")}
      side="top"
    >
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`${TREE_ROW_SECOND_ACTION_CLASS} ${rowActionsClassName()}`}
        aria-label={t("service.action.copyAddress")}
        // Pointer-only, as the run control: the menu reaches it.
        aria-hidden="true"
        tabIndex={-1}
        {...ids.actionTestIds.copyAddress}
        icon={<ActionIcon id="copyAddress" size={ROW_ACTION_ICON_SIZE} />}
        errorToast={false}
        onClick={(e) => {
          e.stopPropagation();
          return copyServiceAddress(address);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  // The steps that help with why it does not run, the fix first (#7874), and
  // what helps when nobody reaches its address: the menu's first items.
  const fix = onNextStep ? serviceFix(model) : undefined;
  const steps = onNextStep
    ? [
        ...(fix ? [fix] : []),
        ...model.nextSteps.filter((step) => step !== fix),
        ...(model.addressStep ? [model.addressStep] : []),
      ]
    : [];

  /** `step` is what Space does: the fix, or the run control it stands for (#8501). */
  const runsOnKey = (step: ServiceNextStep) =>
    step === runStep || (!runStep && run !== undefined && stepAction(step) === run.id);

  /**
   * Every action, in the model's order (#7908): the one item list of the
   * right-click menu and "…", built for either menu only for its test ids.
   * Edit…, Rename, Duplicate and Delete… are the shared row-menu items.
   */
  const menuItems = (menu: "context" | "dropdown") => {
    if (bulk) return <BulkRowMenuItems {...bulk} />;
    const testIds = menu === "context" ? ids.menuTestIds : ids.moreItemTestIds;
    const testId = (id: ServiceActionId) => testIds[id]["data-testid"];
    // A step that is one of its actions is listed once, as the step (#8501).
    const actions = actionsBesideSteps(model.actions, steps).map((action: ServiceAction, index) => {
      const separated = index > 0 && GROUP_STARTS.has(action.id);
      const select = () => performQuietly(action.id);
      switch (action.id) {
        case "edit":
          return (
            <MenuEntry key={action.id} separated={separated}>
              <EditMenuItem onSelect={select} enterOpens testId={testId("edit")} />
              {onRename && (
                <RenameMenuItem
                  onSelect={onRename}
                  testId={menu === "context" ? ids.renameTestIds.menu : ids.renameTestIds.more}
                />
              )}
            </MenuEntry>
          );
        case "duplicate":
          return (
            <DuplicateMenuItem key={action.id} onSelect={select} testId={testId("duplicate")} />
          );
        case "delete":
          return (
            <MenuEntry key={action.id} separated={separated}>
              {place && (
                <PlaceMenuItems
                  place={place}
                  prefix={`${model.kind === "tunnel" ? "tunnel" : "server"}-${menu === "context" ? "ctx" : "more"}-move`}
                  id={model.id}
                />
              )}
              <DeleteMenuItem onSelect={select} testId={testId("delete")} />
            </MenuEntry>
          );
        default:
          return (
            <MenuEntry key={action.id} separated={separated}>
              <MenuItem
                icon={<ActionIcon id={action.id} size={ICON_SIZE.sm} />}
                shortcut={
                  action.shortcut === SERVICE_RUN_KEY && !runStep
                    ? localKeyShortcut("serviceRow", "run")
                    : undefined
                }
                onSelect={select}
                opensExternal={action.id === "openInBrowser"}
                {...testIds[action.id]}
              >
                {action.label}
              </MenuItem>
            </MenuEntry>
          );
      }
    });
    return (
      <>
        {steps.map((step) => (
          <MenuItem
            key={step.id}
            icon={<StepIcon id={step.id} size={ICON_SIZE.sm} />}
            shortcut={runsOnKey(step) ? localKeyShortcut("serviceRow", "run") : undefined}
            onSelect={() => take(step)}
            {...ids.nextStepTestIds[step.id]}
          >
            {step.label}
          </MenuItem>
        ))}
        {extra?.action && (
          <MenuItem onSelect={extra.action.onSelect} data-testid={extra.action.testId}>
            {extra.action.label}
          </MenuItem>
        )}
        {(steps.length > 0 || extra?.action) && <MenuSeparator />}
        {actions}
      </>
    );
  };

  const shortcuts = [...new Set(model.actions.flatMap((a) => a.shortcut ?? []))].join(" ");
  const level = rowProps["aria-level"] ?? 2;
  // The depth its indent is placed with; its reason line follows it (#9313).
  const depth = Math.max(0, level - 2);
  // Its kind's glyph, the one its New ▾ entry draws; a hop the link (#8198).
  const icon = <ServiceKindGlyph type={model.type} hop={hop} size={ICON_SIZE.md} />;

  // Why it failed or is unlinked, under it at rest (#8787), with the steps its
  // menu lists first: the sidebar's one failed-row line (#6160, #8333).
  const reason = serviceRowReason(model, steps);
  const takeReasonStep = (id: ServiceReasonStepId) => {
    if (id === "retry") return performQuietly("retry");
    const step = steps.find((s) => s.id === id);
    if (step) take(step);
  };

  const row = (
    <TreeListRow
      menu={menuItems}
      name={model.name}
      icon={icon}
      mark={stateMark(model, ids, extra)}
      action={runAction}
      secondAction={copyAction || undefined}
      details={serviceRowTooltip(model, tooltip, extra)}
      ariaLabel={[model.name, model.stateLabel].join(", ")}
      rowProps={{ ...rowProps, "aria-keyshortcuts": shortcuts || rowProps["aria-keyshortcuts"] }}
      justSaved={justSaved}
      reorder={reorder}
      indentPx={treeItemPaddingLeft(depth)}
      wrapperTestId={ids.wrapperTestId}
      siblingNames={siblingNames}
      searchHit={searchHit}
      rename={rename}
      onDoubleClick={() => performQuietly("edit")}
      onKeyDown={onKeyDown}
      contextLabel={t("service.menu")}
      className={["service-row", className ?? ""].filter(Boolean).join(" ")}
      testId={ids.rowTestId}
      nameTestId={ids.nameTestId}
      moreTestId={ids.moreTestId}
      dataAttributes={{ "data-state": model.state, "data-kind": model.kind }}
    />
  );
  // Not while its name is edited: the field stands alone, as on a monitor's row.
  if (!reason || rename) return row;
  return (
    <>
      {row}
      <RowReasonLine
        reason={reason}
        onStep={takeReasonStep}
        // Under a tree row (#9338): its menu lists the steps first, and its
        // description already says the reason, after its state.
        inTree
        depth={depth}
        testId={ids.reasonLineTestId}
        stepsTestId={ids.reasonStepsTestId}
        stepTestId={ids.reasonStepTestId}
      />
    </>
  );
}

/** The row menu's moves (#9278), the shared items every user-ordered list has. */
function PlaceMenuItems({
  place,
  prefix,
  id,
}: {
  place: ServiceRowPlace;
  /** Test hooks: `<prefix>-folder-<id>` and `<prefix>-up-<id>` / `<prefix>-down-<id>`. */
  prefix: string;
  id: string;
}) {
  return (
    <>
      {place.onMoveToFolder && place.folderTargets && (
        <MoveToFolderSubmenu
          currentFolderId={place.folderId ?? null}
          targets={place.folderTargets}
          onMove={place.onMoveToFolder}
          testIdPrefix={`${prefix}-folder-${id}`}
        />
      )}
      <MoveMenuItems
        onMove={place.onMove}
        canMoveUp={place.canMove(-1)}
        canMoveDown={place.canMove(1)}
        testIdOf={(direction) => `${prefix}-${direction}-${id}`}
      />
    </>
  );
}

interface MenuEntryProps {
  separated: boolean;
  children: React.ReactNode;
}

/** A menu item, with the line before its group. */
function MenuEntry({ separated, children }: MenuEntryProps) {
  return (
    <>
      {separated && <MenuSeparator />}
      {children}
    </>
  );
}
