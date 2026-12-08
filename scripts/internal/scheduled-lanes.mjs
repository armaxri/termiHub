// The scheduled CI lanes that grade `develop`, and helpers for reading a
// workflow's `on:` block (#4277).
//
// Why this exists: GitHub fires `schedule:` and `workflow_run:` triggers only
// from the workflow file on the DEFAULT branch (`main`). `main` trails
// `develop` between releases, so a lane whose workflow file exists only on
// `develop` never runs on its cron. This registry is the single list of those
// lanes. Three tools read it:
//
//   * .github/workflows/scheduled-dispatch.yml — the dispatcher. Once it is on
//     `main`, each cron below dispatches its lanes with
//     `gh workflow run <file> --ref develop`. Before that, every push to
//     `develop` dispatches the lanes that have gone stale (catch-up).
//   * scripts/internal/scheduled-lanes-heartbeat.mjs — fails when a lane has
//     no successful develop run within its heartbeat window.
//   * scripts/internal/check-scheduled-lane-drift.mjs — fails when a workflow
//     with `schedule:`/`workflow_run:` is missing from this registry, and
//     reports which of them are missing from (or differ on) `main`.
//
// A NEW SCHEDULED LANE must be added here, or the drift check fails.
//
// Lane fields:
//   file       workflow file name under .github/workflows/.
//   cadence    "daily" | "weekly": sets the heartbeat and catch-up windows.
//   cron       the scheduled-dispatch.yml cron that dispatches it, or null when
//              the dispatcher never dispatches it (`dispatch: false`).
//   dispatch   false when the lane is only watched (its own schedule already
//              fires from `main`), true when the dispatcher may start it.
//   inputs     workflow_dispatch inputs passed with `-f key=value`.
//   sources    which runs count as "this lane ran on develop":
//              { event, branch? }. `branch: "develop"` matches runs whose head
//              branch is develop; a `schedule` source matches any scheduled
//              run, because scheduled runs are recorded on `main` even when
//              they check out develop.
//   gateSteps  optional { "<step name>": "<verdict>" }: a failure in only these
//              steps is a gate verdict (e.g. "ratchet drop"), which the heartbeat
//              reports apart from "lane broken" (#5159). Step names must exist
//              in the lane's workflow (check-scheduled-lane-drift.mjs checks).
//   ownSchedule
//              true (default) when the lane's own `schedule:` grades develop,
//              so once the file is on `main` its cron takes over and the
//              dispatcher stops dispatching it. false when only a dispatched
//              run produces what develop needs: a scheduled run executes
//              MAIN's copy of the YAML, so its job definitions lag develop's
//              until the next release (#4449). EVERY lane below is false
//              (#4847): the dispatcher always starts develop's nightly with
//              develop's YAML, and a lane's own `schedule:`, where it keeps
//              one, grades main only. Only dispatched develop runs (and develop
//              pushes) count; scheduled runs do not. The drift guard reports
//              `jobs-differ` for a lane whose own schedule grades develop with
//              stale job bodies, and a registry problem for an `ownSchedule:
//              false` lane that still checks out develop on `schedule`.

/** Hours a lane may go without a successful develop run before the heartbeat fails. */
export const HEARTBEAT_HOURS = { daily: 36, weekly: 8 * 24 };

/**
 * Hours after which a develop push dispatches a lane whose newest run (any
 * outcome) is older. Longer than the cadence so a late GitHub cron (they can
 * run an hour late) is not doubled by a push that lands first.
 */
export const CATCH_UP_HOURS = { daily: 28, weekly: 7 * 24 + 4 };

const DEVELOP_PUSH = { event: "push", branch: "develop" };
const DEVELOP_DISPATCH = { event: "workflow_dispatch", branch: "develop" };

