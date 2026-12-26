/**
 * Moving steps between the lists of one automation (#9306), all **pure**.
 *
 * An automation's steps form a tree: its own list, and inside a Condition its
 * Then and Otherwise lists, inside a Loop its Do list. A move takes a step out
 * of its list and puts it into any list of the tree (the step's own nested
 * lists excepted: a container cannot go inside itself). Lists are named by the
 * uid of the step that holds them, so a name stays valid while steps above it
 * move. The stored shape does not change: a moved step saves where it now sits.
 */
import { toStepDraft, type StepDraft, type StepListName } from "./automationDraft";
import { newStep } from "./stepMeta";
import { stepKindLabel } from "./stepText";

/** One list of the tree: the automation's own (`parent: null`) or one inside a step. */
export interface StepListRef {
  /** Uid of the step that holds the list; `null` for the automation's own steps. */
  parent: string | null;
  /** Which of its lists; `null` for the automation's own steps. */
  list: StepListName | null;
}

/** The automation's own steps. */
export const ROOT_STEP_LIST: StepListRef = { parent: null, list: null };

/** The words of a nested list, as its heading shows them. */
export const STEP_LIST_LABELS: Record<StepListName, string> = {
  then: "Then",
  else: "Otherwise",
  body: "Do",
};

/** The lists a container step holds, in the order it shows them. */
function listNames(step: StepDraft): StepListName[] {
  switch (step.step.kind) {
    case "conditional":
      return ["then", "else"];
    case "loop":
      return ["body"];
    default:
      return [];
  }
}

/** Whether two refs name the same list. */
export function sameStepList(a: StepListRef, b: StepListRef): boolean {
  return a.parent === b.parent && a.list === b.list;
}

/** Where a step sits. */
export interface StepLocation {
  list: StepListRef;
  index: number;
  /** The steps it sits in, outermost first. */
  ancestors: StepDraft[];
}

