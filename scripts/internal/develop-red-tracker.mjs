#!/usr/bin/env node
// What is red on develop, job by job (#7309, audit 2026-12 T-02).
//
// Develop is graded after the merge (#5465, CI strategy 2026-12-08), so a red
// develop run is the alarm. With several jobs red for different reasons a new
// failure adds no signal: a real Windows SSH hang sat for a day among harness,
// coverage and advisory reds.
//
// REPORT ONLY BY DEFAULT. Every run writes three lists to the log and the job
// summary: jobs that are NEWLY RED (green on the run before), jobs that are
// STILL RED (with the red streak), and jobs that RECOVERED (red on the run
// before, green now), each with the failed step and the commit range since the
// job's last green run. It reads runs and jobs and writes nothing.
//
// Tracking issues are OFF until the maintainer decides (standing decision
// 2026-10-26: no bot-filed issues, checks only report). They are behind the
// repository variable CI_RED_TRACKER_ISSUES: only when the workflows pass it as
// the environment variable of the same name with the value `true` does this
// script keep ONE open issue per failing job:
//
//   * a job turns red   -> an issue is opened (label `ci-red`), naming the
//                          failed step, the run and the commit range since the
//                          job's last green run;
//   * it stays red      -> the issue's description is kept current (newest red
//                          run, red runs in a row). A comment is added only
//                          when the failing step changes, so watchers hear
//                          about a new cause and not about every run;
//   * it turns green    -> the issue is closed with the run that proved it.
//
// In either mode it never merges, reverts, re-runs or dispatches anything.
//
// A job's state is read from the newest develop runs of its workflow (the
// last RUN_WINDOW completed ones, plus the run named by --run, which is still
// in progress when its own reporting job calls this): the newest run in which
// the job concluded `success`, `failure` or `timed_out` decides. Cancelled and
// skipped legs decide nothing, so a superseded or path-filtered run neither
// opens nor closes an issue. Reading the newest runs, not only the calling run,
// also keeps a slow old run from re-opening what a newer run already closed.
//
// Only jobs of the workflow's newest run count. A job that is absent from it
// (a leg of a one-off dispatch, such as the `main` legs of a manual `both`
// System Integration run, or a renamed or removed job) is listed as not run
// lately and neither opens, updates nor closes an issue: its old red result is
// history, not the current state.
//
// One job maps to at most one open issue (found by the marker in its body). If
// two are open, the oldest is kept and the others are closed as duplicates. An
// issue closed by anyone but the tracker (by hand, or by a fix PR's `Closes`)
// is not filed again for the same red run, nor for any red run that started
// before it was closed: only a red run that started after the close, or a new
// red streak after a green run, files a new issue.
//
// Usage:
//   node scripts/internal/develop-red-tracker.mjs
//        [--workflow <file> ...] [--lanes] [--except <file> ...]
//        [--run <run id>] [--repo owner/name] [--dry-run] [--summary <md>]
//
//   CI_RED_TRACKER_ISSUES=true   also keep the tracking issues (default: off)
//   --dry-run      with the issues on: print what would be done, do nothing
//   --workflow F   track the jobs of workflow file F (repeatable)
//   --lanes        track every lane of scripts/internal/scheduled-lanes.mjs
//   --except F     leave F out (the workflow has a reporting job of its own)
//   --run ID       the calling run, still in progress: its finished jobs count
//
// Two callers, each owning its workflows so no job is synced from two places:
// code-quality.yml's last job (its own jobs, right when a develop run ends) and
// scheduled-dispatch.yml (every other lane, on each develop push and cron).
//
// Needs `gh` authenticated (GH_TOKEN with `actions: read`; `issues: write` is
// used only with CI_RED_TRACKER_ISSUES=true).
// Exit codes: 0 synced (also when jobs are red: the red run is the alarm, this
// job only reports), 2 usage or API error (nothing was half-reported as green).

import { execFileSync } from "child_process";
import { appendFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseArgs as parseArgv } from "util";
import { isMainModule } from "./is-main-module.mjs";
import { LANES } from "./scheduled-lanes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_REPO = "armaxri/termiHub";

/** The label every tracking issue carries; issues are found by label + marker. */
export const LABEL = "ci-red";

/** Completed develop runs read per workflow. */
export const RUN_WINDOW = 6;

/**
 * Most issues one sync opens. More jobs than this turning red at once is
 * usually one shared cause (a runner image, a mirror, a yanked crate) that is
 * gone by the next run; the rest are listed in the log, and the next sync opens
 * those that are still red.
 */
