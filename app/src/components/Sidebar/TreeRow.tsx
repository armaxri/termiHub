import React from "react";
import { useDraggable } from "@dnd-kit/core";
import { ChevronDown, ChevronRight, Folder } from "lucide-react";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { rowClassName } from "@/components/ui/rowState";
import { dropTargetClassName, reorderRowClassName } from "@/hooks/useListReorder";
import { TruncatedText } from "@/components/ui/TruncatedText";
import { Tooltip, TooltipLines } from "@/components/ui/Tooltip";
import { rowTooltipPlacement, type RowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { connectionCountLabel } from "@/utils/connectionTreeTools";
// The tree rows' look; every foldered list shows them (#7907).
import "./ConnectionList.css";
import type { MatchRange } from "@/utils/textHighlight";
/**
 * Shared row primitives for the connection + agent sidebar trees.
 *
 * Both the local Connections tree (`ConnectionList`) and the Remote Agents tree
 * (`AgentNode`) render depth-indented folder and item rows with an identical
 * markup shell: the same `connection-tree__folder` / `connection-tree__item`
 * BEM classes, the same `paddingLeft: depth * 16 + 8` indentation, the same
 * `role="treeitem"` / `aria-*` / roving-`tabIndex` wiring, and the same
 * className-modifier scheme (`--dragging` / `--selected` / `--persistent` /
 * `--drop-over`, and the shared `ui-row--dragging` / `ui-row--reorder-over`). These components own that shell so the two
 * trees stop hand-rolling — and drifting — the same DOM.
 *
 * They are deliberately behaviour-free: drag-and-drop wiring, selection state,
 * keyboard handlers, and the per-row content (icons, badges, status, actions)
 * are all passed in by the caller, so the rendered DOM for a given set of props
 * is byte-identical to the previous inline markup.
 *
 * Both forward their ref and spread any extra props onto the underlying button,
 * so they can serve as a Radix `ContextMenu.Trigger asChild` child exactly as
 * the raw `<button>` did — the trigger's injected ref and pointer/context-menu
 * handlers reach the button, composed with the roving-nav / drag wiring.
 */

/**
 * Class list of the wrapper around a tree item row and the inline actions
 * beside its button (#7270, #7915): the row that reveals the actions and draws
 * the row's hover and selected states under the button and the actions alike,
 * and the just-saved wash (#7954).
 */
export function treeItemRowClassName({
  selected = false,
  justSaved = false,
}: { selected?: boolean; justSaved?: boolean } = {}): string {
  return `connection-tree__item-row ${rowClassName({ selected, justSaved, reveal: true })}`;
}

/** Left padding (px) for a tree row at `depth`, matching the shared indent. */
export function treeRowPaddingLeft(depth: number): number {
  return depth * 16 + 8;
}

/**
 * Width (px) of a folder row's leading chevron plus the row gap (#5855): the
 * chevron sits on the left, like the section headers and agent rows, so item
 * rows reserve the same column and their icons line up with folder icons at
 * the same depth (the alignment #640 asked for).
 */
export const TREE_CHEVRON_COLUMN_PX = 20;

/** Left padding (px) for an item row at `depth` in a tree that has folders. */
export function treeItemPaddingLeft(depth: number): number {
  return treeRowPaddingLeft(depth) + TREE_CHEVRON_COLUMN_PX;
}

/** The drag attributes/listeners a caller obtains from dnd-kit's `useDraggable`. */
type DragAttributes = ReturnType<typeof useDraggable>["attributes"];
type DragListeners = ReturnType<typeof useDraggable>["listeners"];

type UnknownFn = (...args: unknown[]) => void;

/**
 * Merge prop objects onto one target, composing overlapping function props
 * (both are called) — mirroring how Radix's `Slot` merges a trigger's handlers
 * with the child's own. This preserves the case where dnd-kit's activator
 * `onPointerDown` and Radix's long-press `onPointerDown` both need to fire.
 */
function mergeButtonProps(
  ...sources: (Record<string, unknown> | undefined)[]
): React.ButtonHTMLAttributes<HTMLButtonElement> {
  const out: Record<string, unknown> = {};
  for (const source of sources) {
    if (!source) continue;
    for (const key of Object.keys(source)) {
      const prev = out[key];
      const next = source[key];
      if (typeof prev === "function" && typeof next === "function") {
        const prevFn = prev as UnknownFn;
        const nextFn = next as UnknownFn;
        out[key] = (...args: unknown[]) => {
          prevFn(...args);
          nextFn(...args);
        };
      } else {
        out[key] = next;
      }
    }
  }
  return out as React.ButtonHTMLAttributes<HTMLButtonElement>;
}

/** Compose a forwarded ref with a callback ref onto one element. */
function useComposedButtonRef(
  forwardedRef: React.ForwardedRef<HTMLButtonElement>,
  buttonRef: (el: HTMLButtonElement | null) => void
): (el: HTMLButtonElement | null) => void {
  return React.useCallback(
    (el: HTMLButtonElement | null) => {
      buttonRef(el);
      if (typeof forwardedRef === "function") forwardedRef(el);
      else if (forwardedRef) forwardedRef.current = el;
    },
    [forwardedRef, buttonRef]
  );
}

/** Props for {@link TreeFolderRow}. */
export interface TreeFolderRowProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> {
  /** Ref callback for the folder button (drop-target + roving-nav row). */
  buttonRef: (el: HTMLButtonElement | null) => void;
  /** Folder label. */
  label: React.ReactNode;
  /** Whether the folder is expanded (drives the chevron + `aria-expanded`). */
  expanded: boolean;
  /** Left padding in pixels (typically `treeRowPaddingLeft(depth)`). */
  indentPx: number;
  /** ARIA tree depth (1-based). */
  ariaLevel: number;
  /** Roving-tabindex value for this row (`0` when active, else `-1`). */
  tabIndex: number;
  /** Highlight the row as an active drop target (`--drop-over` modifier). */
  dropOver?: boolean;
  /**
   * The dragged folder cannot go here — it is the folder itself or one of its
   * subfolders (#6839): `--drop-refused` shows a no-drop cursor instead of the
   * drop highlight.
   */
  dropRefused?: boolean;
  /** The folder is being dragged (`--dragging` modifier, #6839). */
  dragging?: boolean;
  /** dnd-kit draggable attributes to spread onto the button (#6839). */
  dragAttributes?: DragAttributes;
  /** dnd-kit draggable listeners to spread onto the button (#6839). */
  dragListeners?: DragListeners;
  /** Optional `data-testid` for the button. */
  testId?: string;
  /** Icon drawn before the label; defaults to the plain folder glyph. */
  icon?: React.ReactNode;
  /**
   * Accessible text of a "contains the active item" marker (#5706): when set,
   * the collapsed folder hides the active tab's row, so the folder name is
   * tinted and bold, a small accent dot follows it and the row gets the
   * `--contains-active` modifier. The text joins the button's accessible name
   * and is the row's tooltip (#5855), so the dot never reads as an unread badge.
   */
  containsActiveLabel?: string;
  /**
   * The names shown at the folder's level (its sibling folders and rows): a
   * label sharing their start keeps the word where it parts from them (#6461).
   */
  labelSiblings?: readonly string[];
  /**
   * The number of items inside the folder, counting its subfolders too (#6842).
   * Shown muted at the row's end and joined to the accessible name as
   * "Dev, 12 connections"; omit it to show none (an expanded folder). A count
   * of 0 is only in the name: an empty folder shows no number (#6895).
   */
  count?: number;
  /** The count in words for the accessible name; "12 connections" by default (#7907). */
  countLabel?: (count: number) => string;
  /** Part of the label a filter matched, highlighted (#6840). */
  labelHighlight?: MatchRange | null;
}

/**
 * A depth-indented folder row for the sidebar trees: a leading expand/collapse
 * chevron (on the left, like the section headers and agent rows, #5855), the
 * folder icon and the label, wrapped in the shared
 * `connection-tree__folder` button with tree ARIA + roving-tabindex wiring.
 */
export const TreeFolderRow = React.forwardRef<HTMLButtonElement, TreeFolderRowProps>(
  function TreeFolderRow(
    {
      buttonRef,
      label,
      expanded,
      indentPx,
      ariaLevel,
      tabIndex,
      dropOver = false,
      dropRefused = false,
      dragging = false,
      dragAttributes,
      dragListeners,
      testId,
      icon,
      containsActiveLabel,
      labelSiblings,
      count,
      countLabel = connectionCountLabel,
      labelHighlight,
      ...rest
    },
    ref
  ) {
    const composedRef = useComposedButtonRef(ref, buttonRef);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    // Hover and focus come from the shared row states (#7905).
    let className = `${rowClassName({ density: "tree" })} connection-tree__folder`;
    const drop = dropTargetClassName({ over: dropOver, refused: dropRefused });
    if (drop) className += ` ${drop}`;
    if (dragging) className += ` ${reorderRowClassName({ dragging })}`;
    // Same merge as TreeItemRow: dnd-kit's handlers compose with Radix's.
    // The tooltip is the shared styled one, on the name (#8147): never a
    // native title, so a `title` passed in never reaches the DOM.
    const mergedProps = {
      ...mergeButtonProps(
        dragAttributes as unknown as Record<string, unknown> | undefined,
        dragListeners as unknown as Record<string, unknown> | undefined,
        rest as unknown as Record<string, unknown>
      ),
      title: undefined,
    };
    if (containsActiveLabel) className += " connection-tree__folder--contains-active";
    // A marked folder's tooltip names it in full and explains the dot (#5855,
    // #6393). Otherwise the label itself tooltips its full name when cut; a row
    // with a native title keeps the plain label so two tooltips never stack.
    const rowTitle =
      containsActiveLabel && typeof label === "string"
        ? `${label}\n${containsActiveLabel}`
        : containsActiveLabel;
    const tooltip = rest.title ?? rowTitle;
    const labelTestId = testId ? `${testId}-label` : undefined;
    // The count joins the name as "Dev, 12 connections" (#6842). An explicit
    // name, because the browser would put a space before the comma between
    // the row's flex children.
    const countedName =
      count !== undefined && typeof label === "string"
        ? [label, countLabel(count), containsActiveLabel].filter(Boolean).join(", ")
        : undefined;
    return (
      // eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet
      <button
        ref={composedRef}
        {...mergedProps}
        // Never a form's submit: a row may sit in a panel's form (the WoL devices, #9686).
        type="button"
        className={className}
        style={{ paddingLeft: indentPx }}
        data-testid={testId}
        role="treeitem"
        // A folder opens and closes; it never joins the selection.
        aria-selected={false}
        aria-expanded={expanded}
        aria-level={ariaLevel}
        aria-label={rest["aria-label"] ?? countedName}
        // The tooltip's lines are the row's description, as on every sidebar
        // row (#8147): a marked folder's says what its dot means (#5855).
        aria-description={rest["aria-description"] ?? tooltip}
        tabIndex={tabIndex}
      >
        <Chevron
          size={ICON_SIZE.md}
          className="connection-tree__chevron"
          aria-hidden
          data-testid={testId ? `${testId}-chevron` : undefined}
        />
        {icon ?? <Folder size={ICON_SIZE.md} />}
        {/* A name loses its middle, never its distinguishing end (#6413). A cut
            name shows itself whole on hover, like other sidebar rows (#6393),
            unless the row's tooltip already does (#8147). */}
        <TreeLabel
          testId={labelTestId}
          noTooltip={tooltip !== undefined}
          tooltip={tooltip}
          siblings={labelSiblings}
          highlight={labelHighlight}
        >
          {label}
        </TreeLabel>
        {containsActiveLabel && (
          <span
            className="connection-tree__active-marker"
            role="img"
            aria-label={containsActiveLabel}
            data-testid={testId ? `${testId}-active-marker` : undefined}
          />
        )}
        {/* An empty folder shows no "0" (#6895): its name still says
            "0 connections", and opened it shows the empty-folder hint. */}
        {count !== undefined && count > 0 && (
          <span
            className="connection-tree__count"
            aria-hidden="true"
            data-testid={testId ? `${testId}-count` : undefined}
          >
            {count}
          </span>
        )}
      </button>
    );
  }
);

/** Props for {@link TreeLabel}. */
export interface TreeLabelProps {
  /** The row's name; a non-string label renders as is. */
  children: React.ReactNode;
  /** Test hook for the label. */
  testId?: string;
  /** The row's own `title` names it in full: no second tooltip (#6393). */
  noTooltip?: boolean;
  /**
   * The names shown at the row's level of the tree (its folder's children): a
   * name sharing their start keeps the word where it parts from them, so
   * `Kube…production cluster` and `Kube…staging cluster` stay apart (#6461).
   */
  siblings?: readonly string[];
  /** Part of the name a filter matched, highlighted without touching its cut (#6840). */
  highlight?: MatchRange | null;
  /**
   * The row's tooltip, one line per `\n` (#8147): shown in the shared styled
   * tooltip on hover over the name. Defaults to its {@link TreeItemRow}'s `title`.
   */
  tooltip?: string;
}

/** The `title` of the {@link TreeItemRow} a label sits in: its row's tooltip (#8147). */
const RowTooltipContext = React.createContext<string | undefined>(undefined);

/**
 * The name of a tree row (connection, folder, agent session): cut in its
 * middle when too long, so the end that tells similar names apart stays
 * visible (#6413), the same word-aware cut every name in the app uses.
 */
export function TreeLabel({
  children,
  testId,
  noTooltip = true,
  siblings,
  highlight,
  tooltip,
}: TreeLabelProps) {
  const rowTooltip = React.useContext(RowTooltipContext);
  const tip = tooltip ?? rowTooltip;
  const label =
    typeof children !== "string" ? (
      <span className="connection-tree__label" data-testid={testId}>
        {children}
      </span>
    ) : (
      <TruncatedText
        className="connection-tree__label"
        data-testid={testId}
        keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
        siblings={siblings}
        noTooltip={noTooltip || tip !== undefined}
        highlight={highlight}
      >
        {children}
      </TruncatedText>
    );
  return tip ? <RowNameTooltip text={tip}>{label}</RowNameTooltip> : label;
}

/**
 * The tooltip of a tree row (#8147): the shared styled tooltip, beside the
 * row, on hover over its name, as every sidebar row shows it. It never opens
 * on keyboard focus: the row's accessible description says it. Its trigger is
 * mounted with the row, not on the first hover: wrapping the name later would
 * remount it under the pointer, and the remounted name would be cut anew with
 * the hover's reserve (#6495). It is placed by the one row path
 * ({@link rowTooltipPlacement}), measured as it opens against the row that
 * holds the actions, so it opens past them, never on them (#8234).
 */
function RowNameTooltip({ text, children }: { text: string; children: React.ReactNode }) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const [placement, setPlacement] = React.useState<RowTooltipPlacement | null>(null);
  const side = placement?.side ?? "right";
  return (
    <Tooltip
      content={<TooltipLines lines={text.split("\n").filter((line) => line.trim() !== "")} />}
      side={side}
      align={side === "left" || side === "right" ? "start" : "center"}
      sideOffset={placement?.sideOffset}
      // The pointer moving on to the row's actions closes it (#8234).
      closeOnLeave
      open={open}
      onOpenChange={(next) => {
        if (next && ref.current) setPlacement(rowTooltipPlacement(ref.current));
        setOpen(next);
      }}
    >
      <span
        ref={ref}
        className="connection-tree__label-tip"
        // The audit reads it: the tooltip starts with the row's full name (#6413).
        data-full-text-tooltip=""
      >
        {children}
      </span>
    </Tooltip>
  );
}

