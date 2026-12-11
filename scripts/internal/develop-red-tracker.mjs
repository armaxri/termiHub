#!/usr/bin/env node
// One tracking issue per red develop job (#7309, audit 2026-12 T-02).
//
// Develop is graded after the merge (#5465, CI strategy 2026-12-08), so a red
// develop run is the alarm. With several jobs red for different reasons a new
// failure adds no signal: a real Windows SSH hang sat for a day among harness,
// coverage and advisory reds. This script keeps ONE open issue per failing job
// of the workflows it is given:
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
// It reports only. It never merges, reverts, re-runs or dispatches anything
// (maintainer decision 2026-10-26: checks report, the maintainer decides).
// vendored-forks.yml keeps its tracking issue the same way.
//
// A job's state is read from the newest develop runs of its workflow (the
// last RUN_WINDOW completed ones, plus the run named by --run, which is still
// in progress when its own reporting job calls this): the newest run in which
// the job concluded `success`, `failure` or `timed_out` decides. Cancelled and
// skipped legs decide nothing, so a superseded or path-filtered run neither
// opens nor closes an issue. Reading the newest runs, not only the calling run,
// also keeps a slow old run from re-opening what a newer run already closed.
//
// Usage:
//   node scripts/internal/develop-red-tracker.mjs
//        [--workflow <file> ...] [--lanes] [--except <file> ...]
//        [--run <run id>] [--repo owner/name] [--dry-run] [--summary <md>]
//
//   --workflow F   track the jobs of workflow file F (repeatable)
//   --lanes        track every lane of scripts/internal/scheduled-lanes.mjs
//   --except F     leave F out (the workflow has a reporting job of its own)
//   --run ID       the calling run, still in progress: its finished jobs count
//
// Two callers, each owning its workflows so no job is synced from two places:
// code-quality.yml's last job (its own jobs, right when a develop run ends) and
// scheduled-dispatch.yml (every other lane, on each develop push and cron).
//
// Needs `gh` authenticated (GH_TOKEN; `issues: write` and `actions: read`).
// Exit codes: 0 synced (also when jobs are red: the red run is the alarm, this
// job only reports), 2 usage or API error (nothing was half-reported as green).

import { execFileSync } from "child_process";
import { appendFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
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
 * @returns {Map<string, { state: "red" | "green", run: object, job: object,
 *   step: string | null, streak: number, firstRed: object | null,
 *   lastGreen: object | null }>} keyed by job name
 */
export function jobStates(runs) {
  const ordered = [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at));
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
    if (job.conclusion === "success") {
      states.set(name, {
        state: "green",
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
 * @returns {string}
 */
export function issueBody(repo, workflow, jobName, state) {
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
 * Decide what to do, without doing it.
 *
 * @param {string} repo owner/name
 * @param {{ file: string, name: string, states: ReturnType<typeof jobStates> }[]} workflows
 * @param {{ number: number, title: string, body: string }[]} openIssues open `ci-red` issues
 * @returns {{ type: "open" | "update" | "comment" | "close" | "defer", key: string,
 *   number?: number, title?: string, body?: string, comment?: string }[]}
 */
export function planSync(repo, workflows, openIssues) {
  const actions = [];
  let opened = 0;
  for (const workflow of workflows) {
    for (const [jobName, state] of workflow.states) {
      const mark = marker(workflow.file, jobName);
      const key = `${workflow.file} :: ${jobName}`;
      const existing = openIssues.find((i) => (i.body ?? "").includes(mark));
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
      const body = issueBody(repo, workflow, jobName, state);
      if (!existing) {
        if (opened >= MAX_OPENED_PER_SYNC) {
          actions.push({ type: "defer", key });
          continue;
        }
        opened += 1;
        actions.push({ type: "open", key, title: issueTitle(workflow.name, jobName), body });
        continue;
      }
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
    default:
      return [];
  }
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
  const withJobs = runs.map((run) => ({
    ...run,
    jobs: api(`${base}/runs/${run.id}/jobs?filter=latest&per_page=100`)?.jobs ?? [],
  }));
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

export function parseArgs(argv) {
  const a = { workflows: [], run: null, repo: DEFAULT_REPO, dryRun: false, summary: null };
  const except = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${x} needs a value`);
      return v;
    };
    if (x === "--workflow") a.workflows.push(next());
    else if (x === "--lanes") a.workflows.push(...LANES.map((l) => l.file));
    else if (x === "--except") except.push(next());
    else if (x === "--run") a.run = next();
    else if (x === "--repo") a.repo = next();
    else if (x === "--dry-run") a.dryRun = true;
    else if (x === "--summary") a.summary = next();
    else throw new Error(`unknown argument: ${x}`);
  }
  a.workflows = [...new Set(a.workflows)].filter((w) => !except.includes(w));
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
  let workflows;
  let openIssues;
  try {
    workflows = args.workflows.map((file) => readWorkflow(args.repo, file, args.run, api));
    // The REST listing, not the search-backed `gh issue list`: a just-created
    // issue can be missing from search, which would open a duplicate.
    openIssues = JSON.parse(
      gh([
        "api",
        "--paginate",
        "--slurp",
        `repos/${args.repo}/issues?labels=${LABEL}&state=open&per_page=100`,
      ])
    )
      .flat()
      .filter((i) => !i.pull_request);
  } catch (e) {
    // Nothing is reported from a partial read: a failed query never reads as green.
    console.error(`develop-red-tracker: ${String(e.stderr ?? e.message).trim()}`);
    return 2;
  }

  const actions = planSync(args.repo, workflows, openIssues);
  const red = workflows.flatMap((w) =>
    [...w.states].filter(([, s]) => s.state === "red").map(([name]) => `${w.file} :: ${name}`)
  );
  const out = [
    "## Develop red tracker",
    "",
    red.length
      ? `${red.length} job(s) red on develop: ${red.map((k) => `\`${k}\``).join(", ")}.`
      : "No tracked job is red on develop.",
    "",
  ];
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
  let failed = false;
  for (const action of actions) {
    const line = describeAction(action);
    if (args.dryRun) {
      out.push(`- dry run, not done: ${line}`);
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
  if (actions.length === 0) out.push("Every tracking issue is current.");
  console.log(out.join("\n"));
  if (args.summary) appendFileSync(args.summary, out.join("\n") + "\n");
  return failed ? 2 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
