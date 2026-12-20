/**
 * The path of the step a run failed at (#8326): a failure inside a conditional
 * or a loop names the inner step the way the editor's rows do (`2-then-1`), so
 * "Edit step" lands on it rather than on its container.
 */
import { describe, expect, it, vi } from "vitest";
import {
  joinStepPath,
  runWorkflow,
  type RunnableStep,
  type WorkflowNestedRunEvent,
  type WorkflowRunnerDeps,
} from "./workflowRunner";
import type { Automation } from "@/types/generated/Automation";

const cmd = (command: string, extra: Partial<RunnableStep> = {}): RunnableStep =>
  ({ kind: "send-command", command, ...extra }) as RunnableStep;

const when = (holds: boolean, then: RunnableStep[], otherwise?: RunnableStep[]): RunnableStep =>
  ({
    kind: "conditional",
    condition: { left: "a", op: "eq", right: holds ? "a" : "b" },
    then,
    ...(otherwise ? { else: otherwise } : {}),
  }) as RunnableStep;

const loop = (count: number, body: RunnableStep[]): RunnableStep =>
  ({ kind: "loop", loop: { kind: "count", count }, body }) as RunnableStep;

/** Every command starting with "boom" fails to send. */
const deps = (over: Partial<WorkflowRunnerDeps> = {}): WorkflowRunnerDeps => ({
  send: vi.fn(async (data: string) => !data.startsWith("boom")),
  wait: vi.fn(async () => {}),
  ...over,
});

const run = (steps: RunnableStep[], over?: Partial<WorkflowRunnerDeps>) =>
  runWorkflow(steps, deps(over)).done;

describe("joinStepPath", () => {
  it("joins a list, an index and the rest", () => {
    expect(joinStepPath(2)).toBe("2");
    expect(joinStepPath(2, "then-1")).toBe("2-then-1");
    expect(joinStepPath(1, undefined, "body")).toBe("body-1");
    expect(joinStepPath(0, "else-3", "then")).toBe("then-0-else-3");
  });
});

describe("the failed step's path", () => {
  it("is left out for a top-level step: its index says it", async () => {
    const result = await run([cmd("ok"), cmd("boom")]);
    expect(result.failedStepIndex).toBe(1);
    expect(result).not.toHaveProperty("failedStepPath");
  });

  it("names the step in a conditional's then branch", async () => {
    const result = await run([cmd("ok"), cmd("ok"), when(true, [cmd("ok"), cmd("boom")])]);
    expect(result).toMatchObject({ failedStepIndex: 2, failedStepPath: "2-then-1" });
  });

  it("names the step in a conditional's else branch", async () => {
    const result = await run([when(false, [cmd("ok")], [cmd("boom")])]);
    expect(result).toMatchObject({ failedStepIndex: 0, failedStepPath: "0-else-0" });
  });

  it("names the step in a loop's body, whatever the iteration", async () => {
    const result = await run([cmd("ok"), loop(3, [cmd("ok"), cmd("boom")])]);
    expect(result).toMatchObject({ failedStepIndex: 1, failedStepPath: "1-body-1" });
  });

  it("names the step at any depth", async () => {
    const result = await run([loop(1, [when(true, [cmd("ok"), when(false, [], [cmd("boom")])])])]);
    expect(result.failedStepPath).toBe("0-body-0-then-1-else-0");
  });

  it("keeps the inner step when the container is retried", async () => {
    const container = { ...when(true, [cmd("boom")]), retry: { count: 1 } } as RunnableStep;
    const result = await run([container]);
    expect(result).toMatchObject({ failedStepPath: "0-then-0" });
    expect(result.error).toContain("after 2 attempts");
  });

  it("stops at a Run automation step: the called automation's steps are not this one's", async () => {
    const callee = {
      id: "callee",
      name: "Callee",
      steps: [when(true, [cmd("boom")])],
    } as unknown as Automation;
    const nested: WorkflowNestedRunEvent[] = [];
    const handle = runWorkflow(
      [when(true, [{ kind: "run-automation", automationId: "callee" } as RunnableStep])],
      deps({ resolveAutomation: (id) => (id === "callee" ? callee : undefined) }),
      { onNestedRunFinished: (event) => nested.push(event) },
      undefined,
      { callChain: ["caller"] }
    );
    const result = await handle.done;
    expect(result.failedStepPath).toBe("0-then-0");
    // The called automation's own run names its inner step.
    expect(nested[0]).toMatchObject({ failedStepIndex: 0, failedStepPath: "0-then-0" });
  });
});
