// The Windows leg of the product run (#7640).
//
// Pins:
//   - product-run-windows.yml runs product-run.sh unattended on a Windows
//     runner, building the test app with the shared recipe, read-only;
//   - it has no schedule of its own (a cron would run main's YAML, #4847) and
//     is not a scheduled lane until a dispatched run is green;
//   - release-candidate.yml calls it on the candidate commit, neither skipped
//     nor tolerated, so the release gate's product-run check covers Windows;
//   - product-run.sh runs its Python helpers through uv, never a `python3` on
//     PATH, which a Windows runner does not have;
//   - it provisions the native sshd fixture (with the jump host and the release
//     agent build) before the run and tears it down with the shared teardown
//     action, as the nightly does, so the SSH and agent phases run (#7651).
// Text-based like the other workflow tests: the workflow layout is the contract.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { LANES, triggersOf } from "./scheduled-lanes.mjs";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const WINDOWS = read(".github/workflows/product-run-windows.yml");
const CANDIDATE = read(".github/workflows/release-candidate.yml");
const SCRIPT = read("scripts/internal/product-run.sh");
const NIGHTLY = read(".github/workflows/system-integration.yml");
const TEARDOWN = read(".github/actions/native-sshd-fixture-down/action.yml");

/** The body of one top-level job in `text`, up to the next job. */
function jobBody(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`);
  expect(start, `job ${id}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

const withoutComments = (text) => text.replace(/^\s*#.*$/gm, "");

describe("product-run-windows.yml", () => {
  const job = jobBody(WINDOWS, "product-run");

  it("is dispatched or called, never scheduled, and only registers on a push", () => {
    expect(triggersOf(WINDOWS).sort()).toEqual(["push", "workflow_call", "workflow_dispatch"]);
    expect(LANES.find((l) => l.file === "product-run-windows.yml")).toBeUndefined();
    expect(job).toMatch(/^ {4}if: github\.event_name != 'push'$/m);
    expect(WINDOWS).toMatch(
      /push:\n {4}branches: \[develop\]\n {4}paths:\n {6}- "\.github\/workflows\/product-run-windows\.yml"\n/
    );
  });

  it("runs on Windows, time-bounded, with a read-only token", () => {
    expect(job).toMatch(/^ {4}runs-on: windows-latest$/m);
    const { timeoutMinutes } = parseWorkflowJobs(WINDOWS).get("product-run");
    expect(Number.isInteger(timeoutMinutes) && timeoutMinutes <= 360).toBe(true);
    expect(WINDOWS).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(withoutComments(WINDOWS)).not.toMatch(/: write\b|secrets\./);
  });

  it("checks out the requested commit and builds the test app with the shared recipe", () => {
    expect(job).toContain("ref: ${{ inputs.ref || github.sha }}");
    expect(job).toContain("scripts/internal/build-system-test-app.sh --debug --no-bundle");
    expect(job).toContain("pnpm install --frozen-lockfile --ignore-scripts");
  });

  it("runs the product run unattended and uploads the run with its review hand-off", () => {
    expect(job).toContain("run: scripts/internal/product-run.sh --unattended --no-open");
    expect(job).toContain("cp .config/dev.local.json.example dev.local.json");
    expect(job).toContain("termihub_harness.product_run.ci_summary");
    expect(job).toMatch(
      /name: product-run-windows\n {10}path: tests\/system\/artifacts\/product-run\//
    );
  });
});

describe("the native sshd fixture of the Windows product run (#7651)", () => {
  const job = jobBody(WINDOWS, "product-run");
  const at = (needle) => {
    const i = job.indexOf(needle);
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };

  it("builds the release agent and provisions the fixture before the run", () => {
    const run = at("run: scripts/internal/product-run.sh --unattended --no-open");
    expect(at("run: cargo build --release -p termihub-agent")).toBeLessThan(run);
    const up = at("scripts/internal/native-sshd-fixture.sh up --github-env --jump-host");
    expect(up).toBeLessThan(run);
    expect(job).toContain("--default-shell bash");
    // The session home the SSH and agent phases work under, after `up`.
    const home = at("TERMIHUB_NATIVE_SSHD_HOME=");
    expect(home).toBeGreaterThan(up);
    expect(home).toBeLessThan(run);
  });

  it("tears it down at the end, always, with the nightly's shared teardown", () => {
    const step = job.slice(at("- name: Tear down the native sshd fixture"));
    expect(step).toMatch(
      /^ {8}if: always\(\)\n {8}uses: \.\/\.github\/actions\/native-sshd-fixture-down\n {8}with:\n {10}job-status: \$\{\{ job\.status \}\}/m
    );
    expect(at("- name: Tear down the native sshd fixture")).toBeGreaterThan(
      at("run: scripts/internal/product-run.sh --unattended --no-open")
    );
    expect(withoutComments(job)).not.toContain("native-sshd-fixture.sh down");
  });

  it("is the teardown the nightly's native sshd legs use too", () => {
    const uses = NIGHTLY.match(/uses: \.\/\.github\/actions\/native-sshd-fixture-down\n/g) ?? [];
    expect(uses.length).toBe(2);
    expect(withoutComments(NIGHTLY)).not.toContain("native-sshd-fixture.sh down");
    expect(TEARDOWN).toContain("scripts/internal/native-sshd-fixture.sh down");
    expect(TEARDOWN).toContain('if [ "$JOB_STATUS" != "success" ]');
    expect(TEARDOWN).toMatch(/for log in sshd\.log jump_sshd\.log; do/);
  });
});

describe("release-candidate.yml runs the Windows product run (#7640)", () => {
  it("calls it on the candidate commit, neither skipped nor tolerated", () => {
    const body = jobBody(CANDIDATE, "product-run-windows");
    expect(body).toMatch(/^ {4}uses: \.\/\.github\/workflows\/product-run-windows\.yml\s*$/m);
    expect(body).toContain("ref: ${{ github.sha }}");
    const job = parseWorkflowJobs(CANDIDATE).get("product-run-windows");
    expect(job.if).toBeUndefined();
    expect(job.continueOnError).toBe(false);
  });
});

describe("product-run.sh on Windows", () => {
  it("runs its Python helpers through uv, never a python3 on PATH", () => {
    const code = withoutComments(SCRIPT);
    expect(code).not.toMatch(/\bpython3\b/);
    expect(code).not.toMatch(/\.\/scripts\/internal\/product-run-review\.py\b/);
    expect(code).toContain("uv run --frozen --project tests/system python");
  });
});
