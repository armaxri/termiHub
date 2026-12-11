// Tests for the per-job red tracker of develop (#7309).
import { describe, it, expect } from "vitest";
import {
  ISSUES_SWITCH,
  LABEL,
  MAX_OPENED_PER_SYNC,
  RUN_WINDOW,
  describeAction,
  ghCalls,
  issueBody,
  issueTitle,
  issuesEnabled,
  jobStates,
  marker,
  parseArgs,
  planSync,
  readWorkflow,
  renderReport,
  reportedState,
} from "./develop-red-tracker.mjs";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GATE_JOB_ID, parseWorkflowJobs } from "./pr-gate.mjs";
import { LANES } from "./scheduled-lanes.mjs";

const WORKFLOWS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".github",
  "workflows"
);

const REPO = "o/r";
const WF = { file: "code-quality.yml", name: "Code Quality" };

let nextId = 100;
/** A run `day` days into December with the given `{ job: conclusion | [conclusion, step] }`. */
const run = (day, sha, jobs) => {
  const id = nextId++;
  return {
    id,
    head_sha: sha,
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    created_at: `2026-12-${String(day).padStart(2, "0")}T08:00:00Z`,
    jobs: Object.entries(jobs).map(([name, value]) => {
      const [conclusion, step] = Array.isArray(value) ? value : [value, null];
      return {
        name,
        conclusion,
        html_url: `https://github.com/o/r/actions/runs/${id}/job/${name.length}`,
        steps: step
          ? [
              { name: "Checkout", conclusion: "success" },
              { name: step, conclusion },
            ]
          : [],
      };
    }),
  };
};
const workflow = (runs) => ({ ...WF, states: jobStates(runs) });
const red0 = run(1, "ddd", { Tests: ["failure", "Run tests"] });
const issueFor = (number, jobName, state) => ({
  number,
  title: issueTitle(WF.name, jobName),
  body: issueBody(REPO, WF, jobName, state),
});

describe("jobStates", () => {
  it("takes each job's state from the newest run that decided it", () => {
    const states = jobStates([
      run(1, "aaa", { Lint: "success", Tests: "success", Docs: "success" }),
      run(3, "ccc", { Lint: "cancelled", Tests: "skipped", Docs: null }),
      run(2, "bbb", { Lint: ["failure", "Run eslint"], Tests: "success", Docs: "success" }),
    ]);
    expect(states.get("Lint")).toMatchObject({ state: "red", step: "Run eslint", streak: 1 });
    expect(states.get("Lint").run.head_sha).toBe("bbb");
    expect(states.get("Lint").lastGreen.head_sha).toBe("aaa");
    expect(states.get("Tests")).toMatchObject({ state: "green" });
    expect(states.get("Tests").run.head_sha).toBe("bbb");
    expect(states.get("Docs").state).toBe("green");
  });

  it("counts the red streak back to the first red run after the last green one", () => {
    const states = jobStates([
      run(1, "aaa", { Tests: "failure" }),
      run(2, "bbb", { Tests: "success" }),
      run(3, "ccc", { Tests: "timed_out" }),
      run(4, "ddd", { Tests: "cancelled" }),
      run(5, "eee", { Tests: ["failure", "Run tests"] }),
    ]);
    const tests = states.get("Tests");
    expect(tests).toMatchObject({ state: "red", streak: 2, step: "Run tests" });
    expect(tests.firstRed.head_sha).toBe("ccc");
    expect(tests.lastGreen.head_sha).toBe("bbb");
  });

  it("has no last green run when every listed run was red", () => {
    const states = jobStates([run(1, "aaa", { Tests: "failure" })]);
    expect(states.get("Tests")).toMatchObject({ state: "red", streak: 1, lastGreen: null });
  });

  it("never tracks its own reporting job or the PR Gate", () => {
    const states = jobStates([
      run(1, "aaa", { "Develop Red Tracker": "failure", "PR Gate": "failure", Tests: "failure" }),
    ]);
    expect([...states.keys()]).toEqual(["Tests"]);
  });

  it("does not track a job no run decided", () => {
    expect(jobStates([run(1, "aaa", { Tests: "cancelled" })]).size).toBe(0);
  });
});

