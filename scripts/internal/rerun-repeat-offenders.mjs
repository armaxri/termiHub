#!/usr/bin/env node
// Repeat-offender rule for the nightly rerun budget (#7322, audit T-11).
//
// The bulk integration lanes run `--reruns 2`, and a test that passes on a
// retry is green. The per-lane budget (tests/system/rerun-budget.d/) bounds
// how many a night may absorb, but it has no memory: a real race that passes
// on its retry every night stays inside the budget for as long as it likes.
// Two app races were absorbed on two separate nights before anyone looked
// (#6353).
//
// This reads the rerun reports of the last WINDOW develop nightlies (the
// `rerun-report-<os>-develop` artifacts of system-integration.yml, each holding
// the lane's `reruns/<lane>.json`) and fails when a test that was absorbed in
// the NEWEST of them was also absorbed in at least one other. Only the newest
// night can trip it, so the rule goes quiet as soon as the race is fixed and
// does not stay red for the rest of the window.
//
// Usage:
//   node scripts/internal/rerun-repeat-offenders.mjs [--repo owner/name]
//        [--workflow system-integration.yml] [--window 5] [--summary <md>]
//
// Needs `gh` authenticated (GH_TOKEN with `actions: read`) and `unzip`.
// Exit codes: 0 no repeat offender (also when fewer than two nights have a
// report yet), 1 a repeat offender, 2 usage/API error.

import { execFileSync } from "child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { isMainModule } from "./is-main-module.mjs";

export const DEFAULT_REPO = "armaxri/termiHub";
export const DEFAULT_WORKFLOW = "system-integration.yml";

/** Nightlies read, the newest included. */
export const WINDOW = 5;

/** A rerun-report artifact of a develop grade: `rerun-report-<os>-develop`. */
export const ARTIFACT_RE = /^rerun-report-.+-develop$/;

/**
 * The tests absorbed in the newest night and in at least one earlier night.
 *
 * @param {{ id: number, url: string, date: string,
 *   reports: { lane: string | null, tests: { nodeid: string, absorbed: boolean,
 *   first_failure?: string }[] }[] }[]} nights newest first
 * @returns {{ lane: string, nodeid: string, firstFailure: string,
 *   nights: { id: number, url: string, date: string }[] }[]}
 */
export function repeatOffenders(nights) {
  if (nights.length < 2) return [];
  const absorbedIn = (night) => {
    const seen = new Map();
    for (const report of night.reports) {
      for (const test of report.tests ?? []) {
        if (!test.absorbed) continue;
        seen.set(`${report.lane ?? "?"}\u0000${test.nodeid}`, test.first_failure ?? "");
      }
    }
    return seen;
  };
  const [newest, ...earlier] = nights;
  const earlierSeen = earlier.map((night) => ({ night, seen: absorbedIn(night) }));
  const offenders = [];
  for (const [key, firstFailure] of absorbedIn(newest)) {
    const again = earlierSeen.filter(({ seen }) => seen.has(key)).map(({ night }) => night);
    if (again.length === 0) continue;
    const [lane, nodeid] = key.split("\u0000");
    offenders.push({
      lane,
      nodeid,
      firstFailure,
      nights: [newest, ...again].map(({ id, url, date }) => ({ id, url, date })),
    });
  }
  return offenders.sort((a, b) => `${a.lane} ${a.nodeid}`.localeCompare(`${b.lane} ${b.nodeid}`));
}

const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\s+/g, " ");

