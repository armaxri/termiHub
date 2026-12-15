import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  CATCH_UP_HOURS,
  HEARTBEAT_HOURS,
  LANES,
  cronsOf,
  extractOnBlock,
  globToRegExp,
  hasDefaultBranchOnlyTrigger,
  matchingPaths,
  normalizedBody,
  normalizedOnBlock,
  triggersOf,
} from "./scheduled-lanes.mjs";

const WORKFLOW = [
  "name: Example",
  "",
  "# a top-level comment does not end the block",
  "on:",
  "  schedule:",
  "    # nightly",
  "    - cron: '17 3 * * *' # off the hour",
  '    - cron: "5 5 * * 3"',
  "  workflow_dispatch:",
  "    inputs:",
  "      branch:",
  "        type: choice",
  "  push:",
  "    branches: [develop]",
  "",
  "concurrency:",
  "  group: x",
  "",
  "jobs:",
  "  a:",
  "    runs-on: ubuntu-latest",
].join("\n");

describe("extractOnBlock", () => {
  it("returns the on: block up to the next top-level key", () => {
    const block = extractOnBlock(WORKFLOW);
    expect(block[0]).toBe("on:");
    expect(block.at(-2)).toBe("    branches: [develop]");
    expect(block.join("\n")).not.toContain("concurrency");
  });

  it("accepts a quoted on key", () => {
    expect(extractOnBlock('"on":\n  push:\njobs:\n')).toEqual(['"on":', "  push:"]);
  });

  it("returns null without an on: block", () => {
    expect(extractOnBlock("name: x\njobs:\n  a: {}\n")).toBeNull();
  });
});

describe("triggersOf", () => {
  it("lists the first-level trigger keys", () => {
    expect(triggersOf(WORKFLOW)).toEqual(["schedule", "workflow_dispatch", "push"]);
  });

  it("handles the inline list and scalar forms", () => {
    expect(triggersOf("on: [push, workflow_run]\njobs: {}\n")).toEqual(["push", "workflow_run"]);
    expect(triggersOf("on: push\njobs: {}\n")).toEqual(["push"]);
  });

  it("is empty without an on: block", () => {
    expect(triggersOf("name: x\n")).toEqual([]);
  });
});

describe("cronsOf", () => {
  it("reads single- and double-quoted crons, ignoring trailing comments", () => {
    expect(cronsOf(WORKFLOW)).toEqual(["17 3 * * *", "5 5 * * 3"]);
  });
});

describe("normalizedOnBlock", () => {
  it("ignores comments, blank lines and trailing whitespace", () => {
    const commented = WORKFLOW.replace("  push:", "  # why we push\n\n  push:   ").replace(
      "# off the hour",
      "# a different comment"
    );
    expect(normalizedOnBlock(commented)).toBe(normalizedOnBlock(WORKFLOW));
  });

  it("detects a changed trigger", () => {
    const changed = WORKFLOW.replace("'17 3 * * *'", "'17 4 * * *'");
    expect(normalizedOnBlock(changed)).not.toBe(normalizedOnBlock(WORKFLOW));
  });

  it("keeps a # inside quotes", () => {
    expect(normalizedOnBlock('on:\n  push:\n    paths: ["a#b"]\n')).toContain('"a#b"');
  });
});

describe("normalizedBody", () => {
  it("drops the on: block, comments and blank lines", () => {
    const body = normalizedBody(WORKFLOW);
    expect(body).not.toMatch(/cron|workflow_dispatch/);
    expect(body).toBe(
      [
        "name: Example",
        "concurrency:",
        "  group: x",
        "jobs:",
        "  a:",
        "    runs-on: ubuntu-latest",
      ].join("\n")
    );
  });

  it("ignores a trigger change but detects a job change", () => {
    const triggers = WORKFLOW.replace("'17 3 * * *'", "'17 4 * * *'");
    expect(normalizedBody(triggers)).toBe(normalizedBody(WORKFLOW));
    const jobs = WORKFLOW.replace("ubuntu-latest", "windows-latest");
    expect(normalizedBody(jobs)).not.toBe(normalizedBody(WORKFLOW));
  });

  it("returns the whole file without an on: block", () => {
    expect(normalizedBody("jobs:\n  a: {} # x\n")).toBe("jobs:\n  a: {}");
  });
});

describe("hasDefaultBranchOnlyTrigger", () => {
  it("is true for schedule and workflow_run", () => {
    expect(hasDefaultBranchOnlyTrigger(WORKFLOW)).toBe(true);
    expect(
      hasDefaultBranchOnlyTrigger("on:\n  workflow_run:\n    workflows: [CI]\njobs: {}\n")
    ).toBe(true);
  });

  it("is false for push/PR/dispatch only", () => {
    expect(hasDefaultBranchOnlyTrigger("on:\n  push:\n  workflow_dispatch:\njobs: {}\n")).toBe(
      false
    );
  });
});

