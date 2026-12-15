import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CI_LOCAL_JOBS,
  LOCK_HASH_MARKER,
  coreFeatures,
  depsState,
  isShellScript,
  lockfileHash,
  notReproducedLines,
  recordDeps,
  workflowJobIds,
} from "./ci-local.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(path.join(REPO_ROOT, rel), "utf8");

/** Gate titles a ci-local script runs or skips, with check.sh/.cmd folded. */
function gateTitles(text) {
  const titles = [...text.matchAll(/:?(?:run_gate|skip_gate) "([^"]+)"/g)].map((m) => m[1]);
  return new Set(
    titles.map((title) => (title.startsWith("Quality checks") ? "Quality checks" : title))
  );
}

describe("workflowJobIds", () => {
  it("lists the top-level job ids only", () => {
    const text = [
      "name: X",
      "on: push",
      "jobs:",
      "  # a comment",
      "  first:",
      "    name: First",
      "    steps:",
      "      - run: echo",
      "  second-job:",
      "    runs-on: ubuntu-latest",
    ].join("\n");
    expect(workflowJobIds(text)).toEqual(["first", "second-job"]);
  });
});

describe("coreFeatures", () => {
  it("returns every termihub-core feature except default, sorted", () => {
    const metadata = {
      packages: [
        { name: "termihub", features: { default: [], other: [] } },
        { name: "termihub-core", features: { ssh: [], default: ["ssh"], "ftp-test-support": [] } },
      ],
    };
    expect(coreFeatures(metadata)).toEqual(["ftp-test-support", "ssh"]);
  });

  it("throws when termihub-core is missing", () => {
    expect(() => coreFeatures({ packages: [] })).toThrow(/termihub-core/);
  });
});

describe("isShellScript", () => {
  const head = (lines) => (file) => lines[file] ?? "";

  it("takes shell extensions and shebang-only executables", () => {
    const heads = head({ "scripts/hooks/pre-push": "#!/usr/bin/env bash", "bin/x": "#!/bin/sh" });
    expect(isShellScript("scripts/dev.sh", heads)).toBe(true);
    expect(isShellScript("scripts/hooks/pre-push", heads)).toBe(true);
    expect(isShellScript("bin/x", heads)).toBe(true);
  });

  it("skips other files, other interpreters and vendored trees", () => {
    const heads = head({ tool: "#!/usr/bin/env python3", Makefile: "all:" });
    expect(isShellScript("tool", heads)).toBe(false);
    expect(isShellScript("Makefile", heads)).toBe(false);
    expect(isShellScript("scripts/x.mjs", heads)).toBe(false);
    expect(isShellScript("target/debug/x.sh", heads)).toBe(false);
    expect(isShellScript("node_modules/a/b.sh", heads)).toBe(false);
  });
});

// The drift guard (#4358, TOOL2-004): ci-local had silently fallen behind
// code-quality.yml while still printing "ALL CI GATES PASSED".
describe("ci-local stays in sync with code-quality.yml", () => {
  const sh = read("scripts/ci-local.sh");
  const cmd = read("scripts/ci-local.cmd");

  it("maps every code-quality.yml job, and nothing else", () => {
    const jobs = workflowJobIds(read(".github/workflows/code-quality.yml"));
    expect(jobs.length).toBeGreaterThan(10);
    expect(Object.keys(CI_LOCAL_JOBS).sort()).toEqual([...jobs].sort());
  });

  it("gives each job either gates or a not-reproduced reason", () => {
    for (const [job, entry] of Object.entries(CI_LOCAL_JOBS)) {
      const hasGates = Array.isArray(entry.gates) && entry.gates.length > 0;
      expect(hasGates !== Boolean(entry.notReproduced), job).toBe(true);
    }
  });

  it.each([
    ["ci-local.sh", sh],
    ["ci-local.cmd", cmd],
  ])("%s runs every mapped gate", (_name, text) => {
    const titles = gateTitles(text);
    for (const entry of Object.values(CI_LOCAL_JOBS)) {
      for (const gate of entry.gates ?? []) expect(titles, gate).toContain(gate);
    }
  });

  it("runs the same gates in ci-local.sh and ci-local.cmd", () => {
    expect([...gateTitles(cmd)].sort()).toEqual([...gateTitles(sh)].sort());
  });

  it("derives the core feature list instead of hard-coding it", () => {
    // The old hand-kept list missed six features core/Cargo.toml defines.
    for (const text of [sh, cmd]) {
      expect(text).toContain("ci-local.mjs core-features");
      expect(text).not.toMatch(/mock-remote-desktop/);
    }
  });

  it("no longer claims to reproduce every CI gate", () => {
    for (const text of [sh, cmd]) {
      expect(text).not.toContain("ALL CI GATES PASSED");
      expect(text).toContain("ci-local.mjs not-reproduced");
    }
    expect(notReproducedLines().length).toBeGreaterThan(0);
  });
});

