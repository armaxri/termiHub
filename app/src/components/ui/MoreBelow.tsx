import React from "react";
import "./ui.css";

/** Props for {@link MoreBelow}. */
export interface MoreBelowProps {
  /** How many rows end below the list's visible area (`useRowsBelow`). */
  count: number;
  /** Test hook for the note. */
  "data-testid"?: string;
}

/**
 * "3 more below" (#6599, #8420): the one cue that a list scrolls, for lists
 * whose overlay scrollbar does not show it (the transfer panel, Open
 * connections, the Quit dialog). Nothing when every row is in view. Visual
 * only: the list itself tells a screen reader how many rows it has.
 */
export function MoreBelow({
  count,
  "data-testid": testId,
}: MoreBelowProps): React.ReactElement | null {
  if (count <= 0) return null;
  return (
    <span className="ui-more-below" aria-hidden="true" data-testid={testId}>
      {count} more below
    </span>
  );
}
