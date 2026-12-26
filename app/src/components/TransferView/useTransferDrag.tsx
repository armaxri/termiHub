import { useCallback, useMemo, useState } from "react";
import {
  DragOverlay,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  FileDragChip,
  asFileDragData,
  asFileDropData,
  useFileDragTarget,
  type FileDragData,
  type FileRowHost,
} from "@/components/FileList";
import { DRAG_OVERLAY_CLASS } from "@/components/ui/dragOverlay";
import type { FileEntry } from "@/types/connection";
import type { PaneSide } from "@/services/paneTransfer";
import { paneSideOf } from "./paneDrop";

/** The drag handlers of the Transfer view's `DndContext` and its chip. */
export interface TransferDrag {
  onDragStart: (event: DragStartEvent) => void;
  onDragOver: (event: DragOverEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  /** The `DragOverlay` with the shared file drag chip. */
  overlay: React.ReactNode;
}

/**
 * A pane-row drag of the Transfer view (#8932): the same drop targets and
 * chip as the File browser's — the other pane or one of its folders copies
 * there ("Copy “notes.md” into “projects”"), a terminal pane on the rows' own
 * host takes their paths, and anywhere else says where to drop.
 */
export function useTransferDrag(
  sessionId: string | null,
  requestCopy: (from: PaneSide, entries: FileEntry[], destDir?: string) => void,
  /**
   * Why copies are unavailable right now (the remote link is down or
   * reconnecting, #8997), or `null`. Every drop copies into or out of the
   * remote pane, so while set the chip over a folder says this reason.
   */
  blockedReason: string | null = null
): TransferDrag {
  const [drag, setDrag] = useState<FileDragData | null>(null);
  const hostOf = useCallback(
    (origin: string | undefined): FileRowHost | null => {
      const side = paneSideOf(origin);
      if (side === "local") return { kind: "local" };
      return side === "remote" && sessionId ? { kind: "session", sessionId } : null;
    },
    [sessionId]
  );
  const inProgress = useMemo(
    () => (drag ? { entries: drag.entries, host: hostOf(drag.origin) } : null),
    [drag, hostOf]
  );
  const target = useFileDragTarget(inProgress);
  const { setDrop, releaseOnTerminal } = target;

  const onDragStart = useCallback(
    (event: DragStartEvent) => setDrag(asFileDragData(event.active.data.current)),
    []
  );
  const onDragOver = useCallback(
    (event: DragOverEvent) => setDrop(asFileDropData(event.over?.data.current)),
    [setDrop]
  );
  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const dragged = asFileDragData(event.active.data.current);
      const drop = asFileDropData(event.over?.data.current);
      const from = paneSideOf(dragged?.origin);
      if (dragged && !drop) releaseOnTerminal();
      setDrag(null);
      if (!dragged || !drop || !from || dragged.origin === drop.origin) return;
      requestCopy(from, dragged.entries, drop.destDir || undefined);
    },
    [requestCopy, releaseOnTerminal]
  );
  const onDragCancel = useCallback(() => setDrag(null), []);

  const overlay = (
    <DragOverlay dropAnimation={null} className={DRAG_OVERLAY_CLASS}>
      {drag && (
        <FileDragChip
          entries={drag.entries}
          operation="copy"
          target={target.chipTarget(blockedReason)}
          testId="transfer-view-drag-chip"
        />
      )}
    </DragOverlay>
  );
  return { onDragStart, onDragOver, onDragEnd, onDragCancel, overlay };
}
