/**
 * Moving steps between the lists of an automation (#9306): into a Condition's
 * Then or Otherwise, into a Loop's Do, out again, and wrapped in a new
 * container. The saved shape stays the stored one, and the draft paths the
 * failure toast's "Edit step N" uses (`stepAtPath`) find the step where it went.
 */
import { describe, expect, it } from "vitest";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { fromStepDraft, stepAtPath, toStepDraft, type StepDraft } from "./automationDraft";
import {
  ROOT_STEP_LIST,
  describeStepList,
  findStep,
  moveStepBy,
  moveStepIntoAbove,
  moveStepOut,
  moveStepTo,
  stepIntoTarget,
  stepListTargets,
  stepDropMove,
  stepMoveAnnouncement,
  wrapStep,
} from "./stepMoves";

const send = (command: string): AutomationStep => ({ kind: "send-command", command });
const cond = (then: AutomationStep[], otherwise: AutomationStep[] = []): AutomationStep => ({
  kind: "conditional",
  condition: { left: "${env}", op: "eq", right: "prod" },
  then,
  else: otherwise,
});
const loop = (body: AutomationStep[]): AutomationStep => ({
  kind: "loop",
  loop: { kind: "count", count: 2 },
  body,
});

/** a, b, Condition(then: c | else: d), Loop(e) */
function tree(): StepDraft[] {
  return [send("a"), send("b"), cond([send("c")], [send("d")]), loop([send("e")])].map(toStepDraft);
}

const saved = (steps: StepDraft[]) => steps.map(fromStepDraft);
const uidAt = (steps: StepDraft[], path: string) => stepAtPath(steps, path)!.step.uid;
const commandAt = (steps: StepDraft[], path: string) => {
  const step = stepAtPath(steps, path)?.step.step;
  return step?.kind === "send-command" ? step.command : step?.kind;
};

