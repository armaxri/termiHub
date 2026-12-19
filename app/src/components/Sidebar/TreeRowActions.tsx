import type React from "react";

/**
 * The slots of a tree row's inline actions, in the one order every tree row
 * shows them (#8115): the star, the row's action (Connect, Start, Attach and
 * Stop, Run, a switch), then the "…". Each slot keeps its place in every
 * state: hover, keyboard focus and selection only reveal them.
 */
export const TREE_ROW_ACTION_SLOTS = ["star", "action", "more"] as const;

/** Props of {@link TreeRowActions}. */
export interface TreeRowActionsProps {
  /** The row's star (`FavoriteToggleButton`), on rows that can be starred. */
  star?: React.ReactNode;
  /** The row's action: Connect, a background session's Start or Attach and Stop, Run. */
  action?: React.ReactNode;
  /** The row's "…", from {@link TreeRowMenu}: always there, always last. */
  more: React.ReactElement;
}

/**
 * A tree row's inline actions, beside its row button (a button holds no
 * other), rendered from one list in the order of {@link TREE_ROW_ACTION_SLOTS}.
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