/** The report: which nights were read and the offenders, as Markdown. */
export function renderReport(nights, offenders) {
  const out = ["## Rerun repeat offenders", ""];
  if (nights.length < 2) {
    out.push(
      `${nights.length} develop nightly run(s) have a rerun report so far; the rule needs two.`
    );
    return out.join("\n");
  }
  out.push(
    `Read ${nights.length} develop nightlies: ` +
      nights.map((n) => `[${n.date}](${n.url})`).join(", ") +
      ".",
    ""
  );
  if (offenders.length === 0) {
    out.push("No test that passed only on a retry in the newest nightly did so before.");
    return out.join("\n");
  }
  out.push(
    `${offenders.length} test(s) passed only on a retry in the newest nightly AND in an ` +
      "earlier one. That is a race, not noise: find its root cause (#6353) instead of " +
      "letting the retry absorb it.",
    "",
    "| Lane | Test | Nights | First failure (newest) |",
    "| --- | --- | --- | --- |"
  );
  for (const o of offenders) {
    out.push(
      `| ${cell(o.lane)} | \`${cell(o.nodeid)}\` | ` +
        `${o.nights.map((n) => `[${n.date}](${n.url})`).join(", ")} | ${cell(o.firstFailure)} |`
    );
  }
  return out.join("\n");
}

/**
 * The newest `window` completed develop nightlies that have a rerun report.
 *
 * @param {string} repo
 * @param {string} workflow
 * @param {number} window
 * @param {{ api: (apiPath: string) => any, reportsOf: (artifact: object) => object[] }} io
 */
export function readNights(repo, workflow, window, io) {
  const base = `repos/${repo}/actions`;
  const runs =
    io.api(
      `${base}/workflows/${workflow}/runs?branch=develop&event=workflow_dispatch` +
        `&status=completed&per_page=${window * 3}`
    )?.workflow_runs ?? [];
  const nights = [];
  for (const run of runs) {
    if (nights.length >= window) break;
    const artifacts = (
      io.api(`${base}/runs/${run.id}/artifacts?per_page=100`)?.artifacts ?? []
    ).filter((a) => ARTIFACT_RE.test(a.name) && !a.expired);
    if (artifacts.length === 0) continue; // a re-grade without the harness, or an old run
    nights.push({
      id: run.id,
      url: run.html_url,
      date: run.created_at.slice(0, 10),
      reports: artifacts.flatMap((a) => io.reportsOf(a)),
    });
  }
  return nights;
}

function gh(argv, options = {}) {
  return execFileSync("gh", argv, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
}

/** Download one artifact and parse every `*.json` in it. */
function downloadReports(repo, artifact) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rerun-report-"));
  try {
    const zip = path.join(dir, "a.zip");
    writeFileSync(zip, gh(["api", `repos/${repo}/actions/artifacts/${artifact.id}/zip`]));
    execFileSync("unzip", ["-q", "-o", "-j", zip, "*.json", "-d", path.join(dir, "x")], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return readdirSync(path.join(dir, "x"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(path.join(dir, "x", f), "utf8")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const argv = process.argv.slice(2);
  const args = { repo: DEFAULT_REPO, workflow: DEFAULT_WORKFLOW, window: WINDOW, summary: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (
      ["--repo", "--workflow", "--window", "--summary"].includes(x) &&
      argv[i + 1] !== undefined
    ) {
      args[x.slice(2)] = argv[++i];
    } else {
      console.error(`unknown or incomplete argument: ${x}`);
      return 2;
    }
  }
  const window = Number(args.window);
  if (!Number.isInteger(window) || window < 2) {
    console.error(`--window must be an integer of at least 2: ${args.window}`);
    return 2;
  }
  let nights;
  try {
    nights = readNights(args.repo, args.workflow, window, {
      api: (apiPath) => JSON.parse(gh(["api", apiPath], { encoding: "utf8" })),
      reportsOf: (artifact) => downloadReports(args.repo, artifact),
    });
  } catch (e) {
    console.error(`rerun-repeat-offenders: ${String(e.stderr ?? e.message).trim()}`);
    return 2;
  }
  const offenders = repeatOffenders(nights);
  const report = renderReport(nights, offenders);
  console.log(report);
  if (args.summary) appendFileSync(args.summary, report + "\n");
  if (process.env.GITHUB_ACTIONS) {
    for (const o of offenders) {
      console.log(
        `::error title=Rerun repeat offender::${o.nodeid} (${o.lane}) passed only on a retry ` +
          `in ${o.nights.length} of the last ${nights.length} develop nightlies`
      );
    }
  }
  return offenders.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
