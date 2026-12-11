// Unit tests for the release-cut entry conditions (#7311): the pure verdicts of
// release-cut-readiness.mjs and its wiring against a fake `gh` and `git`.
// release-cut.test.mjs executes the same checks through the real script.

import { describe, expect, it } from "vitest";

import {
  DRY_RUN_COMMAND,
  DRY_RUN_JOBS,
  DRY_RUN_PATHS,
  DRY_RUN_SMOKES,
  LANES,
  checkReadiness,
  evaluateDryRun,
  evaluateLane,
} from "./release-cut-readiness.mjs";

const TOUCH = "a".repeat(40);
const FRESH = "b".repeat(40);
const STALE = "c".repeat(40);
const NOW = new Date("2026-12-11T12:00:00Z");

const dryRun = (overrides = {}) => ({
  databaseId: 100,
  status: "completed",
  conclusion: "success",
  headSha: FRESH,
  createdAt: "2026-12-11T06:00:00Z",
  url: "https://x/100",
  ...overrides,
});

const greenJobs = () => [
  { name: "Verify Version", conclusion: "success" },
  ...DRY_RUN_JOBS.map((name) => ({ name, conclusion: "success" })),
  ...DRY_RUN_SMOKES.map((name) => ({ name: `${name} / smoke`, conclusion: "success" })),
  // The tag-only smokes are skipped in a dry run and must not count.
  { name: "Install smoke - Linux x64", conclusion: "skipped" },
  { name: "Publish Release", conclusion: "skipped" },
];

const evaluate = (overrides = {}) =>
  evaluateDryRun({
    runs: [dryRun()],
    lastTouch: TOUCH,
    contains: (sha) => sha === FRESH,
    jobsOf: greenJobs,
    ...overrides,
  });

describe("DRY_RUN_PATHS", () => {
  it("covers the release workflows, the bundle configs and the release/updater scripts", () => {
    expect(DRY_RUN_PATHS).toEqual(
      expect.arrayContaining([
        ".github/workflows/release*.yml",
        "src-tauri/tauri*.conf.json",
        "scripts/internal/release-*",
        "scripts/internal/updater-*",
      ])
    );
  });

  it("does not let a change to the cut driver or a unit test invalidate the dry run", () => {
    expect(DRY_RUN_PATHS).toContain(":(exclude)scripts/internal/release-cut*");
    expect(DRY_RUN_PATHS).toContain(":(exclude)scripts/internal/*.test.mjs");
  });
});

