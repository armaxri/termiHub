import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import "@/components/ui/row.css";
import { DND_KEYBOARD_ROUTE, useDndSetup } from "@/components/ui/dndSetup";
import { DRAG_OVERLAY_CLASS } from "@/components/ui/dragOverlay";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { StepDraft } from "./automationDraft";
import { useStepEditor } from "./stepEditorContext";
import { stepKindIcon, stepKindLabel } from "./stepMeta";
import {
  findStep,
  stepByUid,
  stepDropMove,
  stepMoveAnnouncement,
  wrapStep,
  type StepDropTarget,
  type StepListRef,
  type StepMove,
  type WrapKind,
} from "./stepMoves";
import { StepList } from "./StepList";
import { STEP_DRAG_TYPE, STEP_LIST_DROP_TYPE, StepTreeProvider } from "./stepTreeContext";

/** The pointer sensor's options, one object for every render (#6623). */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };

/**
 * The droppable the pointer is in that is smallest: a step row inside a
 * condition, not the condition around it; a branch's list, not the list the
 * condition sits in. Rows and lists nest, so every hit but the innermost is a
 * container of it.
 */
export const innermostCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  if (hits.length < 2) return hits;
  const area = (id: string | number) => {
    const rect = args.droppableRects.get(id);
    return rect ? rect.width * rect.height : Number.POSITIVE_INFINITY;
  };
  return [hits.reduce((best, hit) => (area(hit.id) < area(best.id) ? hit : best))];
};

/** Props of {@link StepTree}. */
export interface StepTreeProps {
  steps: StepDraft[];
  onChange: (steps: StepDraft[]) => void;
}

/**
 * The automation's steps with every nested list, as one drag area (#9306): a
 * step is dragged by its handle into any list (a condition's Then or
 * Otherwise, a loop's Do) and back out, and moved there from its menu and keys.
 */
export function StepTree({ steps, onChange }: StepTreeProps) {
  const { announce, setExpanded } = useStepEditor();
  const rootRef = useRef<HTMLDivElement>(null);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.stepKeys,
  });

  useEffect(() => {
    if (pendingFocus === null) return;
    setPendingFocus(null);
    const row = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[data-step-uid]") ?? []
    ).find((el) => el.dataset.stepUid === pendingFocus);
    row?.querySelector<HTMLElement>(":scope > .automation-step__header > .ui-drag-handle")?.focus();
  }, [pendingFocus]);

  /** Open the container `ref` sits in, and the ones around it, so the moved step shows. */
  const reveal = useCallback(
    (next: readonly StepDraft[], ref: StepListRef) => {
      if (ref.parent === null) return;
      const holder = findStep(next, ref.parent);
      for (const step of holder?.ancestors ?? []) setExpanded(step.uid, true);
      setExpanded(ref.parent, true);
    },
    [setExpanded]
  );

  const apply = useCallback(
    (move: StepMove | null, uid: string, focus: boolean) => {
      if (!move) return;
      reveal(move.steps, move.to);
      onChange(move.steps);
      announce(stepMoveAnnouncement(move));
      if (focus) setPendingFocus(uid);
    },
    [reveal, onChange, announce]
  );

  const wrap = useCallback(
    (uid: string, kind: WrapKind) => {
      const wrapped = wrapStep(steps, uid, kind);
      if (!wrapped) return;
      setExpanded(wrapped.container.uid, true);
      onChange(wrapped.steps);
      announce(`Step put into a new ${stepKindLabel(kind)}.`);
      setPendingFocus(uid);
    },
    [steps, onChange, announce, setExpanded]
  );

  const tree = useMemo(() => ({ steps, apply, wrap, dragging }), [steps, apply, wrap, dragging]);

  const handleDragStart = ({ active }: DragStartEvent) => {
    if (active.data.current?.type === STEP_DRAG_TYPE) setDragging(String(active.id));
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    if (!over || active.data.current?.type !== STEP_DRAG_TYPE) return;
    const data = over.data.current;
    let target: StepDropTarget | null = null;
    if (data?.type === STEP_DRAG_TYPE) target = { step: String(over.id) };
    else if (data?.type === STEP_LIST_DROP_TYPE) target = { list: data.ref as StepListRef };
    if (target) apply(stepDropMove(steps, String(active.id), target), String(active.id), false);
  };

  const draggedStep = dragging === null ? null : stepByUid(steps, dragging);
  const DraggedIcon = draggedStep ? stepKindIcon(draggedStep.step.kind) : null;

  return (
    <StepTreeProvider value={tree}>
      <DndContext
        {...dnd}
        collisionDetection={innermostCollision}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        <div ref={rootRef} className="automation-step-tree">
          <StepList steps={steps} onChange={onChange} />
        </div>
        <DragOverlay className={DRAG_OVERLAY_CLASS}>
          {draggedStep && DraggedIcon ? (
            <div className="ui-drag-preview" data-testid="automation-editor-step-drag-preview">
              <DraggedIcon size={ICON_SIZE.sm} />
              <span>{stepKindLabel(draggedStep.step.kind)}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </StepTreeProvider>
  );
}