export const MAX_OPENED_PER_SYNC = 6;

/** Job conclusions that decide a job's state. */
const DECISIVE = new Set(["success", "failure", "timed_out"]);

/**
 * Jobs that are never tracked: this script's own reporting jobs, and the PR
 * Gate, which only repeats the result of the jobs it needs.
 */
export const IGNORED_JOBS = [/^Develop Red Tracker\b/, /^PR Gate$/];

/**
 * The state of every job of one workflow.
 *
 * @param {{ id: number, head_sha: string, html_url: string, created_at: string,
 *   jobs: { name: string, conclusion: string | null, html_url?: string,
 *   steps?: { name: string, conclusion: string | null }[] }[] }[]} runs
 *   the workflow's develop runs with their jobs, in any order
 * @returns {Map<string, { state: "red" | "green" | "stale", run: object, job: object,
 *   step: string | null, streak: number, firstRed: object | null,
 *   lastGreen: object | null }>} keyed by job name
 */
export function jobStates(runs) {
  const ordered = [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at));
  // The jobs of the newest run that has any (a run that never started a job,
  // such as a startup failure, says nothing about which jobs still exist).
  const newest = ordered.find((run) => (run.jobs ?? []).length > 0);
  const current = new Set((newest?.jobs ?? []).map((job) => job.name));
  /** @type {Map<string, { run: object, job: object }[]>} */
  const history = new Map();
  for (const run of ordered) {
    for (const job of run.jobs ?? []) {
      if (!DECISIVE.has(job.conclusion)) continue;
      if (IGNORED_JOBS.some((re) => re.test(job.name))) continue;
      if (!history.has(job.name)) history.set(job.name, []);
      history.get(job.name).push({ run, job });
    }
  }
  const states = new Map();
  for (const [name, entries] of history) {
    const [{ run, job }] = entries;
    if (!current.has(name)) {
      // Not in the newest run: no longer run (or only by a one-off dispatch).
      states.set(name, {
        state: "stale",
        was: job.conclusion === "success" ? "green" : "red",
        run,
        job,
        step: null,
        streak: 0,
        firstRed: null,
        lastGreen: null,
      });
      continue;
    }
    if (job.conclusion === "success") {
      states.set(name, {
        state: "green",
        // Red on the decisive run before this one: the job just recovered.
        recovered: entries.length > 1 && entries[1].job.conclusion !== "success",
        run,
        job,
        step: null,
        streak: 0,
        firstRed: null,
        lastGreen: run,
      });
      continue;
    }
    const greenAt = entries.findIndex((e) => e.job.conclusion === "success");
    const streak = greenAt === -1 ? entries.length : greenAt;
    const failedStep = (job.steps ?? []).find((st) =>
      ["failure", "timed_out"].includes(st.conclusion)
    );
    states.set(name, {
      state: "red",
      run,
      job,
      step: failedStep?.name ?? null,
      streak,
      firstRed: entries[streak - 1].run,
      lastGreen: greenAt === -1 ? null : entries[greenAt].run,
    });
  }
  return states;
}

/** The environment variable (fed from the repository variable) that turns issues on. */
export const ISSUES_SWITCH = "CI_RED_TRACKER_ISSUES";

/** True only for the exact value `true`: anything else, or nothing, is off. */
export function issuesEnabled(env = process.env) {
  return env[ISSUES_SWITCH] === "true";
}

/**
 * The report: newly red, still red and recovered jobs. This is the whole output
 * in report-only mode, and the list of what the tracking issues would cover.
 *
 * @param {string} repo owner/name
 * @param {{ file: string, name: string, states: ReturnType<typeof jobStates> }[]} workflows
 * @returns {string[]} Markdown lines
 */
