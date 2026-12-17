import type React from "react";
import { useDroppable } from "@dnd-kit/core";
import { AUTOMATION_ROOT_DROP_ID, AUTOMATION_ROOT_DROP_TYPE } from "./useAutomationTree";

/** Props of {@link AutomationTreeRoot}. */
export interface AutomationTreeRootProps {
  /** The list has folders: its own space takes drops to the top level. */
  enabled: boolean;
  children: React.ReactNode;
}

/**
 * The Automations tree's own space (#7907): an automation or folder dropped
 * there, off any folder, goes to the top level, as in the connection tree,
 * with the connection tree's drop look.
 */
export function AutomationTreeRoot({ enabled, children }: AutomationTreeRootProps) {
  const { setNodeRef, isOver, active } = useDroppable({
    id: AUTOMATION_ROOT_DROP_ID,
    data: { type: AUTOMATION_ROOT_DROP_TYPE },
    disabled: !enabled,
  });
  const over = enabled && isOver && active !== null;
  return (
    <div
      ref={setNodeRef}
      role="none"
      className={`automation-sidebar__tree${over ? " connection-tree__root-drop--over" : ""}`}
      data-testid="automation-tree-root"
    >
      {children}
    </div>
  );
}