/** Modifier flags → `connection-tree__item--*` classes, applied in order. */
function treeItemClassName({
  dragging,
  selected,
  persistent,
  reorderOver,
  unavailable,
  described,
}: {
  dragging?: boolean;
  selected?: boolean;
  persistent?: boolean;
  reorderOver?: boolean;
  unavailable?: boolean;
  described?: boolean;
}): string {
  // Hover, selection and focus come from the shared row states (#7905); the
  // `--selected` modifier stays as a hook for the row's own layout rules.
  let className = `${rowClassName({ selected, density: "tree" })} connection-tree__item`;
  if (selected) className += " connection-tree__item--selected";
  if (persistent) className += " connection-tree__item--persistent";
  if (unavailable) className += " connection-tree__item--unavailable";
  if (described) className += " connection-tree__item--described";
  // The reorder look is the one every reorderable list shows (#7906).
  const reorder = reorderRowClassName({ dragging, reorderOver });
  if (reorder) className += ` ${reorder}`;
  return className;
}

/** Props for {@link TreeItemRow}. */
export interface TreeItemRowProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "title"
> {
  /** Ref callback for the item button (draggable/droppable + roving-nav row). */
  buttonRef: (el: HTMLButtonElement | null) => void;
  /** Left padding in pixels (typically `treeRowPaddingLeft(depth)`). */
  indentPx: number;
  /** ARIA tree depth. */
  ariaLevel: number;
  /** Roving-tabindex value for this row (`0` when active, else `-1`). */
  tabIndex: number;
  /**
   * Selection state for `aria-selected`. Omit for rows that are not selectable
   * (e.g. live agent sessions), which then render without the attribute.
   */
  ariaSelected?: boolean;
  /** Row content (icon, label, badges, status dot, actions). */
  children: React.ReactNode;
  /** Modifier flag → the shared `ui-row--dragging`. */
  dragging?: boolean;
  /** Modifier flag → `--selected`. */
  selected?: boolean;
  /** Modifier flag → `--persistent`. */
  persistent?: boolean;
  /** Modifier flag → the shared `ui-row--reorder-over` (#7906). */
  reorderOver?: boolean;
  /**
   * Modifier flag → `--unavailable`: the item cannot be used right now (e.g. its
   * plugin is missing, #3344) — rendered muted but still selectable/editable.
   */
  unavailable?: boolean;
  /**
   * Modifier flag → `--described`: the row shows a description line under
   * its name (#5757), so it grows past the single-line height.
   */
  described?: boolean;
  /**
   * The row's tooltip, one line per `\n` (#8147): the shared styled tooltip
   * on its name ({@link TreeLabel}) and its accessible description. Never a
   * native `title`.
   */
  title?: string;
  /** Optional `data-testid` for the button. */
  testId?: string;
  /** dnd-kit draggable attributes to spread onto the button. */
  dragAttributes?: DragAttributes;
  /** dnd-kit draggable listeners to spread onto the button. */
  dragListeners?: DragListeners;
}