export function renderReport(repo, workflows) {
  const lists = { new: [], still: [], recovered: [], stale: [] };
  for (const workflow of workflows) {
    for (const [jobName, state] of workflow.states) {
      const key = `\`${workflow.file}\` / **${jobName}**`;
      const url = state.job.html_url ?? state.run.html_url;
      if (state.state === "stale") {
        if (state.was === "red") {
          lists.stale.push(
            `- ${key}: red in ${url} (${state.run.created_at.slice(0, 10)}), ` +
              "absent from the newest run; not tracked"
          );
        }
        continue;
      }
      if (state.state === "green") {
        if (state.recovered) {
          lists.recovered.push(
            `- ${key}: green again in ${url} (\`${short(state.run.head_sha)}\`)`
          );
        }
        continue;
      }
      const step = state.step ? `failed at \`${state.step}\`` : "no failed step recorded";
      const range = !state.lastGreen
        ? `no green run among the last ${RUN_WINDOW} develop runs`
        : state.lastGreen.head_sha === state.firstRed.head_sha
          ? `red on the commit that was green before (\`${short(state.firstRed.head_sha)}\`)`
          : `commits since its last green run: [\`${short(state.lastGreen.head_sha)}...` +
            `${short(state.firstRed.head_sha)}\`](https://github.com/${repo}/compare/` +
            `${state.lastGreen.head_sha}...${state.firstRed.head_sha})`;
      if (state.streak === 1 && state.lastGreen) {
        lists.new.push(`- ${key}: ${step}, ${url}; ${range}`);
      } else {
        lists.still.push(
          `- ${key}: ${step}, ${state.streak} red run(s) in a row since ` +
            `${state.firstRed.created_at.slice(0, 10)}, newest ${url}; ${range}`
        );
      }
    }
  }
  const section = (title, lines, empty) => [
    "",
    `### ${title}`,
    "",
    ...(lines.length ? lines : [empty]),
  ];
  return [
    "## Develop red tracker",
    ...section("Newly red (green on the run before)", lists.new, "Nothing turned red."),
    ...section("Still red", lists.still, "Nothing else is red."),
    ...section("Recovered (red on the run before)", lists.recovered, "Nothing recovered."),
    ...(lists.stale.length
      ? section("Not in the newest run (red when it last ran; ignored)", lists.stale, "")
      : []),
    "",
  ];
}

/** The hidden marker that ties an issue to one job of one workflow. */
export function marker(workflow, jobName) {
  return `<!-- develop-red-tracker: ${workflow} :: ${jobName} -->`;
}

/** The hidden line that records what the description currently reports. */
function stateLine(state) {
  return `<!-- develop-red-tracker-state: run=${state.run.id} step=${state.step ?? ""} -->`;
}

/**
 * What an issue body last reported, or null when it carries no state line.
 *
 * @param {string} body
 * @returns {{ run: string, step: string } | null}
 */
export function reportedState(body) {
  const m = /<!-- develop-red-tracker-state: run=(\d+) step=(.*?) -->/.exec(body ?? "");
  return m ? { run: m[1], step: m[2] } : null;
}

/** The issue title for a job. */
export function issueTitle(workflowName, jobName) {
  return `ci red: ${workflowName} / ${jobName}`;
}

const short = (sha) => (sha ?? "").slice(0, 9) || "?";

/**
 * The issue description for a red job.
 *
 * @param {string} repo owner/name
 * @param {{ file: string, name: string }} workflow
 * @param {string} jobName
 * @param {ReturnType<typeof jobStates> extends Map<string, infer S> ? S : never} state
 * @param {number | null} [previous] the closed issue that tracked this job before
 * @returns {string}
 */
export function issueBody(repo, workflow, jobName, state, previous = null) {
  const jobUrl = state.job.html_url ?? state.run.html_url;
  const range = !state.lastGreen
    ? `No green run of this job among the last ${RUN_WINDOW} develop runs of the workflow.`
    : state.lastGreen.head_sha === state.firstRed.head_sha
      ? `It went red on the commit that was green before (\`${short(state.firstRed.head_sha)}\`): ` +
        "look for a cause outside the code (runner image, network, a flaky test)."
      : `Commits since its last green run: [\`${short(state.lastGreen.head_sha)}...` +
        `${short(state.firstRed.head_sha)}\`](https://github.com/${repo}/compare/` +
        `${state.lastGreen.head_sha}...${state.firstRed.head_sha}) ` +
        `(last green: ${state.lastGreen.html_url}).`;
  return [
    `**${jobName}** of \`${workflow.file}\` (${workflow.name}) is red on \`develop\`.`,
    "",
    `- Failed step: ${state.step ? `\`${state.step}\`` : "(none recorded)"}`,
    `- Newest red run: ${jobUrl} (\`${short(state.run.head_sha)}\`)`,
    `- First red run: ${state.firstRed.html_url} (\`${short(state.firstRed.head_sha)}\`, ` +
      `${state.firstRed.created_at.slice(0, 10)}); ${state.streak} red run(s) in a row`,
    `- ${range}`,
    ...(previous ? [`- Tracked before in #${previous} (closed).`] : []),
    "",
    "`scripts/internal/develop-red-tracker.mjs` keeps this issue: it updates this " +
      "description while the job stays red, comments when the failing step changes, and " +
      "closes the issue when the job is green again. It reports only; fix the job, or " +
      "close this issue by hand if the job was removed or renamed.",
    "",
    marker(workflow.file, jobName),
    stateLine(state),
    "",
  ].join("\n");
}

