import { describe, it, expect } from "vitest";
import {
  classifyFailure,
  describeFailure,
  dispatchArgs,
  fetchLaneRuns,
  fmtAge,
  laneStatus,
  ownScheduleLive,
  pathCompareBase,
  pathHits,
  planDispatch,
  redStreak,
  renderRedSections,
  renderTable,
  runCounts,
  parseArgs,
  runQueries,
} from "./scheduled-lanes-heartbeat.mjs";
import { LANES } from "./scheduled-lanes.mjs";

const NOW = new Date("2026-10-09T12:00:00Z");
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toISOString();

const daily = (over = {}) => ({
  file: "nightly.yml",
  cadence: "daily",
  cron: "17 3 * * *",
  dispatch: true,
  sources: [{ event: "schedule" }, { event: "workflow_dispatch", branch: "develop" }],
  ...over,
});

let nextId = 1;
const run = (event, head_branch, h, conclusion = "success") => ({
  id: nextId++,
  event,
  head_branch,
  created_at: hoursAgo(h),
  conclusion,
  status: conclusion ? "completed" : "in_progress",
});

describe("runCounts", () => {
  it("matches a source by event and, when given, head branch", () => {
    const lane = daily();
    expect(runCounts(lane, run("schedule", "main", 1))).toBe(true);
    expect(runCounts(lane, run("workflow_dispatch", "develop", 1))).toBe(true);
    expect(runCounts(lane, run("workflow_dispatch", "dev2/probe", 1))).toBe(false);
    expect(runCounts(lane, run("pull_request", "develop", 1))).toBe(false);
  });
});

describe("runQueries", () => {
  const base = "repos/o/r/actions/workflows/nightly.yml/runs";

  it("asks for each source by its event", () => {
    expect(runQueries("o/r", daily())).toEqual([
      `${base}?event=schedule&per_page=20`,
      `${base}?branch=develop&event=workflow_dispatch&per_page=50`,
    ]);
  });

  it("filters a dispatch-only lane by event, so push runs cannot crowd it out", () => {
    const dispatchOnly = daily({ sources: [{ event: "workflow_dispatch", branch: "develop" }] });
    expect(runQueries("o/r", dispatchOnly)).toEqual([
      `${base}?branch=develop&event=workflow_dispatch&per_page=50`,
    ]);
  });

  it("lists pushes and dispatches apart for a lane that counts both", () => {
    const both = daily({
      sources: [
        { event: "workflow_dispatch", branch: "develop" },
        { event: "push", branch: "develop" },
      ],
    });
    expect(runQueries("o/r", both)).toEqual([
      `${base}?branch=develop&event=workflow_dispatch&per_page=50`,
      `${base}?branch=develop&event=push&per_page=50`,
    ]);
  });
});

describe("fetchLaneRuns with 50 newer push runs", () => {
  it("still sees the green dispatch behind them", () => {
    const lane = daily({ sources: [{ event: "workflow_dispatch", branch: "develop" }] });
    const pushes = Array.from({ length: 50 }, (_, i) => run("push", "develop", i * 0.5));
    const dispatch = run("workflow_dispatch", "develop", 30);
    // What GitHub answers: the newest 50 runs matching the query's filters.
    const api = (q) => {
      const all = [...pushes, dispatch];
      const event = /[?&]event=([a-z_]+)/.exec(q)?.[1];
      return { workflow_runs: all.filter((r) => !event || r.event === event).slice(0, 50) };
    };
    const { runs } = fetchLaneRuns("o/r", lane, api);
    expect(runs.map((r) => r.id)).toEqual([dispatch.id]);
    expect(laneStatus(lane, runs, NOW).heartbeatStale).toBe(false);
  });
});