describe("moving a step between lists (#9306)", () => {
  it("moves a top-level step into a condition's Otherwise", () => {
    const steps = tree();
    const holder = uidAt(steps, "2");
    const move = moveStepTo(steps, uidAt(steps, "0"), { parent: holder, list: "else" }, 0)!;
    expect(saved(move.steps)).toEqual([
      send("b"),
      cond([send("c")], [send("a"), send("d")]),
      loop([send("e")]),
    ]);
    // The draft path of the moved step, as "Edit step N" names it.
    expect(commandAt(move.steps, "1-else-0")).toBe("a");
    expect(stepMoveAnnouncement(move)).toBe("Moved to Condition 2, Otherwise, position 1 of 2.");
  });

  it("moves a step from Then to Otherwise, keeping its fields", () => {
    const steps = tree();
    const c = uidAt(steps, "2-then-0");
    const move = moveStepTo(steps, c, { parent: uidAt(steps, "2"), list: "else" }, 1)!;
    expect(saved(move.steps)[2]).toEqual(cond([], [send("d"), send("c")]));
    expect(stepAtPath(move.steps, "2-else-1")!.step.uid).toBe(c);
  });

  it("moves a step into a loop and pulls it back out after the loop", () => {
    const steps = tree();
    const b = uidAt(steps, "1");
    const into = moveStepTo(steps, b, { parent: uidAt(steps, "3"), list: "body" }, 1)!;
    expect(saved(into.steps)[2]).toEqual(loop([send("e"), send("b")]));
    const out = moveStepOut(into.steps, b)!;
    expect(saved(out.steps)).toEqual([
      send("a"),
      cond([send("c")], [send("d")]),
      loop([send("e")]),
      send("b"),
    ]);
    expect(out.to).toEqual(ROOT_STEP_LIST);
    expect(stepMoveAnnouncement(out)).toBe("Moved to the steps, position 4 of 4.");
  });

  it("refuses to move a container into itself or its own lists", () => {
    const steps = toStepDraftList([cond([loop([send("x")])])]);
    const outer = uidAt(steps, "0");
    const inner = uidAt(steps, "0-then-0");
    expect(moveStepTo(steps, outer, { parent: outer, list: "then" }, 0)).toBeNull();
    expect(moveStepTo(steps, outer, { parent: inner, list: "body" }, 0)).toBeNull();
    expect(moveStepTo(steps, "nope", ROOT_STEP_LIST, 0)).toBeNull();
  });

  it("reorders within a list, and does nothing at its ends", () => {
    const steps = tree();
    const a = uidAt(steps, "0");
    expect(moveStepBy(steps, a, -1)).toBeNull();
    const down = moveStepBy(steps, a, 1)!;
    expect(saved(down.steps).slice(0, 2)).toEqual([send("b"), send("a")]);
    const e = uidAt(steps, "3-body-0");
    expect(moveStepBy(steps, e, 1)).toBeNull();
  });

  it("moves a step into the end of the condition right above it", () => {
    const steps = tree();
    const loopUid = uidAt(steps, "3");
    expect(stepIntoTarget(steps, uidAt(steps, "1"))).toBeNull();
    const into = moveStepIntoAbove(steps, loopUid)!;
    expect(saved(into.steps)[2]).toEqual(cond([send("c"), loop([send("e")])], [send("d")]));
    expect(moveStepOut(steps, uidAt(steps, "0"))).toBeNull();
  });

  it("wraps a step in a new condition or loop that takes its place", () => {
    const steps = tree();
    const b = uidAt(steps, "1");
    const wrapped = wrapStep(steps, b, "loop")!;
    expect(saved(wrapped.steps)[1]).toEqual({
      kind: "loop",
      loop: { kind: "count", count: 3 },
      body: [send("b")],
    });
    expect(findStep(wrapped.steps, b)!.list).toEqual({
      parent: wrapped.container.uid,
      list: "body",
    });
    const asCondition = wrapStep(steps, b, "conditional")!;
    const step = saved(asCondition.steps)[1];
    expect(step.kind === "conditional" && step.then).toEqual([send("b")]);
  });

  it("lists every list a step can go to, never its own", () => {
    const steps = toStepDraftList([send("a"), cond([loop([])])]);
    expect(stepListTargets(steps).map((t) => t.label)).toEqual([
      "Steps",
      "Condition 2 › Then",
      "Loop 2.1 › Do",
      "Condition 2 › Otherwise",
    ]);
    expect(stepListTargets(steps, uidAt(steps, "1")).map((t) => t.label)).toEqual(["Steps"]);
    const inner = uidAt(steps, "1-then-0");
    expect(describeStepList(steps, { parent: inner, list: "body" })).toBe("Loop 2.1, Do");
  });
});

function toStepDraftList(steps: AutomationStep[]): StepDraft[] {
  return steps.map(toStepDraft);
}

describe("dropping a dragged step (#9306)", () => {
  it("takes a sibling's place, goes before a step of another list, or ends a list", () => {
    const steps = tree();
    const a = uidAt(steps, "0");
    const sibling = stepDropMove(steps, a, { step: uidAt(steps, "1") })!;
    expect(saved(sibling.steps).slice(0, 2)).toEqual([send("b"), send("a")]);
    const before = stepDropMove(steps, a, { step: uidAt(steps, "3-body-0") })!;
    expect(saved(before.steps)[2]).toEqual(loop([send("a"), send("e")]));
    const end = stepDropMove(steps, a, { list: { parent: uidAt(steps, "2"), list: "then" } })!;
    expect(saved(end.steps)[1]).toEqual(cond([send("c"), send("a")], [send("d")]));
    expect(stepDropMove(steps, a, { step: a })).toBeNull();
    // A container dropped into its own branch stays where it is.
    const holder = uidAt(steps, "2");
    expect(stepDropMove(steps, holder, { step: uidAt(steps, "2-else-0") })).toBeNull();
  });
});
