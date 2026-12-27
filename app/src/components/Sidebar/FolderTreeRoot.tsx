import type React from "react";
import { useDroppable } from "@dnd-kit/core";

/** Props of {@link FolderTreeRoot}. */
export interface FolderTreeRootProps {
  /** The drop id of the list's own space. */
  dropId: string;
  /** The drop type a list's drop handler reads: what lands there goes to the top level. */
  dropType: string;
  /** The list has folders: its own space takes drops to the top level. */
  enabled: boolean;
  /** The list's own class for the space, if it styles it. */
  className?: string;
  testId: string;
  children: React.ReactNode;
}

/**
 * A foldered list's own space (#7907, #9419): a row or folder dropped there,
 * off any folder, goes to the top level, as in the connection tree, with the
 * connection tree's drop look. Every foldered list but the connection tree
 * draws it through here.
 */
export function FolderTreeRoot({
  dropId,
  dropType,
  enabled,
  className,
  testId,
  children,
}: FolderTreeRootProps) {
  const { setNodeRef, isOver, active } = useDroppable({
    id: dropId,
    data: { type: dropType },
    disabled: !enabled,
  });
  const over = enabled && isOver && active !== null;
  const classes = [className, over ? "connection-tree__root-drop--over" : null].filter(Boolean);
  return (
    <div
      ref={setNodeRef}
      role="none"
      className={classes.length > 0 ? classes.join(" ") : undefined}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