describe("redStreak / renderRedSections (#7309)", () => {
  const withSha = (r, sha) => ({ ...r, head_sha: sha });
  const d = (h, conclusion, sha) =>
    withSha(run("workflow_dispatch", "develop", h, conclusion), sha);

  it("is null for a green or undecided lane", () => {
    expect(redStreak([])).toBeNull();
    expect(redStreak([d(1, "success", "a")])).toBeNull();
    expect(redStreak([d(1, null, "b"), d(2, "success", "a")])).toBeNull();
  });

  it("calls a failure after a green run newly red", () => {
    const red = redStreak([d(1, "failure", "bbb"), d(25, "success", "aaa")]);
    expect(red).toMatchObject({ kind: "new", streak: 1 });
    expect(red.lastGreen.head_sha).toBe("aaa");
    expect(red.firstRed.head_sha).toBe("bbb");
  });

  it("calls a longer streak still red, from its first red run", () => {
    const runs = [
      d(1, null, "eee"),
      d(2, "failure", "ddd"),
      d(20, "cancelled", "xxx"),
      d(26, "failure", "ccc"),
      d(50, "success", "aaa"),
      d(74, "failure", "000"),
    ];
    const red = redStreak(runs);
    expect(red).toMatchObject({ kind: "still", streak: 2 });
    expect(red.firstRed.head_sha).toBe("ccc");
    expect(red.lastGreen.head_sha).toBe("aaa");
  });

  it("is still red, with no range, when no listed run was green", () => {
    expect(redStreak([d(1, "failure", "b")])).toMatchObject({ kind: "still", lastGreen: null });
  });

  it("renders the two sections apart, each with its commit range", () => {
    const fresh = {
      lane: daily({ file: "fresh.yml" }),
      runs: [d(1, "failure", "bbbbbbbbbbbb"), d(25, "success", "aaaaaaaaaaaa")],
      failure: { kind: "broken", label: "lane broken", detail: "Job / Step" },
    };
    const old = {
      lane: daily({ file: "old.yml" }),
      runs: [d(1, "failure", "d"), d(25, "failure", "c")],
      failure: null,
    };
    const green = { lane: daily({ file: "green.yml" }), runs: [d(1, "success", "a")] };
    const text = renderRedSections("o/r", [fresh, old, green]).join("\n");
    const [newly, still] = text.split("### Still red");
    expect(newly).toContain("### Newly red");
    expect(newly).toContain("`fresh.yml` — lane broken at Job / Step");
    expect(newly).toContain("https://github.com/o/r/compare/aaaaaaaaaaaa...bbbbbbbbbbbb");
    expect(newly).not.toContain("old.yml");
    expect(still).toContain("`old.yml`, 2 red run(s) in a row since");
    expect(still).toContain("no green run among its listed runs");
    expect(text).not.toContain("green.yml");
  });

  it("says when the lane went red on the very commit that was green", () => {
    const row = { lane: daily(), runs: [d(1, "failure", "aaa"), d(25, "success", "aaa")] };
    expect(renderRedSections("o/r", [row]).join("\n")).toContain("not a code change");
  });

  it("says so when one of the sections is empty, and nothing when no lane is red", () => {
    const old = { lane: daily({ file: "old.yml" }), runs: [d(1, "failure", "d")] };
    expect(renderRedSections("o/r", [old]).join("\n")).toContain("Nothing turned red.");
    expect(renderRedSections("o/r", [{ lane: daily(), runs: [] }])).toEqual([]);
  });
});