/** The lanes that grade develop on a schedule. */
export const LANES = [
  {
    // Dispatched (#4847): its own schedule grades main only (weekly), so a
    // scheduled run never pairs main's YAML with develop's tree.
    file: "wsl-live.yml",
    cadence: "daily",
    cron: "41 3 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Main-resident, but dispatched (#4449): only a dispatched run executes
    // develop's YAML, and only it is instrumented and uploads the
    // `integration-coverage` lcov that coverage.yml overlays (TOOL-005). Its
    // own schedule grades main only (weekly), so scheduled runs do not count.
    file: "integration-fixtures.yml",
    cadence: "daily",
    cron: "41 3 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH],
  },
  {
    // The nightly full Code Quality grade of develop (#5469). Its develop push
    // runs used to cancel each other under steady merging (#4119; debounced
    // instead since the 2026-12-08 CI strategy), and since #5465
    // the Windows jobs (Run Tests (windows-latest), Rust Code Quality
    // (Windows), Agent Live Tests (Windows, serial)) run on no PR, so without
    // this develop is almost never graded on Windows or macOS. A
    // workflow_dispatch run sits in its own concurrency group and is never
    // cancelled. Only dispatched runs count: a push run that happened to
    // finish does not stand in for the nightly.
    file: "code-quality.yml",
    cadence: "daily",
    cron: "17 2 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Dispatched (#4847): its own schedule grades main only (weekly).
    file: "windows-ssh-host.yml",
    cadence: "daily",
    cron: "0 4 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Every develop push runs it too, so it is rarely stale; the cron catches
    // an advisory published on a day with no merges. Dispatched (#4847): its
    // own daily schedule audits main only (advisories are time-based, so main
    // keeps a daily cadence).
    file: "security-audit.yml",
    cadence: "daily",
    cron: "0 4 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH, DEVELOP_PUSH],
  },
  {
    // Main-resident, but dispatched (#4449): a scheduled run executes MAIN's
    // copy of the workflow, whose job bodies lag develop's between releases
    // (main's copy built no RDP sidecar and provisioned no Windows sshd, so
    // those suites never ran nightly). Only a dispatched run executes
    // develop's YAML. Its own schedule now grades main only (weekly), so
    // scheduled runs do not count.
    file: "system-integration.yml",
    cadence: "daily",
    cron: "5 5 * * *",
    dispatch: true,
    ownSchedule: false,
    inputs: { branch: "develop" },
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Dispatched (#4847): its daily develop cron is gone; its own Wednesday
    // cron grades main only.
    file: "plugin-sandbox-nightly.yml",
    cadence: "daily",
    cron: "35 5 * * *",
    dispatch: true,
    ownSchedule: false,
    inputs: { branch: "develop" },
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Has no schedule of its own (#4277): the dispatcher is its only cron.
    file: "coverage.yml",
    cadence: "daily",
    cron: "23 7 * * *",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH, DEVELOP_PUSH],
    // A red ratchet is a coverage drop, not a broken lane (#5159). A red
    // overlay-freshness step means an integration nightly went dark (#5346).
    gateSteps: {
      "Coverage ratchet": "ratchet drop",
      "Integration overlay freshness": "integration overlay dark",
    },
  },
  {
    // The upstream-drift job runs only on dispatch; the path-filtered push
    // runs do not exercise it, so they do not count. Dispatched only (#4847):
    // the register it checks is kept current on develop, so it keeps no
    // schedule of its own.
    file: "vendored-forks.yml",
    cadence: "weekly",
    cron: "17 6 * * 1",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH],
  },
  {
    // Dispatched only (#4847): the expectation is kept current on develop, so
    // it keeps no schedule of its own.
    file: "branch-protection.yml",
    cadence: "weekly",
    cron: "17 6 * * 1",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH, DEVELOP_PUSH],
  },
  {
    // Report-only dependency check (#5011; replaces the lockfile-PR chore):
    // pending cargo updates, cargo-deny and outdated npm packages for develop.
    // Dispatched only, no schedule of its own; a self-path develop push also
    // runs it.
    file: "dependency-report.yml",
    cadence: "weekly",
    cron: "17 6 * * 1",
    dispatch: true,
    ownSchedule: false,
    sources: [DEVELOP_DISPATCH, DEVELOP_PUSH],
  },
];

/** The dispatcher workflow itself: scheduled, but not a lane. */
export const DISPATCHER_FILE = "scheduled-dispatch.yml";

/** Triggers GitHub reads only from the default branch's copy of a workflow. */
export const DEFAULT_BRANCH_ONLY_TRIGGERS = ["schedule", "workflow_run"];

