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
  /**
   * For a dragged connection folder (#6839): the folder and its subfolders,
   * where it cannot be dropped.
   */
  blockedFolderIds?: ReadonlySet<string>;
  /** For a dragged connection folder: its id (#6895). */
  folderId?: string;
}

/** `data.type` of a dragged connection folder (#6839). */
export const FOLDER_DRAG_TYPE = "connection-folder";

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
  // A folder drag carries a getter, so the subtree is only walked on drag start.
  const blocked = data?.blockedFolderIds;
  const folder = data?.folder as { id?: unknown } | undefined;
  return {
    type,
    connectionFolderId: connection ? connection.folderId : undefined,
    agentId: typeof data?.agentId === "string" ? data.agentId : undefined,
    blockedFolderIds:
      typeof blocked === "function" ? (blocked as () => ReadonlySet<string>)() : undefined,
    folderId: typeof folder?.id === "string" ? folder.id : undefined,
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
