// The Linux-hosted Windows-target clippy of Rust Code Quality (#7321): the
// workflow must install what the script needs, and run it on Rust PRs.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "windows-target-clippy.sh");
const WORKFLOW = readFileSync(
  path.resolve(HERE, "..", "..", ".github", "workflows", "code-quality.yml"),
  "utf8"
);

/** The YAML of one job of code-quality.yml. */
function jobText(id) {
  const start = WORKFLOW.indexOf(`\n  ${id}:\n`);
  expect(start, `no ${id} job`).toBeGreaterThan(-1);
  const next = WORKFLOW.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? WORKFLOW.slice(start) : WORKFLOW.slice(start, start + 1 + next);
}

describe.skipIf(process.platform === "win32")("windows-target-clippy.sh", () => {
  it("lints core and the agent for the Windows target, warnings as errors", () => {
    const r = spawnSync("bash", [SCRIPT, "--print"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(
      "cargo clippy --locked --target x86_64-pc-windows-gnu -p termihub-core " +
        "-p termihub-agent --all-targets --all-features -- -D warnings"
    );
  });

  it("refuses unknown arguments", () => {
    expect(spawnSync("bash", [SCRIPT, "--fix"], { encoding: "utf8" }).status).toBe(2);
  });

  it("exits 3, naming what is missing, without the cross toolchain", () => {
    const r = spawnSync("bash", [SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, CC_x86_64_pc_windows_gnu: "/nonexistent/mingw-gcc" },
    });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/windows-target-clippy: missing .*\/nonexistent\/mingw-gcc/);
  });
});

describe("code-quality.yml rust-quality", () => {
  const job = jobText("rust-quality");

  it("runs the script on Rust changes, on the Linux runner of the PR lane", () => {
    expect(parseWorkflowJobs(WORKFLOW).get("rust-quality")).toBeDefined();
    expect(job).toMatch(/\n {4}runs-on: ubuntu-latest\n/);
    expect(job).toMatch(
      /if: env\.AREA_RUST_LINT == 'true'\n\s+run: scripts\/internal\/windows-target-clippy\.sh\n/
    );
  });

  it("installs the Rust target and the mingw compiler before it", () => {
    const at = job.indexOf("scripts/internal/windows-target-clippy.sh");
    expect(job.indexOf("targets: x86_64-pc-windows-gnu")).toBeGreaterThan(-1);
    expect(job.indexOf("targets: x86_64-pc-windows-gnu")).toBeLessThan(at);
    expect(job.indexOf("gcc-mingw-w64-x86-64")).toBeGreaterThan(-1);
    expect(job.indexOf("gcc-mingw-w64-x86-64")).toBeLessThan(at);
  });

  it("is part of the PR Gate, and the Windows runner still lints after the merge", () => {
    expect(jobText("pr-gate")).toMatch(/\n {6}- rust-quality\n/);
    expect(jobText("rust-quality-windows")).toContain("cargo clippy --workspace");
  });
});
