import { describe, it, expect } from "vitest";
import { readFileSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  GATE_EXCLUDED,
  GATE_JOB_ID,
  GATE_JOB_NAME,
  RUNNER_STARVATION_TOLERANT,
  evaluateNeeds,
  expectedGateNeeds,
  findUnscheduled,
  formatReport,
  isUnscheduledLeg,
  main,
  starvationCandidates,
} from "./pr-gate.mjs";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "code-quality.yml");
const PROTECTION = path.join(ROOT, ".github", "branch-protection.json");

describe("evaluateNeeds", () => {
  it("passes when every needed job succeeded or was skipped", () => {
    const r = evaluateNeeds({
      tests: { result: "success" },
      "rust-quality": { result: "skipped" },
    });
    expect(r.ok).toBe(true);
    expect(r.rows.map((x) => x.job)).toEqual(["rust-quality", "tests"]);
  });

  it.each(["failure", "cancelled"])("fails when a needed job is %s", (result) => {
    const r = evaluateNeeds({ tests: { result }, changes: { result: "success" } });
    expect(r.ok).toBe(false);
    expect(r.rows.find((x) => x.job === "tests")).toMatchObject({ result, ok: false });
  });

  it("fails closed on an unknown or missing result", () => {
    expect(evaluateNeeds({ tests: { result: "neutral" } }).ok).toBe(false);
    const r = evaluateNeeds({ tests: {} });
    expect(r.ok).toBe(false);
    expect(r.rows[0].result).toBe("(none)");
  });

  it("rejects an empty or non-object needs context", () => {
    expect(() => evaluateNeeds({})).toThrow(/empty/);
    expect(() => evaluateNeeds(null)).toThrow(/object/);
    expect(() => evaluateNeeds([])).toThrow(/object/);
  });
});

describe("formatReport", () => {
  it("marks blocking jobs", () => {
    const out = formatReport(evaluateNeeds({ tests: { result: "failure" } }));
    expect(out).toContain("PR Gate: FAILED");
    expect(out).toContain("| tests | failure | BLOCKS |");
  });
});

