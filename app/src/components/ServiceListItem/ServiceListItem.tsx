import type React from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Copy,
  CopyPlus,
  ExternalLink,
  FolderOpen,
  Link2,
  type LucideIcon,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { openExternalUrl } from "@/services/openExternalUrl";
import {
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  RenameMenuItem,
  Spinner,
  StatusDot,
  StopIcon,
  type InlineRenameInputProps,
  toast,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { wordMark } from "@/components/Sidebar/wordMark";
import { treeItemPaddingLeft } from "@/components/Sidebar/TreeRow";
import { localKeyShortcut } from "@/services/localKeys";
import { fireAndForget } from "@/utils/frontendLog";
import { t, tf } from "@/i18n/catalog";
import {
  serviceFix,
  type ServiceAction,
  type ServiceActionId,
  type ServiceModel,
  type ServiceNextStep,
} from "@/utils/serviceModel";
import { serviceRowTestIds } from "./serviceRowTestIds";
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
  /** Tooltip lines of the row (see docs/copy-style.md -> "List rows"). */
  tooltip: readonly string[];
  /** Run one of the row's actions. May be async: its button shows it. */
  onAction: (id: ServiceRowAction) => void | Promise<void>;
  /** Take one of the next steps the model names. May be async. */
  onNextStep?: (step: ServiceNextStep) => void | Promise<void>;
  /** What only one kind of row has to say. */
  extra?: ServiceRowExtra;
  /** The names of the rows beside it: the shared name cut keeps what parts them. */
  siblingNames?: readonly string[];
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
}

const ICONS: Record<ServiceActionId, LucideIcon> = {
  start: Play,
  stop: StopIcon,
  stopWaiting: StopIcon,
  retry: RotateCw,
  copyAddress: Copy,
  openInBrowser: ExternalLink,
  activity: MEANING_ICONS.serviceActivity,
  edit: Pencil,
  restart: RefreshCw,
  duplicate: CopyPlus,
  delete: Trash2,
};

/** The icon of `action`; Stop is the shared solid {@link StopIcon} (#6342, #8163). */
export function ActionIcon({ id, size }: { id: ServiceActionId; size: number }) {
  const Icon = ICONS[id];
  return <Icon size={size} />;
}

/**
 * The run control: the row's one hover action (#8114), as Connect is on a
 * connection. Retry after an error and Start are this one button everywhere.
 */
export const RUN_ACTIONS: ReadonlySet<ServiceActionId> = new Set([
  "start",
  "stop",
  "stopWaiting",
  "retry",
]);
/** In the menu, a line goes before these. */
const GROUP_STARTS: ReadonlySet<ServiceActionId> = new Set(["copyAddress", "edit", "delete"]);

/** The row's one mark for its state; none for a stopped one, as a closed connection. */
function stateMark(
  model: ServiceModel,
  ids: ReturnType<typeof serviceRowTestIds>,
  extra: ServiceRowExtra | undefined
): React.ReactNode {
  const says = [model.stateLabel, model.startsBy, model.reason];
  const said = says.filter(Boolean).join(" · ");
  // Under its agent's line the agent says why once (#6888): the mark says the state.
  const reasonId = model.reason ? ids.reasonTestId : ids.statusTestId;
  switch (model.state) {
    case "error":
      return (
        <TreeRowMark text={said} tone="error" testId={reasonId}>
          <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
        </TreeRowMark>
      );
    case "starting":
    case "stopping":
    case "reconnecting":
      return (
        <TreeRowMark text={said} tone="strong" testId={ids.statusTestId}>
          <Spinner size={ICON_SIZE.xs} label={null} />
        </TreeRowMark>
      );
    // One word each at rest (#8146); the sentence ("Waiting for agent · until
    // 14:32", "Needs a connection · …") is the mark's tooltip.
    // Under its offline agent's line the line says "Offline" once (#8163).
    case "notReachable":
      return model.underOfflineAgent ? null : (
        <TreeRowMark {...wordMark("treeRow.mark.offline", ...says)} testId={reasonId} />
      );
    case "waiting":
      return (
        <TreeRowMark {...wordMark("service.state.waiting", ...says)} testId={ids.statusTestId} />
      );
    case "needsConnection":
      return (
        <TreeRowMark {...wordMark("treeRow.mark.unlinked", ...says)} testId={ids.statusTestId} />
      );
    case "running":
      if (model.risk || extra) {
        return (
          <TreeRowMark
            text={model.risk ?? extra?.text ?? ""}
            tone="warning"
            testId={model.risk ? ids.riskTestId : extra?.testId}
          >
            <TriangleAlert size={ICON_SIZE.xs} aria-hidden="true" />
          </TreeRowMark>
        );
      }
      return (
        <TreeRowMark text={said} testId={ids.statusTestId}>
          <StatusDot {...model.dot} size="sm" ariaHidden />
        </TreeRowMark>
      );
    case "stopped":
      return extra ? (
        <TreeRowMark text={extra.text} tone="warning" testId={extra.testId}>
          <TriangleAlert size={ICON_SIZE.xs} aria-hidden="true" />
        </TreeRowMark>
      ) : null;
  }
}

