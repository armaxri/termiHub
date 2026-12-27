// Tests for the per-job red tracker of develop (#7309).
import { describe, it, expect } from "vitest";
import {
  ISSUES_SWITCH,
  LABEL,
  MAX_OPENED_PER_SYNC,
  RUN_WINDOW,
  describeAction,
  ghCalls,
  heldByClosedIssue,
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
import { GATE_JOB_ID } from "./pr-gate.mjs";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";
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
/** The same issue, closed at `closedAt` (by hand, a fix PR or the tracker). */
const closedIssueFor = (number, jobName, state, closedAt) => ({
  ...issueFor(number, jobName, state),
  state: "closed",
  closed_at: closedAt,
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

  // Run 48438278057: one manual `both` dispatch ran the `main` legs once; no
  // later run has them, yet they were reported red ever after (#7383-#7390).
  it("marks a job absent from the newest run as stale, not red", () => {
    const states = jobStates([
      run(1, "aaa", { "Tests (develop)": "success", "Tests (main)": ["failure", "Build"] }),
      run(2, "bbb", { "Tests (develop)": "failure" }),
      run(3, "ccc", { "Tests (develop)": "cancelled" }),
    ]);
    expect(states.get("Tests (main)")).toMatchObject({ state: "stale", was: "red" });
    // Present in the newest run, even only cancelled: its older result decides.
    expect(states.get("Tests (develop)")).toMatchObject({ state: "red", streak: 1 });
  });

  it("takes the newest run that started any job, not a startup failure", () => {
    const startupFailure = { ...run(2, "bbb", {}), jobs: [] };
    const states = jobStates([run(1, "aaa", { Tests: "failure" }), startupFailure]);
    expect(states.get("Tests").state).toBe("red");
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

  // The fake gh is a bash script found through a `:`-joined PATH, which Windows can run
  // neither way, so the real gh answered there (#7416). The tracker itself only runs on
  // ubuntu runners; the pure logic above stays covered on every platform.
  it.skipIf(process.platform === "win32")("report-only mode never reads or writes an issue", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const bin = mkdtempSync(path.join(os.tmpdir(), "red-tracker-"));
    try {
      const log = path.join(bin, "calls");
      const run = { ...red0, name: "Code Quality", event: "push" };
      // A fake gh: logs its arguments, answers the runs and jobs listings. Like the
      // real gh it reads the body the tracker pipes in (`-F -`): a fake that exits
      // without reading can close the pipe before the tracker writes, and the
      // tracker's write then fails with EPIPE, a FAILED action and exit 2.
      writeFileSync(
        path.join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          "cat > /dev/null",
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
      expect(off.status, off.stderr || off.stdout).toBe(0);
      expect(off.stdout).toContain("### Still red");
      expect(off.stdout).toContain("**Tests**");
      expect(off.stdout).toContain("Report only: no issue is opened, edited or closed");
      const offCalls = readFileSync(log, "utf8");
      expect(offCalls).not.toMatch(/issue|label/);

      writeFileSync(log, "");
      const on = exec({ [ISSUES_SWITCH]: "true" });
      expect(on.status, on.stderr || on.stdout).toBe(0);
      const onCalls = readFileSync(log, "utf8");
      // Closed issues too, so a hand-closed one is not filed again.
      expect(onCalls).toMatch(/issues\?labels=ci-red&state=all/);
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
    expect(text).not.toContain("Not in the newest run");
  });

  it("lists a red job missing from the newest run apart, as ignored", () => {
    const text = renderReport(REPO, [
      workflow([
        run(1, "aaa", { Old: "failure", Gone: "success", Tests: "success" }),
        run(2, "bbb", { Tests: "success" }),
      ]),
    ]).join("\n");
    const [head, stale] = text.split("### Not in the newest run");
    expect(head).not.toContain("**Old**");
    expect(stale).toContain("**Old**: red in");
    expect(stale).not.toContain("**Gone**");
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

  describe("a job absent from the newest run (bug: stale main legs)", () => {
    const oneOff = run(1, "aaa", {
      "Tests (develop)": "success",
      "Tests (main)": ["failure", "Build"],
    });
    const later = run(2, "bbb", { "Tests (develop)": "success" });

    it("opens no issue for it", () => {
      expect(planSync(REPO, [workflow([oneOff, later])], [])).toEqual([]);
    });

    it("neither updates nor closes an issue that is already open for it", () => {
      const before = workflow([oneOff]).states.get("Tests (main)");
      const open = [issueFor(7, "Tests (main)", before)];
      expect(planSync(REPO, [workflow([oneOff, later])], open)).toEqual([]);
    });

    it("is tracked again when a newer run has the job once more", () => {
      const again = run(3, "ccc", { "Tests (develop)": "success", "Tests (main)": "failure" });
      const actions = planSync(REPO, [workflow([oneOff, later, again])], []);
      expect(actions.map((a) => [a.type, a.key])).toEqual([
        ["open", "code-quality.yml :: Tests (main)"],
      ]);
    });
  });

  describe("an issue closed by hand (bug: re-filed on the next sync)", () => {
    const wf = workflow([green, red]);
    const state = wf.states.get("Tests");

    it("is not re-filed for the same newest red run", () => {
      const closed = [closedIssueFor(7, "Tests", state, "2026-12-01T00:00:00Z")];
      const actions = planSync(REPO, [wf], closed);
      expect(actions).toEqual([{ type: "hold", key: "code-quality.yml :: Tests", number: 7 }]);
      expect(ghCalls(REPO, actions[0])).toEqual([]);
      expect(describeAction(actions[0])).toContain("left closed: #7");
    });

    // #7382 -> #7399: a fix PR closed the issue while a nightly that started
    // before the fix was still running; its red result re-filed the job.
    it("is not re-filed for a newer red run that started before the close", () => {
      const slow = run(3, "ccc", { Tests: ["failure", "Other step"], Lint: "success" });
      const closed = [closedIssueFor(7, "Tests", state, "2026-12-04T00:00:00Z")];
      expect(planSync(REPO, [workflow([green, red, slow])], closed).map((a) => a.type)).toEqual([
        "hold",
      ]);
    });

    it("is filed again for a red run that started after the close", () => {
      const closed = [closedIssueFor(7, "Tests", state, "2026-12-02T12:00:00Z")];
      const newer = run(3, "ccc", { Tests: ["failure", "Run tests"], Lint: "success" });
      const actions = planSync(REPO, [workflow([green, red, newer])], closed);
      expect(actions.map((a) => a.type)).toEqual(["open"]);
      expect(actions[0].body).toContain("Tracked before in #7 (closed).");
      expect(actions[0].body).toContain(marker(WF.file, "Tests"));
    });

    it("is filed again for a new red streak after a green run, whenever it started", () => {
      // The tracker closed #7 on the green run 3; run 4 is red again but was
      // created before the close was recorded.
      const fixed = run(3, "ccc", { Tests: "success", Lint: "success" });
      const redAgain = run(4, "ddd", { Tests: "failure", Lint: "success" });
      const closed = [closedIssueFor(7, "Tests", state, "2026-12-09T00:00:00Z")];
      const actions = planSync(REPO, [workflow([green, red, fixed, redAgain])], closed);
      expect(actions.map((a) => a.type)).toEqual(["open"]);
    });

    it("looks at the most recently closed issue of the job", () => {
      const older = closedIssueFor(5, "Tests", state, "2026-11-01T00:00:00Z");
      const newer = closedIssueFor(7, "Tests", state, "2026-12-03T00:00:00Z");
      expect(planSync(REPO, [wf], [newer, older])).toEqual([
        { type: "hold", key: "code-quality.yml :: Tests", number: 7 },
      ]);
    });

    it("heldByClosedIssue: without a state line only the close time decides", () => {
      const byHand = { body: marker(WF.file, "Tests"), closed_at: "2026-12-03T00:00:00Z" };
      expect(heldByClosedIssue(state, byHand)).toBe(true);
      expect(heldByClosedIssue(state, { ...byHand, closed_at: "2026-12-01T00:00:00Z" })).toBe(
        false
      );
    });
  });

  describe("one job, at most one open issue (bug: duplicates)", () => {
    it("keeps the oldest open issue and closes the others as duplicates", () => {
      const before = workflow([green, red]);
      const st = before.states.get("Tests");
      const again = run(3, "ccc", { Tests: ["failure", "Run tests"], Lint: "success" });
      const open = [issueFor(12, "Tests", st), issueFor(7, "Tests", st)];
      const actions = planSync(REPO, [workflow([green, red, again])], open);
      expect(actions.map((a) => [a.type, a.number])).toEqual([
        ["duplicate", 12],
        ["update", 7],
      ]);
      expect(actions[0].comment).toContain("Duplicate of #7");
      expect(ghCalls(REPO, actions[0]).map((c) => c.argv)).toEqual([
        ["issue", "comment", "12", "--repo", REPO, "-F", "-"],
        ["issue", "close", "12", "--repo", REPO, "--reason", "not planned"],
      ]);
    });

    it("does not open a second issue while one is open, whatever the closed ones say", () => {
      const wf = workflow([green, red]);
      const st = wf.states.get("Tests");
      const issues = [
        closedIssueFor(3, "Tests", st, "2026-11-01T00:00:00Z"),
        issueFor(7, "Tests", st),
      ];
      expect(planSync(REPO, [wf], issues)).toEqual([]);
    });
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

  it("reads every page of a run's jobs, so no job looks absent from the run", () => {
    const many = Array.from({ length: 130 }, (_, i) => ({
      name: `Job ${i}`,
      conclusion: i === 120 ? "failure" : "success",
    }));
    const paged = (apiPath) => {
      if (apiPath.includes("/workflows/")) return { workflow_runs: [done] };
      const page = Number(/[?&]page=(\d+)/.exec(apiPath)?.[1] ?? 1);
      return { total_count: many.length, jobs: many.slice((page - 1) * 100, page * 100) };
    };
    const wf = readWorkflow(REPO, "code-quality.yml", null, paged);
    expect(wf.states.size).toBe(130);
    expect(wf.states.get("Job 120").state).toBe("red");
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

describe("parseArgs argv handling (#7563)", () => {
  it("keeps --workflow / --lanes order and supports =value and repeats", () => {
    const a = parseArgs(["--workflow=build.yml", "--lanes", "--repo", "o/r", "--dry-run"]);
    expect(a.workflows[0]).toBe("build.yml");
    expect(a.workflows).toHaveLength(
      LANES.length + (LANES.some((l) => l.file === "build.yml") ? 0 : 1)
    );
    expect(a).toMatchObject({ repo: "o/r", dryRun: true, run: null, summary: null });
    const b = parseArgs(["--workflow", "a.yml", "--workflow", "b.yml", "--except", "a.yml"]);
    expect(b.workflows).toEqual(["b.yml"]);
    expect(parseArgs(["--workflow", "a.yml", "--run", "1", "--run", "2"]).run).toBe("2");
  });

  it("keeps its wording for unknown flags, positionals and missing values", () => {
    expect(() => parseArgs(["--bogus"])).toThrow("unknown argument: --bogus");
    expect(() => parseArgs(["a.yml"])).toThrow("unknown argument: a.yml");
    expect(() => parseArgs(["--workflow"])).toThrow("--workflow needs a value");
  });
});
