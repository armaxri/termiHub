// Pins the release channel rule (#7211). The desktop update check, the in-app
// updater (releases/latest/download/latest.json) and the agent self-updater all
// follow GitHub's "Latest release" marker, which never points at a prerelease.
// v0.1.0 therefore ships as a normal (stable) release titled "Public Beta"
// (maintainer decision 2026-12-09). These tests fail if a plain vX.Y.Z tag can
// silently become a prerelease again, or if release.yml stops using the shared
// rule in scripts/internal/release-channel.sh.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts/internal/release-channel.sh");

function channel(version, stableVar) {
  const env = { ...process.env };
  delete env.TERMIHUB_STABLE_RELEASE;
  if (stableVar !== undefined) env.TERMIHUB_STABLE_RELEASE = stableVar;
  const r = spawnSync("bash", [SCRIPT, version], { encoding: "utf8", env });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr };
}

// The script is bash; the Unix legs cover it (same as release-cut.test.mjs).
const describeUnix = process.platform === "win32" ? describe.skip : describe;

describeUnix("release-channel.sh", () => {
  it("makes a plain X.Y.Z stable by default, so update checks see it", () => {
    expect(channel("0.1.0")).toEqual({ status: 0, out: "stable", err: "" });
    expect(channel("v0.1.0").out).toBe("stable");
    expect(channel("0.1.0", "").out).toBe("stable");
    expect(channel("0.1.0", "true").out).toBe("stable");
  });

  it("makes a plain X.Y.Z a prerelease only on an explicit TERMIHUB_STABLE_RELEASE=false", () => {
    expect(channel("0.1.0", "false").out).toBe("prerelease");
  });

  it("always makes a semver prerelease tag a prerelease", () => {
    for (const v of ["0.2.0-beta.1", "v0.2.0-rc.3"]) {
      expect(channel(v).out).toBe("prerelease");
      expect(channel(v, "true").out).toBe("prerelease");
      expect(channel(v, "false").out).toBe("prerelease");
    }
  });

  it("refuses a mistyped variable instead of guessing a channel", () => {
    for (const bad of ["yes", "TRUE", "1", "False"]) {
      const r = channel("0.1.0", bad);
      expect(r.status).toBe(2);
      expect(r.out).toBe("");
      expect(r.err).toContain("must be 'true', 'false' or unset");
    }
  });

  it("refuses a missing or malformed version", () => {
    expect(channel("").status).toBe(2);
    expect(channel("0.1").status).toBe(2);
    expect(channel("latest").status).toBe(2);
  });
});

describe("release.yml uses the shared channel rule (#7211)", () => {
  const workflow = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  const start = workflow.indexOf("- name: Create GitHub Release (draft)");
  const step = workflow.slice(start, workflow.indexOf("\n  # ", start));

  it("decides --prerelease only through release-channel.sh", () => {
    expect(start).toBeGreaterThan(-1);
    expect(step).toContain('scripts/internal/release-channel.sh "$VERSION"');
    expect(step).toContain("TERMIHUB_STABLE_RELEASE: ${{ vars.TERMIHUB_STABLE_RELEASE }}");
    // Exactly one --prerelease, in the non-stable branch: no unconditional flag.
    expect(step.match(/--prerelease/g)).toHaveLength(1);
    expect(step).toMatch(/if \[ "\$channel" = stable \]; then[\s\S]*prerelease_flag=\(\)/);
  });

  it("titles every release Public Beta", () => {
    expect(step).toContain('--title "termiHub v${VERSION} — Public Beta"');
  });

  it("keeps the mark-latest job that promotes a stable release", () => {
    expect(workflow).toMatch(/\n {2}mark-latest:\n/);
    expect(workflow).toContain('gh release edit "$TAG" --latest');
  });
});

describe("README says Public Beta (#7211)", () => {
  it("names the release a Public Beta", () => {
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("Public Beta");
  });
});