describe("fetchLaneRuns", () => {
  it("merges, filters, de-duplicates and sorts newest first", () => {
    const shared = run("workflow_dispatch", "develop", 5);
    const pages = {
      branch: [run("push", "develop", 1), shared],
      schedule: [run("schedule", "main", 3), shared],
    };
    const api = (q) => ({ workflow_runs: q.includes("branch=") ? pages.branch : pages.schedule });
    const { registered, runs } = fetchLaneRuns("o/r", daily(), api);
    expect(registered).toBe(true);
    expect(runs.map((r) => r.event)).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("reports an unregistered workflow (404) without throwing", () => {
    expect(fetchLaneRuns("o/r", daily(), () => null)).toEqual({ registered: false, runs: [] });
  });
});

describe("laneStatus", () => {
  it("is fresh with a recent success", () => {
    const s = laneStatus(daily(), [run("schedule", "main", 10)], NOW);
    expect(s.heartbeatStale).toBe(false);
    expect(s.catchUpDue).toBe(false);
  });

  it("is stale past 36 h for a daily lane, measured from the newest SUCCESS", () => {
    const runs = [run("schedule", "main", 2, "failure"), run("schedule", "main", 40)];
    const s = laneStatus(daily(), runs, NOW);
    expect(s.heartbeatStale).toBe(true);
    // A recent red run still counts as fresh for catch-up: no re-dispatch storm.
    expect(s.catchUpDue).toBe(false);
  });

  it("is stale and due when the lane never ran", () => {
    const s = laneStatus(daily(), [], NOW);
    expect(s).toMatchObject({ heartbeatStale: true, catchUpDue: true, newest: null });
  });

  it("uses the weekly windows for a weekly lane", () => {
    const weekly = daily({ cadence: "weekly" });
    expect(laneStatus(weekly, [run("schedule", "main", 6 * 24)], NOW).heartbeatStale).toBe(false);
    expect(laneStatus(weekly, [run("schedule", "main", 9 * 24)], NOW).heartbeatStale).toBe(true);
    expect(laneStatus(weekly, [run("schedule", "main", 7 * 24 + 5)], NOW).catchUpDue).toBe(true);
  });

  it("counts an in-progress run as fresh for catch-up", () => {
    const s = laneStatus(daily(), [run("workflow_dispatch", "develop", 0.1, null)], NOW);
    expect(s.catchUpDue).toBe(false);
    expect(s.heartbeatStale).toBe(true);
  });
});

describe("ownScheduleLive", () => {
  const onMain = "on:\n  schedule:\n    - cron: '1 1 * * *'\njobs: {}\n";
  it("is true when main has the file with a schedule", () => {
    expect(ownScheduleLive(daily(), () => onMain)).toBe(true);
  });
  it("is false when main lacks the file or its schedule", () => {
    expect(ownScheduleLive(daily(), () => null)).toBe(false);
    expect(ownScheduleLive(daily(), () => "on:\n  push:\njobs: {}\n")).toBe(false);
  });
  it("is false when the lane opts out (only a dispatched run counts)", () => {
    expect(ownScheduleLive(daily({ ownSchedule: false }), () => onMain)).toBe(false);
  });
});

describe("planDispatch", () => {
  const row = (lane, h, ownLive = false) => ({
    lane,
    registered: true,
    ownLive,
    status: laneStatus(lane, h === null ? [] : [run("schedule", "main", h)], NOW),
  });

  it("dispatches nothing without a mode", () => {
    expect(planDispatch({ mode: null }, [row(daily(), null)])).toEqual([]);
  });

  it("stale mode dispatches only lanes past the catch-up window", () => {
    const a = daily({ file: "a.yml" });
    const b = daily({ file: "b.yml" });
    const c = daily({ file: "c.yml" });
    const plan = planDispatch({ mode: "stale" }, [row(a, 30), row(b, 5), row(c, null)]);
    expect(plan.map((p) => p.lane.file)).toEqual(["a.yml", "c.yml"]);
    expect(plan[1].reason).toBe("catch-up: no develop run yet");
  });

  it("cron mode dispatches the cron's lanes regardless of age", () => {
    const a = daily({ file: "a.yml" });
    const b = daily({ file: "b.yml", cron: "0 4 * * *" });
    const plan = planDispatch({ mode: "cron", cron: "17 3 * * *" }, [row(a, 1), row(b, 50)]);
    expect(plan.map((p) => p.lane.file)).toEqual(["a.yml"]);
  });

  it("never dispatches a watched-only lane or one whose own schedule is live", () => {
    const watched = daily({ file: "w.yml", dispatch: false, cron: null });
    const live = daily({ file: "l.yml" });
    expect(planDispatch({ mode: "stale" }, [row(watched, null), row(live, null, true)])).toEqual(
      []
    );
    expect(planDispatch({ mode: "cron", cron: "17 3 * * *" }, [row(live, 50, true)])).toEqual([]);
  });
});

describe("dispatchArgs", () => {
  it("dispatches on develop with the lane's inputs", () => {
    expect(dispatchArgs("o/r", daily({ inputs: { branch: "develop" } }))).toEqual([
      "workflow",
      "run",
      "nightly.yml",
      "--repo",
      "o/r",
      "--ref",
      "develop",
      "-f",
      "branch=develop",
    ]);
  });
});

describe("fmtAge / renderTable", () => {
  it("formats hours and days", () => {
    expect(fmtAge(null)).toBe("never");
    expect(fmtAge(5)).toBe("5.0h");
    expect(fmtAge(72)).toBe("3.0d");
  });

  it("renders a row per lane with the heartbeat verdict", () => {
    const lane = daily();
    const table = renderTable(
      [
        { lane, registered: true, ownLive: false, status: laneStatus(lane, [], NOW) },
        {
          lane: daily({ file: "w.yml", dispatch: false, cron: null }),
          registered: false,
          ownLive: false,
          status: laneStatus(lane, [], NOW),
        },
      ],
      new Set(["nightly.yml"])
    );
    expect(table).toContain(
      "| `nightly.yml` | daily | none | never | STALE (> 36.0h) — dispatched now |"
    );
    expect(table).toContain("none (workflow not registered)");
    expect(table).toContain("own schedule (main)");
  });
});

describe("classifyFailure (#5159)", () => {
  const lane = daily({ gateSteps: { "Coverage ratchet": "ratchet drop" } });
  const job = (steps) => ({
    name: "Unified Coverage (ratchet)",
    conclusion: steps.some(([, c]) => c === "failure") ? "failure" : "success",
    steps: steps.map(([name, conclusion]) => ({ name, conclusion })),
  });

  it("calls a failure in a gate step a ratchet drop", () => {
    const f = classifyFailure(lane, [
      job([
        ["Run unified coverage", "success"],
        ["Coverage ratchet", "failure"],
      ]),
    ]);
    expect(f.kind).toBe("gate");
    expect(describeFailure(f)).toBe("ratchet drop (Unified Coverage (ratchet) / Coverage ratchet)");
  });

  it("calls any other failed step a broken lane, naming it", () => {
    const f = classifyFailure(lane, [
      job([
        ["Run unified coverage", "failure"],
        ["Coverage ratchet", "skipped"],
      ]),
    ]);
    expect(f.kind).toBe("broken");
    expect(describeFailure(f)).toBe(
      "lane broken at Unified Coverage (ratchet) / Run unified coverage"
    );
  });

  // coverage.yml's Windows job (#5160) shares the gate step's name; the job
  // name tells which platform's baseline dropped.
  it("names the platform job of a Windows-only ratchet drop", () => {
    const windows = (steps) => ({ ...job(steps), name: "Unified Coverage (Windows)" });
    const f = classifyFailure(lane, [
      job([["Coverage ratchet", "success"]]),
      windows([["Coverage ratchet", "failure"]]),
    ]);
    expect(f.kind).toBe("gate");
    expect(describeFailure(f)).toBe("ratchet drop (Unified Coverage (Windows) / Coverage ratchet)");
  });

  it("calls a drop on one platform and a broken run on the other a broken lane", () => {
    const windows = (steps) => ({ ...job(steps), name: "Unified Coverage (Windows)" });
    const f = classifyFailure(lane, [
      job([["Coverage ratchet", "failure"]]),
      windows([["Run unified coverage", "failure"]]),
    ]);
    expect(f.kind).toBe("broken");
    expect(f.detail).toBe("Unified Coverage (Windows) / Run unified coverage");
  });

  it("is a broken lane when the lane has no gate steps or nothing failed", () => {
    const failed = [job([["Coverage ratchet", "failure"]])];
    expect(classifyFailure(daily(), failed).kind).toBe("broken");
    expect(classifyFailure(lane, []).detail).toBe("no failed job recorded");
  });

  it("shows the cause in the heartbeat table", () => {
    const runs = [run("workflow_dispatch", "develop", 2, "failure")];
    const failure = classifyFailure(lane, [job([["Coverage ratchet", "failure"]])]);
    const table = renderTable(
      [{ lane, registered: true, ownLive: false, status: laneStatus(lane, runs, NOW), failure }],
      new Set()
    );
    expect(table).toContain("(failure, workflow_dispatch) — ratchet drop (");
  });
});

describe("dispatchPaths (#7308)", () => {
  const lane = daily({
    file: "release.yml",
    cadence: "weekly",
    dispatchPaths: ["app/src-tauri/tauri*.conf.json"],
  });
  const done = { ...run("workflow_dispatch", "develop", 30), head_sha: "abc" };
  const busy = { ...run("workflow_dispatch", "develop", 1, null), head_sha: "def" };

  it("compares from the head of the newest finished develop run", () => {
    expect(pathCompareBase(lane, laneStatus(lane, [done], NOW))).toBe("abc");
  });

  it("compares nothing while a run is in flight, without a run, or without paths", () => {
    expect(pathCompareBase(lane, laneStatus(lane, [busy, done], NOW))).toBeNull();
    expect(pathCompareBase(lane, laneStatus(lane, [], NOW))).toBeNull();
    const plain = daily();
    expect(pathCompareBase(plain, laneStatus(plain, [done], NOW))).toBeNull();
  });

  it("lists the matching changed files, or all of a possibly truncated compare", () => {
    expect(pathHits(lane, ["app/src-tauri/tauri.conf.json", "app/src/App.tsx"])).toEqual([
      "app/src-tauri/tauri.conf.json",
    ]);
    expect(pathHits(lane, ["app/src/App.tsx"])).toEqual([]);
    expect(pathHits(lane, [])).toEqual([]);
    const many = Array.from({ length: 300 }, (_, i) => `src/f${i}.ts`);
    expect(pathHits(lane, many)).toEqual(["300+ changed files"]);
  });

  it("stale mode dispatches a fresh lane whose paths changed, and only then", () => {
    const status = laneStatus(lane, [done], NOW);
    expect(status.catchUpDue).toBe(false);
    const hit = { lane, registered: true, ownLive: false, status, pathHits: ["a", "b", "c", "d"] };
    const plan = planDispatch({ mode: "stale" }, [hit]);
    expect(plan).toEqual([{ lane, reason: "changed since its newest run: a, b, c and 1 more" }]);
    expect(planDispatch({ mode: "stale" }, [{ ...hit, pathHits: [] }])).toEqual([]);
    // A cron run dispatches by cron only.
    expect(planDispatch({ mode: "cron", cron: "0 0 * * *" }, [hit])).toEqual([]);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  it("defaults to --check", () => {
    expect(parseArgs([])).toMatchObject({ check: true, mode: null, dryRun: false });
  });

  it("keeps the last dispatch mode and supports =value and repeats", () => {
    const cron = LANES.find((l) => l.cron).cron;
    expect(parseArgs(["--dispatch-cron", cron, "--dispatch-stale"])).toMatchObject({
      mode: "stale",
      check: false,
    });
    expect(parseArgs(["--dispatch-stale", `--dispatch-cron=${cron}`])).toMatchObject({
      mode: "cron",
      cron,
    });
    expect(parseArgs(["--now", "a", "--now", "b", "--dry-run"])).toMatchObject({
      now: "b",
      dryRun: true,
    });
  });

  it("keeps its wording for unknown flags, positionals, missing values and crons", () => {
    expect(() => parseArgs(["--nope"])).toThrow("unknown argument: --nope");
    expect(() => parseArgs(["stray"])).toThrow("unknown argument: stray");
    expect(() => parseArgs(["--repo"])).toThrow("--repo needs a value");
    expect(() => parseArgs(["--dispatch-cron", "1 2 3 4 5"])).toThrow(
      'no lane uses the cron "1 2 3 4 5"'
    );
  });
});
