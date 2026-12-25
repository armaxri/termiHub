// @vitest-environment node
/**
 * One Stop stops one run (#8581, #8617). `cancelWorkflowRun()` without a run
 * id stops every step-by-step run in the window, so only the explicit "stop
 * all" path may call it that way. Every other Stop — the tab badge, the
 * toolbar chip, the palette, the toast, the program output panel — stops its
 * own run through `stopRunningAutomation`. A Stop that calls
 * `cancelWorkflowRun()` bare again (as the output panel once did) fails here,
 * also when it holds the action under another name.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The explicit stop-all path: the Automations sidebar's Stop of a step-by-step automation. */
const STOP_ALL = "components/AutomationSidebar/AutomationSidebar.tsx";

/** Every non-test TS/TSX source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) out.push(...sources(rel));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name))
      out.push(rel);
  }
  return out;
}

/** The names `source` calls the stop action by: itself, and any local it is held in. */
function stopActionNames(source: string): string[] {
  const names = ["cancelWorkflowRun"];
  const alias =
    /const\s+(\w+)\s*=\s*useAppStore\(\s*\(\s*\w+\s*\)\s*=>\s*\w+\.cancelWorkflowRun\s*\)/g;
  for (const match of source.matchAll(alias)) names.push(match[1]);
  return [...new Set(names)];
}

/** Whether `source` calls the stop action with no run id. */
function callsStopAll(source: string): boolean {
  return stopActionNames(source).some((name) =>
    new RegExp(`(?<![\\w.])${name}\\(\\s*\\)|\\.${name}\\(\\s*\\)`).test(source)
  );
}

describe("one Stop stops one run (#8617)", () => {
  const files = sources("");

  it("stops every run (cancelWorkflowRun with no id) only on the stop-all path", () => {
    const offenders = files.filter(
      (file) => file !== STOP_ALL && callsStopAll(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("the stop-all path still stops every run (the guard is not vacuous)", () => {
    expect(callsStopAll(readFileSync(`${SRC}${STOP_ALL}`, "utf8"))).toBe(true);
  });

  it("sees a bare call held under another name", () => {
    const panel =
      "const cancelRun = useAppStore((s) => s.cancelWorkflowRun);\nonClick={() => cancelRun()}";
    expect(callsStopAll(panel)).toBe(true);
    expect(callsStopAll(panel.replace("cancelRun()", 'cancelRun("r1")'))).toBe(false);
  });

  it("the program output panel stops through the shared stop path", () => {
    const source = readFileSync(`${SRC}components/WorkflowSidebar/WorkflowRunOutput.tsx`, "utf8");
    expect(source).toMatch(/stopRunningAutomation\(/);
  });
});