/** Where the step `uid` sits, or `null` when there is none. */
export function findStep(steps: readonly StepDraft[], uid: string): StepLocation | null {
  const visit = (
    list: readonly StepDraft[],
    ref: StepListRef,
    ancestors: StepDraft[]
  ): StepLocation | null => {
    for (let index = 0; index < list.length; index++) {
      const step = list[index];
      if (step.uid === uid) return { list: ref, index, ancestors };
      for (const name of listNames(step)) {
        const found = visit(step.lists?.[name] ?? [], { parent: step.uid, list: name }, [
          ...ancestors,
          step,
        ]);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(steps, ROOT_STEP_LIST, []);
}

/** The step `uid` anywhere in the tree, or `null`. */
export function stepByUid(steps: readonly StepDraft[], uid: string): StepDraft | null {
  for (const step of steps) {
    if (step.uid === uid) return step;
    for (const inner of Object.values(step.lists ?? {})) {
      const found = stepByUid(inner ?? [], uid);
      if (found) return found;
    }
  }
  return null;
}

/** The steps of a list (a copy), or `null` when there is no such list. */
export function stepsOfList(steps: readonly StepDraft[], ref: StepListRef): StepDraft[] | null {
  if (ref.parent === null) return steps.slice();
  const holder = stepByUid(steps, ref.parent);
  if (!holder || ref.list === null || !listNames(holder).includes(ref.list)) return null;
  return (holder.lists?.[ref.list] ?? []).slice();
}

function listOfLocation(steps: readonly StepDraft[], ref: StepListRef): readonly StepDraft[] {
  return stepsOfList(steps, ref) ?? [];
}

/** The tree with the list `ref` replaced by `update(list)`; the tree itself when there is none. */
function updateList(
  steps: readonly StepDraft[],
  ref: StepListRef,
  update: (list: StepDraft[]) => StepDraft[]
): StepDraft[] {
  if (ref.parent === null) return update(steps.slice());
  const name = ref.list;
  if (name === null) return steps.slice();
  const walk = (list: readonly StepDraft[]): StepDraft[] =>
    list.map((step) => {
      if (step.uid === ref.parent) {
        return {
          ...step,
          lists: { ...step.lists, [name]: update((step.lists?.[name] ?? []).slice()) },
        };
      }
      if (!step.lists) return step;
      const lists: Partial<Record<StepListName, StepDraft[]>> = {};
      for (const [key, inner] of Object.entries(step.lists)) {
        lists[key as StepListName] = walk(inner ?? []);
      }
      return { ...step, lists };
    });
  return walk(steps);
}

/** Whether `ref` lies inside the step `uid` (one of its lists, or deeper). */
function isInside(steps: readonly StepDraft[], ref: StepListRef, uid: string): boolean {
  if (ref.parent === null) return false;
  if (ref.parent === uid) return true;
  const holder = findStep(steps, ref.parent);
  return holder !== null && holder.ancestors.some((a) => a.uid === uid);
}

/** The result of a move: the new tree and where the step went. */
export interface StepMove {
  steps: StepDraft[];
  to: StepListRef;
  index: number;
}

/**
 * Move the step `uid` into list `to` at `index` (counted after it left its own
 * list, clamped). `null` when the step or list is unknown, the list lies inside
 * the step itself, or nothing would change.
 */
export function moveStepTo(
  steps: readonly StepDraft[],
  uid: string,
  to: StepListRef,
  index: number
): StepMove | null {
  const from = findStep(steps, uid);
  if (!from || isInside(steps, to, uid)) return null;
  if (stepsOfList(steps, to) === null) return null;
  const moved = listOfLocation(steps, from.list)[from.index];
  const without = updateList(steps, from.list, (list) => list.filter((s) => s.uid !== uid));
  const target = stepsOfList(without, to)!;
  const at = Math.max(0, Math.min(index, target.length));
  if (sameStepList(from.list, to) && at === from.index) return null;
  const next = updateList(without, to, (list) => {
    list.splice(at, 0, moved);
    return list;
  });
  return { steps: next, to, index: at };
}

/** Move the step one place up (`-1`) or down (`1`) in its own list. */
export function moveStepBy(
  steps: readonly StepDraft[],
  uid: string,
  delta: -1 | 1
): StepMove | null {
  const from = findStep(steps, uid);
  if (!from) return null;
  const length = listOfLocation(steps, from.list).length;
  const index = from.index + delta;
  if (index < 0 || index >= length) return null;
  return moveStepTo(steps, uid, from.list, index);
}

/** Move the step out of the condition or loop it is in, to just after it. */
export function moveStepOut(steps: readonly StepDraft[], uid: string): StepMove | null {
  const from = findStep(steps, uid);
  if (!from || from.list.parent === null) return null;
  const parent = findStep(steps, from.list.parent)!;
  // The parent's index does not change: the step leaves a list inside it.
  return moveStepTo(steps, uid, parent.list, parent.index + 1);
}

/**
 * The list "move into" puts a step in: the first list of the condition or loop
 * right above it, at its end. `null` when the step above holds no steps.
 */
export function stepIntoTarget(
  steps: readonly StepDraft[],
  uid: string
): { to: StepListRef; index: number } | null {
  const from = findStep(steps, uid);
  if (!from || from.index === 0) return null;
  const above = listOfLocation(steps, from.list)[from.index - 1];
  const [first] = listNames(above);
  if (!first) return null;
  return { to: { parent: above.uid, list: first }, index: above.lists?.[first]?.length ?? 0 };
}

/** Move the step into the end of the condition or loop right above it. */
export function moveStepIntoAbove(steps: readonly StepDraft[], uid: string): StepMove | null {
  const target = stepIntoTarget(steps, uid);
  return target ? moveStepTo(steps, uid, target.to, target.index) : null;
}

/** The kinds of container a step can be wrapped in. */
export type WrapKind = "conditional" | "loop";

/**
 * Put the step `uid` into a new Condition (its Then) or Loop (its Do), which
 * takes the step's place. `null` when the step is unknown.
 */
export function wrapStep(
  steps: readonly StepDraft[],
  uid: string,
  kind: WrapKind
): { steps: StepDraft[]; container: StepDraft } | null {
  const from = findStep(steps, uid);
  if (!from) return null;
  const step = listOfLocation(steps, from.list)[from.index];
  const fresh = toStepDraft(newStep(kind));
  const name: StepListName = kind === "conditional" ? "then" : "body";
  const container: StepDraft = { ...fresh, lists: { ...fresh.lists, [name]: [step] } };
  const next = updateList(steps, from.list, (list) => {
    list[from.index] = container;
    return list;
  });
  return { steps: next, container };
}

/** One list a step can move to, with its words. */
export interface StepListTarget {
  ref: StepListRef;
  /** "Steps", "Condition 4 › Then", "Loop 4.2 › Do". */
  label: string;
}

/** The words of a list: "Steps", or the step that holds it and its heading. */
function listLabel(holder: StepDraft, number: string, name: StepListName): string {
  return `${stepKindLabel(holder.step.kind)} ${number} › ${STEP_LIST_LABELS[name]}`;
}

/**
 * Every list of the tree, in the order they show, with their words. The lists
 * inside `excluding` (the step being moved) are left out: it cannot go inside
 * itself.
 */
export function stepListTargets(steps: readonly StepDraft[], excluding?: string): StepListTarget[] {
  const out: StepListTarget[] = [{ ref: ROOT_STEP_LIST, label: "Steps" }];
  const visit = (list: readonly StepDraft[], prefix: string) => {
    list.forEach((step, index) => {
      if (step.uid === excluding) return;
      const number = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      for (const name of listNames(step)) {
        out.push({ ref: { parent: step.uid, list: name }, label: listLabel(step, number, name) });
        visit(step.lists?.[name] ?? [], number);
      }
    });
  };
  visit(steps, "");
  return out;
}

/** Where a list is, for a screen reader: "the steps", "Condition 4, Otherwise". */
export function describeStepList(steps: readonly StepDraft[], ref: StepListRef): string {
  const holder = ref.parent === null ? null : findStep(steps, ref.parent);
  if (!holder || ref.list === null) return "the steps";
  const number = [...holder.ancestors.map((a) => findStep(steps, a.uid)!.index), holder.index]
    .map((index) => index + 1)
    .join(".");
  const step = listOfLocation(steps, holder.list)[holder.index];
  return `${stepKindLabel(step.step.kind)} ${number}, ${STEP_LIST_LABELS[ref.list]}`;
}

/** What a screen reader hears after a move: "Moved to Condition 4, Otherwise, position 1 of 2." */
export function stepMoveAnnouncement(move: StepMove): string {
  const count = stepsOfList(move.steps, move.to)?.length ?? 0;
  return `Moved to ${describeStepList(move.steps, move.to)}, position ${move.index + 1} of ${count}.`;
}

/** Where a dragged step was dropped: on a step (it takes its place) or on a list (its end). */
export type StepDropTarget = { step: string } | { list: StepListRef };

/**
 * The move a drop makes. On a step of its own list the dragged step takes that
 * step's place, as in every reorderable list; on a step of another list it goes
 * in just before it; on a list, at its end.
 */
export function stepDropMove(
  steps: readonly StepDraft[],
  uid: string,
  target: StepDropTarget
): StepMove | null {
  if ("list" in target) return moveStepTo(steps, uid, target.list, Number.MAX_SAFE_INTEGER);
  if (target.step === uid) return null;
  const at = findStep(steps, target.step);
  return at ? moveStepTo(steps, uid, at.list, at.index) : null;
}
