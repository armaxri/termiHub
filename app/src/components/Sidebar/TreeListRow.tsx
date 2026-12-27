import React, { useCallback } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Tooltip, type InlineRenameInputProps } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MatchRange, SearchHit } from "@/utils/searchHighlight";
import type { RowMenuItems } from "@/components/ui/RowMenu";
import { t, type MessageId } from "@/i18n/catalog";
import { TreeItemRenameRow, TreeRowMenu } from "@/components/Sidebar/TreeRowMenu";
import { TreeRowActions } from "@/components/Sidebar/TreeRowActions";
import { TreeItemRow, treeItemRowClassName } from "@/components/Sidebar/TreeRow";
import { TreeMatchLabel } from "@/components/Sidebar/TreeMatchLabel";
import type { ReorderRow } from "@/hooks/useListReorder";

/**
 * The class every list row built on {@link TreeListRow} carries on its wrapper,
 * beside the tree's own `connection-tree__item-row`: the hook of the shared
 * row guard (#8114) and of the mark's hover step.
 */
export const TREE_LIST_ROW_CLASS = "tree-list-row";

/**
 * The tone of a {@link TreeRowMark}: its colour, never its words. `success` is
 * the one "running" colour of every list (#8164), the green of a running
 * service's dot; `run` is the automation run tone.
 */
export type TreeRowMarkTone = "muted" | "strong" | "success" | "error" | "warning" | "run";

/**
 * Every word a row may show as its mark (#8146): one word each, with the same
 * meaning in every list. A state that needs a sentence says it in the mark's
 * tooltip. The shared row guard checks each is one word, and that no mark
 * spells its word any other way.
 */
export const TREE_ROW_MARK_WORDS = [
  // A recurring job switched off or held: schedules, monitors, workflows.
  "schedule.state.off",
  "schedule.state.paused",
  "monitor.marker.paused",
  "monitor.marker.stopped",
  // The workspace that is open, and its open tabs differ from it (#8956).
  "workspace.activeMarker",
  "workspace.changedMarker",
  // A service that waits: for its time, or for its agent.
  "service.state.waiting",
  // A service on its way (#8414), each with the shared spinner before its word,
  // so starting, reconnecting and stopping never read as one spinner.
  "service.state.starting",
  "service.state.reconnecting",
  "service.state.stopping",
  // A monitor's first check on its way (#9039), beside the same spinner.
  "monitor.state.checking",
  // A workspace that opens its tabs (#9276), beside the same spinner.
  "workspace.state.launching",
  // A stop that waits for its agent (#8414): nothing happens until it is back.
  "service.mark.pending",
  // A stopped service that starts by itself (#8414): with termiHub or its sessions.
  "service.mark.auto",
  // A folder shared for now (#8791): removed when termiHub closes, in every state.
  "service.mark.temporary",
  // A tunnel whose SSH connection was deleted.
  "treeRow.mark.unlinked",
  // It runs on an agent that is not connected: services, monitors and the agent's own line.
  "treeRow.mark.offline",
  // A plugin switched off (#8147).
  "treeRow.mark.off",
  // A plugin the host switched off after it crashed (#8176).
  "plugin.mark.crashed",
  // Held back until something changes (#8200): an automation that cannot run, a
  // plugin a switch holds back. Drawn as blockedMark()'s icon; the tooltip says it.
  "treeRow.mark.blocked",
  // Saved changes wait for a restart (#8228). Drawn as warningMark()'s triangle;
  // the tooltip says it.
  "treeRow.mark.restart",
] as const satisfies readonly MessageId[];

/** One of {@link TREE_ROW_MARK_WORDS}. */
export type TreeRowMarkWord = (typeof TREE_ROW_MARK_WORDS)[number];

/**
 * The class of a mark that shows a word ("Off", "Crashed"), on every list's
 * row: a narrow row's word mark yields its room to the shown actions, so the
 * name keeps a readable start beside them (ConnectionList.css, run
 * 50488966423). An automation's "Off" word carries it too.
 */
export const TREE_ROW_MARK_WORD_CLASS = "tree-row-mark--word";

