// Every Code Quality job is time-bounded (#7475). A develop push run is never
// cancelled (see the concurrency comment in code-quality.yml), so a job without
// `timeout-minutes` that stalls holds the group until GitHub's 6 h job limit and
// every later develop run sits pending behind it. Rendered Visual Checks did
// exactly that twice on a degraded runner. Pinned here:
//   - every job in code-quality.yml sets a numeric `timeout-minutes`, well
//     under GitHub's 360 min default;
//   - Rendered Visual Checks nests its bounds per shard: Playwright's CI
//     globalTimeout < the step's timeout < the job's timeout, so the run ends
//     with a report and the screenshots are still uploaded;
//   - it runs as eight shards (#8250, #9702) that one merge job reports on,
//     under the job name and with the `visual-check-screenshots` artifact the unsharded
//     job had.
// Text-based like the other workflow tests: the workflow layout is the contract.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CODE_QUALITY = readFileSync(
  path.join(ROOT, ".github", "workflows", "code-quality.yml"),
  "utf8"
);
const VISUAL_CONFIG = readFileSync(
  path.join(ROOT, "tests", "visual", "playwright.config.ts"),
  "utf8"
);

/** GitHub's own job limit; a timeout this high bounds nothing. */
const GITHUB_DEFAULT_MINUTES = 360;
/** The longest wait a newer develop run may have behind a stuck one. */
const MAX_JOB_MINUTES = 120;

/** Job ids whose `timeout-minutes` is missing, not a number, or not a real bound. */
function unboundedJobs(text) {
  return [...parseWorkflowJobs(text)]
    .filter(([, job]) => !Number.isInteger(job.timeoutMinutes) || job.timeoutMinutes < 1)
    .map(([id]) => id);
}

/** The YAML of one job of code-quality.yml. */
function jobText(id) {
  const start = CODE_QUALITY.indexOf(`\n  ${id}:\n`);
  expect(start, `no ${id} job`).toBeGreaterThan(-1);
  const next = CODE_QUALITY.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? CODE_QUALITY.slice(start) : CODE_QUALITY.slice(start, start + 1 + next);
}

describe("unboundedJobs", () => {
  it("names a job without a timeout and one with an expression", () => {
    const sample = [
      "jobs:",
      "  a:",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 10",
      "  b:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: true",
      "        timeout-minutes: 5",
      "  c:",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: ${{ inputs.minutes }}",
      "",
    ].join("\n");
    // b's step timeout does not bound the job; c's value cannot be checked.
    expect(unboundedJobs(sample)).toEqual(["b", "c"]);
  });
});

describe("code-quality.yml job timeouts (#7475)", () => {
  const jobs = parseWorkflowJobs(CODE_QUALITY);

  it("parses the workflow's jobs", () => {
    expect(jobs.size).toBeGreaterThan(15);
    expect(jobs.has("visual-checks")).toBe(true);
  });

  it("gives every job a timeout-minutes", () => {
    expect(unboundedJobs(CODE_QUALITY)).toEqual([]);
  });

  it("keeps every timeout well under GitHub's 6 h default", () => {
    const tooLong = [...jobs]
      .filter(([, job]) => job.timeoutMinutes > MAX_JOB_MINUTES)
      .map(([id, job]) => `${id}: ${job.timeoutMinutes}`);
    expect(tooLong).toEqual([]);
    expect(MAX_JOB_MINUTES).toBeLessThan(GITHUB_DEFAULT_MINUTES);
  });
});

describe("Rendered Visual Checks time bounds (#7475)", () => {
  const jobMinutes = parseWorkflowJobs(CODE_QUALITY).get("visual-checks").timeoutMinutes;
  const step = jobText("visual-checks").match(
    /- name: Run rendered visual checks\n {8}timeout-minutes: (\d+)\n(?: {8,}.*\n)*? {8}run: pnpm test:visual --shard=/
  );
  const global = VISUAL_CONFIG.match(/globalTimeout: process\.env\.CI \? (\d+) \* 60_000 : 0,/);

  it("bounds the visual step itself", () => {
    expect(step, "the visual step has no timeout-minutes").not.toBeNull();
  });

  it("sets a Playwright globalTimeout on CI", () => {
    expect(global, "playwright.config.ts has no CI globalTimeout").not.toBeNull();
  });

  it("nests globalTimeout < step timeout < job timeout", () => {
    const globalMinutes = Number(global[1]);
    const stepMinutes = Number(step[1]);
    expect(globalMinutes).toBeLessThan(stepMinutes);
    expect(stepMinutes).toBeLessThan(jobMinutes);
  });

  it("still uploads the screenshots after a failed or timed-out run", () => {
    expect(jobText("visual-checks")).toMatch(
      /- name: Upload screenshots\n {8}if: \$\{\{ !cancelled\(\) \}\}\n/
    );
  });
});

describe("Rendered Visual Checks shards (#8250)", () => {
  const jobs = parseWorkflowJobs(CODE_QUALITY);
  const shards = jobText("visual-checks");
  const report = jobText("visual-checks-report");

  it("runs every shard to the end, each with its own artifacts", () => {
    expect(shards).toMatch(/\n {6}fail-fast: false\n/);
    expect(shards).toMatch(/\n {8}shard: \[1, 2, 3, 4, 5, 6, 7, 8\]\n/);
    expect(shards).toMatch(/\n {6}VISUAL_SHARDS: '8'\n/);
    expect(shards).toContain("name: Rendered Visual Checks (shard ${{ matrix.shard }}/8)");
    expect(shards).toContain('run: pnpm test:visual --shard="${SHARD}/${VISUAL_SHARDS}"');
    expect(shards).toContain("name: visual-check-screenshots-${{ matrix.shard }}");
    expect(shards).toContain("name: visual-check-blob-${{ matrix.shard }}");
    expect(shards).toContain("VISUAL_BLOB_REPORT:");
  });

  it("merges them under the unsharded job's name and artifact", () => {
    expect(report).toMatch(/\n {4}name: Rendered Visual Checks\n/);
    expect(report).toMatch(/\n {4}needs: visual-checks\n/);
    expect(report).toMatch(/\n {6}VISUAL_SHARDS: '8'\n/);
    expect(report).toMatch(/\n {10}name: visual-check-screenshots\n/);
    expect(report).toContain("pattern: visual-check-screenshots-*");
    expect(report).toContain("pattern: visual-check-blob-*");
    expect(report).toContain("playwright merge-reports -c tests/visual/merge.config.ts");
    expect(jobs.get("visual-checks-report").timeoutMinutes).toBeLessThan(
      jobs.get("visual-checks").timeoutMinutes
    );
  });

  it("is red when a shard is red or did not report", () => {
    expect(report).toContain("SHARDS_RESULT: ${{ needs.visual-checks.result }}");
    expect(report).toMatch(/if \[ "\$SHARDS_RESULT" != "success" \]; then/);
    expect(report).toMatch(/if \[ "\$found" -ne "\$VISUAL_SHARDS" \]; then/);
  });

  it("writes a blob report only when the workflow asks for one", () => {
    expect(VISUAL_CONFIG).toMatch(
      /process\.env\.VISUAL_BLOB_REPORT\n\s*\? \[\["blob", \{ outputDir: process\.env\.VISUAL_BLOB_REPORT \}\]/
    );
  });
});