/**
 * A depth-indented item (connection / session) row for the sidebar trees: the
 * shared `connection-tree__item` button with modifier-class assembly, indent,
 * optional drag wiring, and tree ARIA + roving-tabindex. The row's visible
 * content is provided via `children`, so each tree keeps its own icons, badges,
 * and action controls while sharing one shell.
 */
export const TreeItemRow = React.forwardRef<HTMLButtonElement, TreeItemRowProps>(
  function TreeItemRow(
    {
      buttonRef,
      indentPx,
      ariaLevel,
      tabIndex,
      ariaSelected,
      children,
      dragging,
      selected,
      persistent,
      reorderOver,
      unavailable,
      described,
      title,
      testId,
      dragAttributes,
      dragListeners,
      ...rest
    },
    ref
  ) {
    const composedRef = useComposedButtonRef(ref, buttonRef);
    const className = treeItemClassName({
      dragging,
      selected,
      persistent,
      reorderOver,
      unavailable,
      described,
    });
    // Merge the dnd-kit attributes/listeners with any Radix `asChild`-injected
    // props (`rest`), composing overlapping handlers (e.g. `onPointerDown` is set
    // by both dnd-kit's activator and Radix's long-press detector). dnd sources
    // come first so a composed handler fires dnd's before Radix's — matching the
    // order Radix's own `Slot` used when the raw `<button>` was the trigger child.
    const mergedProps = mergeButtonProps(
      dragAttributes as unknown as Record<string, unknown> | undefined,
      dragListeners as unknown as Record<string, unknown> | undefined,
      rest as unknown as Record<string, unknown>
    );
    return (
      // eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet
      <button
        ref={composedRef}
        {...mergedProps}
        // Never a form's submit: a row may sit in a panel's form (the WoL devices, #9686).
        type="button"
        className={className}
        style={{ paddingLeft: indentPx }}
        data-testid={testId}
        role="treeitem"
        aria-level={ariaLevel}
        aria-selected={ariaSelected}
        // What the tooltip says, for the keyboard: it shows on hover only (#8147).
        aria-description={rest["aria-description"] ?? title}
        tabIndex={tabIndex}
      >
        {/* The row's tooltip is the shared styled one, on its name (#8147). */}
        <RowTooltipContext.Provider value={title}>{children}</RowTooltipContext.Provider>
      </button>
    );
  }
);
