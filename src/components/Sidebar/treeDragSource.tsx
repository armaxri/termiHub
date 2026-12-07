import React, { createContext, useContext, useState } from "react";
import { useDndMonitor, type DragStartEvent } from "@dnd-kit/core";
import type { SavedConnection } from "@/types/connection";

/**
 * What the sidebar trees are dragging, as plain values (#6585). The rows read
 * this instead of dnd-kit's `useDndContext()`, whose value changes on every
 * pointer move during a drag and so re-rendered every row; this changes only
 * when a drag starts or ends.
 */
export interface TreeDragSource {
  /** The dragged item's `data.type` (`connection`, `agent`, …); `null` when idle. */
  type: string | null;
  /** For a dragged saved connection: the folder it is dragged from. */
  connectionFolderId?: string | null;
  /** For a dragged agent item: the agent it belongs to. */
  agentId?: string;
}

const IDLE: TreeDragSource = { type: null };

const TreeDragSourceContext = createContext<TreeDragSource>(IDLE);

/** The sidebar tree's current drag source (#6585). */
export function useTreeDragSource(): TreeDragSource {
  return useContext(TreeDragSourceContext);
}

function dragSourceOf(event: DragStartEvent): TreeDragSource {
  const data = event.active.data.current;
  const type = typeof data?.type === "string" ? data.type : "unknown";
  const connection = data?.connection as SavedConnection | undefined;
  return {
    type,
    connectionFolderId: connection ? connection.folderId : undefined,
    agentId: typeof data?.agentId === "string" ? data.agentId : undefined,
  };
}

/**
 * Tracks the drag in the enclosing `DndContext` and hands it to the tree rows
 * below as {@link useTreeDragSource}. Render it inside the `DndContext`.
 */
export function TreeDragSourceProvider({ children }: { children: React.ReactNode }) {
  const [source, setSource] = useState<TreeDragSource>(IDLE);
  useDndMonitor({
    onDragStart: (event) => setSource(dragSourceOf(event)),
    onDragEnd: () => setSource(IDLE),
    onDragCancel: () => setSource(IDLE),
  });
  return <TreeDragSourceContext.Provider value={source}>{children}</TreeDragSourceContext.Provider>;
}