describe("issuesEnabled: tracking issues are off unless the variable says true", () => {
  it("is off by default and for anything but the exact value", () => {
    expect(issuesEnabled({})).toBe(false);
    for (const value of ["", "false", "1", "yes", "TRUE", " true"]) {
      expect(issuesEnabled({ [ISSUES_SWITCH]: value }), JSON.stringify(value)).toBe(false);
    }
    expect(issuesEnabled({ [ISSUES_SWITCH]: "true" })).toBe(true);
    expect(ISSUES_SWITCH).toBe("CI_RED_TRACKER_ISSUES");
  });

  it("report-only mode never reads or writes an issue", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const bin = mkdtempSync(path.join(os.tmpdir(), "red-tracker-"));
    try {
      const log = path.join(bin, "calls");
      const run = { ...red0, name: "Code Quality", event: "push" };
      // A fake gh: logs its arguments, answers the runs and jobs listings.
      writeFileSync(
        path.join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          `echo "$*" >> "${log}"`,
          'case "$*" in',
          `  *"/jobs?"*) echo '${JSON.stringify({ jobs: run.jobs })}' ;;`,
          `  *"/workflows/"*) echo '${JSON.stringify({ workflow_runs: [{ ...run, jobs: undefined }] })}' ;;`,
          "  *) echo '[]' ;;",
          "esac",
          "",
        ].join("\n")
      );
      chmodSync(path.join(bin, "gh"), 0o755);
      const exec = (env) =>
        spawnSync(
          process.execPath,
          [
            path.join(here, "develop-red-tracker.mjs"),
            "--workflow",
            "code-quality.yml",
            "--repo",
            REPO,
          ],
          { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env } }
        );

      const off = exec({ [ISSUES_SWITCH]: "" });
      expect(off.status, off.stderr).toBe(0);
      expect(off.stdout).toContain("### Still red");
      expect(off.stdout).toContain("**Tests**");
      expect(off.stdout).toContain("Report only: no issue is opened, edited or closed");
      const offCalls = readFileSync(log, "utf8");
      expect(offCalls).not.toMatch(/issue|label/);

      writeFileSync(log, "");
      const on = exec({ [ISSUES_SWITCH]: "true" });
      expect(on.status, on.stderr).toBe(0);
      const onCalls = readFileSync(log, "utf8");
      expect(onCalls).toMatch(/issues\?labels=ci-red/);
      expect(onCalls).toMatch(/^issue create /m);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("renderReport", () => {
  it("lists newly red, still red and recovered jobs apart", () => {
    const text = renderReport(REPO, [
      workflow([
        run(1, "aaaaaaaaaaaa", {
          Fresh: "success",
          Old: "failure",
          Back: "failure",
          Fine: "success",
        }),
        run(2, "bbbbbbbbbbbb", {
          Fresh: ["failure", "Run eslint"],
          Old: ["failure", "Run tests"],
          Back: "success",
          Fine: "success",
        }),
      ]),
    ]).join("\n");
    const [head, rest] = text.split("### Still red");
    const [still, recovered] = rest.split("### Recovered");
    expect(head).toContain("### Newly red");
    expect(head).toContain("`code-quality.yml` / **Fresh**: failed at `Run eslint`");
    expect(head).toContain("https://github.com/o/r/compare/aaaaaaaaaaaa...bbbbbbbbbbbb");
    expect(head).not.toContain("**Old**");
    expect(still).toContain(
      "**Old**: failed at `Run tests`, 2 red run(s) in a row since 2026-12-01"
    );
    expect(still).toContain("no green run among the last");
    expect(recovered).toContain("**Back**: green again in");
    expect(text).not.toContain("**Fine**");
  });

  it("says so when a list is empty", () => {
    const text = renderReport(REPO, [workflow([run(1, "aaa", { Fine: "success" })])]).join("\n");
    expect(text).toContain("Nothing turned red.");
    expect(text).toContain("Nothing else is red.");
    expect(text).toContain("Nothing recovered.");
  });
});

describe("issueBody / reportedState", () => {
  const states = jobStates([
    run(1, "aaaaaaaaaaaaaaa", { Tests: "success" }),
    run(2, "bbbbbbbbbbbbbbb", { Tests: ["failure", "Run tests"] }),
  ]);
  const body = issueBody(REPO, WF, "Tests", states.get("Tests"));

  it("names the step, the run and the commit range since the last green run", () => {
    expect(body).toContain("Failed step: `Run tests`");
    expect(body).toContain("https://github.com/o/r/compare/aaaaaaaaaaaaaaa...bbbbbbbbbbbbbbb");
    expect(body).toContain("1 red run(s) in a row");
    expect(body).toContain(marker(WF.file, "Tests"));
  });

  it("round-trips what it reported", () => {
    expect(reportedState(body)).toEqual({
      run: String(states.get("Tests").run.id),
      step: "Run tests",
    });
    expect(reportedState("a hand-written issue")).toBeNull();
  });

  it("says so when no listed run was green, or the same commit was green before", () => {
    const never = jobStates([run(1, "aaa", { Tests: "failure" })]).get("Tests");
    expect(issueBody(REPO, WF, "Tests", never)).toContain(
      `No green run of this job among the last ${RUN_WINDOW} develop runs`
    );
    const same = jobStates([
      run(1, "aaa", { Tests: "success" }),
      run(2, "aaa", { Tests: "failure" }),
    ]).get("Tests");
    expect(issueBody(REPO, WF, "Tests", same)).toContain("a cause outside the code");
  });
});

describe("planSync", () => {
  const green = run(1, "aaa", { Tests: "success", Lint: "success" });
  const red = run(2, "bbb", { Tests: ["failure", "Run tests"], Lint: "success" });

  it("opens one issue when a job turns red", () => {
    const actions = planSync(REPO, [workflow([green, red])], []);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "open",
      title: "ci red: Code Quality / Tests",
    });
    expect(actions[0].body).toContain(marker(WF.file, "Tests"));
  });

  it("is idempotent: the same red run changes nothing", () => {
    const wf = workflow([green, red]);
    const open = [issueFor(7, "Tests", wf.states.get("Tests"))];
    expect(planSync(REPO, [wf], open)).toEqual([]);
  });

  it("updates the description, without a comment, on a newer run red at the same step", () => {
    const before = workflow([green, red]);
    const open = [issueFor(7, "Tests", before.states.get("Tests"))];
    const again = run(3, "ccc", { Tests: ["failure", "Run tests"], Lint: "success" });
    const actions = planSync(REPO, [workflow([green, red, again])], open);
    expect(actions.map((a) => a.type)).toEqual(["update"]);
    expect(actions[0].number).toBe(7);
    expect(actions[0].body).toContain("2 red run(s) in a row");
  });

  it("also comments when the failing step changes", () => {
    const before = workflow([green, red]);
    const open = [issueFor(7, "Tests", before.states.get("Tests"))];
    const other = run(3, "ccc", { Tests: ["failure", "Install dependencies"] });
    const actions = planSync(REPO, [workflow([green, red, other])], open);
    expect(actions.map((a) => a.type)).toEqual(["update", "comment"]);
    expect(actions[1].comment).toContain("now `Install dependencies`, was `Run tests`");
  });

  it("closes the issue when the job is green again", () => {
    const before = workflow([green, red]);
    const open = [issueFor(7, "Tests", before.states.get("Tests"))];
    const fixed = run(3, "ccc", { Tests: "success", Lint: "success" });
    const actions = planSync(REPO, [workflow([green, red, fixed])], open);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "close", number: 7 });
    expect(actions[0].comment).toContain("green again");
  });

  it("leaves the issue alone when a newer run only cancelled or skipped the job", () => {
    const before = workflow([green, red]);
    const open = [issueFor(7, "Tests", before.states.get("Tests"))];
    const superseded = run(3, "ccc", { Tests: "cancelled", Lint: "skipped" });
    expect(planSync(REPO, [workflow([green, red, superseded])], open)).toEqual([]);
  });

  it("does not let a slow older red run re-open what a newer run closed", () => {
    // Run 2 (red) reports after run 3 (green) already closed the issue.
    const fixed = run(3, "ccc", { Tests: "success", Lint: "success" });
    expect(planSync(REPO, [workflow([green, red, fixed])], [])).toEqual([]);
  });

  it("keeps the same job name of two workflows apart", () => {
    const cq = workflow([red]);
    const other = { file: "agent.yml", name: "Agent", states: jobStates([red]) };
    const open = [issueFor(7, "Tests", cq.states.get("Tests"))];
    const actions = planSync(REPO, [cq, other], open);
    expect(actions.map((a) => [a.type, a.title])).toEqual([["open", "ci red: Agent / Tests"]]);
  });

  it("ignores an issue that carries the label but not the marker", () => {
    const open = [{ number: 9, title: "ci red: Code Quality / Tests", body: "by hand" }];
    expect(planSync(REPO, [workflow([green, red])], open).map((a) => a.type)).toEqual(["open"]);
  });

  it("opens at most MAX_OPENED_PER_SYNC issues per sync and names the rest", () => {
    const jobs = Object.fromEntries(
      Array.from({ length: MAX_OPENED_PER_SYNC + 2 }, (_, i) => [`Job ${i}`, "failure"])
    );
    const actions = planSync(REPO, [workflow([run(1, "aaa", jobs)])], []);
    expect(actions.filter((a) => a.type === "open")).toHaveLength(MAX_OPENED_PER_SYNC);
    const deferred = actions.filter((a) => a.type === "defer");
    expect(deferred).toHaveLength(2);
    expect(describeAction(deferred[0])).toContain("left for the next sync");
    expect(ghCalls(REPO, deferred[0])).toEqual([]);
  });
});