/** Props of {@link TreeRowMark}. */
export interface TreeRowMarkProps {
  /** What the mark says: its tooltip and accessible name. */
  text: string;
  /** Its colour; `muted` by default (a word such as "Off"). */
  tone?: TreeRowMarkTone;
  /**
   * The one word it shows at rest ("Off", "Offline"), from
   * {@link TREE_ROW_MARK_WORDS}. A word mark's `children`, if any, is one
   * small glyph drawn before the word (#8333): a monitor stopped after a failed
   * check's failure octagon.
   */
  word?: TreeRowMarkWord;
  /**
   * A second word after `word`, for a state of that state ("Active · changed",
   * #8956). Each is one word, so the mark stays short.
   */
  qualifier?: TreeRowMarkWord;
  /** The mark when it is not a word: a small icon or a spinner; with a word, its glyph. */
  children?: React.ReactNode;
  /** Extra classes (a list's own hooks). */
  className?: string;
  /** Test hook. */
  testId?: string;
  /** Extra data attributes for the mark. */
  dataAttributes?: Record<`data-${string}`, string | undefined>;
}

/**
 * The one mark a sidebar row may show after its name (#8097, #8114): a live
 * state (running, failed, cannot run) as a small icon, or one muted word for
 * a state that must read at rest ("Off", "Stopped", "Offline", #8146). Its
 * `text` is its tooltip and accessible name.
 */
export function TreeRowMark({
  text,
  tone = "muted",
  word,
  qualifier,
  children,
  className,
  testId,
  dataAttributes,
}: TreeRowMarkProps) {
  return (
    <Tooltip content={text} side="top">
      <span
        className={[
          "tree-row-mark",
          `tree-row-mark--${tone}`,
          word ? TREE_ROW_MARK_WORD_CLASS : "",
          className ?? "",
        ]
          .filter(Boolean)
          .join(" ")}
        role="img"
        aria-label={text}
        data-testid={testId}
        {...dataAttributes}
      >
        {children}
        {word && (
          <span aria-hidden="true">{qualifier ? `${t(word)} · ${t(qualifier)}` : t(word)}</span>
        )}
      </span>
    </Tooltip>
  );
}

/** The roving-tabindex props a list hands its row (ref included). */
export interface TreeListRowRoving {
  ref?: (el: HTMLElement | null) => void;
  tabIndex: number;
  onFocus?: () => void;
  role?: string;
  "aria-level"?: number;
  "aria-keyshortcuts"?: string;
  "data-roving-index"?: number;
  /**
   * The row the user picked (`nav.selectedIndex`, #8143). The roving row
   * (`tabIndex` 0) alone is only the Tab entry point and is never drawn selected.
   */
  selected?: boolean;
  /** A press picks the row (`nav.getRowProps`, #8143). */
  onPointerDown?: () => void;
  /** The list's multi-selection click (`nav.getRowProps`, #9685). */
  onClick?: (event: React.MouseEvent) => void;
}

/** The chevron of a row that opens and closes, the tree folder row's. */
function RowChevron({ expanded }: { expanded: boolean }) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <Chevron size={ICON_SIZE.md} className="connection-tree__chevron" aria-hidden />;
}

/** A row that is not in a roving list: focusable, at the first level. */
const LONE_ROW: TreeListRowRoving = { tabIndex: 0 };

