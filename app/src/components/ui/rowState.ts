import "./row.css";
import { ICON_SIZE } from "./iconSize";

/**
 * The shared row class (#7905). Every sidebar and list row (tree rows, the
 * sidebar lists on `TreeListRow`, the Services group rows) carries
 * it, so hover, selection and keyboard focus are drawn once, by `row.css`.
 */
export const ROW_CLASS = "ui-row";

/**
 * A focusable element inside a row that is not the row itself (the file
 * browser's option button): it takes the shared row focus ring.
 */
export const ROW_FOCUS_CLASS = "ui-row-focus";

/**
 * A list that keeps keyboard focus itself and points at its current row
 * (`aria-activedescendant`, the Transfer panes): while it has focus, the row
 * marked {@link ROW_CURRENT_CLASS} takes the shared row focus ring.
 */
export const ROW_LIST_CLASS = "ui-row-list";

/** The current row of a {@link ROW_LIST_CLASS} list. */
export const ROW_CURRENT_CLASS = "ui-row--current";

/**
 * A row that reveals inline actions (#7915): the element whose hover, keyboard
 * focus-within and selected state show them: the tree's row wrapper, which
 * holds the row button and the actions beside it.
 */
export const ROW_REVEAL_CLASS = "ui-row-reveal";

/**
 * An inline action group of a {@link ROW_REVEAL_CLASS} row: hidden at rest,
 * shown while its row is hovered, holds keyboard focus or is selected, with
 * one fade. `row.css` draws the reveal; no list draws its own.
 */
export const ROW_ACTIONS_CLASS = "ui-row-actions";

/**
 * An action group shown at rest too: an errored row's recovery actions, a
 * row's run control, a starred row's star.
 */
export const ROW_ACTIONS_PINNED_CLASS = "ui-row-actions--pinned";

/**
 * The size of a row's inline action buttons (#8050): `xs`, a
 * `--control-height-sm` (24px) square, the connection tree's Connect and "…".
 * The tree rows' and the agent rows' icon actions take it, so neither row's
 * actions are larger than the other's and neither sets a button size of its own.
 */
export const ROW_ACTION_BUTTON_SIZE = "xs" as const;

/**
 * The size of the glyph in a row's action slot (#8177): Connect, Start,
 * Attach, Run, Pause and Stop all draw at `ICON_SIZE.sm`, so hovering from a
 * stopped row to a running one never changes the glyph's size in the same
 * spot. `rowActionIconSize.guard.test.ts` fails on any other size.
 */
export const ROW_ACTION_ICON_SIZE = ICON_SIZE.sm;

/** The class list of a row's inline action group; see {@link ROW_ACTIONS_CLASS}. */
export function rowActionsClassName({ pinned = false }: { pinned?: boolean } = {}): string {
  return pinned ? `${ROW_ACTIONS_CLASS} ${ROW_ACTIONS_PINNED_CLASS}` : ROW_ACTIONS_CLASS;
}

/**
 * A row's density (#7916): its height and vertical padding, from the row
 * density tokens in `variables.css`, applied by `row.css`. `tree` is the
 * Connections tree's 22px line, every sidebar list row's (#8147);
 * `two-line` is a row whose second text line is part of it (an Automations
 * history run, #8076): exactly two lines, the second never wraps.
 */
export type RowDensity = "tree" | "two-line";

/** The states a row shows; see {@link rowClassName}. */
export interface RowState {
  /** The row's density ({@link RowDensity}); omit for a row that sizes itself. */
  density?: RowDensity;
  /** The row is selected: the theme's selection set (tint, bar, outline). */
  selected?: boolean;
  /**
   * The row is the current one of its kind (the open workspace). A marker
   * hook only: the row shows it with its own icon and label, never with a
   * second selection style.
   */
  active?: boolean;
  /**
   * The row sits on a `--bg-secondary` surface (a dialog's list): selection
   * takes the `--selected-row-secondary-*` pair.
   */
  onSecondary?: boolean;
  /**
   * The row reveals inline actions ({@link ROW_REVEAL_CLASS}): its action
   * groups carry {@link rowActionsClassName}.
   */
  reveal?: boolean;
  /**
   * The row was just saved from an editor (#7954): a short wash that fades
   * over {@link ROW_JUST_SAVED_MS}, with no leading bar, so it never reads as
   * a second selected row. On the selected row it lies over the selection.
   * Mark it through {@link useJustSavedRow}.
   */
  justSaved?: boolean;
}

/** The just-saved modifier (#7954); `row.css` draws it, no list draws its own. */
export const ROW_JUST_SAVED_CLASS = "ui-row--just-saved";

/**
 * How long a row stays marked after it is saved from an editor (#5687,
 * #7954). The `.ui-row--just-saved` fade in `row.css` runs as long.
 */
export const ROW_JUST_SAVED_MS = 3000;

/** The class list for a row in the given state: `ui-row` plus its modifiers. */
export function rowClassName({
  selected = false,
  active = false,
  onSecondary = false,
  reveal = false,
  justSaved = false,
  density,
}: RowState = {}): string {
  let className = ROW_CLASS;
  if (density) className += ` ${ROW_CLASS}--${density}`;
  if (reveal) className += ` ${ROW_REVEAL_CLASS}`;
  if (onSecondary) className += ` ${ROW_CLASS}--on-secondary`;
  if (selected) className += ` ${ROW_CLASS}--selected`;
  if (active) className += ` ${ROW_CLASS}--active`;
  if (justSaved) className += ` ${ROW_JUST_SAVED_CLASS}`;
  return className;
}