describe("ghCalls", () => {
  it("passes bodies on stdin and labels a new issue", () => {
    const [open] = ghCalls(REPO, { type: "open", title: "t", body: "b" });
    expect(open.argv).toEqual([
      "issue",
      "create",
      "--repo",
      REPO,
      "--title",
      "t",
      "--label",
      LABEL,
      "-F",
      "-",
    ]);
    expect(open.input).toBe("b");
  });

  it("comments before closing", () => {
    const calls = ghCalls(REPO, { type: "close", number: 7, comment: "green" });
    expect(calls.map((c) => c.argv.slice(0, 3))).toEqual([
      ["issue", "comment", "7"],
      ["issue", "close", "7"],
    ]);
  });
});

describe("readWorkflow", () => {
  const done = { ...run(1, "aaa", {}), name: "Code Quality", event: "push" };
  const pr = { ...run(2, "ppp", {}), name: "Code Quality", event: "pull_request" };
  const current = {
    ...run(3, "ccc", {}),
    name: "Code Quality",
    event: "push",
    head_branch: "develop",
    path: ".github/workflows/code-quality.yml",
  };
  const jobsOf = {
    [done.id]: [{ name: "Tests", conclusion: "success" }],
    [pr.id]: [{ name: "Tests", conclusion: "failure" }],
    [current.id]: [
      { name: "Tests", conclusion: "failure", steps: [{ name: "Run", conclusion: "failure" }] },
      { name: "Develop Red Tracker", conclusion: null },
    ],
  };
  const api = (apiPath) => {
    if (apiPath.includes("/workflows/")) return { workflow_runs: [pr, done] };
    const jobs = /\/runs\/(\d+)\/jobs/.exec(apiPath);
    if (jobs) return { jobs: jobsOf[jobs[1]] };
    return current;
  };

  it("adds the calling run's finished jobs to the completed develop runs", () => {
    const wf = readWorkflow(REPO, "code-quality.yml", String(current.id), api);
    expect(wf.name).toBe("Code Quality");
    expect(wf.states.get("Tests")).toMatchObject({ state: "red", step: "Run" });
    expect(wf.states.get("Tests").lastGreen.head_sha).toBe("aaa");
  });

  it("reads only completed develop runs without --run, and never a pull request's", () => {
    const wf = readWorkflow(REPO, "code-quality.yml", null, api);
    expect(wf.states.get("Tests").state).toBe("green");
  });

  it("ignores a calling run of another workflow", () => {
    const wf = readWorkflow(REPO, "agent.yml", String(current.id), api);
    expect(wf.states.get("Tests").state).toBe("green");
  });
});