describe("main", () => {
  const run = async (env, get) => {
    const logs = [];
    const code = await main(env, (l) => logs.push(l), get);
    return { code, out: logs.join("\n") };
  };

  it("exits 0 for a passing needs context and writes the step summary", async () => {
    const summary = path.join(mkdtempSync(path.join(tmpdir(), "pr-gate-")), "summary.md");
    const { code } = await run({
      NEEDS_JSON: JSON.stringify({ tests: { result: "skipped" } }),
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(code).toBe(0);
    expect(readFileSync(summary, "utf8")).toContain("PR Gate: passed");
  });

  it("exits 1 and annotates each failing job", async () => {
    const { code, out } = await run({
      NEEDS_JSON: JSON.stringify({ tests: { result: "cancelled" }, x: { result: "success" } }),
    });
    expect(code).toBe(1);
    expect(out).toContain("::error::PR Gate: needed job 'tests' finished with 'cancelled'");
    expect(out).not.toContain("job 'x'");
  });

  it("exits 2 on missing or malformed NEEDS_JSON", async () => {
    expect((await run({})).code).toBe(2);
    expect((await run({ NEEDS_JSON: "{nope" })).code).toBe(2);
    expect((await run({ NEEDS_JSON: "{}" })).code).toBe(2);
  });
});

// #6449: a tolerant leg GitHub never scheduled must not block; anything else must.
describe("unscheduled legs (#6449)", () => {
  // The live allowlist is empty (its glyph job left the PR lane), so the
  // mechanism is exercised against a test allowlist with the same shape.
  const GLYPH = "terminal-glyph-checks";
  const TOLERANT = {
    [GLYPH]: { legPrefix: "Terminal Glyph Checks (", reason: "test capacity reason" },
  };
  const run = async (env, get) => {
    const logs = [];
    const code = await main(env, (l) => logs.push(l), get, TOLERANT);
    return { code, out: logs.join("\n") };
  };
  const NOT_ACQUIRED = {
    annotation_level: "failure",
    message: "The job was not acquired by Runner of type hosted even after multiple attempts",
  };
  const SUPERSEDED = {
    annotation_level: "failure",
    message: "Canceling since a higher priority waiting request for code-quality exists",
  };
  const win = {
    id: 1,
    name: "Terminal Glyph Checks (windows-latest)",
    conclusion: "success",
    runner_name: "r1",
    steps: [{}],
  };
  const macNever = {
    id: 2,
    name: "Terminal Glyph Checks (macos-latest)",
    conclusion: "cancelled",
    runner_name: null,
    steps: [],
  };
  const macRan = { ...macNever, runner_name: "GitHub Actions 7", steps: [{}, {}] };
  const macFailed = { ...macRan, conclusion: "failure" };
  const other = {
    id: 3,
    name: "Run Tests (ubuntu-latest)",
    conclusion: "cancelled",
    runner_name: null,
    steps: [],
  };

  it("tolerates only allowlisted jobs", () => {
    expect(RUNNER_STARVATION_TOLERANT).toEqual({});
    expect(starvationCandidates({ [GLYPH]: { result: "cancelled" } })).toEqual([]);
    expect(
      starvationCandidates(
        { [GLYPH]: { result: "cancelled" }, tests: { result: "cancelled" } },
        TOLERANT
      )
    ).toEqual([GLYPH]);
    expect(starvationCandidates({ [GLYPH]: { result: "failure" } }, TOLERANT)).toEqual([]);
    expect(starvationCandidates(null, TOLERANT)).toEqual([]);
  });

  it("recognises a never-scheduled leg only with all the evidence", () => {
    expect(isUnscheduledLeg(macNever, [NOT_ACQUIRED])).toBe(true);
    expect(isUnscheduledLeg(macNever, [SUPERSEDED])).toBe(false);
    expect(isUnscheduledLeg(macNever, [])).toBe(false);
    expect(isUnscheduledLeg(macNever, undefined)).toBe(false);
    expect(isUnscheduledLeg(macRan, [NOT_ACQUIRED])).toBe(false);
    expect(isUnscheduledLeg(macFailed, [NOT_ACQUIRED])).toBe(false);
  });

  it("excuses the job only when every non-passing leg is unscheduled", () => {
    const ann = new Map([[2, [NOT_ACQUIRED]]]);
    expect(findUnscheduled([GLYPH], [win, macNever, other], ann, TOLERANT)).toEqual(
      new Map([[GLYPH, ["Terminal Glyph Checks (macos-latest)"]]])
    );
    expect(findUnscheduled([GLYPH], [win, macRan], ann, TOLERANT).size).toBe(0);
    expect(
      findUnscheduled([GLYPH], [win, macNever], new Map([[2, [SUPERSEDED]]]), TOLERANT).size
    ).toBe(0);
    const winNever = { ...macNever, id: 4, name: "Terminal Glyph Checks (windows-latest)" };
    expect(
      findUnscheduled(
        [GLYPH],
        [winNever, macRan],
        new Map([
          [4, [NOT_ACQUIRED]],
          [2, [NOT_ACQUIRED]],
        ]),
        TOLERANT
      ).size
    ).toBe(0);
    expect(findUnscheduled([GLYPH], [win], ann, TOLERANT).size).toBe(0);
  });

  it("evaluateNeeds passes an excused cancel and reports it as not graded", () => {
    const r = evaluateNeeds(
      { [GLYPH]: { result: "cancelled" }, tests: { result: "success" } },
      new Map([[GLYPH, ["Terminal Glyph Checks (macos-latest)"]]])
    );
    expect(r.ok).toBe(true);
    expect(formatReport(r)).toContain("not graded: never scheduled");
    // An excuse never turns a failure into a pass.
    const f = evaluateNeeds({ [GLYPH]: { result: "failure" } }, new Map([[GLYPH, ["x"]]]));
    expect(f.ok).toBe(false);
  });

  const ENV = {
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "9",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const fakeGet = (jobs, annotations) => async (_env, p) => {
    if (p.includes("/attempts/1/jobs")) return { jobs };
    const id = Number(p.match(/check-runs\/(\d+)\/annotations/)[1]);
    return annotations[id] ?? [];
  };

  it("main passes with a warning when the macOS leg was never scheduled", async () => {
    const { code, out } = await run(
      { ...ENV, NEEDS_JSON: JSON.stringify({ [GLYPH]: { result: "cancelled" } }) },
      fakeGet([win, macNever], { 2: [NOT_ACQUIRED] })
    );
    expect(code).toBe(0);
    expect(out).toContain("::warning::PR Gate: 'terminal-glyph-checks' not graded");
  });

  it("main still blocks a leg that ran, and fails closed on API errors", async () => {
    const needs = JSON.stringify({ [GLYPH]: { result: "cancelled" } });
    expect(
      (await run({ ...ENV, NEEDS_JSON: needs }, fakeGet([win, macRan], { 2: [NOT_ACQUIRED] }))).code
    ).toBe(1);
    const boom = async () => {
      throw new Error("HTTP 403");
    };
    const r = await run({ ...ENV, NEEDS_JSON: needs }, boom);
    expect(r.code).toBe(1);
    expect(r.out).toContain("could not check for unscheduled legs (HTTP 403)");
    expect(
      (await run({ NEEDS_JSON: needs }, fakeGet([win, macNever], { 2: [NOT_ACQUIRED] }))).code
    ).toBe(1);
  });
});

describe("parseWorkflowJobs", () => {
  const SAMPLE = [
    "name: X",
    "on: push",
    "jobs:",
    "  a:",
    "    name: Job A # comment",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo",
    "  b:",
    "    name: 'Job B'",
    "    needs: a",
    "    if: >-",
    "      !cancelled() &&",
    "      needs.a.result == 'success'",
    "  c:",
    "    needs: [a, b]",
    "    continue-on-error: true",
    "    strategy:",
    "      matrix:",
    "        os:",
    "          - ubuntu",
    "  d:",
    "    needs:",
    "      - a",
    "      - c # trailing",
    "    if: always()",
    "other:",
    "  e:",
    "    name: not a job",
  ].join("\n");

  it("parses ids, names, needs, if and continue-on-error", () => {
    const jobs = parseWorkflowJobs(SAMPLE);
    expect([...jobs.keys()]).toEqual(["a", "b", "c", "d"]);
    expect(jobs.get("a")).toMatchObject({ name: "Job A", needs: [], continueOnError: false });
    expect(jobs.get("b")).toMatchObject({
      name: "Job B",
      needs: ["a"],
      if: "!cancelled() && needs.a.result == 'success'",
    });
    expect(jobs.get("c")).toMatchObject({ needs: ["a", "b"], continueOnError: true });
    expect(jobs.get("d")).toMatchObject({ needs: ["a", "c"], if: "always()" });
  });

  // #7561: the old parser counted indentation (jobs at 2, keys at 4).
  it("reads a 4-space-indented workflow the same as a 2-space one", () => {
    const wide = SAMPLE.replace(/^ +/gm, (s) => s + s);
    expect(parseWorkflowJobs(wide)).toEqual(parseWorkflowJobs(SAMPLE));
    expect(parseWorkflowJobs(wide).size).toBe(4);
  });

  it("keeps a quoted job id and its own name", () => {
    const text = [
      "jobs:",
      "  build:",
      "    name: Build",
      '  "quoted-job":',
      "    name: Q",
      "  'single':",
      "    needs: [build]",
    ].join("\n");
    const jobs = parseWorkflowJobs(text);
    expect([...jobs.keys()]).toEqual(["build", "quoted-job", "single"]);
    expect(jobs.get("build").name).toBe("Build");
    expect(jobs.get("quoted-job").name).toBe("Q");
    expect(jobs.get("single").needs).toEqual(["build"]);
  });

  it("reads quoted needs, a literal if and flow-mapping jobs", () => {
    const text = [
      "jobs:",
      "  a: { name: A, timeout-minutes: 5 }",
      "  b:",
      "    needs:",
      '      - "a"',
      "    needs-not: x",
      "    if: |",
      "      always() &&",
      "      needs.a.result == 'success'",
      "    continue-on-error: ${{ matrix.x }}",
      "    timeout-minutes: ${{ inputs.t }}",
      "  c:",
      "    needs: { }",
    ].join("\n");
    const jobs = parseWorkflowJobs(text);
    expect(jobs.get("a")).toMatchObject({ name: "A", timeoutMinutes: 5, needs: [] });
    expect(jobs.get("b")).toMatchObject({
      needs: ["a"],
      if: "always() && needs.a.result == 'success'",
      continueOnError: false,
      timeoutMinutes: "${{ inputs.t }}",
    });
    expect(jobs.get("c").needs).toEqual([]);
  });

  it("throws on YAML it cannot parse instead of reading no jobs", () => {
    expect(() => parseWorkflowJobs("jobs:\n  a:\n    name: [unclosed\n")).toThrow();
  });

  it("computes the expected gate needs", () => {
    const jobs = parseWorkflowJobs(SAMPLE.replace("  d:", `  ${GATE_JOB_ID}:`));
    expect(expectedGateNeeds(jobs, { c: "advisory" })).toEqual(["a", "b"]);
  });
});

// Consistency with the real workflow: a correctness job added to
// code-quality.yml but not to the PR Gate's `needs:` would never gate a PR.
describe("code-quality.yml PR Gate", () => {
  const jobs = parseWorkflowJobs(readFileSync(WORKFLOW, "utf8"));
  const gate = jobs.get(GATE_JOB_ID);

  it("has the gate job under its required name, always running", () => {
    expect(gate).toBeDefined();
    expect(gate.name).toBe(GATE_JOB_NAME);
    expect(gate.if).toBe("always()");
    expect(gate.continueOnError).toBe(false);
  });

  it("needs every job except those excluded with a reason", () => {
    expect([...gate.needs].sort()).toEqual(expectedGateNeeds(jobs));
  });

  it("excludes only jobs that exist and cannot gate a PR", () => {
    for (const id of Object.keys(GATE_EXCLUDED)) {
      const job = jobs.get(id);
      expect(job, `GATE_EXCLUDED lists unknown job '${id}'`).toBeDefined();
      const prOnlyOff = /github\.event_name != 'pull_request'/.test(job.if ?? "");
      expect(job.continueOnError || prOnlyOff, `'${id}' is a correctness job`).toBe(true);
    }
  });

  it("tolerates runner starvation only for gated jobs", () => {
    for (const id of Object.keys(RUNNER_STARVATION_TOLERANT)) expect(gate.needs).toContain(id);
  });

  it("no gated job is advisory", () => {
    for (const id of gate.needs) expect(jobs.get(id)?.continueOnError, id).toBe(false);
  });

  it("is a required check on develop", () => {
    const protection = JSON.parse(readFileSync(PROTECTION, "utf8"));
    const contexts = protection.branches.develop.protection.required_status_checks.contexts;
    expect(contexts).toContain(GATE_JOB_NAME);
  });
});
