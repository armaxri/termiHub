#!/usr/bin/env node
// Entry conditions for a release cut (#7311, audit 2026-12 R-01 / R-02).
//
// `release-cut.sh prepare` runs this before it changes anything. It refuses the
// cut unless three things hold on develop:
//
//   1. A green release DRY RUN (release.yml dispatched on develop; a dispatch is
//      always a dry run) that is FRESH: its commit contains the last commit that
//      touched what the dry run grades (DRY_RUN_PATHS: the release workflows,
//      the Tauri bundle configs incl. the updater public key, the release and
//      updater scripts incl. the stable-channel rule), and it started after the
//      updater signing secrets and the TERMIHUB_STABLE_RELEASE variable last
//      changed. In it, Sign Updater Bundles, Updater Manifest, Check Release
//      Assets and the five dry-run install smokes must have concluded `success`
//      (a skipped job is not proof). Without this the publishing half of
//      release.yml would meet a new signing path for the first time on the real,
//      irreversible tag.
//   2. The newest finished nightly System Integration run on develop is green
//      and recent. The Release Candidate the gate reads runs the same lanes, so
//      a red nightly means `gate` would stall hours later on a commit that is
//      already merged into main.
//   3. The newest Update Rehearsal run on develop is green and recent: the only
//      end-to-end proof of the in-app updater.
//
// Read-only: it lists runs, jobs, secret names and variable names with `gh` and
// reads git history. It never dispatches, pushes or changes a setting.
//
// Usage: node scripts/internal/release-cut-readiness.mjs
// Exit codes: 0 ready, 1 not ready (each reason on stderr with its fix),
// 2 usage / gh / git error.
// Test knob: RELEASE_CUT_NOW (ISO time used as "now").
// The pure helpers are exported for release-cut-readiness.test.mjs.

import { execFileSync } from "node:child_process";
import { isMainModule } from "./is-main-module.mjs";

/**
 * Git pathspecs of what a release dry run grades. A commit touching one of
 * them makes every older dry run stale. The cut driver itself and the unit
 * tests are not part of what the Release workflow runs.
 */
export const DRY_RUN_PATHS = [
  ".github/workflows/release*.yml",
  "src-tauri/tauri*.conf.json",
  "scripts/internal/release-*",
  "scripts/internal/updater-*",
  ":(exclude)scripts/internal/release-cut*",
  ":(exclude)scripts/internal/*.test.mjs",
];

/** Dry-run jobs that must conclude `success` (exact job names in release.yml). */
export const DRY_RUN_JOBS = ["Sign Updater Bundles", "Updater Manifest", "Check Release Assets"];

/**
 * The five dry-run install smokes. Each calls a reusable workflow, so its jobs
 * are reported as "<name> / <inner job>": every job under the name must be
 * green, and there must be at least one.
 */
export const DRY_RUN_SMOKES = [
  "Install smoke - Linux x64 (dry run)",
  "Install smoke - Linux arm64 (dry run)",
  "Install smoke - macOS (dry run)",
  "Install smoke - Windows x64 (dry run)",
  "Install smoke - Windows arm64 agent (dry run)",
];

/** Secrets whose change makes an older dry run stale (the updater signing key). */
export const DRY_RUN_SECRETS = ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"];

/** Variables whose change makes an older dry run stale (the release channel). */
export const DRY_RUN_VARIABLES = ["TERMIHUB_STABLE_RELEASE"];

export const DRY_RUN_COMMAND = "gh workflow run release.yml --ref develop -f dry_run=true";

/**
 * The develop lanes that must be green before a cut.
 *
 * - `decides: "completed"`: the newest FINISHED run decides. The nightly runs
 *   for hours every morning; an unfinished one says nothing yet.
 * - `decides: "newest"`: the newest run decides and an unfinished one refuses.
 *   A running rehearsal was started by a change to the updater path that the
 *   older green run never graded.
 * - `maxAgeHours`: older evidence does not count (two missed nightlies; the
 *   rehearsal is weekly plus path-triggered).
 */
export const LANES = [
  {
    file: "system-integration.yml",
    name: "nightly System Integration on develop",
    events: ["workflow_dispatch"],
    decides: "completed",
    maxAgeHours: 48,
    fix: "gh workflow run system-integration.yml --ref develop -f branch=develop",
  },
  {
    file: "update-rehearsal.yml",
    name: "Update Rehearsal on develop",
    events: ["workflow_dispatch", "push"],
    decides: "newest",
    maxAgeHours: 8 * 24,
    fix: "gh workflow run update-rehearsal.yml --ref develop",
  },
];

const byNewest = (a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));