/**
 * The row of a service, an SSH tunnel or a file server (#6028), on the shared
 * tree row (#8114): its icon, its name on one line and at most one mark for
 * its state (running, starting, failed, its agent gone). Its run control
 * (Start, Stop, Retry) and "…" show on hover, focus and selection. What it is
 * for, where it runs, its address and why it does not run are its tooltip;
 * the fix for that reason, Copy address, Activity and the rest are its menu.
 * Everything it says and offers is in the {@link ServiceModel}.
 *
 * Keys on the focused row: Space runs the run control, Delete deletes, Enter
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
  className,
  rowProps = { tabIndex: 0 },
  onRename,
  rename,
  justSaved = false,
}: ServiceListItemProps) {
  const ids = serviceRowTestIds(model.kind, model.id);
  const { address } = model;
  const run = model.actions.find((action) => RUN_ACTIONS.has(action.id));

  const copyAddress = async () => {
    if (!address?.copy) return;
    await writeClipboard(address.copy);
    // toast-policy: no-in-place-surface — the address is on the clipboard
    toast.success(
      address.on
        ? tf("service.addressCopied.onlyOn", { machine: address.on })
        : t("service.addressCopied")
    );
  };

  /** Do `action`; rejects when it fails, after the user was told. */
  const perform = async (id: ServiceActionId): Promise<void> => {
    if (id === "copyAddress") {
      try {
        await copyAddress();
      } catch (err) {
        toast.failure({ title: "Couldn't copy the address", reason: err });
        throw err;
      }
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Enter") return;
    const wanted = e.key === " " ? "Space" : e.key;
    const action = model.actions.find((a) => a.shortcut === wanted);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) performQuietly(action.id);
  };

  // The row's one hover action: its run control (Start, Stop, Retry, Cancel).
  const runAction = run && (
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

  /**
   * Every action, in the model's order (#7908): the one item list of the
   * right-click menu and "…", built for either menu only for its test ids.
   * Edit…, Rename, Duplicate and Delete… are the shared row-menu items.
   */
  const menuItems = (menu: "context" | "dropdown") => {
    const testIds = menu === "context" ? ids.menuTestIds : ids.moreItemTestIds;
    const testId = (id: ServiceActionId) => testIds[id]["data-testid"];
    const actions = model.actions.map((action: ServiceAction, index) => {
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
          return <DeleteMenuItem key={action.id} onSelect={select} testId={testId("delete")} />;
        default:
          return (
            <MenuEntry key={action.id} separated={separated}>
              <MenuItem
                icon={<ActionIcon id={action.id} size={ICON_SIZE.sm} />}
                shortcut={
                  RUN_ACTIONS.has(action.id) ? localKeyShortcut("serviceRow", "run") : undefined
                }
                onSelect={select}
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
          <MenuItem key={step.id} onSelect={() => take(step)} {...ids.nextStepTestIds[step.id]}>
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
  const purpose = model.description?.trim() || model.what;
  const stateLine = [model.stateLabel, model.startsBy, model.reason].filter(Boolean).join(" · ");
  const addressLine = address?.copy
    ? [
        address.copy,
        address.on ? tf("service.reach.onlyOn", { machine: address.on }) : address.reach,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const level = rowProps["aria-level"] ?? 2;
  const icon = hop ? (
    <Link2 size={ICON_SIZE.md} aria-hidden="true" data-icon="hop" />
  ) : model.kind === "tunnel" ? (
    <ArrowRightLeft size={ICON_SIZE.md} aria-hidden="true" data-icon="tunnel" />
  ) : (
    <FolderOpen size={ICON_SIZE.md} aria-hidden="true" data-icon="server" />
  );

  return (
    <TreeListRow
      menu={menuItems}
      name={model.name}
      icon={icon}
      mark={stateMark(model, ids, extra)}
      action={runAction}
      details={[
        purpose,
        model.machine !== undefined ? model.where.label : null,
        model.kind === "fileServer" ? model.technical : null,
        stateLine,
        addressLine,
        model.state !== "running" ? null : model.risk,
        extra?.text,
        ...tooltip,
      ]}
      ariaLabel={[model.name, model.stateLabel].join(", ")}
      rowProps={{ ...rowProps, "aria-keyshortcuts": shortcuts || rowProps["aria-keyshortcuts"] }}
      justSaved={justSaved}
      indentPx={treeItemPaddingLeft(Math.max(0, level - 2))}
      wrapperTestId={ids.wrapperTestId}
      siblingNames={siblingNames}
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
