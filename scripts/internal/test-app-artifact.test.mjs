// The reusable Linux test app and its two consumers (#7310).
//
// Pins:
//   - which pushes are worth a test app and a smoke (fail-open);
//   - that the consumers only execute a test app built by a push run of
//     dev-build.yml on the branch, in this repository;
//   - that the builder and the consumers run on the same runner image, and
//     that the consumers hold no write token and check out the app's commit;
//   - that the product run stays dispatch-only until it is proven green.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ARTIFACT_NAME,
  COMPARE_FILE_LIMIT,
  PRODUCER_PATH,
  main,
  parseArgs,
  pushVerdict,
  resolveRun,
  touchesAppOrTests,
  untrustedReason,
} from "./test-app-artifact.mjs";
import { LANES, triggersOf } from "./scheduled-lanes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflow = (name) => readFileSync(path.join(ROOT, ".github/workflows", name), "utf8");
const DEV_BUILD = workflow("dev-build.yml");
const SMOKE = workflow("post-merge-smoke.yml");
const PRODUCT_RUN = workflow("product-run.yml");

const REPO = "armaxri/termiHub";
const SHA = "a".repeat(40);
const devBuildRun = (over = {}) => ({
  path: PRODUCER_PATH,
  event: "push",
  head_branch: "develop",
  head_sha: SHA,
  head_repository: { full_name: REPO },
  ...over,
});

describe("which pushes get a test app and a smoke", () => {
  it.each([
    ["app/src/components/Sidebar/ConnectionList.tsx"],
    ["app/src-tauri/src/commands/update.rs"],
    ["crates/core/src/files/drives.rs"],
    ["crates/agent/src/main.rs"],
    ["crates/rdp-sidecar/src/main.rs"],
    ["tests/system/tests/test_editor.py"],
    ["tests/system/termihub_harness/ui/files.py"],
    ["Cargo.lock"],
    ["pnpm-lock.yaml"],
    [".github/workflows/dev-build.yml"],
    ["some-new-top-level-dir/file"],
  ])("%s is app or test code", (file) => {
    expect(touchesAppOrTests([file])).toBe(true);
  });

  it.each([
    [["docs/testing.md"]],
    [["README.md", "docs/changes/1-x.md"]],
    [[".claude/settings.json", ".gitignore"]],
    [[]],
  ])("%j is not", (files) => {
    expect(touchesAppOrTests(files)).toBe(false);
  });

  it("classifies the files of the compare API, renames included", () => {
    const seen = [];
    const verdict = pushVerdict({
      before: "b".repeat(40),
      head: SHA,
      compare: (before, head) => {
        seen.push([before, head]);
        return { files: [{ filename: "docs/a.md", previous_filename: "src/a.ts" }] };
      },
    });
    expect(seen).toEqual([["b".repeat(40), SHA]]);
    expect(verdict.relevant).toBe(true);
    expect(
      pushVerdict({
        before: "b",
        head: SHA,
        compare: () => ({ files: [{ filename: "docs/a.md" }] }),
      }).relevant
    ).toBe(false);
  });

  it("fails open", () => {
    const docs = () => ({ files: [{ filename: "docs/a.md" }] });
    expect(pushVerdict({ before: "", head: SHA, compare: docs }).relevant).toBe(true);
    expect(pushVerdict({ before: "0".repeat(40), head: SHA, compare: docs }).relevant).toBe(true);
    expect(pushVerdict({ before: "b", head: SHA, compare: () => ({}) }).relevant).toBe(true);
    const cut = {
      files: Array.from({ length: COMPARE_FILE_LIMIT }, () => ({ filename: "docs/a.md" })),
    };
    expect(pushVerdict({ before: "b", head: SHA, compare: () => cut }).relevant).toBe(true);
    const broken = () => {
      throw new Error("HTTP 502");
    };
    const verdict = pushVerdict({ before: "b", head: SHA, compare: broken });
    expect(verdict.relevant).toBe(true);
    expect(verdict.reason).toContain("HTTP 502");
  });

  it("the changed command prints the verdict and never fails the job", () => {
    const api = () => ({ files: [{ filename: "docs/a.md" }] });
    expect(main(["changed", "--before", "b", "--head", SHA, "--repo", REPO], api)).toBe(0);
  });
});

