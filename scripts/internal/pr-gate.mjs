#!/usr/bin/env node
// PR Gate: the one always-reporting aggregate check of code-quality.yml (#3678).
//
// The per-PR test legs are matrix jobs whose legs depend on the changed areas,
// so no leg name (`Run Tests (ubuntu-latest)`, ...) can be a required check
// without blocking docs-only PRs forever. The `PR Gate` job `needs:` every
// correctness job of the workflow, runs with `if: always()`, and calls this
// script with `NEEDS_JSON: ${{ toJSON(needs) }}`. It fails when any needed job
// failed or was cancelled; `success` and `skipped` (an area the PR does not
// touch) pass. Anything else (an unknown or empty result) fails closed.
//
// One narrow exception (#6449): a job in RUNNER_STARVATION_TOLERANT whose only
// non-passing legs were NEVER picked up by a GitHub-hosted runner (GitHub
// cancels a job it cannot place after ~15-25 min with the annotation "The job
// was not acquired by Runner of type hosted even after multiple attempts") does
// not block; it is reported as "not graded" with a warning. Proof is read from
// the jobs API of this run attempt: conclusion `cancelled`, no runner, no
// steps, and that annotation. A leg that got a runner and then failed or was
// cancelled still blocks, and so does any API error (fails closed).
//
// Usage (in CI):
//   NEEDS_JSON='{"tests":{"result":"success"}}' node scripts/internal/pr-gate.mjs
// Exit codes: 0 all needed jobs passed or were skipped, 1 a needed job did not
// pass, 2 NEEDS_JSON missing or malformed.
//
// The pure helpers are exported for unit testing (pr-gate.test.mjs), including
// a minimal workflow parser the test uses to keep the gate's `needs:` in sync
// with the workflow's jobs (a new correctness job must be added to the gate or
// listed in GATE_EXCLUDED with a reason).

import { appendFileSync } from "fs";
import { isMainModule } from "./is-main-module.mjs";

/** Job id of the gate itself in code-quality.yml. */
export const GATE_JOB_ID = "pr-gate";

/** Check name the branch protection requires. */
export const GATE_JOB_NAME = "PR Gate";

/**
 * Jobs of code-quality.yml deliberately NOT gated, with the reason. Every other
 * job must appear in the gate's `needs:` (enforced by pr-gate.test.mjs).
 */
export const GATE_EXCLUDED = {
  "bundle-size": "post-merge alarm (#3757); push-only, never runs on a PR",
  "rust-quality-windows": "post-merge only (#5465); never runs on a PR",
  "agent-live-windows": "post-merge only (#5465); never runs on a PR",
  "terminal-glyph-checks": "post-merge only (CI strategy 2026-12-08); never runs on a PR",
  "frontend-coverage": "post-merge only (CI strategy 2026-12-08); never runs on a PR",
  "visual-checks": "post-merge only (lean PR lane, 2026-12-09); never runs on a PR",
  "cmd-scripts-windows": "post-merge only (lean PR lane, 2026-12-09); never runs on a PR",
  "develop-red-tracker": "reports develop's red jobs (#7309); never runs on a PR",
};

/** Job results that count as a pass. */
const PASSING = new Set(["success", "skipped"]);

/**
 * Gated jobs whose legs may be excused when GitHub never scheduled them (#6449),
 * keyed by job id, with the prefix their leg (check run) names start with. Keep
 * this list short: every entry is a grade a PR can merge without. Empty since
 * its only entry, Terminal Glyph Checks (macOS arm64 capacity), became
 * post-merge only (CI strategy 2026-12-08); pr-gate.test.mjs requires every
 * entry to be a gated job.
 * @type {Record<string, {legPrefix: string, reason: string}>}
 */
export const RUNNER_STARVATION_TOLERANT = {};

/** GitHub's annotation on a job no hosted runner ever acquired. */
export const NOT_ACQUIRED_RE = /was not acquired by Runner/i;

/**
 * True when a leg (a jobs-API job) was never run: cancelled, no runner, no
 * steps, and carrying GitHub's "not acquired by Runner" failure annotation.
 * @param {{conclusion?: string, runner_name?: string|null, steps?: unknown[]}} leg
 * @param {{annotation_level?: string, message?: string}[]} annotations
 */
export function isUnscheduledLeg(leg, annotations) {
  return (
    leg?.conclusion === "cancelled" &&
    !leg.runner_name &&
    (leg.steps?.length ?? 0) === 0 &&
    (annotations ?? []).some(
      (a) => a?.annotation_level === "failure" && NOT_ACQUIRED_RE.test(a?.message ?? "")
    )
  );
}

