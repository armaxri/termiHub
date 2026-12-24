import type React from "react";

/** Props of {@link TreeRowActions}. */
export interface TreeRowActionsProps {
  /**
   * The slot before the row's action: the star (`FavoriteToggleButton`) on rows
   * that can be starred, or a shared list row's second hover action (a running
   * service's Copy address, #8416) carrying {@link TREE_ROW_SECOND_ACTION_CLASS}.
   */
  star?: React.ReactNode;
  /** The row's action: Connect, a background session's Start or Attach (#8148), Run. */
  action?: React.ReactNode;
  /** The row's "…", from {@link TreeRowMenu}: always there, always last. */
  more: React.ReactElement;
}

/**
 * The class of the slot before a row's action, the star's (#8416): the tree's
 * stylesheet places it left of the action, reveals it with the row's other
 * actions and keeps the name's room free for it. A shared list row's second
 * hover action carries it, so it sits where a connection's star sits.
 */
export const TREE_ROW_SECOND_ACTION_CLASS = "connection-tree__favorite-toggle";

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