/**
 * The raw lines of a workflow's top-level `on:` block (the key line included),
 * or null when there is none. Accepts `on:`, `"on":` and `'on':`.
 *
 * @param {string} text workflow YAML
 * @returns {string[] | null}
 */
export function extractOnBlock(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^(on|"on"|'on')\s*:/.test(l));
  if (start === -1) return null;
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    // The block ends at the next top-level key (column 0, not a comment).
    if (/^[^\s#]/.test(line)) break;
    block.push(line);
  }
  return block;
}

/** Strip a trailing ` # comment` that is outside quotes. */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * The `on:` block with comments, blank lines and trailing whitespace removed,
 * so two copies that differ only in commentary compare equal.
 *
 * @param {string} text workflow YAML
 * @returns {string | null}
 */
export function normalizedOnBlock(text) {
  const block = extractOnBlock(text);
  if (!block) return null;
  return block
    .map((l) => stripComment(l).trimEnd())
    .filter((l) => l.trim() !== "")
    .join("\n");
}

/**
 * Everything in a workflow EXCEPT its top-level `on:` block (the name,
 * concurrency, permissions, env and jobs), with comments, blank lines and
 * trailing whitespace removed. Two copies that differ only in commentary or in
 * their triggers compare equal (#4449).
 *
 * @param {string} text workflow YAML
 * @returns {string}
 */
export function normalizedBody(text) {
  const lines = text.split(/\r?\n/);
  const on = extractOnBlock(text);
  const start = on ? lines.findIndex((l) => /^(on|"on"|'on')\s*:/.test(l)) : -1;
  const kept = start === -1 ? lines : [...lines.slice(0, start), ...lines.slice(start + on.length)];
  return kept
    .map((l) => stripComment(l).trimEnd())
    .filter((l) => l.trim() !== "")
    .join("\n");
}

/**
 * The trigger names in a workflow's `on:` block (`push`, `schedule`, ...).
 * Handles the mapping form and the inline `on: [a, b]` / `on: a` forms.
 *
 * @param {string} text workflow YAML
 * @returns {string[]}
 */
export function triggersOf(text) {
  const block = extractOnBlock(text);
  if (!block) return [];
  const inline = stripComment(block[0])
    .replace(/^[^:]*:/, "")
    .trim();
  if (inline) {
    return inline
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  const body = block.slice(1).filter((l) => stripComment(l).trim() !== "");
  if (body.length === 0) return [];
  const indent = body[0].match(/^\s*/)[0].length;
  const names = [];
  for (const line of body) {
    const lead = line.match(/^\s*/)[0].length;
    if (lead !== indent) continue;
    const m = line.trim().match(/^["']?([A-Za-z_]+)["']?\s*:/);
    if (m) names.push(m[1]);
  }
  return names;
}

/**
 * The cron expressions in a workflow's `on.schedule`.
 *
 * @param {string} text workflow YAML
 * @returns {string[]}
 */
export function cronsOf(text) {
  const block = extractOnBlock(text) ?? [];
  const crons = [];
  for (const line of block) {
    const m = stripComment(line).match(/cron:\s*["']([^"']+)["']/);
    if (m) crons.push(m[1].trim());
  }
  return crons;
}

/**
 * True when the workflow checks out `develop` on a `schedule` event, e.g.
 * `ref: ${{ github.event_name == 'schedule' && 'develop' || '' }}` or a
 * schedule-only `["develop","main"]` fan-out. A scheduled run executes MAIN's
 * copy of the YAML, so this grades develop's tree with main's job definitions
 * (#4449, #4847). Comments are ignored.
 *
 * @param {string} text workflow YAML
 */
export function checksOutDevelopOnSchedule(text) {
  return text
    .split(/\r?\n/)
    .map(stripComment)
    .some((l) => /github\.event_name\s*==\s*'schedule'\s*&&\s*'[^']*develop/.test(l));
}

/**
 * True when the workflow has a trigger GitHub reads only from the default
 * branch (`schedule:` or `workflow_run:`).
 *
 * @param {string} text workflow YAML
 */
export function hasDefaultBranchOnlyTrigger(text) {
  return triggersOf(text).some((t) => DEFAULT_BRANCH_ONLY_TRIGGERS.includes(t));
}
