/**
 * Release guard: `main` must be an ancestor of the release branch (#6273).
 *
 * A commit that lands on `main` but never on `develop` (a hotfix, a workflow
 * promotion such as #5136, a rustsec bump such as #3799) makes the next
 * develop -> main release PR conflict, and the release cut then stalls on a
 * conflict resolution. This check catches that early: it fails when `base`
 * (default `origin/main`) is not an ancestor of `head` (default `HEAD`), and it
 * prints the one-line fix: merge main back into develop.
 *
 * CLI:
 *   node scripts/internal/release-main-ancestry.mjs [--base <ref>] [--head <ref>] [--fetch]
 *
 *   --base <ref>  The ref that must be contained (default: origin/main).
 *   --head <ref>  The release branch or commit (default: HEAD).
 *   --fetch       Run `git fetch --quiet origin main` first, so origin/main is current.
 *
 * Exit codes: 0 = base is an ancestor of head, 1 = it is not, 2 = a ref could
 * not be resolved or git failed.
 */

import { spawnSync } from "node:child_process";
import { isMainModule } from "./is-main-module.mjs";
import { parseCliArgs } from "./cli-args.mjs";

export const DEFAULT_BASE = "origin/main";
export const DEFAULT_HEAD = "HEAD";

/** Runs git and returns `{ status, stdout, stderr }`. */
export function runGit(args, cwd = process.cwd()) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: res.status ?? 2,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

/** The one-line fix the guard prints when `base` is missing from `head`. */
export function fixHint(base) {
  return (
    `git checkout -b fix/merge-main-into-develop origin/develop && git merge ${base}` +
    " (keep git's default merge message), then open a PR into develop and land it" +
    " with a merge commit"
  );
}

/**
 * Checks that `base` is an ancestor of `head`.
 *
 * @param {object} [options]
 * @param {string} [options.base] ref that must be contained (default origin/main)
 * @param {string} [options.head] release branch or commit (default HEAD)
 * @param {(args: string[]) => {status: number, stdout: string, stderr: string}} [options.git]
 * @returns {{ code: 0 | 1 | 2, message: string }}
 */
export function checkMainAncestry({ base = DEFAULT_BASE, head = DEFAULT_HEAD, git = runGit } = {}) {
  for (const ref of [base, head]) {
    const res = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (res.status !== 0) {
      return {
        code: 2,
        message: `cannot resolve '${ref}' (run 'git fetch origin' and retry)`,
      };
    }
  }

  const res = git(["merge-base", "--is-ancestor", base, head]);
  if (res.status === 0) {
    return { code: 0, message: `${base} is an ancestor of ${head}` };
  }
  if (res.status !== 1) {
    return {
      code: 2,
      message: `git merge-base failed: ${res.stderr || `exit ${res.status}`}`,
    };
  }

  const count = git(["rev-list", "--count", `${head}..${base}`]);
  const missing = count.status === 0 ? count.stdout : "some";
  return {
    code: 1,
    message:
      `${base} is not an ancestor of ${head}: ${missing} commit(s) on ${base} are missing,` +
      ` so the release PR into main will conflict. Fix: ${fixHint(base)}`,
  };
}

/** Parses the CLI arguments. Throws on an unknown or incomplete flag. */
export function parseArgs(argv) {
  const { values } = parseCliArgs(argv, {
    options: {
      fetch: { type: "boolean" },
      base: { type: "string" },
      head: { type: "string" },
    },
    unknown: (arg) => `unknown argument '${arg}'`,
    missingValue: (flag) => `${flag} needs a value`,
  });
  for (const key of ["base", "head"]) {
    if (values[key] === "") throw new Error(`--${key} needs a value`);
  }
  const opts = {
    base: values.base ?? DEFAULT_BASE,
    head: values.head ?? DEFAULT_HEAD,
    fetch: values.fetch ?? false,
  };
  return opts;
}

if (isMainModule(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(2);
  }
  if (opts.fetch) {
    const fetched = runGit(["fetch", "--quiet", "origin", "main"]);
    if (fetched.status !== 0) {
      console.error(`warning: git fetch origin main failed; using the local ${opts.base}`);
    }
  }
  const result = checkMainAncestry({ base: opts.base, head: opts.head });
  (result.code === 0 ? console.log : console.error)(result.message);
  process.exit(result.code);
}