/** Props of {@link TreeListRow}. */
export interface TreeListRowProps {
  /** The row's one menu: right-click, "…" and Shift+F10 show these items. */
  menu: RowMenuItems;
  /** The row's name: its label, the menu button's name and the tooltip's first line. */
  name: string;
  /** The names beside it, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** The leading icon, as a connection row leads with its type. */
  icon: React.ReactNode;
  /**
   * A row that opens and closes what it holds (a remote agent, #8251): it
   * leads with the tree's chevron, as a folder row does, and says
   * `aria-expanded`. Omitted on a row that holds nothing.
   */
  expanded?: boolean;
  /** Part of the name a filter matched, highlighted without touching its cut. */
  nameHighlight?: MatchRange | null;
  /**
   * Why the row matched the list's search (#8570), from the shared
   * `searchHit()`: its name's match highlighted, or, when the search matched
   * another of its texts, that text under the name with its match. Omitted, or
   * `NO_SEARCH_HIT`, while nothing is searched.
   */
  searchHit?: SearchHit;
  /** At most one {@link TreeRowMark} after the name. */
  mark?: React.ReactNode;
  /**
   * The row's one hover action (Start, Pause, Switch off), revealed with "…" on hover,
   * focus and selection. It carries `connection-tree__connect` and
   * `rowActionsClassName()`, and stays out of the Tab order.
   */
  action?: React.ReactNode;
  /**
   * A second hover action, left of `action`, in the slot a connection row's
   * star takes (#8416): a running service's Copy address. It carries
   * `TREE_ROW_SECOND_ACTION_CLASS` and `rowActionsClassName()`, and stays out
   * of the Tab order. Only where Connections has two: never a third.
   */
  secondAction?: React.ReactNode;
  /**
   * Everything else the row knows, one line each: its tooltip under the name and
   * its accessible description, the same text. Built with the shared
   * `rowTooltip()` recipe (`utils/rowTooltip.ts`, #8199): the state once, at most
   * four facts, nothing said twice.
   */
  details: readonly (string | null | undefined | false)[];
  /**
   * The sentence of the reason line under the row (#9338): read first in the
   * row's description, not its tooltip, because under a tree row the line is
   * hidden from assistive tech (`RowReasonLine`'s `inTree`).
   */
  reason?: string;
  /** The row's accessible name ("Nightly, Off"); the name by default. */
  ariaLabel?: string;
  /** The list's roving props for the row. */
  /** Outside a roving list it is a lone focusable row. */
  rowProps?: TreeListRowRoving;
  /**
   * Selected: the row the user picked. Defaults to `rowProps.selected`, else
   * not selected; never derived from the roving `tabIndex` (#8143).
   */
  selected?: boolean;
  /** It was just saved from its editor (#7954). */
  justSaved?: boolean;
  /** The row's indent (px). */
  indentPx: number;
  /** It cannot run right now: muted, still selectable. */
  unavailable?: boolean;
  /** The shared reorder row, where the list has a user order (#7906). */
  reorder?: ReorderRow;
  /** The inline rename field while the row is renamed in place (#7908). */
  rename?: InlineRenameInputProps;
  /** Double-click: the row's editor. */
  onDoubleClick?: () => void;
  /** Click on the row (besides selecting it). */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Keys on the row button, before the list's. */
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  /** Accessible name of the right-click menu's surface. */
  contextLabel?: string;
  /** Class of the wrapper, for the list's own hooks. */
  className?: string;
  /** Test hook of the wrapper. */
  wrapperTestId?: string;
  /** Test hook of the row button. */
  testId: string;
  /** Test hook of the name. */
  nameTestId?: string;
  /** Test hook of the line a search matched under the name; `search-hit-<testId>` by default. */
  matchLineTestId?: string;
  /** Test hook of the "…" button. */
  moreTestId: string;
  /** Test hook of the open "…" menu. */
  moreMenuTestId?: string;
  /** Runs first when the row's menu closes (an item that opens an inline field). */
  onMenuCloseAutoFocus?: (event: Event) => void;
  /** Test hook of the rename row. */
  renameTestId?: string;
  /** Extra data attributes for the row button. */
  dataAttributes?: Record<`data-${string}`, string | undefined>;
  /** The current one of its kind (the open workspace): `aria-current`, a marker only. */
  current?: boolean;
  /** It is on its way (a workspace that launches, #9276): `aria-busy`. */
  busy?: boolean;
}

/**
 * One row of a flat sidebar list (Schedules, Services, monitors, workspaces;
 * #8114), built from the Connections tree row as the automation row is
 * (#8097): its icon, its name on one line, at most one mark, and on hover,
 * focus or selection its one action and "…". What the row no longer shows is
 * its tooltip and accessible description; what it no longer offers on its face
 * is in its menu or its editor. Enter, F2, Delete and Shift+F10 are the list's
 * roving keys.
 */