/**
 * Whether a closed issue keeps a red job from being filed again.
 *
 * An issue closed by anyone (by hand, by a fix PR's `Closes`, or by this
 * script when the job was green) stays closed for the red results it already
 * covered: the red run it reported, and every red run that started before it
 * was closed. A new issue is filed only for a red run that started after the
 * close, or for a new red streak that began after a green run.
 *
 * @param {object} state the job's red state (see jobStates)
 * @param {{ body?: string, closed_at?: string | null }} closed
 * @returns {boolean}
 */
export function heldByClosedIssue(state, closed) {
  const reported = reportedState(closed.body);
  if (reported && reported.run === String(state.run.id)) return true;
  // Green since the run the issue reported: this is a new red streak.
  if (reported && state.lastGreen && Number(state.lastGreen.id) > Number(reported.run)) {
    return false;
  }
  if (!closed.closed_at) return false;
  return Date.parse(state.run.created_at) < Date.parse(closed.closed_at);
}

/**
 * Decide what to do, without doing it.
 *
 * @param {string} repo owner/name
 * @param {{ file: string, name: string, states: ReturnType<typeof jobStates> }[]} workflows
 * @param {{ number: number, title: string, body: string, state?: "open" | "closed",
 *   closed_at?: string | null }[]} issues the `ci-red` issues, open and closed (an
 *   issue without `state` counts as open)
 * @returns {{ type: "open" | "update" | "comment" | "close" | "duplicate" | "hold" | "defer",
 *   key: string, number?: number, title?: string, body?: string, comment?: string }[]}
 */
export function planSync(repo, workflows, issues) {
  const actions = [];
  let opened = 0;
  for (const workflow of workflows) {
    for (const [jobName, state] of workflow.states) {
      const mark = marker(workflow.file, jobName);
      const key = `${workflow.file} :: ${jobName}`;
      const mine = issues.filter((i) => (i.body ?? "").includes(mark));
      const open = mine.filter((i) => i.state !== "closed").sort((a, b) => a.number - b.number);
      const closed = mine
        .filter((i) => i.state === "closed")
        .sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""));
      const [existing, ...duplicates] = open;
      // One job, one open issue: the oldest stays, the others are closed.
      for (const dup of duplicates) {
        actions.push({
          type: "duplicate",
          key,
          number: dup.number,
          comment: `Duplicate of #${existing.number}, which tracks **${jobName}**. Closing.`,
        });
      }
      if (state.state === "stale") continue; // not in the newest run: history only
      if (state.state === "green") {
        if (existing) {
          actions.push({
            type: "close",
            key,
            number: existing.number,
            comment:
              `**${jobName}** is green again on \`develop\`: ` +
              `${state.job.html_url ?? state.run.html_url} ` +
              `(\`${short(state.run.head_sha)}\`). Closing.`,
          });
        }
        continue;
      }
      if (!existing) {
        const previous = closed[0];
        if (previous && heldByClosedIssue(state, previous)) {
          actions.push({ type: "hold", key, number: previous.number });
          continue;
        }
        if (opened >= MAX_OPENED_PER_SYNC) {
          actions.push({ type: "defer", key });
          continue;
        }
        opened += 1;
        actions.push({
          type: "open",
          key,
          title: issueTitle(workflow.name, jobName),
          body: issueBody(repo, workflow, jobName, state, previous?.number ?? null),
        });
        continue;
      }
      const body = issueBody(repo, workflow, jobName, state);
      const reported = reportedState(existing.body);
      if (reported && reported.run === String(state.run.id)) continue; // already current
      actions.push({ type: "update", key, number: existing.number, body });
      if (reported && reported.step !== (state.step ?? "")) {
        actions.push({
          type: "comment",
          key,
          number: existing.number,
          comment:
            `The failing step changed: now ${state.step ? `\`${state.step}\`` : "(none recorded)"}` +
            `${reported.step ? `, was \`${reported.step}\`` : ""} — ` +
            `${state.job.html_url ?? state.run.html_url} (\`${short(state.run.head_sha)}\`).`,
        });
      }
    }
  }
  return actions;
}

