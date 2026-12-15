#!/usr/bin/env node
// The reusable Linux test app that Dev Build stages (#7310, audit 2026-12 T-03).
//
// dev-build.yml builds the desktop app with the test bridge once per develop
// push (job `test-app-build`) and uploads it as the WORKFLOW artifact
// `test-app-linux-x64`. It is never a release asset. The post-merge smoke
// (post-merge-smoke.yml) and the dispatchable product run (product-run.yml)
// download it instead of building the app themselves (about 38 minutes of setup
// in the nightly's Linux leg).
//
// Two sub-commands, both read-only:
//
//   changed --before <sha> --head <sha> [--repo owner/name]
//       Whether the push changed app or test code, i.e. whether a new test app
//       and a smoke are worth their minutes. Reads the changed files from the
//       compare API and classifies them with ci-changes.mjs (areas rust,
//       frontend, sidecar, harness). FAIL-OPEN: an unreadable or truncated diff,
//       a first push (no `before`) and any CI change count as changed.
//       Prints `relevant=true|false`.
//
//   resolve [--run-id <id>] [--branch develop] [--repo owner/name] [--allow-missing]
//       Which Dev Build run to take the test app from: the given run, or the
//       newest run of <branch> that still holds the artifact. Prints
//       `found=true`, `run_id=<id>` and `sha=<head sha>`; the consumer checks
//       out that sha, so the harness always matches the app it drives.
//       The run must be a `push` run of dev-build.yml on <branch> in this
//       repository: any workflow run, a fork's pull request included, can
//       upload an artifact with this name, and the consumers execute what they
//       download. With --allow-missing a missing artifact prints `found=false`
//       and exits 0 (the self-path push run that only registers the workflow).
//
// Both append their lines to $GITHUB_OUTPUT when it is set.
// Needs `gh` authenticated (GH_TOKEN; `actions: read` for resolve).
// Exit codes: 0 ok, 1 no usable artifact, 2 usage or API error.

import { execFileSync } from "child_process";
import { appendFileSync } from "fs";
import { classify } from "./ci-changes.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { parseCliArgs } from "./cli-args.mjs";

export const DEFAULT_REPO = "armaxri/termiHub";

/** The workflow artifact's name. Not `app-*` / `agent-*`: those are published. */
export const ARTIFACT_NAME = "test-app-linux-x64";

/** The only workflow whose artifact the consumers may execute. */
export const PRODUCER_PATH = ".github/workflows/dev-build.yml";

/** The areas of ci-changes.mjs that the test app or the tests it runs are built from. */
export const RELEVANT_AREAS = ["rust", "frontend", "sidecar", "harness"];

/** The compare API lists at most this many files; at the limit the list may be cut. */
export const COMPARE_FILE_LIMIT = 300;

const ZERO_SHA = /^0+$/;

/**
 * Whether a list of changed paths touches app or test code.
 *
 * @param {string[]} files repo-relative paths
 * @returns {boolean}
 */
export function touchesAppOrTests(files) {
  const flags = classify(files);
  return RELEVANT_AREAS.some((area) => flags[area]);
}

/**
 * The verdict for one push.
 *
 * @param {{ before?: string, head?: string, compare: (before: string, head: string) => unknown }} options
 *   `compare` returns the compare API's JSON (`{ files: [{ filename }] }`) and may throw.
 * @returns {{ relevant: boolean, reason: string }}
 */
export function pushVerdict({ before, head, compare }) {
  if (!before || !head || ZERO_SHA.test(before)) {
    return { relevant: true, reason: "no previous commit to compare with" };
  }
  let files;
  try {
    files = compare(before, head)?.files;
  } catch (error) {
    return { relevant: true, reason: `the diff could not be read (${firstLine(error)})` };
  }
  if (!Array.isArray(files)) return { relevant: true, reason: "the diff lists no files" };
  if (files.length >= COMPARE_FILE_LIMIT) {
    return { relevant: true, reason: `the diff lists ${files.length} files and may be cut` };
  }
  const names = files.flatMap((f) => [f.filename, f.previous_filename]).filter(Boolean);
  return touchesAppOrTests(names)
    ? { relevant: true, reason: `app or test code changed (${names.length} files)` }
    : { relevant: false, reason: `no app or test code among ${names.length} changed files` };
}

/**
 * Why a workflow run may not supply the test app, or null when it may.
 *
 * @param {Record<string, any>} run the runs API's JSON
 * @param {{ repo: string, branch: string }} expected
 * @returns {string | null}
 */