describe("which run may supply the test app", () => {
  it("accepts a push run of dev-build.yml on the branch in this repository", () => {
    expect(untrustedReason(devBuildRun(), { repo: REPO, branch: "develop" })).toBeNull();
  });

  it.each([
    ["another workflow", { path: ".github/workflows/build.yml" }],
    ["a pull request run", { event: "pull_request" }],
    ["a dispatched run", { event: "workflow_dispatch" }],
    ["another branch", { head_branch: "main" }],
    ["a fork", { head_repository: { full_name: "someone/termiHub" } }],
    ["no head repository", { head_repository: null }],
    ["no head sha", { head_sha: "" }],
  ])("refuses %s", (_, over) => {
    expect(untrustedReason(devBuildRun(over), { repo: REPO, branch: "develop" })).not.toBeNull();
  });

  it("takes the given run when it is trusted and holds the artifact", () => {
    const calls = [];
    const api = (p) => {
      calls.push(p);
      return p.endsWith("/runs/77") ? devBuildRun() : { artifacts: [{ expired: false }] };
    };
    expect(resolveRun({ repo: REPO, branch: "develop", runId: "77", api })).toEqual({
      found: true,
      runId: "77",
      sha: SHA,
    });
    expect(calls).toEqual([
      `repos/${REPO}/actions/runs/77`,
      `repos/${REPO}/actions/runs/77/artifacts?name=${ARTIFACT_NAME}`,
    ]);
  });

  it("refuses a given run that is untrusted, has no artifact, or is not an id", () => {
    const fork = (p) => (p.endsWith("/runs/77") ? devBuildRun({ event: "pull_request" }) : {});
    expect(resolveRun({ repo: REPO, branch: "develop", runId: "77", api: fork }).found).toBe(false);
    const expired = (p) =>
      p.endsWith("/runs/77") ? devBuildRun() : { artifacts: [{ expired: true }] };
    expect(resolveRun({ repo: REPO, branch: "develop", runId: "77", api: expired }).found).toBe(
      false
    );
    const never = () => {
      throw new Error("must not be called");
    };
    expect(resolveRun({ repo: REPO, branch: "develop", runId: "7; rm", api: never }).found).toBe(
      false
    );
  });

  it("without a run id takes the newest trusted run that still holds the artifact", () => {
    const artifacts = [
      { expired: false, workflow_run: { id: 5, head_branch: "feature" } },
      { expired: true, workflow_run: { id: 4, head_branch: "develop" } },
      // A fork's pull request from a branch named develop: same name, not ours.
      { expired: false, workflow_run: { id: 3, head_branch: "develop" } },
      { expired: false, workflow_run: { id: 2, head_branch: "develop" } },
      { expired: false, workflow_run: { id: 1, head_branch: "develop" } },
    ];
    const runs = {
      3: devBuildRun({ event: "pull_request", head_repository: { full_name: "x/termiHub" } }),
      2: devBuildRun({ head_sha: "c".repeat(40) }),
      1: devBuildRun(),
    };
    const asked = [];
    const api = (p) => {
      if (p.includes("/actions/artifacts?")) return { artifacts };
      const id = Number(p.split("/").pop());
      asked.push(id);
      return runs[id];
    };
    expect(resolveRun({ repo: REPO, branch: "develop", api })).toEqual({
      found: true,
      runId: "2",
      sha: "c".repeat(40),
    });
    expect(asked).toEqual([3, 2]);
  });

  it("reports a missing artifact: an error, or found=false with --allow-missing", () => {
    const none = () => ({ artifacts: [] });
    expect(resolveRun({ repo: REPO, branch: "develop", api: none }).found).toBe(false);
    expect(main(["resolve", "--repo", REPO], none)).toBe(1);
    expect(main(["resolve", "--repo", REPO, "--allow-missing"], none)).toBe(0);
    const down = () => {
      throw new Error("HTTP 500");
    };
    expect(main(["resolve", "--repo", REPO, "--allow-missing"], down)).toBe(2);
  });

  it("rejects unknown arguments", () => {
    expect(parseArgs(["publish"])).toBeNull();
    expect(parseArgs(["resolve", "--run-id"])).toBeNull();
    expect(parseArgs(["resolve", "--bogus", "1"])).toBeNull();
    expect(parseArgs(["resolve", "--run-id", "7", "--allow-missing"])).toEqual({
      command: "resolve",
      options: { runId: "7", allowMissing: true },
    });
    expect(main(["nope"])).toBe(2);
  });
});

