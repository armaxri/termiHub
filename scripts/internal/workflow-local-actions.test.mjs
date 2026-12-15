// Every workflow step that uses a local action (`uses: ./.github/actions/x`)
// needs the repository checked out first, and a sparse checkout must cover the
// action, the files the action reads next to it ($GITHUB_ACTION_PATH/../..),
// and every repository path the job's later steps name (#6303).
//
// The first full release dry run failed both macOS install smokes: their
// sparse checkout held scripts/internal and app/src-tauri/icons only, so the
// real-input scenario's `uses: ./.github/actions/setup-uv` found no action.yml
// ("Did you forget to run actions/checkout?"), and its `uv run --project
// tests/system` would have found no project either.

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = ".github/workflows";

/** Top-level repository directories a step can name by a relative path. */
const REPO_DIRS = ["scripts", "tests", "src-tauri", "src", "docs", "core", "agent", ".github"];
const REPO_PATH = new RegExp(
  String.raw`(?<![\w$/.~-])(?:\./)?((?:${REPO_DIRS.map((d) => d.replace(".", "\\.")).join("|")})/[\w./*-]*[\w*])`,
  "g"
);

/**
 * Split a workflow into jobs and their steps (text blocks), relying on the
 * repo's prettier-formatted layout: jobs at 2 spaces, steps at `      - `.
 */
export function parseJobSteps(text) {
  const jobs = new Map();
  let inJobs = false;
  let job = null;
  let step = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inJobs = /^jobs:\s*(#.*)?$/.test(line);
      job = null;
      step = null;
      continue;
    }
    if (!inJobs) continue;
    const jobMatch = line.match(/^ {2}([\w-]+):\s*(#.*)?$/);
    if (jobMatch) {
      job = [];
      jobs.set(jobMatch[1], job);
      step = null;
      continue;
    }
    if (!job) continue;
    if (/^ {6}- /.test(line)) {
      step = [line];
      job.push(step);
    } else if (step && (/^ {7,}\S/.test(line) || /^\s*$/.test(line))) {
      step.push(line);
    } else if (/^ {0,5}\S/.test(line)) {
      step = null;
    }
  }
  return new Map(
    [...jobs].map(([name, steps]) => [
      name,
      steps.map((lines) => lines.filter((l) => !/^\s*#/.test(l)).join("\n")),
    ])
  );
}

/** The patterns of a checkout step's `sparse-checkout: |` block, or null when it is not sparse. */
export function sparsePatterns(step) {
  const lines = step.split("\n");
  const at = lines.findIndex((l) => /^\s+sparse-checkout:\s*\|/.test(l));
  if (at < 0) return null;
  const indent = lines[at].match(/^\s*/)[0].length;
  const patterns = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) continue;
    if (line.match(/^\s*/)[0].length <= indent) break;
    patterns.push(line.trim().replace(/\/+$/, ""));
  }
  return patterns;
}

/** Cone-mode coverage: a path is checked out when a pattern is it or one of its parents. */
export function covered(patterns, repoPath) {
  const clean = repoPath.replace(/\/+$/, "");
  return patterns.some((p) => clean === p || clean.startsWith(`${p}/`) || !clean.includes("/"));
}

/** Files a local action reads beside itself: `$GITHUB_ACTION_PATH/../../x` → `.github/x`. */
function actionSiblingFiles(actionDir) {
  const file = ["action.yml", "action.yaml"]
    .map((f) => path.join(ROOT, actionDir, f))
    .find((f) => existsSync(f));
  if (!file) return [];
  const text = readFileSync(file, "utf8");
  const found = new Set();
  for (const m of text.matchAll(/\$GITHUB_ACTION_PATH\/((?:\.\.\/)+)([\w./-]+)/g)) {
    const resolved = path.posix.normalize(path.posix.join(actionDir, m[1], m[2]));
    found.add(resolved);
  }
  return [...found];
}

const isCheckout = (step) => /uses:\s*actions\/checkout@/.test(step);
const localAction = (step) => step.match(/uses:\s*\.\/(\S+)/)?.[1];

/** Every problem with local actions and sparse checkouts in one workflow's text. */
export function localActionProblems(text) {
  const problems = [];
  for (const [job, steps] of parseJobSteps(text)) {
    let checkedOut = false;
    let patterns = null;
    for (const step of steps) {
      if (isCheckout(step)) {
        checkedOut = true;
        patterns = sparsePatterns(step);
        continue;
      }
      const action = localAction(step);
      if (action && !checkedOut) {
        problems.push(`${job}: uses ./${action} before any actions/checkout step`);
        continue;
      }
      if (!patterns) continue;
      const needed = new Set();
      if (action) {
        needed.add(action);
        for (const f of actionSiblingFiles(action)) needed.add(f);
      }
      // Messages (echo, ::notice:: …) name paths for the reader, not the job.
      const used = step
        .split("\n")
        .filter((l) => !/\becho\b|Write-(Host|Output)|::(notice|warning|error)::/.test(l))
        .join("\n");
      for (const m of used.matchAll(REPO_PATH)) needed.add(m[1].replace(/\/[^/]*\*.*$/, ""));
      for (const p of needed) {
        if (!covered(patterns, p)) {
          problems.push(
            `${job}: needs ${p}, but the sparse checkout holds only ${patterns.join(", ")}`
          );
        }
      }
    }
  }
  return problems;
}

describe("local actions and sparse checkouts (#6303)", () => {
  const files = readdirSync(path.join(ROOT, WORKFLOWS)).filter((f) => /\.ya?ml$/.test(f));

  it.each(files)("%s checks out what its steps use", (file) => {
    const text = readFileSync(path.join(ROOT, WORKFLOWS, file), "utf8");
    expect(localActionProblems(text)).toEqual([]);
  });

  it("flags a local action used before the checkout", () => {
    const wf = [
      "jobs:",
      "  smoke:",
      "    steps:",
      "      - name: Setup uv",
      "        uses: ./.github/actions/setup-uv",
      "      - uses: actions/checkout@abc",
    ].join("\n");
    expect(localActionProblems(wf)).toEqual([
      "smoke: uses ./.github/actions/setup-uv before any actions/checkout step",
    ]);
  });

  it("flags a sparse checkout that misses the action, its pin file and the uv project", () => {
    const wf = [
      "jobs:",
      "  smoke:",
      "    steps:",
      "      - uses: actions/checkout@abc",
      "        with:",
      "          sparse-checkout: |",
      "            scripts/internal",
      "          persist-credentials: false",
      "      - name: Setup uv",
      "        uses: ./.github/actions/setup-uv",
      "      - run: uv run --project tests/system python scripts/internal/x.py",
    ].join("\n");
    expect(localActionProblems(wf)).toEqual([
      "smoke: needs .github/actions/setup-uv, but the sparse checkout holds only scripts/internal",
      "smoke: needs .github/uv-version, but the sparse checkout holds only scripts/internal",
      "smoke: needs tests/system, but the sparse checkout holds only scripts/internal",
    ]);
  });

  it("accepts a sparse checkout that covers everything", () => {
    const wf = [
      "jobs:",
      "  smoke:",
      "    steps:",
      "      - uses: actions/checkout@abc",
      "        with:",
      "          sparse-checkout: |",
      "            .github",
      "            scripts/internal",
      "            tests/system",
      "      - name: Setup uv",
      "        uses: ./.github/actions/setup-uv",
      "      - run: uv run --project tests/system python scripts/internal/x.py",
    ].join("\n");
    expect(localActionProblems(wf)).toEqual([]);
  });
});