export function untrustedReason(run, { repo, branch }) {
  if (run?.path !== PRODUCER_PATH) return `workflow is ${run?.path ?? "unknown"}`;
  if (run.event !== "push") return `event is ${run.event}`;
  if (run.head_branch !== branch) return `branch is ${run.head_branch}`;
  if (run.head_repository?.full_name !== repo) {
    return `head repository is ${run.head_repository?.full_name ?? "unknown"}`;
  }
  if (!/^[0-9a-f]{40}$/.test(run.head_sha ?? "")) return "no head sha";
  return null;
}

/**
 * The Dev Build run to take the test app from.
 *
 * @param {{ repo: string, branch: string, runId?: string,
 *   api: (path: string) => any }} options `api` returns the parsed JSON of a GET.
 * @returns {{ found: true, runId: string, sha: string } | { found: false, reason: string }}
 */
export function resolveRun({ repo, branch, runId, api }) {
  if (runId) {
    if (!/^[0-9]+$/.test(runId)) return { found: false, reason: `not a run id: ${runId}` };
    const run = api(`repos/${repo}/actions/runs/${runId}`);
    const why = untrustedReason(run, { repo, branch });
    if (why)
      return { found: false, reason: `run ${runId} is not a Dev Build of ${branch}: ${why}` };
    const listed = api(`repos/${repo}/actions/runs/${runId}/artifacts?name=${ARTIFACT_NAME}`);
    const artifact = (listed?.artifacts ?? []).find((a) => !a.expired);
    if (!artifact) return { found: false, reason: `run ${runId} holds no ${ARTIFACT_NAME}` };
    return { found: true, runId, sha: run.head_sha };
  }
  // Newest first. The branch filter here only narrows the list; the run itself
  // decides (a fork's pull request can come from a branch with the same name).
  const listed = api(`repos/${repo}/actions/artifacts?name=${ARTIFACT_NAME}&per_page=30`);
  const seen = new Set();
  for (const artifact of listed?.artifacts ?? []) {
    const id = artifact.workflow_run?.id;
    if (artifact.expired || !id || artifact.workflow_run.head_branch !== branch) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const run = api(`repos/${repo}/actions/runs/${id}`);
    if (untrustedReason(run, { repo, branch }) === null) {
      return { found: true, runId: String(id), sha: run.head_sha };
    }
  }
  return { found: false, reason: `no Dev Build run of ${branch} holds a ${ARTIFACT_NAME}` };
}

const firstLine = (error) =>
  String(error?.stderr || error?.message || error)
    .trim()
    .split("\n")[0];

function ghApi(path) {
  const out = execFileSync("gh", ["api", path], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.toString("utf8"));
}

function emit(lines) {
  const text = lines.join("\n") + "\n";
  process.stdout.write(text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
}

const USAGE = `usage:
  test-app-artifact.mjs changed --before <sha> --head <sha> [--repo owner/name]
  test-app-artifact.mjs resolve [--run-id <id>] [--branch develop] [--repo owner/name] [--allow-missing]`;

/**
 * @param {string[]} argv
 * @returns {{ command: string, options: Record<string, string | boolean> } | null}
 */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "changed" && command !== "resolve") return null;
  const valued = ["repo", "before", "head", "run-id", "branch"];
  let values;
  try {
    ({ values } = parseCliArgs(rest, {
      options: {
        "allow-missing": { type: "boolean" },
        ...Object.fromEntries(valued.map((name) => [name, { type: "string" }])),
      },
      unknown: (arg) => `unknown argument: ${arg}`,
    }));
  } catch {
    return null;
  }
  const options = {};
  for (const [name, value] of Object.entries(values)) {
    options[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  return { command, options };
}

export function main(argv = process.argv.slice(2), api = ghApi) {
  const parsed = parseArgs(argv);
  if (!parsed) {
    console.error(USAGE);
    return 2;
  }
  const { command, options } = parsed;
  const repo = options.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  if (command === "changed") {
    const verdict = pushVerdict({
      before: options.before,
      head: options.head,
      compare: (before, head) => api(`repos/${repo}/compare/${before}...${head}`),
    });
    console.error(`test app: ${verdict.relevant ? "build and smoke" : "skip"}: ${verdict.reason}`);
    emit([`relevant=${verdict.relevant}`]);
    return 0;
  }
  let result;
  try {
    result = resolveRun({
      repo,
      branch: options.branch || "develop",
      runId: options.runId || "",
      api,
    });
  } catch (error) {
    console.error(`test app: the API could not be read (${firstLine(error)})`);
    return 2;
  }
  if (!result.found) {
    if (options.allowMissing) {
      console.error(`test app: ${result.reason}; nothing to run yet`);
      emit(["found=false"]);
      return 0;
    }
    console.error(`::error title=No test app::${result.reason}`);
    return 1;
  }
  console.error(`test app: Dev Build run ${result.runId} at ${result.sha}`);
  emit(["found=true", `run_id=${result.runId}`, `sha=${result.sha}`]);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