describe("parseArgs", () => {
  it("expands --lanes and leaves --except out", () => {
    const a = parseArgs(["--lanes", "--except", "code-quality.yml", "--workflow", "build.yml"]);
    expect(a.workflows).not.toContain("code-quality.yml");
    expect(a.workflows).toContain("build.yml");
    expect(a.workflows).toHaveLength(LANES.length);
  });

  it("refuses an empty list, a bad run id and a path", () => {
    expect(() => parseArgs([])).toThrow(/at least one/);
    expect(() => parseArgs(["--workflow", "a.yml", "--run", "x"])).toThrow(/run id/);
    expect(() => parseArgs(["--workflow", "../a.yml"])).toThrow(/file name/);
  });
});

// A job added to code-quality.yml but not to the tracker's `needs:` could still
// be running when the tracker reads the run, and would be reported a run late.
describe("the workflows that run the tracker", () => {
  const text = readFileSync(path.join(WORKFLOWS, "code-quality.yml"), "utf8");
  const jobs = parseWorkflowJobs(text);
  const tracker = jobs.get("develop-red-tracker");
  // commit-lint runs on pull requests only; the gate repeats other jobs' results.
  const NOT_REPORTED = new Set(["develop-red-tracker", GATE_JOB_ID, "commit-lint"]);

  it("code-quality.yml: the tracker needs every job it reports on", () => {
    expect(tracker).toBeDefined();
    const expected = [...jobs.keys()].filter((id) => !NOT_REPORTED.has(id));
    expect([...tracker.needs].sort()).toEqual(expected.sort());
  });

  it("code-quality.yml: it runs after red jobs too, on develop only, never on a PR", () => {
    expect(tracker.if).toBe(
      "always() && github.event_name != 'pull_request' && github.ref == 'refs/heads/develop'"
    );
    expect(tracker.name).toMatch(/^Develop Red Tracker/);
  });

  it("only the tracker jobs may write issues, behind the variable, and cannot dispatch", () => {
    for (const [file, id] of [
      ["code-quality.yml", "develop-red-tracker"],
      ["scheduled-dispatch.yml", "red-tracker"],
    ]) {
      const yaml = readFileSync(path.join(WORKFLOWS, file), "utf8");
      expect(yaml.match(/issues: write/g), file).toHaveLength(1);
      const start = yaml.indexOf(`\n  ${id}:\n`);
      expect(start, `${file} has no ${id} job`).toBeGreaterThan(-1);
      const next = yaml.slice(start + 1).search(/\n  [a-z][\w-]*:\n/);
      const body = next === -1 ? yaml.slice(start) : yaml.slice(start, start + 1 + next);
      expect(body).toContain("issues: write");
      expect(body).toContain("actions: read");
      expect(body).not.toContain("actions: write");
      expect(body).toContain("scripts/internal/develop-red-tracker.mjs");
      // Issues are off unless the repository variable turns them on.
      expect(body).toContain("CI_RED_TRACKER_ISSUES: ${{ vars.CI_RED_TRACKER_ISSUES }}");
      expect(yaml.match(/CI_RED_TRACKER_ISSUES: /g), file).toHaveLength(1);
      expect(body).toMatch(/concurrency:\n\s+group: develop-red-tracker-/);
    }
  });

  it("the two callers split the workflows between them", () => {
    const cq = readFileSync(path.join(WORKFLOWS, "code-quality.yml"), "utf8");
    const lanes = readFileSync(path.join(WORKFLOWS, "scheduled-dispatch.yml"), "utf8");
    expect(cq).toMatch(/develop-red-tracker\.mjs --workflow code-quality\.yml\s+--run/);
    expect(lanes).toMatch(/develop-red-tracker\.mjs --lanes --except code-quality\.yml/);
  });
});