export function TreeListRow({
  menu,
  name,
  siblingNames,
  icon,
  expanded,
  nameHighlight,
  searchHit,
  mark,
  action,
  secondAction,
  details,
  reason,
  ariaLabel,
  rowProps = LONE_ROW,
  selected,
  justSaved = false,
  indentPx,
  unavailable = false,
  reorder,
  rename,
  onDoubleClick,
  onClick,
  onKeyDown,
  contextLabel,
  className,
  wrapperTestId,
  testId,
  nameTestId,
  matchLineTestId,
  moreTestId,
  moreMenuTestId,
  onMenuCloseAutoFocus,
  renameTestId,
  dataAttributes,
  current = false,
  busy = false,
}: TreeListRowProps) {
  const {
    ref,
    role: _role,
    "aria-level": level,
    tabIndex,
    selected: pickedRow = false,
    onClick: selectOnClick,
    ...rovingProps
  } = rowProps;
  const setReorderNode = reorder?.setNodeRef;
  const setRowNode = useCallback(
    (el: HTMLButtonElement | null) => {
      setReorderNode?.(el);
      ref?.(el);
    },
    [setReorderNode, ref]
  );
  const isSelected = selected ?? pickedRow;
  const matchLine = searchHit?.line ?? null;
  const lines = details.filter((line): line is string => Boolean(line));
  const title = [name, ...lines].join("\n");

  if (rename) {
    return (
      <TreeItemRenameRow indentPx={indentPx} icon={icon} rename={rename} testId={renameTestId} />
    );
  }

  return (
    <TreeRowMenu
      items={menu}
      name={name}
      buttonTestId={moreTestId}
      menuTestId={moreMenuTestId}
      contextLabel={contextLabel}
      onCloseAutoFocus={onMenuCloseAutoFocus}
    >
      {(more) => (
        <div
          className={[
            treeItemRowClassName({ selected: isSelected, justSaved }),
            TREE_LIST_ROW_CLASS,
            className ?? "",
          ]
            .filter(Boolean)
            .join(" ")}
          data-just-saved={justSaved ? "true" : undefined}
          data-testid={wrapperTestId}
          role="none"
        >
          <TreeItemRow
            {...rovingProps}
            {...dataAttributes}
            buttonRef={setRowNode}
            indentPx={indentPx}
            ariaLevel={level ?? 1}
            tabIndex={tabIndex}
            ariaSelected={isSelected}
            selected={isSelected}
            unavailable={unavailable}
            described={matchLine !== null}
            dragging={reorder?.dragging}
            reorderOver={reorder?.reorderOver}
            dragAttributes={reorder?.attributes}
            dragListeners={reorder?.listeners}
            title={title}
            // The lines also as the row's description, as every sidebar row has (#5757).
            // A reason line's sentence leads it: the line is hidden from it (#9338).
            aria-description={[reason, ...lines].filter(Boolean).join("\n") || undefined}
            aria-label={ariaLabel ?? name}
            aria-current={current ? "true" : undefined}
            aria-busy={busy || undefined}
            aria-expanded={expanded}
            testId={testId}
            onClick={
              selectOnClick && onClick
                ? (e) => {
                    selectOnClick(e);
                    onClick(e);
                  }
                : (selectOnClick ?? onClick)
            }
            onKeyDown={onKeyDown}
            onDoubleClick={onDoubleClick}
          >
            {expanded !== undefined && <RowChevron expanded={expanded} />}
            {icon}
            <TreeMatchLabel
              name={name}
              siblings={siblingNames}
              testId={nameTestId}
              nameMatch={searchHit?.nameMatch ?? nameHighlight}
              line={matchLine?.text}
              lineMatch={matchLine?.match}
              lineTestId={matchLineTestId ?? `search-hit-${testId}`}
            />
            {mark}
          </TreeItemRow>
          {/* Beside the row button, not in it: a button holds no other. */}
          <TreeRowActions star={secondAction} action={action} more={more} />
        </div>
      )}
    </TreeRowMenu>
  );
}