const short = (sha) => String(sha ?? "").slice(0, 9);

const where = (run) => (run?.url ? ` (${run.url})` : "");

/**
 * Grade the release dry run.
 *
 * The newest FRESH run decides, so a later red or unfinished dry run outranks an
 * earlier green one. A run is fresh when its commit contains `lastTouch`.
 *
 * @param {object} input
 * @param {Array<object>} input.runs `gh run list --json databaseId,status,conclusion,headSha,createdAt,url`
 * @param {string} input.lastTouch sha of the last commit touching DRY_RUN_PATHS ("" = none)
 * @param {(sha: string) => boolean} input.contains true when `sha` contains `lastTouch`
 * @param {(runId: number) => Array<{ name: string, conclusion: string }>} input.jobsOf
 * @param {Array<{ kind: string, name: string, updatedAt: string }>} [input.settings]
 *   secrets and variables that must be older than the run
 * @returns {{ ok: boolean, problems: string[], run?: object }}
 */
export function evaluateDryRun({ runs, lastTouch, contains, jobsOf, settings = [] }) {
  const sorted = (Array.isArray(runs) ? runs : []).filter(Boolean).sort(byNewest);
  if (sorted.length === 0) {
    return { ok: false, problems: ["no release dry run has ever run on develop"] };
  }
  const fresh = sorted.filter((r) => !lastTouch || contains(r.headSha));
  if (fresh.length === 0) {
    const newest = sorted[0];
    return {
      ok: false,
      problems: [
        `the newest release dry run (${newest.databaseId}, ${newest.createdAt}, on ` +
          `${short(newest.headSha)}) is older than ${short(lastTouch)}, the last commit that ` +
          "changed the release workflows, the Tauri bundle configs or the release/updater scripts",
      ],
    };
  }
  const run = fresh[0];
  if (run.status !== "completed") {
    return {
      ok: false,
      run,
      problems: [`release dry run ${run.databaseId} is still ${run.status}${where(run)}`],
    };
  }
  if (run.conclusion !== "success") {
    return {
      ok: false,
      run,
      problems: [`release dry run ${run.databaseId} concluded '${run.conclusion}'${where(run)}`],
    };
  }

  const problems = [];
  for (const s of settings) {
    if (s.updatedAt && String(s.updatedAt) > String(run.createdAt)) {
      problems.push(
        `the ${s.kind} ${s.name} changed (${s.updatedAt}) after release dry run ` +
          `${run.databaseId} started (${run.createdAt})`
      );
    }
  }
  const jobs = jobsOf(run.databaseId) ?? [];
  for (const name of DRY_RUN_JOBS) {
    const job = jobs.find((j) => j.name === name);
    if (!job) problems.push(`release dry run ${run.databaseId} has no '${name}' job`);
    else if (job.conclusion !== "success") {
      problems.push(`'${name}' concluded '${job.conclusion}' in release dry run ${run.databaseId}`);
    }
  }
  for (const name of DRY_RUN_SMOKES) {
    const legs = jobs.filter((j) => j.name === name || j.name.startsWith(`${name} / `));
    const bad = legs.filter((j) => j.conclusion !== "success");
    if (legs.length === 0) {
      problems.push(`release dry run ${run.databaseId} has no '${name}' job`);
    } else if (bad.length > 0) {
      problems.push(
        `'${bad[0].name}' concluded '${bad[0].conclusion}' in release dry run ${run.databaseId}`
      );
    }
  }
  return { ok: problems.length === 0, problems, run };
}

/**
 * Grade one develop lane of LANES.
 *
 * @param {Array<object>} runs `gh run list --json databaseId,status,conclusion,event,createdAt,url`
 * @param {(typeof LANES)[number]} lane
 * @param {Date} now
 * @returns {{ ok: boolean, problem?: string, run?: object }}
 */
export function evaluateLane(runs, lane, now) {
  const matching = (Array.isArray(runs) ? runs : [])
    .filter((r) => r && lane.events.includes(r.event))
    .sort(byNewest);
  const run =
    lane.decides === "completed" ? matching.find((r) => r.status === "completed") : matching[0];
  if (!run) {
    return { ok: false, problem: `${lane.name}: no finished run found` };
  }
  if (run.status !== "completed") {
    return {
      ok: false,
      run,
      problem: `${lane.name}: run ${run.databaseId} is still ${run.status}${where(run)}`,
    };
  }
  if (run.conclusion !== "success") {
    return {
      ok: false,
      run,
      problem: `${lane.name}: run ${run.databaseId} concluded '${run.conclusion}'${where(run)}`,
    };
  }
  const ageHours = (now.getTime() - Date.parse(run.createdAt)) / 3_600_000;
  if (!(ageHours <= lane.maxAgeHours)) {
    return {
      ok: false,
      run,
      problem:
        `${lane.name}: the newest green run ${run.databaseId} is from ${run.createdAt}, ` +
        `older than ${lane.maxAgeHours} h`,
    };
  }
  return { ok: true, run };
}

