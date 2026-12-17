/**
 * A step named in one line (#8082): what a toast title calls a step. A local
 * process is named by its program, without its folder or arguments; any other
 * long summary is cut in its middle, so the label never passes the cap.
 */
import { describe, expect, it } from "vitest";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { STEP_LABEL_MAX, stepFullLabel, stepLabel } from "./stepText";

const LONG_PATH =
  "/var/folders/b0/5k7z8ghx265gvbt_xph1trvh0000gn/T/termihub-app-config-yg25yrgn/pr-local";

describe("stepLabel (#8082)", () => {
  it.each<[AutomationStep, string]>([
    [{ kind: "send-command", command: "make deploy" }, "Run command: make deploy"],
    [{ kind: "wait", delayMs: 1500 }, "Wait: 1.5 s"],
    [
      { kind: "wait-for-output", pattern: "deployed", timeoutMs: 60_000 },
      "Wait for output: deployed · 60 s",
    ],
    [
      { kind: "run-script", script: "echo hi\n", sourcePath: "/opt/s/build.sh" },
      "Run script: build.sh",
    ],
    [{ kind: "run-automation", automationId: "" }, "Run automation: Not set yet"],
    [{ kind: "run-local-process", program: "touch", args: ["a"] }, "Run local process: touch"],
  ])("names %o in one short line", (step, label) => {
    expect(stepLabel(step)).toBe(label);
  });

  it("names a local process by its program's file name, without its arguments", () => {
    const step: AutomationStep = {
      kind: "run-local-process",
      program: "/usr/bin/touch",
      args: [`${LONG_PATH} 1b896656`, "one"],
    };
    expect(stepLabel(step)).toBe("Run local process: touch");
    // The whole command stays available for the details.
    expect(stepFullLabel(step)).toBe(`Run local process: /usr/bin/touch ${LONG_PATH} 1b896656 one`);
  });

  it("names a Windows program by its file name", () => {
    const step: AutomationStep = {
      kind: "run-local-process",
      program: "C:\\Program Files\\Git\\bin\\bash.exe",
      args: ["-lc", "make"],
    };
    expect(stepLabel(step)).toBe("Run local process: bash.exe");
  });

  it("says a local process without a program is not set yet", () => {
    expect(stepLabel({ kind: "run-local-process", program: "  ", args: [] })).toBe(
      "Run local process: Not set yet"
    );
  });

  it("cuts a program's long file name in its middle", () => {
    const label = stepLabel({
      kind: "run-local-process",
      program: `/opt/tools/${"very-long-helper-name-".repeat(4)}final`,
      args: [],
    });
    expect(Array.from(label).length).toBeLessThanOrEqual(STEP_LABEL_MAX);
    expect(label).toMatch(/^Run local process: very-long.*….*final$/);
  });

  it.each<AutomationStep>([
    { kind: "send-command", command: `rsync --archive --delete ${LONG_PATH} backup:/srv/data` },
    { kind: "wait-for-output", pattern: "x".repeat(120), timeoutMs: 5000 },
    {
      kind: "type-keys",
      chunks: [{ data: "some very long text typed into the terminal ".repeat(3), delayMs: 0 }],
    },
    {
      kind: "wait-for-user",
      message: "Plug in the device, wait for the light, then press Continue",
    },
    { kind: "run-script", script: `cat ${LONG_PATH}/a ${LONG_PATH}/b` },
  ] as AutomationStep[])("keeps %o within the cap, cut with …", (step) => {
    const label = stepLabel(step);
    expect(Array.from(label).length).toBeLessThanOrEqual(STEP_LABEL_MAX);
    expect(label).toContain("…");
    // The start of the summary still reads as the step.
    expect(label.startsWith(stepFullLabel(step).slice(0, 20))).toBe(true);
  });

  it("keeps the end of a cut summary: the timeout of a wait for output", () => {
    const label = stepLabel({
      kind: "wait-for-output",
      pattern: "build finished successfully with all checks green",
      timeoutMs: 60_000,
    });
    expect(label).toMatch(/….*60 s$/);
    expect(Array.from(label).length).toBeLessThanOrEqual(STEP_LABEL_MAX);
  });
});
