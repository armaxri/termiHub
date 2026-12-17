import "./row.css";

/**
 * The shared row class (#7905). Every sidebar and list row (tree rows,
 * `SidebarListItem` rows, the plugin list, the Services group rows) carries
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

/** The states a row shows; see {@link rowClassName}. */
export interface RowState {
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
}

/** The class list for a row in the given state: `ui-row` plus its modifiers. */
export function rowClassName({
  selected = false,
  active = false,
  onSecondary = false,
}: RowState = {}): string {
  let className = ROW_CLASS;
  if (onSecondary) className += ` ${ROW_CLASS}--on-secondary`;
  if (selected) className += ` ${ROW_CLASS}--selected`;
  if (active) className += ` ${ROW_CLASS}--active`;
  return className;
}