// #7142: a stale node_modules after develop added a dependency (@types/node,
// #7116) failed the gate with a confusing TS2688 instead of reinstalling.
describe("node_modules freshness", () => {
  const dirs = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  /** A scratch repo root with the given lockfile and, optionally, node_modules. */
  function scratch({ lock = "lockfileVersion: '9.0'\n", modules = true } = {}) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ci-local-deps-"));
    dirs.push(dir);
    if (lock !== null) writeFileSync(path.join(dir, "pnpm-lock.yaml"), lock);
    if (modules) mkdirSync(path.join(dir, "node_modules"));
    return dir;
  }

  it("hashes CRLF and LF lockfiles alike", () => {
    expect(lockfileHash("a: 1\r\nb: 2\r\n")).toBe(lockfileHash("a: 1\nb: 2\n"));
    expect(lockfileHash("a: 1\n")).not.toBe(lockfileHash("a: 2\n"));
  });

  it("is stale when node_modules is missing", () => {
    expect(depsState(scratch({ modules: false }))).toEqual({
      fresh: false,
      reason: "node_modules is missing",
    });
  });

  it("is stale when node_modules has no install marker", () => {
    const state = depsState(scratch());
    expect(state.fresh).toBe(false);
    expect(state.reason).toMatch(/no ci-local install marker/);
  });

  it("is fresh after recording, and stale once the lockfile changes", () => {
    const dir = scratch();
    recordDeps(dir);
    expect(existsSync(path.join(dir, LOCK_HASH_MARKER))).toBe(true);
    expect(depsState(dir).fresh).toBe(true);
    writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nnew: dep\n");
    expect(depsState(dir)).toEqual({
      fresh: false,
      reason: "pnpm-lock.yaml changed since node_modules was installed",
    });
  });

  it("leaves an existing install alone when there is no lockfile", () => {
    expect(depsState(scratch({ lock: null })).fresh).toBe(true);
  });

  it.each([
    ["ci-local.sh", "scripts/ci-local.sh"],
    ["ci-local.cmd", "scripts/ci-local.cmd"],
  ])("%s reinstalls with --frozen-lockfile and records the marker", (_name, file) => {
    const text = read(file);
    expect(text).toMatch(/ci-local\.mjs deps-check/);
    expect(text).toMatch(/pnpm install --frozen-lockfile/);
    expect(text).toMatch(/ci-local\.mjs deps-record/);
    expect(text).toMatch(/'pnpm install --frozen-lockfile' failed \(exit .+\); no gate ran\./);
    // The old "only when node_modules is missing" install is gone.
    expect(text).not.toMatch(/node_modules missing, running pnpm install/);
  });

  // Runs the real ci-local.sh against a throwaway repo with a stub pnpm, up to
  // the point where the gates start (they need the real toolchain).
  describe.skipIf(process.platform === "win32")("ci-local.sh, run for real", () => {
    function fakeRepo() {
      const dir = scratch();
      mkdirSync(path.join(dir, "scripts", "internal"), { recursive: true });
      for (const rel of [
        "scripts/ci-local.sh",
        "scripts/internal/ci-local.mjs",
        "scripts/internal/is-main-module.mjs",
      ]) {
        copyFileSync(path.join(REPO_ROOT, rel), path.join(dir, rel));
      }
      chmodSync(path.join(dir, "scripts", "ci-local.sh"), 0o755);
      // A failing scripts/check.sh stands in for the gates: the run stops there.
      writeFileSync(path.join(dir, "scripts", "check.sh"), "#!/usr/bin/env bash\nexit 3\n");
      chmodSync(path.join(dir, "scripts", "check.sh"), 0o755);
      const bin = path.join(dir, ".stub-bin");
      mkdirSync(bin);
      // pnpm: log every call; `install` exits with $STUB_INSTALL_RC.
      writeFileSync(
        path.join(bin, "pnpm"),
        [
          "#!/usr/bin/env bash",
          'echo "pnpm $*" >>"$STUB_LOG"',
          'if [ "$1" = install ]; then echo "ERR_PNPM_STUB install failed" >&2; exit "${STUB_INSTALL_RC:-0}"; fi',
          "exit 0",
          "",
        ].join("\n")
      );
      chmodSync(path.join(bin, "pnpm"), 0o755);
      spawnSync("git", ["init", "-q"], { cwd: dir });
      return { dir, bin, log: path.join(dir, ".stub-log") };
    }
    function run({ dir, bin, log }, installRc = 0) {
      writeFileSync(log, "");
      const result = spawnSync("bash", ["scripts/ci-local.sh", "--quick"], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          STUB_LOG: log,
          STUB_INSTALL_RC: String(installRc),
        },
      });
      const installs = readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("pnpm install"));
      return { ...result, installs };
    }

    it("installs on the first run, skips when unchanged, reinstalls when the lockfile changed", () => {
      const repo = fakeRepo();
      const first = run(repo);
      expect(first.installs).toEqual(["pnpm install --frozen-lockfile"]);
      expect(first.stdout).toMatch(/no ci-local install marker/);
      expect(first.stdout).toMatch(/=== Quality checks/);

      expect(run(repo).installs).toEqual([]);

      writeFileSync(path.join(repo.dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nnew: dep\n");
      const changed = run(repo);
      expect(changed.installs).toEqual(["pnpm install --frozen-lockfile"]);
      expect(changed.stdout).toMatch(/pnpm-lock\.yaml changed since node_modules was installed/);
      expect(run(repo).installs).toEqual([]);
    });

    it("stops before any gate and names the cause when the install fails", () => {
      const repo = fakeRepo();
      const failed = run(repo, 7);
      expect(failed.status).toBe(1);
      expect(failed.installs).toEqual(["pnpm install --frozen-lockfile"]);
      expect(failed.stderr).toMatch(/ERR_PNPM_STUB install failed/);
      expect(failed.stderr).toMatch(
        /'pnpm install --frozen-lockfile' failed \(exit 7\); no gate ran\./
      );
      expect(failed.stdout).not.toMatch(/=== Quality checks/);
      // No marker, so the next run tries again.
      expect(existsSync(path.join(repo.dir, LOCK_HASH_MARKER))).toBe(false);
    });
  });
});