/** One log line per action. */
export function describeAction(action) {
  switch (action.type) {
    case "open":
      return `opened an issue: ${action.title}`;
    case "update":
      return `updated #${action.number} (${action.key}): newer red run`;
    case "comment":
      return `commented on #${action.number} (${action.key}): the failing step changed`;
    case "close":
      return `closed #${action.number} (${action.key}): green again`;
    case "duplicate":
      return `closed #${action.number} (${action.key}): a duplicate of the older open issue`;
    case "hold":
      return (
        `left closed: #${action.number} (${action.key}) was closed and no red run ` +
        "started since"
      );
    default:
      return (
        `left for the next sync (${action.key}): one sync opens at most ` +
        `${MAX_OPENED_PER_SYNC} issues`
      );
  }
}

/**
 * The `gh` argv lists that carry out one action. Bodies travel on stdin
 * (`--body-file -`), never through argv.
 *
 * @returns {{ argv: string[], input?: string }[]}
 */
export function ghCalls(repo, action) {
  const r = ["--repo", repo];
  switch (action.type) {
    case "open":
      return [
        {
          argv: ["issue", "create", ...r, "--title", action.title, "--label", LABEL, "-F", "-"],
          input: action.body,
        },
      ];
    case "update":
      return [
        { argv: ["issue", "edit", String(action.number), ...r, "-F", "-"], input: action.body },
      ];
    case "comment":
      return [
        {
          argv: ["issue", "comment", String(action.number), ...r, "-F", "-"],
          input: action.comment,
        },
      ];
    case "close":
      return [
        {
          argv: ["issue", "comment", String(action.number), ...r, "-F", "-"],
          input: action.comment,
        },
        { argv: ["issue", "close", String(action.number), ...r] },
      ];
    case "duplicate":
      return [
        {
          argv: ["issue", "comment", String(action.number), ...r, "-F", "-"],
          input: action.comment,
        },
        { argv: ["issue", "close", String(action.number), ...r, "--reason", "not planned"] },
      ];
    default:
      return [];
  }
}

/** Jobs read per page; a run with more jobs is read page by page. */
const JOBS_PAGE = 100;

/**
 * Every job of one run. All pages are read: a job missing from a truncated
 * listing would look absent from the run, and so no longer tracked.
 */
function runJobs(base, runId, api) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const res = api(`${base}/runs/${runId}/jobs?filter=latest&per_page=${JOBS_PAGE}&page=${page}`);
    const batch = res?.jobs ?? [];
    jobs.push(...batch);
    const total = res?.total_count;
    if (batch.length < JOBS_PAGE || (typeof total === "number" && jobs.length >= total)) break;
  }
  return jobs;
}

/**
 * Read one workflow's develop runs and their jobs.
 *
 * @param {string} repo
 * @param {string} file workflow file name
 * @param {string | null} currentRun the calling run's id (in progress), if it is of this workflow
 * @param {(apiPath: string) => any} api returns parsed JSON
 * @returns {{ file: string, name: string, states: ReturnType<typeof jobStates> }}
 */
export function readWorkflow(repo, file, currentRun, api) {
  const base = `repos/${repo}/actions`;
  const listed =
    api(`${base}/workflows/${file}/runs?branch=develop&status=completed&per_page=${RUN_WINDOW}`)
      ?.workflow_runs ?? [];
  const runs = listed.filter((r) => r.event !== "pull_request");
  if (currentRun) {
    const current = api(`${base}/runs/${currentRun}`);
    if (
      current?.path?.endsWith(`/${file}`) &&
      current.head_branch === "develop" &&
      !runs.some((r) => r.id === current.id)
    ) {
      runs.push(current);
    }
  }
  const withJobs = runs.map((run) => ({ ...run, jobs: runJobs(base, run.id, api) }));
  return { file, name: withJobs[0]?.name ?? file, states: jobStates(withJobs) };
}

