import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { DropEdge } from "@/types/terminal";
import { dropZoneLabel, type DropZone } from "./tabDragPreview";
import "./PanelDropZone.css";

type ActiveZone = DropZone | null;

interface PanelDropZoneProps {
  panelId: string;
  /** Whether to hide edge zones (e.g. source panel with only 1 tab) */
  hideEdges: boolean;
  /**
   * Which ways the panel can split (#9034). The edges of a refused direction
   * are not offered, so the drag never promises a split the drop refuses.
   * Both ways when omitted.
   */
  splittable?: { horizontal: boolean; vertical: boolean };
}

const EDGES: DropEdge[] = ["left", "right", "top", "bottom"];

/** The split direction an edge drop makes: left/right split side by side. */
function edgeDirection(edge: DropEdge): "horizontal" | "vertical" {
  return edge === "left" || edge === "right" ? "horizontal" : "vertical";
}

/**
 * Drop zone overlay for a leaf panel — shown only during active drag.
 *
 * Each zone mirrors dnd-kit's committed `isOver` into `data-drop-over`, so the
 * test bridge's `dragTo` can release only once the drop will land here (#5268).
 */
export function PanelDropZone({ panelId, hideEdges, splittable }: PanelDropZoneProps) {
  const [activeZone, setActiveZone] = useState<ActiveZone>(null);
  const edges = hideEdges ? [] : EDGES.filter((edge) => splittable?.[edgeDirection(edge)] ?? true);

  return (
    <div className="panel-drop-zone">
      {edges.map((edge) => (
        <EdgeZone key={edge} panelId={panelId} edge={edge} setActiveZone={setActiveZone} />
      ))}
      <CenterZone panelId={panelId} setActiveZone={setActiveZone} />
      <DropPreview activeZone={activeZone} />
    </div>
  );
}

function EdgeZone({
  panelId,
  edge,
  setActiveZone,
}: {
  panelId: string;
  edge: DropEdge;
  setActiveZone: Dispatch<SetStateAction<ActiveZone>>;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `edge-${panelId}-${edge}`,
    data: { type: "edge", panelId, edge },
  });

  useEffect(() => {
    if (isOver) {
      setActiveZone(edge);
    } else {
      setActiveZone((prev) => (prev === edge ? null : prev));
    }
  }, [isOver, edge, setActiveZone]);

  return (
    <div
      ref={setNodeRef}
      data-testid={`panel-drop-edge-${panelId}-${edge}`}
      // Read by a drop after a dwell switched groups, which no droppable of
      // this group's DndContext sees (#6201).
      data-drop-panel={panelId}
      data-drop-edge={edge}
      data-drop-over={isOver ? "true" : "false"}
      className={`panel-drop-zone__edge panel-drop-zone__edge--${edge}`}
    />
  );
}

function CenterZone({
  panelId,
  setActiveZone,
}: {
  panelId: string;
  setActiveZone: Dispatch<SetStateAction<ActiveZone>>;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `center-${panelId}`,
    data: { type: "center", panelId },
  });

  useEffect(() => {
    if (isOver) {
      setActiveZone("center");
    } else {
      setActiveZone((prev) => (prev === "center" ? null : prev));
    }
  }, [isOver, setActiveZone]);

  return (
    <div
      ref={setNodeRef}
      data-testid={`panel-drop-center-${panelId}`}
      data-drop-panel={panelId}
      data-drop-edge="center"
      data-drop-over={isOver ? "true" : "false"}
      className="panel-drop-zone__center"
    />
  );
}

/**
 * Full-area preview overlay showing where the dropped tab will land, with a
 * label naming what the drop does ("Split right", "Move here"; #7936).
 */
function DropPreview({ activeZone }: { activeZone: ActiveZone }) {
  if (!activeZone) return null;

  return (
    <div
      className={`panel-drop-zone__preview panel-drop-zone__preview--${activeZone}`}
      data-testid="panel-drop-preview"
    >
      <span className="panel-drop-zone__label">{dropZoneLabel(activeZone)}</span>
    </div>
  );
}