describe("evaluateDryRun", () => {
  it("accepts a green dry run whose commit contains the last release change", () => {
    const verdict = evaluate();
    expect(verdict.problems).toEqual([]);
    expect(verdict.ok).toBe(true);
    expect(verdict.run.databaseId).toBe(100);
  });

  it("refuses when no dry run ever ran", () => {
    const verdict = evaluate({ runs: [] });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain("no release dry run has ever run");
  });

  it("refuses a green dry run that predates the last release change (R-01)", () => {
    const verdict = evaluate({ runs: [dryRun({ headSha: STALE })] });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain("is older than aaaaaaaaa");
    expect(verdict.problems[0]).toContain("100");
  });

  it("lets the newest fresh run decide: a later red one outranks an earlier green one", () => {
    const verdict = evaluate({
      runs: [
        dryRun({ databaseId: 100, createdAt: "2026-12-11T06:00:00Z" }),
        dryRun({ databaseId: 101, createdAt: "2026-12-11T09:00:00Z", conclusion: "failure" }),
      ],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain("release dry run 101 concluded 'failure'");
  });

  it("ignores a newer run on a stale commit when a fresh green one exists", () => {
    const verdict = evaluate({
      runs: [
        dryRun({ databaseId: 100 }),
        dryRun({
          databaseId: 102,
          createdAt: "2026-12-11T10:00:00Z",
          headSha: STALE,
          conclusion: "failure",
        }),
      ],
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.run.databaseId).toBe(100);
  });

  it("refuses a dry run that is still running", () => {
    const verdict = evaluate({ runs: [dryRun({ status: "in_progress", conclusion: "" })] });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain("is still in_progress");
  });

  it.each(DRY_RUN_JOBS)("refuses when '%s' was skipped: a skip proves nothing", (name) => {
    const jobs = greenJobs().map((j) => (j.name === name ? { ...j, conclusion: "skipped" } : j));
    const verdict = evaluate({ jobsOf: () => jobs });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual([`'${name}' concluded 'skipped' in release dry run 100`]);
  });

  it.each(DRY_RUN_SMOKES)("refuses when '%s' is missing or has a red leg", (name) => {
    const without = greenJobs().filter((j) => !j.name.startsWith(name));
    expect(evaluate({ jobsOf: () => without }).problems).toEqual([
      `release dry run 100 has no '${name}' job`,
    ]);
    const red = [...greenJobs(), { name: `${name} / second leg`, conclusion: "failure" }];
    expect(evaluate({ jobsOf: () => red }).problems).toEqual([
      `'${name} / second leg' concluded 'failure' in release dry run 100`,
    ]);
  });

  it("requires five dry-run smokes, not the tag-only ones of the same platform", () => {
    expect(DRY_RUN_SMOKES).toHaveLength(5);
    expect(DRY_RUN_SMOKES.every((name) => name.endsWith("(dry run)"))).toBe(true);
  });

  it("refuses when an updater secret or the channel variable changed after the run", () => {
    const verdict = evaluate({
      settings: [
        { kind: "secret", name: "TAURI_SIGNING_PRIVATE_KEY", updatedAt: "2026-12-11T07:00:00Z" },
        { kind: "variable", name: "TERMIHUB_STABLE_RELEASE", updatedAt: "2026-12-01T00:00:00Z" },
      ],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toHaveLength(1);
    expect(verdict.problems[0]).toContain("the secret TAURI_SIGNING_PRIVATE_KEY changed");
  });

  it("treats every run as fresh when nothing ever touched the release paths", () => {
    expect(evaluate({ lastTouch: "", contains: () => false }).ok).toBe(true);
  });
});

describe("evaluateLane", () => {
  const [nightly, rehearsal] = LANES;
  const laneRun = (overrides = {}) => ({
    databaseId: 7,
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
    createdAt: "2026-12-11T05:05:00Z",
    url: "https://x/7",
    ...overrides,
  });

  it("names the two lanes the cut depends on", () => {
    expect(LANES.map((l) => l.file)).toEqual(["system-integration.yml", "update-rehearsal.yml"]);
  });

  it("accepts a recent green run", () => {
    expect(evaluateLane([laneRun()], nightly, NOW).ok).toBe(true);
    expect(evaluateLane([laneRun({ event: "push" })], rehearsal, NOW).ok).toBe(true);
  });

  it("refuses a red newest run (R-02)", () => {
    const verdict = evaluateLane(
      [
        laneRun({ databaseId: 8, conclusion: "failure" }),
        laneRun({ createdAt: "2026-12-10T05:05:00Z" }),
      ],
      nightly,
      NOW
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.problem).toContain("run 8 concluded 'failure'");
  });

  it("nightly: an unfinished run does not hide or replace the last finished one", () => {
    const running = laneRun({ databaseId: 9, status: "in_progress", conclusion: "" });
    const earlier = { createdAt: "2026-12-10T05:05:00Z" };
    expect(evaluateLane([running, laneRun(earlier)], nightly, NOW).ok).toBe(true);
    const red = laneRun({ ...earlier, conclusion: "failure" });
    expect(evaluateLane([running, red], nightly, NOW).ok).toBe(false);
  });

  it("rehearsal: an unfinished newest run refuses, whatever came before", () => {
    const running = laneRun({ databaseId: 9, status: "queued", conclusion: "", event: "push" });
    const verdict = evaluateLane(
      [running, laneRun({ createdAt: "2026-12-10T05:05:00Z" })],
      rehearsal,
      NOW
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.problem).toContain("run 9 is still queued");
  });

  it("refuses evidence that is too old", () => {
    const verdict = evaluateLane([laneRun({ createdAt: "2026-12-08T05:05:00Z" })], nightly, NOW);
    expect(verdict.ok).toBe(false);
    expect(verdict.problem).toContain("older than 48 h");
    // The weekly rehearsal gets eight days.
    expect(evaluateLane([laneRun({ createdAt: "2026-12-04T05:05:00Z" })], rehearsal, NOW).ok).toBe(
      true
    );
    expect(evaluateLane([laneRun({ createdAt: "2026-12-02T05:05:00Z" })], rehearsal, NOW).ok).toBe(
      false
    );
  });

  it("refuses when no run matches: a scheduled run on main is not develop's nightly", () => {
    expect(evaluateLane([laneRun({ event: "schedule" })], nightly, NOW).ok).toBe(false);
    expect(evaluateLane([], rehearsal, NOW).problem).toContain("no finished run found");
  });
});

describe("checkReadiness (fake gh and git)", () => {
  function io({ release, nightly, rehearsal, jobs = greenJobs(), secrets = "[]", failSecrets }) {
    const calls = [];
    const gh = (args) => {
      calls.push(args.join(" "));
      const wf = args[args.indexOf("--workflow") + 1];
      if (args[0] === "run" && args[1] === "list") {
        return JSON.stringify(
          {
            "release.yml": release,
            "system-integration.yml": nightly,
            "update-rehearsal.yml": rehearsal,
          }[wf]
        );
      }
      if (args[0] === "run" && args[1] === "view") return JSON.stringify(jobs);
      if (args[0] === "secret") {
        if (failSecrets) throw new Error("HTTP 403: Resource not accessible");
        return secrets;
      }
      if (args[0] === "variable") return "[]";
      throw new Error(`unexpected gh ${args.join(" ")}`);
    };
    const git = (args) => {
      if (args[0] === "log") return `${TOUCH}\n`;
      if (args[0] === "merge-base") {
        if (args[3] !== FRESH) throw new Error("not an ancestor");
        return "";
      }
      throw new Error(`unexpected git ${args.join(" ")}`);
    };
    return { gh, git, now: NOW, calls };
  }
  const green = {
    release: [dryRun()],
    nightly: [
      {
        databaseId: 7,
        status: "completed",
        conclusion: "success",
        event: "workflow_dispatch",
        createdAt: "2026-12-11T05:05:00Z",
      },
    ],
    rehearsal: [
      {
        databaseId: 8,
        status: "completed",
        conclusion: "success",
        event: "push",
        createdAt: "2026-12-10T20:00:00Z",
      },
    ],
  };

  it("is ready when the dry run and both lanes are green, and only reads", () => {
    const fake = io(green);
    const result = checkReadiness(fake);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.lines).toHaveLength(3);
    // Read-only: nothing but list/view.
    expect(fake.calls.every((c) => /^(run list|run view|secret list|variable list) /.test(c))).toBe(
      true
    );
    expect(fake.calls[0]).toContain(
      "--workflow release.yml --branch develop --event workflow_dispatch"
    );
  });

  it("reports every unmet condition at once, each with its fix", () => {
    const result = checkReadiness(
      io({
        release: [dryRun({ headSha: STALE })],
        nightly: [{ ...green.nightly[0], conclusion: "failure" }],
        rehearsal: [],
      })
    );
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(3);
    expect(result.failures[0].fix[0]).toBe(`fix: ${DRY_RUN_COMMAND}`);
    expect(result.failures[1].problem).toContain("nightly System Integration on develop");
    expect(result.failures[2].fix[0]).toContain(
      "gh workflow run update-rehearsal.yml --ref develop"
    );
  });

  it("refuses when a signing secret is newer than the dry run", () => {
    const secrets = JSON.stringify([
      { name: "TAURI_SIGNING_PRIVATE_KEY_PASSWORD", updatedAt: "2026-12-11T08:00:00Z" },
      { name: "UNRELATED", updatedAt: "2026-12-11T08:00:00Z" },
    ]);
    const result = checkReadiness(io({ ...green, secrets }));
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].problem).toContain("TAURI_SIGNING_PRIVATE_KEY_PASSWORD changed");
  });

  it("says NOT CHECKED, instead of passing silently, when secrets cannot be listed", () => {
    const result = checkReadiness(io({ ...green, failSecrets: true }));
    expect(result.ok).toBe(true);
    expect(result.lines.join("\n")).toMatch(/could not list secrets .*HTTP 403.*NOT CHECKED/);
  });
});