/**
 * Run every check with injected IO.
 *
 * @param {object} io
 * @param {(args: string[]) => string} io.gh run `gh`, return stdout (throws on failure)
 * @param {(args: string[]) => string} io.git run `git`, return stdout (throws on failure)
 * @param {Date} io.now
 * @returns {{ ok: boolean, lines: string[], failures: Array<{ problem: string, fix: string[] }> }}
 */
export function checkReadiness({ gh, git, now }) {
  const lines = [];
  const failures = [];
  const json = (args) => JSON.parse(gh(args) || "[]");

  // 1. the release dry run
  const lastTouch = git(["log", "-1", "--format=%H", "HEAD", "--", ...DRY_RUN_PATHS]).trim();
  const contains = (sha) => {
    try {
      git(["merge-base", "--is-ancestor", lastTouch, sha]);
      return true;
    } catch {
      // Not an ancestor, or a commit this clone does not have: not fresh.
      return false;
    }
  };
  const runs = json([
    "run",
    "list",
    "--workflow",
    "release.yml",
    "--branch",
    "develop",
    "--event",
    "workflow_dispatch",
    "--limit",
    "30",
    "--json",
    "databaseId,status,conclusion,headSha,createdAt,url",
  ]);
  const settings = [];
  const readSettings = (kind, wanted) => {
    try {
      for (const entry of json([kind, "list", "--json", "name,updatedAt"])) {
        if (wanted.includes(entry.name)) settings.push({ kind, ...entry });
      }
    } catch (err) {
      // Listing needs repository admin; a maintainer has it. Say what was skipped.
      lines.push(
        `note: could not list ${kind}s (${firstLine(err)}); ` +
          `NOT CHECKED: ${wanted.join(", ")} unchanged since the dry run`
      );
    }
  };
  readSettings("secret", DRY_RUN_SECRETS);
  readSettings("variable", DRY_RUN_VARIABLES);
  const dryRun = evaluateDryRun({
    runs,
    lastTouch,
    contains,
    settings,
    jobsOf: (id) => json(["run", "view", String(id), "--json", "jobs", "--jq", ".jobs"]),
  });
  if (dryRun.ok) {
    lines.push(
      `ok: release dry run ${dryRun.run.databaseId} (${dryRun.run.createdAt}) is green and ` +
        `newer than ${lastTouch ? short(lastTouch) : "every release change"}`
    );
  } else {
    for (const problem of dryRun.problems) {
      failures.push({
        problem,
        fix: [
          `fix: ${DRY_RUN_COMMAND}`,
          "wait for it to finish green (Sign Updater Bundles, Updater Manifest, Check Release",
          "Assets and the five dry-run install smokes), then re-run prepare",
        ],
      });
    }
  }

  // 2. + 3. the develop lanes
  for (const lane of LANES) {
    const laneRuns = json([
      "run",
      "list",
      "--workflow",
      lane.file,
      "--branch",
      "develop",
      "--limit",
      "20",
      "--json",
      "databaseId,status,conclusion,event,createdAt,url",
    ]);
    const verdict = evaluateLane(laneRuns, lane, now);
    if (verdict.ok) {
      lines.push(`ok: ${lane.name}: run ${verdict.run.databaseId} is green`);
    } else {
      failures.push({
        problem: verdict.problem,
        fix: [`fix it on develop, then get a green run: ${lane.fix}`],
      });
    }
  }
  return { ok: failures.length === 0, lines, failures };
}

function firstLine(err) {
  return (
    String(err?.stderr || err?.message || err)
      .trim()
      .split("\n")[0] || "unknown error"
  );
}

function main() {
  const run = (cmd) => (args) =>
    execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const now = process.env.RELEASE_CUT_NOW ? new Date(process.env.RELEASE_CUT_NOW) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error("release-cut-readiness: RELEASE_CUT_NOW is not a date");
    return 2;
  }
  let result;
  try {
    result = checkReadiness({ gh: run("gh"), git: run("git"), now });
  } catch (err) {
    console.error(`release-cut-readiness: ${firstLine(err)}`);
    return 2;
  }
  for (const line of result.lines) console.log(`  ${line}`);
  for (const { problem, fix } of result.failures) {
    console.error(`  FAIL: ${problem}`);
    for (const line of fix) console.error(`        ${line}`);
  }
  return result.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