function gh(argv, input) {
  return execFileSync("gh", argv, {
    cwd: ROOT,
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

const ARGV_OPTIONS = {
  workflow: { type: "string", multiple: true },
  lanes: { type: "boolean" },
  except: { type: "string", multiple: true },
  run: { type: "string" },
  repo: { type: "string" },
  "dry-run": { type: "boolean" },
  summary: { type: "string" },
};

/**
 * The first argv problem in this script's own wording, or null. This does not
 * use ./cli-args.mjs on purpose: the scheduled dispatch runs main's workflow
 * copy, whose sparse checkout lists only this file, is-main-module.mjs and
 * scheduled-lanes.mjs.
 */
function argvProblem(argv) {
  const { tokens } = parseArgv({
    args: argv,
    options: ARGV_OPTIONS,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  for (const t of tokens) {
    const spec = t.kind === "option" && Object.hasOwn(ARGV_OPTIONS, t.name) && ARGV_OPTIONS[t.name];
    if (!spec || (spec.type === "boolean" && t.inlineValue)) {
      return `unknown argument: ${argv[t.index]}`;
    }
    const value = t.value;
    if (spec.type === "string" && (value === undefined || (!t.inlineValue && /^-./.test(value)))) {
      return `${t.rawName} needs a value`;
    }
  }
  return null;
}

export function parseArgs(argv) {
  const problem = argvProblem(argv);
  if (problem) throw new Error(problem);
  const { values, tokens } = parseArgv({
    args: argv,
    options: ARGV_OPTIONS,
    strict: true,
    tokens: true,
  });
  // --workflow and --lanes add to one list in argv order.
  const listed = tokens.flatMap((t) => {
    if (t.name === "workflow") return [t.value];
    if (t.name === "lanes") return LANES.map((l) => l.file);
    return [];
  });
  const except = values.except ?? [];
  const a = {
    workflows: [...new Set(listed)].filter((w) => !except.includes(w)),
    run: values.run ?? null,
    repo: values.repo ?? DEFAULT_REPO,
    dryRun: values["dry-run"] ?? false,
    summary: values.summary ?? null,
  };
  if (a.workflows.length === 0) throw new Error("at least one --workflow <file> is needed");
  if (a.run !== null && !/^\d+$/.test(a.run)) throw new Error(`--run is not a run id: ${a.run}`);
  for (const w of a.workflows) {
    if (!/^[\w.-]+\.ya?ml$/.test(w)) throw new Error(`--workflow is not a file name: ${w}`);
  }
  return a;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message));
    return 2;
  }
  const api = (apiPath) => JSON.parse(gh(["api", apiPath]));
  const writeIssues = issuesEnabled();
  let workflows;
  let issues = [];
  try {
    workflows = args.workflows.map((file) => readWorkflow(args.repo, file, args.run, api));
    if (writeIssues) {
      // The REST listing, not the search-backed `gh issue list`: a just-created
      // issue can be missing from search, which would open a duplicate. Closed
      // issues too: one closed by hand is not filed again for the same red run.
      issues = JSON.parse(
        gh([
          "api",
          "--paginate",
          "--slurp",
          `repos/${args.repo}/issues?labels=${LABEL}&state=all&per_page=100`,
        ])
      )
        .flat()
        .filter((i) => !i.pull_request);
    }
  } catch (e) {
    // Nothing is reported from a partial read: a failed query never reads as green.
    console.error(`develop-red-tracker: ${String(e.stderr ?? e.message).trim()}`);
    return 2;
  }

  const out = renderReport(args.repo, workflows);
  let failed = false;
  if (!writeIssues) {
    out.push(
      `Report only: no issue is opened, edited or closed (${ISSUES_SWITCH} is not \`true\`).`
    );
  } else {
    const actions = planSync(args.repo, workflows, issues);
    out.push("### Tracking issues", "");
    if (actions.some((a) => a.type === "open") && !args.dryRun) {
      try {
        gh([
          "label",
          "create",
          LABEL,
          "--repo",
          args.repo,
          "--color",
          "B60205",
          "--description",
          "A develop CI job is red (kept by develop-red-tracker.mjs)",
        ]);
      } catch {
        // The label exists already.
      }
    }
    for (const action of actions) {
      const line = describeAction(action);
      if (args.dryRun) {
        out.push(`- dry run, not done: ${line}`);
        continue;
      }
      if (action.type === "hold") {
        out.push(`- ${line}`);
        continue;
      }
      try {
        for (const call of ghCalls(args.repo, action)) gh(call.argv, call.input);
        out.push(`- ${line}`);
      } catch (e) {
        failed = true;
        out.push(`- FAILED (${String(e.stderr ?? e.message).trim()}): ${line}`);
      }
    }
    if (actions.every((a) => a.type === "hold")) out.push("Every tracking issue is current.");
  }
  console.log(out.join("\n"));
  if (args.summary) appendFileSync(args.summary, out.join("\n") + "\n");
  return failed ? 2 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
