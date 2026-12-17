import type React from "react";
import {
  Activity,
  AlertTriangle,
  Copy,
  CopyPlus,
  ExternalLink,
  HardDrive,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { openExternalUrl } from "@/services/openExternalUrl";
import {
  BreakableToken,
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  RenameMenuItem,
  RowMenu,
  StatusDot,
  type InlineRenameInputProps,
  toast,
  Tooltip,
  TwoLineName,
} from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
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
import { MiddleEllipsis } from "./MiddleEllipsis";
import { AddressText } from "./AddressText";
import { serviceRowTestIds } from "./serviceRowTestIds";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./ServiceListItem.css";

/** What the owner of the service does; the row copies and opens by itself. */
export type ServiceRowAction = Exclude<ServiceActionId, "copyAddress" | "openInBrowser">;

export interface ServiceListItemProps {
  model: ServiceModel;
  /** Tooltip lines of the row (see docs/copy-style.md -> "List rows"). */
  tooltip: readonly string[];
  /** Run one of the row's actions. May be async: its button shows it. */
  onAction: (id: ServiceRowAction) => void | Promise<void>;
  /** Take one of the next steps the model names. May be async. */
  onNextStep?: (step: ServiceNextStep) => void | Promise<void>;
  /** Lines of one kind only, under the shared ones. */
  extras?: React.ReactNode;
  /** Beside the name, e.g. the mark of a chained hop. */
  nameMark?: React.ReactNode;
  className?: string;
  /** Roving-tabindex ref wiring the row into the sidebar's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus). */
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Rename it in place (F2, the menu's Rename, #7908). */
  onRename?: () => void;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** It was just saved from its editor: the shared just-saved mark (#8029). */
  justSaved?: boolean;
}

const ICONS: Record<ServiceActionId, LucideIcon> = {
  start: Play,
  stop: Square,
  stopWaiting: Square,
  retry: RotateCw,
  copyAddress: Copy,
  openInBrowser: ExternalLink,
  activity: Activity,
  edit: Pencil,
  restart: RefreshCw,
  duplicate: CopyPlus,
  delete: Trash2,
};

/**
 * Stop is drawn solid: an empty square reads as a box to tick. Play stays an
 * outline, as on every other sidebar's run button (#6342, rows-5).
 */
const SOLID: ReadonlySet<LucideIcon> = new Set([Square]);

/** The icon of `action`. */
export function ActionIcon({ id, size }: { id: ServiceActionId; size: number }) {
  const Icon = ICONS[id];
  return <Icon size={size} fill={SOLID.has(Icon) ? "currentColor" : "none"} />;
}

/** The run control, always visible on the row's trailing edge (#5852). */
const RUN: ReadonlySet<ServiceActionId> = new Set(["start", "stop", "stopWaiting", "retry"]);
/** On the row, revealed on hover and focus; the rest is in its "…" menu. */
const ON_ROW: ReadonlySet<ServiceActionId> = new Set(["activity", "edit"]);
/** Keys that move in the list. */
const MOVES: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
/**
 * Whether `action` gives up what has not started yet: a word, not an icon (a
 * cross on a row reads as "remove", and a square as the Stop of something that
 * runs), on the state line, not in the row's one-icon run slot (#6326).
 */
function givesUp(action: ServiceAction, state: ServiceModel["state"]): boolean {
  return action.id === "stopWaiting" || (action.id === "stop" && state === "starting");
}
/**
 * Whether `action` is a control in words on the state line, not an icon in the
 * run slot: giving up (above), Retry after an error, which otherwise sat as an
 * unlabelled icon beside the reason's labelled next step (#6734), and a Stop
 * that waits for an unreachable agent, which a bare square did not say
 * (services-1, #7524).
 */
function inWords(action: ServiceAction, state: ServiceModel["state"]): boolean {
  return (
    givesUp(action, state) ||
    action.id === "retry" ||
    (action.id === "stop" && state === "notReachable")
  );
}
/** In the menu, a line goes before these. */
const GROUP_STARTS: ReadonlySet<ServiceActionId> = new Set(["copyAddress", "edit", "delete"]);

/**
 * The row of a service, an SSH tunnel or a file server (#6028): what it is and
 * where, its state in words, the address with Copy while it runs, or why it does
 * not, and its run control. Everything it says and offers is in the
 * {@link ServiceModel}; this only lays it out.
 *
 * Keys on the focused row: Space runs the run control, Delete deletes, Enter
 * edits (the list's own navigation).
 */
export function ServiceListItem({
  model,
  tooltip,
  onAction,
  onNextStep,
  extras,
  nameMark,
  className,
  rowRef,
  rowProps,
  onRename,
  rename,
  justSaved = false,
}: ServiceListItemProps) {
  const ids = serviceRowTestIds(model.kind, model.id);
  const { address } = model;
  const run = model.actions.find((action) => RUN.has(action.id));

  const copyAddress = async () => {
    if (!address?.copy) return;
    await writeClipboard(address.copy);
    if (address.on) {
      // toast-policy: no-in-place-surface — the address is on the clipboard
      toast.success(tf("service.addressCopied.onlyOn", { machine: address.on }));
    }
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

  const performFromMenu = (id: ServiceActionId) => {
    if (id !== "copyAddress") return performQuietly(id);
    const copied = perform(id).then(() => {
      // toast-policy: no-in-place-surface — the address is on the clipboard
      if (!address?.on) toast.success(t("service.addressCopied"));
    });
    fireAndForget(copied, `copy the address of service ${model.id}`);
  };

  /** `quiet`: Retry after the fix, a word in the link style (#7874). */
  const button = (action: ServiceAction, quiet = false): React.ReactNode => {
    const copies = action.id === "copyAddress";
    // Copied from an agent's row, it works there, not here (#6320).
    const label =
      copies && address?.on
        ? tf("service.action.copyAddress.onlyOn", { machine: address.on })
        : action.label;
    // What it does here, when its label alone does not say it (#6888).
    const help = copies ? `${label}: ${address?.copy ?? ""}` : (action.help ?? label);
    const gives = givesUp(action, model.state);
    const worded = inWords(action, model.state);
    return (
      <Tooltip key={action.id} content={help} side="top">
        <Button
          // A word control looks like a button, as "Keep running" does (#6342).
          variant={quiet ? "link" : worded ? "secondary" : "ghost"}
          size="xs"
          iconOnly={!worded}
          aria-label={label}
          {...ids.actionTestIds[action.id]}
          icon={gives || quiet ? undefined : <ActionIcon id={action.id} size={ICON_SIZE.xs} />}
          // Whoever acts shows its own failure.
          errorToast={false}
          // Only Copy changes nothing else on screen.
          successFlash={action.id === "copyAddress"}
          onClick={(e) => {
            e.stopPropagation();
            return perform(action.id);
          }}
        >
          {/* Waiting: "Don't start" (#6326); starting: "Cancel", its label says
              what; after an error: the icon and "Retry" (#6734). */}
          {worded
            ? action.id === "stop" && gives
              ? t("service.action.cancel")
              : action.label
            : undefined}
        </Button>
      </Tooltip>
    );
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) {
      // Keys on a button inside are the button's: the list would take its Enter
      // and edit. Moving on from it is the list's, but not out of the open menu.
      const inside = e.currentTarget.contains(e.target as Node);
      if (inside && MOVES.has(e.key)) rowProps?.onKeyDown?.(e);
      else e.stopPropagation();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key !== "Enter") {
      const wanted = e.key === " " ? "Space" : e.key;
      const action = model.actions.find((a) => a.shortcut === wanted);
      if (action) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) performQuietly(action.id);
        return;
      }
    }
    rowProps?.onKeyDown?.(e);
  };

  const nextStepButton = (
    step: ServiceNextStep,
    take: (step: ServiceNextStep) => void | Promise<void>
  ) => (
    <button
      type="button"
      className="service-row__next"
      {...ids.nextStepTestIds[step.id]}
      onClick={(e) => {
        e.stopPropagation();
        fireAndForget(Promise.resolve(take(step)), `${step.id} service ${model.id}`);
      }}
    >
      {step.label}
    </button>
  );

  // While a stop waits for its agent, giving it up is the row's control (#6320).
  const keepRunning = run ? undefined : model.nextSteps.find((s) => s.id === "keepRunning");
  // A control in words ("Don't start", "Cancel", "Retry", "Keep running") ends
  // the state line; the one-icon run slot keeps every name the same width (#6326).
  const wordRun = run && inWords(run, model.state) ? run : undefined;
  const slotRun = wordRun ? undefined : run;
  // The step that clears the reason is the button, in Retry's place, and Retry
  // a quiet word after it (#7874). Giving up keeps its button; the fix stays a step.
  const fix =
    onNextStep && !keepRunning && (!wordRun || wordRun.id === "retry")
      ? serviceFix(model)
      : undefined;
  const inlineSteps = onNextStep
    ? model.nextSteps.filter((step) => step !== keepRunning && step !== fix)
    : [];
  const keepRunningButton = keepRunning && onNextStep && (
    <Button
      variant="secondary"
      size="xs"
      {...ids.nextStepTestIds.keepRunning}
      onClick={(e) => {
        e.stopPropagation();
        return onNextStep(keepRunning);
      }}
    >
      {keepRunning.label}
    </Button>
  );

  const fixButton = fix && onNextStep && (
    <Button
      variant="secondary"
      size="xs"
      {...ids.nextStepTestIds[fix.id]}
      onClick={(e) => {
        e.stopPropagation();
        return onNextStep(fix);
      }}
    >
      {fix.label}
    </Button>
  );

  const stateControl = fixButton ? (
    <span className="service-row__control" data-testid={wordRun ? ids.primaryTestId : undefined}>
      {fixButton}
      {wordRun && button(wordRun, true)}
    </span>
  ) : wordRun ? (
    <span className="service-row__control" data-testid={ids.primaryTestId}>
      {button(wordRun)}
    </span>
  ) : keepRunningButton ? (
    <span className="service-row__control">{keepRunningButton}</span>
  ) : null;

  const onRow = model.actions.filter((action) => ON_ROW.has(action.id));
  const copy = model.actions.find((action) => action.id === "copyAddress");
  const shortcuts = [...new Set(model.actions.flatMap((a) => a.shortcut ?? []))].join(" ");

  /**
   * Every action, in the model's order (#7908): the one item list of the
   * right-click menu and "…", built for either menu only for its test ids.
   * Edit…, Rename, Duplicate and Delete… are the shared row-menu items.
   */
  const menuItems = (menu: "context" | "dropdown") => {
    const testIds = menu === "context" ? ids.menuTestIds : ids.moreItemTestIds;
    const testId = (id: ServiceActionId) => testIds[id]["data-testid"];
    return model.actions.map((action, index) => {
      const separated = index > 0 && GROUP_STARTS.has(action.id);
      const select = () => performFromMenu(action.id);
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
                shortcut={RUN.has(action.id) ? localKeyShortcut("serviceRow", "run") : undefined}
                onSelect={select}
                {...testIds[action.id]}
              >
                {action.label}
              </MenuItem>
            </MenuEntry>
          );
      }
    });
  };

  // What it is for has its own line under the name; the state line says only
  // the state and why (#6320).
  const description = model.description?.trim();
  const purpose = description || model.what;
  // "Anyone on your network can upload" says who reaches it, too.
  const riskSaysReach = model.risk !== undefined && address?.copy !== undefined;
  // An address that opens only on another machine is named by it (#6320), on
  // a line of its own, with the machine's icon (#6326): its own machine line
  // when that is where it runs, else a line above the address.
  const onlyOn = address?.copy ? address.on : undefined;
  const onOwnLine = onlyOn !== undefined && onlyOn !== model.machine;
  const reasonSteps = inlineSteps.length > 0;

  const details = (
    <>
      {model.machine !== undefined && (
        <Tooltip content={model.where.label} side="right">
          <span className="service-row__machine" data-testid={ids.machineTestId}>
            <HardDrive
              size={ICON_SIZE.xs}
              className="service-row__machine-icon"
              aria-hidden="true"
            />
            {/* The tooltip names the machine in full. */}
            <MiddleEllipsis text={model.machine} fullTextTooltip />
          </span>
        </Tooltip>
      )}
      <span className="service-row__kind" data-testid={ids.kindTestId}>
        <span
          className="service-row__state"
          data-state={model.state}
          // The dot beside the name says it.
          aria-hidden="true"
        >
          {model.stateLabel}
        </span>
        {model.startsBy && (
          // Quiet: a stopped one that comes back by itself (#6776).
          <span className="service-row__starts" data-testid={ids.startsByTestId}>
            {" · "}
            {model.startsBy}
          </span>
        )}
        {(model.reason || reasonSteps) && (
          <>
            {" · "}
            <span
              className="service-row__reason"
              data-state={model.state}
              data-testid={ids.reasonTestId}
            >
              {model.reason && <BreakableToken text={model.reason} />}
              {onNextStep &&
                inlineSteps.map((step, index) => (
                  <span key={step.id} className="service-row__step">
                    {(model.reason || index > 0) && " "}
                    {index > 0 && <span aria-hidden="true">· </span>}
                    {nextStepButton(step, onNextStep)}
                  </span>
                ))}
            </span>
          </>
        )}
        {stateControl && <> {stateControl}</>}
      </span>
      {address && (
        <span className="service-row__address" data-testid={ids.addressTestId}>
          {onOwnLine && onlyOn && (
            <span className="service-row__address-on" data-testid={ids.addressOnTestId}>
              <HardDrive
                size={ICON_SIZE.xs}
                className="service-row__machine-icon"
                aria-hidden="true"
              />
              <MiddleEllipsis text={onlyOn} />
            </span>
          )}
          {address.copy && (
            <span className="service-row__address-text">
              {/* One line, never broken inside the host: only the host loses its
                  middle, the port stays (#6117, #6326); Copy has a slot of
                  its own after it, and Copy and the tooltip have all of it. */}
              <code title={address.copy}>
                <AddressText text={address.copy} />
              </code>
              {copy && button(copy)}
            </span>
          )}
          {!riskSaysReach && (!onlyOn || model.addressStep) && (
            <span className="service-row__reach">
              {/* "only on <machine>" is said before the address. */}
              {!onlyOn && address.reach}
              {model.addressStep && onNextStep && (
                <> {nextStepButton(model.addressStep, onNextStep)}</>
              )}
            </span>
          )}
        </span>
      )}
      {model.risk && (
        <span className="service-row__risk" data-testid={ids.riskTestId}>
          <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
          <span>{model.risk}</span>
        </span>
      )}
      {extras}
    </>
  );

  return (
    <RowMenu
      items={menuItems}
      label={tf("rowMenu.more", { name: model.name })}
      buttonTestId={ids.moreTestId}
      buttonSize="xs"
      contextLabel={t("service.menu")}
      disabled={rename !== undefined}
    >
      {(more) => (
        <SidebarListItem
          ref={rowRef}
          {...rowProps}
          rename={rename}
          justSaved={justSaved}
          aria-keyshortcuts={shortcuts}
          onKeyDown={onKeyDown}
          className={["service-row", className ?? ""].filter(Boolean).join(" ")}
          testId={ids.rowTestId}
          nameTestId={ids.nameTestId}
          // At most two lines (#6469): the first breaks after a word or a joint
          // (`- _ . /`), only the second loses its middle; the row's tooltip
          // leads with the whole name.
          name={
            nameMark ? (
              <span className="service-row__marked-name">
                {nameMark}
                <TwoLineName text={model.name} joints />
              </span>
            ) : (
              <TwoLineName text={model.name} joints />
            )
          }
          nameTooltip={<BreakableToken text={model.name} />}
          // A file server's protocol names it ("HTTP"); a tunnel's type is a
          // setting, in its tooltip (#5770).
          nameSuffix={
            model.kind === "fileServer" && (
              <span className="service-row__technical" data-testid={ids.technicalTestId}>
                {model.technical}
              </span>
            )
          }
          onDoubleClick={() => performQuietly("edit")}
          status={<StatusDot {...model.dot} testId={ids.statusTestId} />}
          tooltip={tooltip}
          tooltipTestId={ids.tooltipTestId}
          primaryAction={slotRun ? button(slotRun) : undefined}
          primaryActionTestId={ids.primaryTestId}
          moreActionsLabel={tf("service.moreActions", { name: model.name })}
          actions={
            <>
              {onRow.map((action) => button(action))}
              {more}
            </>
          }
          description={purpose}
          descriptionTestId={description ? ids.descriptionTestId : ids.purposeTestId}
          details={details}
        />
      )}
    </RowMenu>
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