/** Needed jobs that may need the jobs API: tolerant and `cancelled`. */
export function starvationCandidates(needs, tolerant = RUNNER_STARVATION_TOLERANT) {
  return Object.keys(needs ?? {}).filter(
    (job) => job in tolerant && needs[job]?.result === "cancelled"
  );
}

/**
 * Decide which candidate jobs were cancelled only because GitHub never
 * scheduled them. A job qualifies when it has at least one non-passing leg and
 * every non-passing leg is unscheduled.
 * @param {string[]} candidates job ids from starvationCandidates
 * @param {{id: number, name: string, conclusion?: string}[]} runJobs this attempt's jobs
 * @param {Map<number, object[]>} annotationsByLegId check-run annotations per leg id
 * @returns {Map<string, string[]>} job id -> names of the unscheduled legs
 */
export function findUnscheduled(
  candidates,
  runJobs,
  annotationsByLegId,
  tolerant = RUNNER_STARVATION_TOLERANT
) {
  const out = new Map();
  for (const job of candidates) {
    const { legPrefix } = tolerant[job];
    const legs = runJobs.filter((j) => String(j.name ?? "").startsWith(legPrefix));
    const bad = legs.filter((j) => !PASSING.has(j.conclusion));
    if (bad.length === 0) continue;
    if (bad.every((j) => isUnscheduledLeg(j, annotationsByLegId.get(j.id)))) {
      out.set(
        job,
        bad.map((j) => j.name)
      );
    }
  }
  return out;
}

/**
 * Evaluate the `needs` context of the gate job.
 * @param {Record<string, {result?: string}>} needs
 * @param {Map<string, string[]>} [unscheduled] from findUnscheduled: excused jobs
 * @returns {{ok: boolean, rows: {job: string, result: string, ok: boolean, notGraded?: string[]}[]}}
 */
export function evaluateNeeds(needs, unscheduled = new Map()) {
  if (!needs || typeof needs !== "object" || Array.isArray(needs)) {
    throw new Error("needs must be an object keyed by job id");
  }
  const rows = Object.keys(needs)
    .sort()
    .map((job) => {
      const result = String(needs[job]?.result ?? "");
      const notGraded = result === "cancelled" ? unscheduled.get(job) : undefined;
      if (notGraded) return { job, result, ok: true, notGraded };
      return { job, result: result || "(none)", ok: PASSING.has(result) };
    });
  if (rows.length === 0) {
    throw new Error("needs is empty; the gate must depend on at least one job");
  }
  return { ok: rows.every((r) => r.ok), rows };
}

