import type React from "react";

/** Props of {@link TreeRowActions}. */
export interface TreeRowActionsProps {
  /** The row's star (`FavoriteToggleButton`), on rows that can be starred. */
  star?: React.ReactNode;
  /** The row's action: Connect, a background session's Start or Attach (#8148), Run. */
  action?: React.ReactNode;
  /** The row's "…", from {@link TreeRowMenu}: always there, always last. */
  more: React.ReactElement;
}

/**
 * A tree row's inline actions, beside its row button (a button holds no
 * other), rendered from one list in one order: the star, the row's action (Connect,
 * Start or Attach, Run, Pause or Switch off), then the "…". Each keeps its slot
 * in every state: hover, keyboard focus and selection only reveal them.
 * Every tree row (connections, agent definitions, Favorites, automations and
 * the shared list rows of #8114) renders its actions through it, so no row
 * can put its star after its action or leave out its "…" (#8115). Where the
 * slots sit is the tree's stylesheet; they follow this DOM order.
 */
export function TreeRowActions({ star, action, more }: TreeRowActionsProps) {
  return (
    <>
      {star}
      {action}
      {more}
    </>
  );
}
