import { createContext, useContext } from "react";
import type { StepDraft } from "./automationDraft";
import type { StepListRef, StepMove, WrapKind } from "./stepMoves";

/** The drag type of a step row. */
export const STEP_DRAG_TYPE = "automation-step";
/** The drag type of a step list's drop area: a drop there goes to its end. */
export const STEP_LIST_DROP_TYPE = "automation-step-list";

/**
 * The moves of the whole step tree (#9306): what crosses from one list into
 * another, so every list's rows can move a step anywhere.
 */
export interface StepTreeValue {
  /** The automation's own steps, with every nested list. */
  steps: readonly StepDraft[];
  /**
   * Apply a move from `stepMoves.ts`, open the container it lands in and say
   * where it went; `focus` puts the focus on the moved step's handle.
   * Nothing happens for `null`.
   */
  apply: (move: StepMove | null, uid: string, focus: boolean) => void;
  /** Put the step into a new Condition or Loop that takes its place. */
  wrap: (uid: string, kind: WrapKind) => void;
  /** Uid of the step being dragged, or `null`. */
  dragging: string | null;
}

/** Whether the list `ref` lies inside the dragged step `uid` (it cannot go there). */
export function listInsideStep(
  ancestors: readonly StepDraft[],
  ref: StepListRef,
  uid: string
): boolean {
  return ref.parent === uid || ancestors.some((a) => a.uid === uid);
}

const StepTreeContext = createContext<StepTreeValue | null>(null);

/** Provides {@link StepTreeValue} to every step list of one editor. */
export const StepTreeProvider = StepTreeContext.Provider;

/** The open editor's step tree. */
export function useStepTree(): StepTreeValue {
  const value = useContext(StepTreeContext);
  if (!value) throw new Error("useStepTree must be used inside StepTreeProvider");
  return value;
}
