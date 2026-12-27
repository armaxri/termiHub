import React from "react";
import "./row.css";

/** The class that draws an editable list row (`.ui-list-row`, `row.css`). */
export const LIST_ROW_CLASS = "ui-list-row";

/**
 * Only the list row's hover band, for a row that cannot take the box itself:
 * a table row (`<tr>`) has no padding or radius of its own (#9677).
 */
export const LIST_ROW_HOVER_CLASS = "ui-list-row-hover";

/** Props for the shared {@link ListRow}. */
export interface ListRowProps extends React.HTMLAttributes<HTMLElement> {
  /** The element to render: an `<li>` in a list (default) or a `<div>`. */
  as?: "li" | "div";
  /** Test hook forwarded to the row element. */
  "data-testid"?: string;
}

/**
 * One editable list row in Settings and the editors (#9677): a toggle or
 * checkbox, a name or path, and its remove or reorder buttons. One rule
 * (`.ui-list-row` in `row.css`) draws every one of them on the raised
 * `--bg-tertiary` ground with the same padding and radius, and the `--bg-hover`
 * band of the sidebar rows on hover and while a control inside holds keyboard
 * focus. A list sets only the layout of its row's contents, never the row's
 * padding, ground or hover (`styles/settingsListRow.test.ts`).
 */
export function ListRow({ as: Tag = "li", className, children, ...rest }: ListRowProps) {
  const classes = className ? `${LIST_ROW_CLASS} ${className}` : LIST_ROW_CLASS;
  return (
    <Tag className={classes} {...rest}>
      {children}
    </Tag>
  );
}
