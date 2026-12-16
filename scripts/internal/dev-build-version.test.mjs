// Guards for dev-build agent identity (#7666).
//
// Dev builds used to carry the release version and the release signature, so a
// release desktop or agent could not tell a develop build from the release.
// These tests pin the fix on the CI side:
//   - dev builds stamp a `-dev.<run>` version into the agent and desktop crates
//     before they are compiled, and release builds never do;
//   - dev agents are signed with the dev key (AGENT_UPDATE_DEV_SIGNING_KEY,
//     trusted through update-signing-dev.pub.pem), never with the release key,
//     and the signing step fails clearly when the dev key is not configured.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEV_VERSION_CRATES, devVersion, stampCargoToml } from "./dev-build-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts/internal/dev-build-version.mjs");
const DEV_BUILD = readFileSync(path.join(ROOT, ".github/workflows/dev-build.yml"), "utf8");
const RELEASE = readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");

/** Top-level job ids → their raw body text, in file order. */
function jobBodies(text) {
  const jobsStart = text.indexOf("\njobs:\n");
  expect(jobsStart).toBeGreaterThan(-1);
  const body = text.slice(jobsStart + "\njobs:\n".length);
  const bodies = new Map();
  const starts = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  starts.forEach((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : body.length;
    bodies.set(m[1], body.slice(m.index, end));
  });
  return bodies;
}

/** The text of the step named `name` in a job body (up to the next step). */
function stepBody(jobBody, name) {
  const start = jobBody.indexOf(`- name: ${name}`);
  if (start < 0) return null;
  const next = jobBody.indexOf("\n      - name:", start + 1);
  return jobBody.slice(start, next < 0 ? jobBody.length : next);
}

const CARGO_TOML = `[package]
name = "termihub-agent"
version = "0.1.0"
edition = "2021"

[dependencies]
semver = { version = "1.0.0" }
other = "0.1.0"

[workspace.package]
version = "0.1.0"
`;

describe("dev version stamping (#7666)", () => {
  it("appends a -dev.<run> pre-release to the base version", () => {
    expect(devVersion("0.1.0", "42")).toBe("0.1.0-dev.42");
    expect(devVersion("1.2.3", 7)).toBe("1.2.3-dev.7");
  });

  it("refuses a run number that is not a positive integer", () => {
    for (const bad of ["", "0", "-1", "1.5", "abc", "12a"]) {
      expect(() => devVersion("0.1.0", bad)).toThrow(/run number/);
    }
  });

  it("refuses a base that is already a pre-release (never stamps twice)", () => {
    expect(() => devVersion("0.1.0-dev.3", 4)).toThrow(/already/);
    expect(() => devVersion("0.2.0-beta.1", 4)).toThrow(/already/);
  });

  it("rewrites only the [package] version", () => {
    const { text, from, to } = stampCargoToml(CARGO_TOML, 42);
    expect(from).toBe("0.1.0");
    expect(to).toBe("0.1.0-dev.42");
    expect(text).toContain('[package]\nname = "termihub-agent"\nversion = "0.1.0-dev.42"\n');
    expect(text).toContain('semver = { version = "1.0.0" }');
    expect(text).toContain('other = "0.1.0"');
    expect(text).toContain('[workspace.package]\nversion = "0.1.0"\n');
  });

  it("stamps the agent and the desktop crate", () => {
    expect(DEV_VERSION_CRATES).toEqual(["crates/agent/Cargo.toml", "app/src-tauri/Cargo.toml"]);
    for (const file of DEV_VERSION_CRATES) {
      const { to } = stampCargoToml(readFileSync(path.join(ROOT, file), "utf8"), 1);
      expect(to).toMatch(/^\d+\.\d+\.\d+-dev\.1$/);
    }
  });

  describe("CLI", () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "dev-build-version-"));
      for (const file of DEV_VERSION_CRATES) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), CARGO_TOML);
      }
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const run = (...args) =>
      spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd: dir });

    it("stamps every crate and prints the dev version", () => {
      const r = run("stamp", "--run", "42", "--root", dir);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.trim().split("\n").at(-1)).toBe("0.1.0-dev.42");
      for (const file of DEV_VERSION_CRATES) {
        expect(readFileSync(path.join(dir, file), "utf8")).toContain('version = "0.1.0-dev.42"');
      }
    });

    it("fails on a second stamp and without a run number", () => {
      expect(run("stamp", "--run", "42", "--root", dir).status).toBe(0);
      expect(run("stamp", "--run", "43", "--root", dir).status).not.toBe(0);
      expect(run("stamp", "--root", dir).status).not.toBe(0);
    });
  });
});

describe("dev-build.yml dev identity (#7666)", () => {
  const jobs = jobBodies(DEV_BUILD);
  const builds = {
    "build-app": "Build Tauri app",
    "build-agents-linux": "Build agent",
    "build-agents-macos": "Build agent",
    "build-agents-windows": "Build agent",
  };

  it.each(Object.entries(builds))("%s stamps the dev version before '%s'", (job, buildStep) => {
    const body = jobs.get(job);
    expect(body, job).toBeDefined();
    const stamp = stepBody(body, "Stamp the dev version");
    expect(stamp, `${job} has no 'Stamp the dev version' step`).not.toBeNull();
    expect(stamp).toMatch(/dev-build-version\.mjs stamp --run "\$\{\{ github\.run_number \}\}"/);
    expect(body.indexOf("- name: Stamp the dev version")).toBeLessThan(
      body.indexOf(`- name: ${buildStep}`)
    );
  });

  it("signs dev agents with the dev key only, and fails without it", () => {
    const sign = stepBody(jobs.get("publish-release"), "Sign agent binaries");
    expect(sign).not.toBeNull();
    expect(sign).toContain("secrets.AGENT_UPDATE_DEV_SIGNING_KEY");
    expect(sign).toContain("crates/agent/keys/update-signing-dev.pub.pem");
    expect(sign).not.toMatch(/secrets\.AGENT_UPDATE_SIGNING_KEY\b/);
    expect(sign).not.toMatch(/secrets\.AGENT_UPDATE_SIGNING_KEY_NEXT\b/);
    expect(sign).toContain("::error");
    expect(sign).not.toMatch(/exit 0/);
  });

  it("keeps the release workflow on the release key and the release version", () => {
    expect(RELEASE).not.toContain("AGENT_UPDATE_DEV_SIGNING_KEY");
    expect(RELEASE).not.toContain("update-signing-dev.pub.pem");
    expect(RELEASE).not.toContain("dev-build-version.mjs");
  });
});
