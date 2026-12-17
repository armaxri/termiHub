import { describe, expect, it } from "vitest";
import { automationWith } from "@/test/automationEditorHarness";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import { toDraft } from "./automationDraft";
import {
  draftErrors,
  draftValues,
  firstStepProblem,
  missingFields,
  missingSummary,
  unsavedNote,
} from "./draftValidation";

const condition = { left: " ", op: "eq" as const, right: "" };
const errorsOf = (steps: AutomationStep[], triggers: AutomationTrigger[] = []) => {
  const draft = toDraft(automationWith(steps, { triggers }));
  return { errors: draftErrors(draft), values: draftValues(draft), draft };
};

describe("fields a step cannot do without", () => {
  it.each<[string, AutomationStep, AutomationStep]>([
    ["command", { kind: "send-command", command: " " }, { kind: "send-command", command: "ls" }],
    ["script", { kind: "run-script", script: "" }, { kind: "run-script", script: "ls" }],
    [
      "script",
      { kind: "run-script", script: "" },
      { kind: "run-script", script: "", sourcePath: "/x.sh" },
    ],
    [
      "automationId",
      { kind: "run-automation", automationId: "" },
      // One that is missing says so in its row; it does not keep a rename from being saved.
      { kind: "run-automation", automationId: "gone" },
    ],
    [
      "program",
      { kind: "run-local-process", program: "", args: [] },
      { kind: "run-local-process", program: "make", args: [] },
    ],
    [
      "pattern",
      { kind: "wait-for-output", pattern: "" },
      { kind: "wait-for-output", pattern: " " },
    ],
    [
      "left",
      { kind: "conditional", condition, then: [] },
      { kind: "conditional", condition: { ...condition, left: "a" }, then: [] },
    ],
    [
      "left",
      { kind: "loop", loop: { kind: "while", condition }, body: [] },
      { kind: "loop", loop: { kind: "count", count: 0 }, body: [] },
    ],
  ])("%s", (field, empty, filled) => {
    const { errors, values, draft } = errorsOf([empty]);
    const path = `steps.${draft.steps[0].uid}.${field}`;
    expect(Object.keys(errors)).toEqual([path]);
    // The same path in the values, or leaving the field would not show it.
    const steps = values.steps as Record<string, Record<string, unknown>>;
    expect(steps[draft.steps[0].uid]).toHaveProperty(field);
    expect(errorsOf([filled]).errors).toEqual({});
  });

  it("a hotkey without keys", () => {
    const trigger = { kind: "hotkey" as const, binding: " " };
    const { errors, draft } = errorsOf([{ kind: "wait", delayMs: 1 }], [trigger]);
    expect(errors).toEqual({ [`triggers.${draft.triggers[0].uid}.binding`]: "Press the keys." });
  });

  it("a wait for the user needs no wording", () => {
    expect(errorsOf([{ kind: "wait-for-user" }]).errors).toEqual({});
  });
});

it.each<[Record<string, string>, string | null]>([
  [{}, null],
  [{ name: "x" }, "Still needed: a name"],
  [{ name: "x", stepList: "x" }, "Still needed: a name, at least one step"],
  [
    { name: "x", "steps.a.command": "x", "triggers.b.binding": "x" },
    "Still needed: a name, the steps, the triggers",
  ],
])("says what is missing in the shared line (#8080): %j", (errors, text) =>
  expect(missingSummary(errors)).toBe(text)
);

describe("the fields the still-needed line links (#8080)", () => {
  it("names each thing to fix with the key its link goes to, in form order", () => {
    const errors = { name: "x", stepList: "x", "triggers.b.binding": "x" };
    expect(missingFields(errors)).toEqual([
      { key: "name", label: "a name" },
      { key: "add-step", label: "at least one step" },
      { key: "triggers", label: "the triggers" },
    ]);
  });

  it("names the step to fix, and what is wrong with it after the link", () => {
    const { errors, draft } = errorsOf([{ kind: "send-command", command: " " }]);
    expect(missingFields(errors, firstStepProblem(draft, errors))).toEqual([
      { key: "step", label: "step 1 (Run command)", detail: "enter the command" },
    ]);
  });

  it("is empty when nothing is missing", () => {
    expect(missingFields({})).toEqual([]);
  });

  it("the unsaved-changes prompt says the same line", () => {
    expect(unsavedNote(missingSummary({ name: "x" }))).toBe(
      "It cannot be saved yet. Still needed: a name."
    );
    expect(unsavedNote(null)).toBeNull();
  });
});

describe("the save hint names the step to fix (#6183, editor-4)", () => {
  it("names the first step with a problem, its kind and what is wrong", () => {
    const draft = toDraft(
      automationWith([
        { kind: "send-command", command: "ls" },
        { kind: "type-keys", chunks: [{ data: "a", delayMs: 0 }] },
      ])
    );
    // What the user typed into the keys field: an escape the format does not know.
    draft.steps[1].keys![0] = { ...draft.steps[1].keys![0], text: "\\q" };
    const errors = draftErrors(draft);
    const problem = firstStepProblem(draft, errors);
    expect(problem).toMatchObject({ uid: draft.steps[1].uid, number: "2", kind: "Type keys" });
    // The first clause of the error, without its long "use …" advice.
    expect(problem?.message).toBe('unknown escape "\\q"');
    expect(missingSummary(errors, problem)).toBe(
      'Still needed: step 2 (Type keys): unknown escape "\\q"'
    );
  });

  it("numbers a step inside another step as 1.1", () => {
    const { errors, draft } = errorsOf([
      {
        kind: "conditional",
        condition: { left: "a", op: "eq", right: "b" },
        then: [{ kind: "send-command", command: " " }],
      },
    ]);
    const problem = firstStepProblem(draft, errors);
    expect(problem?.number).toBe("1.1");
    expect(problem?.kind).toBe("Run command");
  });

  it("keeps the name and the triggers in the same sentence", () => {
    const { errors, draft } = errorsOf([{ kind: "send-command", command: " " }]);
    const all = { ...errors, name: "Name is required." };
    expect(missingSummary(all, firstStepProblem(draft, all))).toBe(
      "Still needed: a name, step 1 (Run command): enter the command"
    );
  });

  it("is null without a step problem", () => {
    const { errors, draft } = errorsOf([{ kind: "send-command", command: "ls" }]);
    expect(firstStepProblem(draft, { ...errors, name: "x" })).toBeNull();
  });
});
