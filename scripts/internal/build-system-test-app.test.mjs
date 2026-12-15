// @vitest-environment node
// build-system-test-app.sh must bake develop's agent into a test app built on
// any branch (#7447): app/src-tauri/build.rs takes TERMIHUB_BUILD_BRANCH from git
// otherwise, and every branch but develop downloads main's stale `dev-latest`.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./build-system-test-app.sh", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));

function agentTag(args, env = {}) {
  const base = { ...process.env };
  for (const k of ["TERMIHUB_BUILD_BRANCH", "TERMIHUB_DEV_BUILD", "CI", "GITHUB_ACTIONS"]) {
    delete base[k];
  }
  const res = spawnSync("bash", [SCRIPT, ...args, "--print-agent-tag"], {
    cwd: REPO,
    env: { ...base, ...env },
    encoding: "utf8",
  });
  expect(res.status, res.stderr).toBe(0);
  return res.stdout.trim();
}

const describeUnix = process.platform === "win32" ? describe.skip : describe;

describeUnix("build-system-test-app.sh agent download tag (#7447)", () => {
  it("defaults a local debug build to develop's agent, whatever the branch", () => {
    expect(agentTag(["--debug"])).toBe("dev-develop-latest");
  });

  it("keeps TERMIHUB_BUILD_BRANCH as an override", () => {
    expect(agentTag(["--debug"], { TERMIHUB_BUILD_BRANCH: "main" })).toBe("dev-latest");
    expect(agentTag(["--debug"], { TERMIHUB_BUILD_BRANCH: "develop" })).toBe("dev-develop-latest");
  });

  it("leaves CI on the checked-out branch, as before", () => {
    // In CI build.rs reads the branch from git; the script must not pin develop.
    const branch =
      spawnSync("git", ["branch", "--show-current"], {
        cwd: REPO,
        encoding: "utf8",
      }).stdout.trim() || "unknown";
    const expected = branch === "develop" ? "dev-develop-latest" : "dev-latest";
    expect(agentTag(["--debug"], { CI: "true" })).toBe(expected);
    expect(agentTag(["--debug"], { GITHUB_ACTIONS: "true" })).toBe(expected);
  });

  it("gives a release build the version tag, and a dev-flagged one the branch tag", () => {
    const { version } = JSON.parse(
      readFileSync(new URL("../../app/src-tauri/tauri.conf.json", import.meta.url), "utf8")
    );
    const expected = version.endsWith("-dev") ? "dev-develop-latest" : `v${version}`;
    expect(agentTag(["--release"])).toBe(expected);
    expect(agentTag(["--release"], { TERMIHUB_DEV_BUILD: "1" })).toBe("dev-develop-latest");
  });
});