/** Render the evaluation as a Markdown table (step summary and log). */
export function formatReport({ ok, rows }) {
  const lines = [
    `### ${GATE_JOB_NAME}: ${ok ? "passed" : "FAILED"}`,
    "",
    "| Job | Result | Gate |",
    "| --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.job} | ${r.result} | ${
          r.notGraded
            ? `not graded: never scheduled (${r.notGraded.join(", ")})`
            : r.ok
              ? "ok"
              : "BLOCKS"
        } |`
    ),
    "",
  ];
  if (!ok) {
    lines.push("A needed job failed or was cancelled; `success` and `skipped` pass.", "");
  }
  return lines.join("\n");
}

function stripComment(value) {
  return value.replace(/\s+#.*$/, "").trim();
}

function parseInlineList(value) {
  const v = stripComment(value);
  if (v.startsWith("[")) {
    return v
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return v ? [v] : [];
}

/**
 * Minimal structural parser for a GitHub Actions workflow: returns each job's
 * id with its `name`, `needs`, `if`, `continue-on-error` and `timeout-minutes`
 * (a number, or the raw string when it is an expression). It relies on the
 * repository's 2-space YAML indentation (jobs at 2, job keys at 4) and handles
 * scalar, flow-list and block-list `needs`, and folded (`>-`) `if` values.
 * @param {string} text
 * @returns {Map<string, {name?: string, needs: string[], if?: string, continueOnError: boolean,
 *   timeoutMinutes?: number | string}>}
 */
export function parseWorkflowJobs(text) {
  const jobs = new Map();
  const lines = text.split(/\r?\n/);
  let inJobs = false;
  let job = null;
  let key = null; // the 4-indent key whose continuation lines we are reading
  for (const line of lines) {
    if (/^\S/.test(line)) {
      inJobs = /^jobs:\s*(#.*)?$/.test(line);
      job = null;
      key = null;
      continue;
    }
    if (!inJobs || /^\s*(#.*)?$/.test(line)) continue;
    const jobMatch = line.match(/^ {2}([A-Za-z0-9_-]+):\s*(#.*)?$/);
    if (jobMatch) {
      job = { needs: [], continueOnError: false };
      jobs.set(jobMatch[1], job);
      key = null;
      continue;
    }
    if (!job) continue;
    const keyMatch = line.match(/^ {4}([A-Za-z0-9_-]+):\s*(.*)$/);
    if (keyMatch) {
      const [, k, raw] = keyMatch;
      const value = stripComment(raw);
      key = k;
      if (k === "name") job.name = value.replace(/^(['"])(.*)\1$/, "$2");
      else if (k === "needs") job.needs = parseInlineList(raw);
      else if (k === "if") job.if = /^[>|]-?$/.test(value) ? "" : value;
      else if (k === "continue-on-error") job.continueOnError = value === "true";
      else if (k === "timeout-minutes")
        job.timeoutMinutes = /^\d+$/.test(value) ? Number(value) : value;
      continue;
    }
    // Continuation of a 4-indent key (deeper indentation).
    if (/^ {5,}/.test(line)) {
      const item = line.match(/^ {4,}- +(.+)$/);
      if (key === "needs" && item) job.needs.push(stripComment(item[1]));
      else if (key === "if") job.if = `${job.if ?? ""} ${line.trim()}`.trim();
    }
  }
  return jobs;
}

/** Job ids the gate must need: every job except the gate and GATE_EXCLUDED. */
export function expectedGateNeeds(jobs, excluded = GATE_EXCLUDED) {
  return [...jobs.keys()].filter((id) => id !== GATE_JOB_ID && !(id in excluded)).sort();
}

/** GET a GitHub REST endpoint with the run's token. */
async function githubGet(env, pathAndQuery) {
  const api = env.GITHUB_API_URL || "https://api.github.com";
  const res = await fetch(`${api}${pathAndQuery}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`GET ${pathAndQuery}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Read this run attempt's jobs and the annotations of the candidates' failed
 * legs, then call findUnscheduled. Throws on any API error (caller fails closed).
 */
export async function resolveUnscheduled(
  candidates,
  env,
  get = githubGet,
  tolerant = RUNNER_STARVATION_TOLERANT
) {
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId } = env;
  const attempt = env.GITHUB_RUN_ATTEMPT || "1";
  if (!env.GITHUB_TOKEN || !repo || !runId) {
    throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID are required");
  }
  const runJobs = [];
  for (let page = 1; page <= 10; page++) {
    const body = await get(
      env,
      `/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`
    );
    const jobs = body?.jobs ?? [];
    runJobs.push(...jobs);
    if (jobs.length < 100) break;
  }
  const annotationsByLegId = new Map();
  for (const job of candidates) {
    const { legPrefix } = tolerant[job];
    for (const leg of runJobs) {
      if (!String(leg.name ?? "").startsWith(legPrefix) || PASSING.has(leg.conclusion)) continue;
      annotationsByLegId.set(
        leg.id,
        await get(env, `/repos/${repo}/check-runs/${leg.id}/annotations`)
      );
    }
  }
  return findUnscheduled(candidates, runJobs, annotationsByLegId, tolerant);
}

export async function main(
  env = process.env,
  log = console.log,
  get = githubGet,
  tolerant = RUNNER_STARVATION_TOLERANT
) {
  let needs;
  try {
    needs = JSON.parse(env.NEEDS_JSON ?? "");
  } catch {
    log("::error::NEEDS_JSON is missing or not valid JSON (pass ${{ toJSON(needs) }})");
    return 2;
  }
  let unscheduled = new Map();
  const candidates = starvationCandidates(needs, tolerant);
  if (candidates.length > 0) {
    try {
      unscheduled = await resolveUnscheduled(candidates, env, get, tolerant);
    } catch (e) {
      // Fail closed: without proof the leg never ran, `cancelled` blocks.
      log(`::warning::${GATE_JOB_NAME}: could not check for unscheduled legs (${e.message})`);
    }
  }
  let evaluation;
  try {
    evaluation = evaluateNeeds(needs, unscheduled);
  } catch (e) {
    log(`::error::${e.message}`);
    return 2;
  }
  const report = formatReport(evaluation);
  log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${report}\n`);
  for (const r of evaluation.rows.filter((row) => row.notGraded)) {
    const why = tolerant[r.job]?.reason ?? "";
    log(
      `::warning::${GATE_JOB_NAME}: '${r.job}' not graded on this PR: GitHub never scheduled ` +
        `${r.notGraded.join(", ")} (${why}). Re-run the failed jobs to grade it.`
    );
  }
  for (const r of evaluation.rows.filter((row) => !row.ok)) {
    log(`::error::${GATE_JOB_NAME}: needed job '${r.job}' finished with '${r.result}'`);
  }
  return evaluation.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(await main());
}
