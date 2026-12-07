// @vitest-environment node
// `harness-coverage.sh report` must not hide a missing frontend half (#6712):
// a converter crash used to vanish behind `|| true` and leave a Rust-only
// "whole-app" figure.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./harness-coverage.sh", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));

const loc = (line) => ({ start: { line, column: 0 }, end: { line, column: 5 } });
const DUMP = {
  [`${REPO}src/a.ts`]: {
    path: `${REPO}src/a.ts`,
    hash: "h1",
    statementMap: { 0: loc(1), 1: loc(2) },
    fnMap: {},
    branchMap: {},
    s: { 0: 1, 1: 0 },
    f: {},
    b: {},
  },
};

function runReport({ dumps = [], frontendFlag = "1" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "hcov-"));
  const covDir = path.join(dir, "cov");
  const frontend = path.join(covDir, "frontend");
  mkdirSync(frontend, { recursive: true });
  dumps.forEach((text, i) => writeFileSync(path.join(frontend, `d${i}.json`), text));
  const out = path.join(dir, "out");
  const summary = path.join(dir, "summary.md");
  writeFileSync(summary, "");
  const env = {
    ...process.env,
    TERMIHUB_HARNESS_COVERAGE_DIR: covDir,
    GITHUB_STEP_SUMMARY: summary,
  };
  delete env.CARGO_LLVM_COV;
  if (frontendFlag === null) delete env.TERMIHUB_FRONTEND_COVERAGE;
  else env.TERMIHUB_FRONTEND_COVERAGE = frontendFlag;
  const res = spawnSync("bash", [SCRIPT, "report", "--out-dir", out, "--branch", "t"], {
    cwd: REPO,
    env,
    encoding: "utf8",
  });
  const metaPath = path.join(out, "harness-coverage.json");
  return {
    ...res,
    meta: existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null,
    summary: readFileSync(summary, "utf8"),
    out,
  };
}

const describeUnix = process.platform === "win32" ? describe.skip : describe;

describeUnix("harness-coverage.sh report", () => {
  it("passes and records the frontend half when the dumps convert", () => {
    const r = runReport({ dumps: [JSON.stringify(DUMP), JSON.stringify(DUMP)] });
    expect(r.status).toBe(0);
    expect(r.meta).toMatchObject({ frontend: true, rust: false, branch: "t" });
    expect(readFileSync(path.join(r.out, "harness.lcov"), "utf8")).toContain("SF:src/a.ts");
    expect(r.stdout).not.toContain("::error");
    expect(r.summary).toBe("");
  });

  it("fails loudly when the converter cannot produce the frontend half", () => {
    const r = runReport({ dumps: ["{", "{}"] });
    expect(r.status).toBe(1);
    expect(r.meta).toMatchObject({ frontend: false });
    expect(r.stdout).toContain("::error title=Harness coverage::frontend coverage missing");
    expect(r.stdout).toContain("istanbul-to-lcov.mjs exited 1 on 2 dump(s)");
    expect(r.summary).toContain("Harness frontend coverage missing");
  });

  it("fails loudly when an instrumented run left no dumps", () => {
    const r = runReport({ dumps: [] });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("no frontend dumps in");
  });

  it("stays quiet when the frontend was never meant to be measured", () => {
    const r = runReport({ dumps: [], frontendFlag: null });
    expect(r.status).toBe(0);
    expect(r.meta).toMatchObject({ frontend: false, rust: false });
    expect(r.summary).toBe("");
  });
});
