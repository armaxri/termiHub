/**
 * The one stopped-run toast (#9030): a step-by-step stop, a typed-keys stop and
 * a stop on several terminals all draw the stop square, not the info glyph,
 * and say where they stopped, what ran and what was left on the command line
 * in one wording, with the same buttons.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/ui", () => ({ toast: mocks.toast }));

import { TOAST_GLYPHS } from "@/components/ui/Toast/toastGlyphs";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { toastFanoutSummary } from "./workflowFanout";
import { toastRunOutcome } from "./workflowRunOnTarget";
import { toastStoppedRun } from "./stoppedRunToast";
import { resetWorkflowRunToasts, type TargetRunResult } from "./workflowRunToasts";

const STEPS: AutomationStep[] = [
  { kind: "send-command", command: "make deploy" },
  { kind: "send-command", command: "make verify" },
];

/** The one toast.info call: its title and options. */
function shown(): [string, Record<string, unknown>] {
  expect(mocks.toast.info).toHaveBeenCalledTimes(1);
  return mocks.toast.info.mock.calls[0] as [string, Record<string, unknown>];
}

/**
 * What a stopped toast offers, by label: its action, then its link. Never a
 * decline slot: Show and History lead somewhere (#9123).
 */
function buttons(options: Record<string, unknown>): string[] {
  expect(options).not.toHaveProperty("cancel");
  return ["action", "link"].flatMap((k) => {
    const b = options[k] as { label?: string } | undefined;
    return b?.label ? [b.label] : [];
  });
}

describe("the one stopped-run toast (#9030)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowRunToasts();
  });

  it("TOAST_GLYPHS has the stop square for Stopped", () => {
    expect(TOAST_GLYPHS.stopped).toBe(MEANING_ICONS.stop);
  });

  it("a step-by-step stop draws the stop glyph and offers Show and History", () => {
    const result: TargetRunResult = { status: "cancelled", stepsCompleted: 1, lineLeftAt: 1 };
    toastRunOutcome("Deploy", result, 2, "t-1", { id: "deploy", steps: STEPS }, "Bash 2", () => {});
    const [title, options] = shown();
    expect(title).toBe("“Deploy” stopped");
    expect(options.glyph).toBe("stopped");
    expect(options.description).toBe(
      "Stopped in Bash 2 at step 2 of 2 (Run command: make verify). Step 1 was run. " +
        "Keys from step 2 may still be on the command line in Bash 2. " +
        "Clear the line before typing there."
    );
    expect(buttons(options)).toEqual(["Show Bash 2", "History"]);
  });

  it("a step-by-step stop with nothing left still offers Show and History", () => {
    toastRunOutcome(
      "Deploy",
      { status: "cancelled", stepsCompleted: 0 },
      2,
      "t-1",
      { id: "deploy", steps: STEPS },
      "Bash 2",
      () => {}
    );
    const [, options] = shown();
    expect(options.glyph).toBe("stopped");
    expect(buttons(options)).toEqual(["Show Bash 2", "History"]);
  });

  it("a typed-keys stop says the same things in the same words", () => {
    toastStoppedRun({
      name: "Login",
      id: "t-2",
      automationId: "login",
      stopped: [
        {
          title: "Bash 2",
          progress: { kind: "typed", typed: 2, total: 5 },
          lineLeft: true,
          show: () => {},
        },
      ],
    });
    const [title, options] = shown();
    expect(title).toBe("“Login” stopped");
    expect(options.glyph).toBe("stopped");
    expect(options.description).toBe(
      "Stopped in Bash 2 with 40 % typed. " +
        "Keys it typed may still be on the command line in Bash 2. " +
        "Clear the line before typing there."
    );
    expect(buttons(options)).toEqual(["Show Bash 2", "History"]);
  });

  it("a stop on several terminals draws the stop glyph and offers History", () => {
    toastFanoutSummary(
      "Deploy",
      [
        { title: "web-1", tabId: "a", result: { status: "completed", stepsCompleted: 2 } },
        {
          title: "web-2",
          tabId: "b",
          result: { status: "cancelled", stepsCompleted: 0, lineLeftAt: 0 } as TargetRunResult,
        },
      ],
      2,
      0,
      "t-3",
      "deploy"
    );
    const [title, options] = shown();
    expect(title).toBe("“Deploy” stopped");
    expect(options.glyph).toBe("stopped");
    expect(options.description).toBe(
      "1 of 2 completed, 1 not finished. " +
        "Keys it typed may still be on the command line in web-2. " +
        "Clear the line before typing there."
    );
    expect(buttons(options)).toEqual(["History"]);
  });
});