describe("LANES", () => {
  it("has unique files and known cadences", () => {
    const files = LANES.map((l) => l.file);
    expect(new Set(files).size).toBe(files.length);
    for (const lane of LANES) {
      expect(HEARTBEAT_HOURS[lane.cadence]).toBeGreaterThan(0);
      expect(lane.sources.length).toBeGreaterThan(0);
    }
  });

  it("dispatches the main-resident lanes so develop's nightly runs develop's YAML (#4449)", () => {
    const si = LANES.find((l) => l.file === "system-integration.yml");
    const fx = LANES.find((l) => l.file === "integration-fixtures.yml");
    for (const lane of [si, fx]) {
      expect(lane.dispatch).toBe(true);
      expect(lane.ownSchedule).toBe(false);
      // A scheduled run executes main's YAML, so it must not count for develop.
      expect(lane.sources).toEqual([{ event: "workflow_dispatch", branch: "develop" }]);
    }
    expect(si.inputs).toEqual({ branch: "develop" });
    expect(si.cron).toBe("5 5 * * *");
    expect(fx.cron).toBe("41 3 * * *");
  });

  it("dispatches every lane, so develop is never graded with main's YAML (#4847)", () => {
    for (const lane of LANES) {
      expect(lane.dispatch, lane.file).toBe(true);
      expect(lane.ownSchedule, lane.file).toBe(false);
      // Scheduled runs execute main's YAML (and grade main), so they never count.
      expect(
        lane.sources.every((s) => s.branch === "develop"),
        lane.file
      ).toBe(true);
    }
  });

  it("keeps the catch-up window inside the heartbeat window", () => {
    for (const cadence of Object.keys(HEARTBEAT_HOURS)) {
      expect(CATCH_UP_HOURS[cadence]).toBeLessThan(HEARTBEAT_HOURS[cadence]);
    }
  });
});

describe("globToRegExp / matchingPaths (#7308)", () => {
  it("keeps * and ? inside one path segment", () => {
    const re = globToRegExp(".github/workflows/release*.yml");
    expect(re.test(".github/workflows/release.yml")).toBe(true);
    expect(re.test(".github/workflows/release-macos-smoke.yml")).toBe(true);
    expect(re.test(".github/workflows/release/x.yml")).toBe(false);
    expect(re.test(".github/workflows/prerelease.yml")).toBe(false);
    expect(globToRegExp("a?.json").test("ab.json")).toBe(true);
    expect(globToRegExp("a?.json").test("a/.json")).toBe(false);
  });

  it("lets ** cross segments, including none", () => {
    const re = globToRegExp("app/src/**/x.ts");
    expect(re.test("app/src/x.ts")).toBe(true);
    expect(re.test("app/src/a/b/x.ts")).toBe(true);
    expect(globToRegExp("docs/**").test("docs/a/b.md")).toBe(true);
  });

  it("matches dots literally", () => {
    expect(globToRegExp("tauri.conf.json").test("tauriXconfXjson")).toBe(false);
  });

  it("lists the changed files that match any glob", () => {
    expect(
      matchingPaths(
        ["app/src-tauri/tauri*.conf.json", "scripts/internal/release-*"],
        [
          "app/src-tauri/tauri.conf.json",
          "app/src-tauri/tauri.windows.conf.json",
          "app/src-tauri/src/lib.rs",
          "scripts/internal/release-check.sh",
          "scripts/internal/update-rehearsal.sh",
        ]
      )
    ).toEqual([
      "app/src-tauri/tauri.conf.json",
      "app/src-tauri/tauri.windows.conf.json",
      "scripts/internal/release-check.sh",
    ]);
  });
});

// The updater rehearsal and the release dry run were dark lanes: nothing
// scheduled them and nothing watched them (#7308).
describe("update rehearsal + release dry run lanes (#7308)", () => {
  const rehearsal = LANES.find((l) => l.file === "update-rehearsal.yml");
  const release = LANES.find((l) => l.file === "release.yml");

  it("watches both weekly (Free-plan CI budget) and dispatches them on develop", () => {
    for (const lane of [rehearsal, release]) {
      expect(lane, "registered").toBeDefined();
      expect(lane.cadence).toBe("weekly");
      expect(lane.dispatch).toBe(true);
      expect(lane.cron).toMatch(/^\d+ \d+ \* \* \d$/);
    }
  });

  it("counts the rehearsal's own path-filtered develop pushes", () => {
    expect(rehearsal.sources).toEqual([
      { event: "workflow_dispatch", branch: "develop" },
      { event: "push", branch: "develop" },
    ]);
  });

  it("dispatches the release workflow only as a dry run, never counting a tag", () => {
    expect(release.inputs).toEqual({ dry_run: "true" });
    expect(release.sources).toEqual([{ event: "workflow_dispatch", branch: "develop" }]);
  });

  it("re-runs the dry run when the release path changes", () => {
    expect(
      matchingPaths(release.dispatchPaths, [
        ".github/workflows/release.yml",
        ".github/workflows/release-windows-smoke.yml",
        "app/src-tauri/tauri.conf.json",
        "app/src-tauri/tauri.updater.conf.json",
        "scripts/internal/release-assets.mjs",
        "app/src/App.tsx",
      ])
    ).toHaveLength(5);
  });
});

// The daily linux-arm64 core + agent tests (#5178) ride the daily
// system-integration lane: it is dispatched every day and the heartbeat watches
// it, so the job must run on every run of the lane, not only on the weekly
// arm64 days.
describe("daily linux-arm64 core + agent tests (#5178)", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const text = readFileSync(path.join(root, ".github/workflows/system-integration.yml"), "utf8");
  const start = text.indexOf("\n  arm64-core-agent-tests:\n");
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  const job = next === -1 ? rest : rest.slice(0, next + 1);

  it("is a job of the daily system-integration lane", () => {
    expect(start).toBeGreaterThan(-1);
    const lane = LANES.find((l) => l.file === "system-integration.yml");
    expect(lane.cadence).toBe("daily");
  });

  it("runs core and agent tests natively on the linux-arm64 runner", () => {
    expect(job).toMatch(/^ {4}runs-on: ubuntu-24\.04-arm\s*$/m);
    expect(job).toMatch(/cargo test\b.*-p termihub-core -p termihub-agent/);
  });

  it("is not tied to the weekly arm64 runner list or the harness switch", () => {
    expect(job).not.toMatch(/outputs\.oses/);
    expect(job).not.toMatch(/outputs\.harness/);
    expect(job).toMatch(/^ {4}if: github\.event\.inputs\.arm64 != 'never'\s*$/m);
  });
});
