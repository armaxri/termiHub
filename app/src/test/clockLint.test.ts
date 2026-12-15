// @vitest-environment node
/**
 * Clock policy lint (#6150). The repo's ESLint config rejects
 * raw `Date.now()` / `performance.now()` / `setTimeout` / `setInterval` in
 * production code (use the seam in app/src/utils/clock.ts) and real-time sleeps in
 * tests. Today's raw-timer files and sleeping tests are grandfathered in
 * scripts/internal/clock-baseline.json, which may only shrink: this file also
 * fails when a listed file no longer needs its entry.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
/** ESLint only finds a root config on its own; ours lives in .config/ (#7645). */
const ESLINT_CONFIG = ".config/eslint.config.js";
const PROD_PROBE = `${REPO_ROOT}app/src/components/ClockProbe.tsx`;
const TEST_PROBE = `${REPO_ROOT}app/src/components/ClockProbe.test.ts`;

interface ClockBaseline {
  rawTimers: string[];
  testSleeps: string[];
}

const BASELINE = JSON.parse(
  readFileSync(`${REPO_ROOT}scripts/internal/clock-baseline.json`, "utf8")
) as ClockBaseline;

/** A bare or `window.`/`globalThis.`/`self.` setTimeout/setInterval call. */
const RAW_TIMER =
  /(?<![.\w])(setTimeout|setInterval)\s*\(|\b(window|globalThis|self)\.(setTimeout|setInterval)\b/;
/** A `new Promise(...)` whose executor calls setTimeout (the real-sleep shape). */
const REAL_SLEEP = /new Promise\b[\s\S]{0,200}?setTimeout/;

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: REPO_ROOT, overrideConfigFile: ESLINT_CONFIG });
});

/** Rule ids ESLint reports for `source` linted as if it lived at `filePath`. */
async function ruleIds(source: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath });
  return result.messages.map((m) => m.ruleId ?? m.message);
}

describe("clock policy in production code", () => {
  it.each([
    ["Date.now()", "export const t = Date.now();\n", "no-restricted-properties"],
    ["performance.now()", "export const t = performance.now();\n", "no-restricted-properties"],
    ["setTimeout", "setTimeout(() => undefined, 5);\nexport {};\n", "no-restricted-globals"],
    ["setInterval", "setInterval(() => undefined, 5);\nexport {};\n", "no-restricted-globals"],
    [
      "window.setTimeout",
      "window.setTimeout(() => undefined, 5);\nexport {};\n",
      "no-restricted-properties",
    ],
  ])("rejects a raw %s", async (_label, source, rule) => {
    expect(await ruleIds(source, PROD_PROBE)).toContain(rule);
  });

  it("accepts the clock seam", async () => {
    const source = [
      'import { clock } from "@/utils/clock";',
      "export const t = clock.now() + clock.monotonic();",
      "clock.clearTimeout(clock.setTimeout(() => undefined, 5));",
      "",
    ].join("\n");
    expect(await ruleIds(source, PROD_PROBE)).toEqual([]);
  });
});

describe("real-time sleeps in tests", () => {
  it.each([
    ["expression body", "await new Promise((r) => setTimeout(r, 50));"],
    ["block body", "await new Promise((r) => {\n  setTimeout(r, 50);\n});"],
    ["window.setTimeout", "await new Promise((r) => window.setTimeout(r, 50));"],
  ])("rejects a sleep with an %s", async (_label, sleep) => {
    const source = `it("x", async () => {\n  ${sleep}\n});\n`;
    expect(await ruleIds(source, TEST_PROBE)).toContain("no-restricted-syntax");
  });

  it("accepts fake timers", async () => {
    const source = [
      'it("x", async () => {',
      "  vi.useFakeTimers();",
      "  await vi.advanceTimersByTimeAsync(50);",
      "});",
      "",
    ].join("\n");
    expect(await ruleIds(source, TEST_PROBE)).toEqual([]);
  });
});

describe("clock baseline only shrinks", () => {
  it("lists each file once, sorted", () => {
    for (const list of [BASELINE.rawTimers, BASELINE.testSleeps]) {
      expect(list).toEqual([...new Set(list)].sort());
    }
  });

  it.each(BASELINE.rawTimers)("%s still schedules a raw timer", (file) => {
    expect(existsSync(`${REPO_ROOT}${file}`)).toBe(true);
    expect(readFileSync(`${REPO_ROOT}${file}`, "utf8")).toMatch(RAW_TIMER);
  });

  it.each(BASELINE.testSleeps)("%s still sleeps on real time", (file) => {
    expect(existsSync(`${REPO_ROOT}${file}`)).toBe(true);
    expect(readFileSync(`${REPO_ROOT}${file}`, "utf8")).toMatch(REAL_SLEEP);
  });
});