/** The body of one top-level job. */
function jobBody(text, id) {
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  const start = jobs.search(new RegExp(`^ {2}${id}:\\s*$`, "m"));
  expect(start, id).toBeGreaterThan(-1);
  const rest = jobs.slice(start + 1);
  const next = rest.search(/^ {2}[A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

const withoutComments = (text) => text.replace(/^\s*#.*$/gm, "");

describe("the builder and its consumers", () => {
  const build = jobBody(DEV_BUILD, "test-app-build");
  const smoke = jobBody(SMOKE, "smoke");
  const productRun = jobBody(PRODUCT_RUN, "product-run");

  it("build and run the test app on one pinned runner image", () => {
    const image = (body) => body.match(/^ {4}runs-on: (\S+)$/m)?.[1];
    expect(image(build)).toBe("ubuntu-24.04");
    expect(image(smoke)).toBe(image(build));
    expect(image(productRun)).toBe(image(build));
  });

  it("the builder uses the shared recipe with the test bridge and uploads one artifact", () => {
    expect(build).toContain("scripts/internal/build-system-test-app.sh --debug --no-bundle");
    expect(build).toMatch(new RegExp(`^ {10}name: ${ARTIFACT_NAME}$`, "m"));
    expect(build).toContain("retention-days: 14");
    // Read-only: it runs every crate's build script.
    expect(build).not.toMatch(/permissions:/);
  });

  it("only develop builds a test app, and only a relevant push", () => {
    for (const id of ["test-app-changes", "test-app-smoke-dispatch"]) {
      expect(jobBody(DEV_BUILD, id), id).toMatch(
        /^ {4}if: github\.ref == 'refs\/heads\/develop'$/m
      );
    }
    // Fail-open: a failed classification still builds; a skipped one (main) does not.
    expect(build).toMatch(
      /^ {4}if: \$\{\{ !cancelled\(\) && github\.ref == 'refs\/heads\/develop' && needs\.test-app-changes\.outputs\.relevant != 'false' \}\}$/m
    );
  });

  it("only the dispatch job may start a workflow, and it runs no repository code", () => {
    const dispatch = jobBody(DEV_BUILD, "test-app-smoke-dispatch");
    expect(dispatch).toMatch(/\n {4}permissions:\n {6}actions: write\n/);
    expect(dispatch).not.toMatch(/actions\/checkout@|contents: write/);
    expect(dispatch).toMatch(/^ {4}needs: test-app-build$/m);
    expect(dispatch).toContain("gh workflow run post-merge-smoke.yml");
    expect(dispatch).toContain('-f dev_build_run_id="$GITHUB_RUN_ID"');
    for (const id of ["test-app-changes", "test-app-build"]) {
      expect(withoutComments(jobBody(DEV_BUILD, id)), id).not.toMatch(/actions: write/);
    }
  });

  it.each([
    ["post-merge-smoke.yml", SMOKE, smoke],
    ["product-run.yml", PRODUCT_RUN, productRun],
  ])("%s reads only, resolves a trusted run and checks out its commit", (_, text, job) => {
    expect(text).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(withoutComments(text)).not.toMatch(/: write\b/);
    expect(withoutComments(text)).not.toMatch(/secrets\./);
    const resolve = job.indexOf("test-app-artifact.mjs resolve");
    const checkout = job.indexOf("ref: ${{ steps.app.outputs.sha }}");
    const download = job.indexOf("run-id: ${{ steps.app.outputs.run_id }}");
    const unpack = job.indexOf("tar --zstd -xf");
    expect(resolve).toBeGreaterThan(-1);
    expect(checkout).toBeGreaterThan(resolve);
    expect(download).toBeGreaterThan(checkout);
    expect(unpack).toBeGreaterThan(download);
    expect(job).toMatch(new RegExp(`^ {10}name: ${ARTIFACT_NAME}$`, "m"));
    // Nothing is built: no Rust toolchain, no pnpm.
    expect(withoutComments(job)).not.toMatch(/setup-rust|setup-pnpm|cargo build|tauri build/);
  });
});

describe("post-merge-smoke.yml", () => {
  const smoke = jobBody(SMOKE, "smoke");

  it("runs the smoke-marked integration tests under the skip guard, one retry at most", () => {
    expect(smoke).toMatch(/TERMIHUB_SKIP_GUARD_LANE: smoke-linux\n/);
    expect(smoke).toContain('-m "integration and smoke"');
    expect(smoke).toMatch(/--reruns 1\b/);
    expect(smoke).toMatch(/^ {4}timeout-minutes: (1[5-9]|2[0-9]|30)$/m);
  });

  it("starts no Docker fixture and installs no build toolchain", () => {
    expect(withoutComments(smoke)).not.toMatch(/docker|compose|build-essential/);
  });

  it("is a daily dispatched lane, so a quiet or cancelled day still grades develop", () => {
    const lane = LANES.find((l) => l.file === "post-merge-smoke.yml");
    expect(lane).toMatchObject({ cadence: "daily", dispatch: true, ownSchedule: false });
    // Only dispatched runs count: the self-path push run may find no test app.
    expect(lane.sources).toEqual([{ event: "workflow_dispatch", branch: "develop" }]);
    expect(lane.inputs).toBeUndefined();
    expect(triggersOf(SMOKE).sort()).toEqual(["push", "workflow_dispatch"]);
  });

  it("a push run without a test app is skipped, a dispatched one fails", () => {
    expect(smoke).toContain("github.event_name == 'push' && '--allow-missing' || ''");
    const gated = smoke.split(/\n {6}- name: /).slice(1);
    const afterResolve = gated.slice(gated.findIndex((s) => s.includes("id: app")) + 1);
    expect(afterResolve.length).toBeGreaterThan(5);
    for (const step of afterResolve) {
      expect(step.split("\n")[0] + step, step.split("\n")[0]).toMatch(
        /if: .*steps\.app\.outputs\.found == 'true'/
      );
    }
  });
});

describe("product-run.yml", () => {
  it("has no schedule of its own: a weekly lane scheduled-dispatch dispatches", () => {
    expect(triggersOf(PRODUCT_RUN).sort()).toEqual(["push", "workflow_dispatch"]);
    // First green run 49017163391 (2026-12-12) made it a weekly lane (#7310).
    const lane = LANES.find((l) => l.file === "product-run.yml");
    expect(lane).toMatchObject({ cadence: "weekly", dispatch: true, ownSchedule: false });
    // The push trigger only registers the workflow: the run itself is dispatched.
    expect(jobBody(PRODUCT_RUN, "product-run")).toMatch(
      /^ {4}if: github\.event_name == 'workflow_dispatch'$/m
    );
    expect(PRODUCT_RUN).toMatch(
      /push:\n {4}branches: \[develop\]\n {4}paths:\n {6}- "\.github\/workflows\/product-run\.yml"\n/
    );
  });

  it("runs the product run unattended on a virtual display", () => {
    const job = jobBody(PRODUCT_RUN, "product-run");
    expect(job).toContain("scripts/internal/product-run.sh --unattended --no-open");
    expect(job).toMatch(/xvfb-run -a scripts\/internal\/product-run\.sh/);
  });

  it("gives the run a session bus with an unlocked throwaway keyring (#7310)", () => {
    const job = jobBody(PRODUCT_RUN, "product-run");
    expect(job).toContain("dbus-launch --sh-syntax");
    expect(job).toContain("gnome-keyring-daemon --unlock --components=secrets 2>/dev/null |");
    // GLib debug lines on stdout must not reach GITHUB_ENV: keep only NAME=value lines.
    expect(job).toContain("{ grep -E '^[A-Z_][A-Z0-9_]*=' || true; } >>\"$GITHUB_ENV\"");
    // An empty daemon output is fine; the step proves the secrets service is on the bus.
    expect(job).toContain("string:org.freedesktop.secrets");
    expect(job).toContain('XDG_DATA_HOME="$RUNNER_TEMP/keyring"');
    // zsh backs the startup-question and recent-connections steps.
    expect(job).toMatch(/^ {12}zsh$/m);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  it("accepts --flag=value and keeps the last repeated value", () => {
    expect(parseArgs(["changed", "--before=a", "--head", "b", "--head", "c"])).toEqual({
      command: "changed",
      options: { before: "a", head: "c" },
    });
  });

  it("returns null for a positional after the command or a valued --allow-missing", () => {
    expect(parseArgs(["resolve", "stray"])).toBeNull();
    expect(parseArgs(["resolve", "--allow-missing=1"])).toBeNull();
  });
});
