// Regression test for CI2-007 (#4360): the dev-build and release build jobs run
// third-party code (pnpm packages, every crate's build.rs) and used to do so
// with a contents: write token persisted in .git/config by actions/checkout.
// Pinned here:
//   - dev-build.yml defaults to contents: read; only publish-release writes;
//   - no checkout in any workflow or composite action persists its credentials
//     (#4729 extended this repo-wide), except an explicit allowlist of jobs that
//     push with the checkout's token, each with its reason;
//   - the app build jobs install frontend dependencies with --ignore-scripts;
//   - release.yml defaults to contents: read, and no job that installs
//     dependencies or compiles holds a write token: the build jobs hand their
//     outputs on as workflow artifacts to small write-scoped upload jobs that
//     check nothing out and run no package manager (#4730);
//   - a dispatched dry run of release.yml builds and checks every asset but can
//     never reach a write-scoped job (#4746); it runs every install smoke on
//     its own artifacts with read-only tokens (#6271);
//   - the split debug symbols take the same path: packaged by the read-only
//     build jobs, checked by check-release-assets, published by
//     upload-debug-symbols (#4504).
//   - the macOS signing phases (#5781) hold only the macOS app build
//     (build-app-macos), never the Windows/Linux build-app legs, and the steps
//     both app build jobs share stay identical (#5804).
// Text-based like release-draft.test.mjs: the workflow layout is the contract.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (name) => readFileSync(path.join(ROOT, ".github/workflows", name), "utf8");
const DEV_BUILD = read("dev-build.yml");
const RELEASE = read("release.yml");

/** The body of one top-level job in `text`, up to the next job. */
function jobBody(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`);
  expect(start, `job ${id}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Each actions/checkout step: from its `uses:` line to the next step. */
function checkoutSteps(text) {
  const steps = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const match = line.match(/^(\s*)(?:- )?uses: actions\/checkout@/);
    if (!match) return;
    const indent = match[1].length;
    const body = [line];
    for (const next of lines.slice(index + 1)) {
      const nextIndent = next.search(/\S/);
      if (nextIndent !== -1 && (nextIndent < indent || /^\s*- /.test(next))) break;
      body.push(next);
    }
    steps.push({ line: index + 1, body: body.join("\n") });
  });
  return steps;
}

describe("dev-build.yml token scope (CI2-007)", () => {
  it("defaults the workflow token to contents: read", () => {
    expect(DEV_BUILD).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(DEV_BUILD).not.toMatch(/^permissions:\n {2}contents: write/m);
  });

  it("grants contents: write to publish-release only", () => {
    expect(jobBody(DEV_BUILD, "publish-release")).toMatch(
      /\n {4}permissions:\n {6}contents: write\n/
    );
    const writers = [...parseWorkflowJobs(DEV_BUILD).keys()].filter((id) =>
      /contents: write/.test(jobBody(DEV_BUILD, id))
    );
    expect(writers).toEqual(["publish-release"]);
  });
});

/**
 * Jobs whose checkout must keep the token in .git/config because a later step
 * pushes, tags or otherwise authenticates git with it. Key: `<file>#<job>`,
 * value: why. Empty today: no workflow pushes (#5011 removed the lockfile-PR
 * chore), the dev/release publishers use the API (gh), and every git fetch is
 * anonymous against this public repo. A new entry must set
 * `persist-credentials: true` explicitly so the exception is visible in the YAML.
 */
const PERSISTING_ALLOWLIST = new Map([]);

/** Every workflow and composite action, as [repo-relative path, text]. */
function workflowFiles() {
  const files = [];
  const workflows = path.join(ROOT, ".github/workflows");
  for (const name of readdirSync(workflows).sort()) {
    if (/\.ya?ml$/.test(name)) files.push(`.github/workflows/${name}`);
  }
  const actions = path.join(ROOT, ".github/actions");
  for (const name of readdirSync(actions).sort()) {
    for (const file of ["action.yml", "action.yaml"]) {
      if (existsSync(path.join(actions, name, file))) files.push(`.github/actions/${name}/${file}`);
    }
  }
  return files.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]);
}

/** The top-level job id a 1-based line belongs to ("(composite)" for actions). */
function jobAt(text, line) {
  const before = text.split("\n").slice(0, line - 1);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const match = before[i].match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (match) return match[1];
    if (/^\S/.test(before[i]) && !/^jobs:/.test(before[i])) break;
  }
  return "(composite)";
}

/** Every checkout step in the repo, tagged with its file, line and job. */
const CHECKOUTS = workflowFiles().flatMap(([file, text]) =>
  checkoutSteps(text).map((step) => ({
    ...step,
    file,
    key: `${file.replace(/^\.github\/workflows\//, "")}#${jobAt(text, step.line)}`,
    where: `${file}:${step.line}`,
  }))
);

describe("checkouts never persist the token (CI2-007, #4729)", () => {
  it("finds the checkouts it guards, in dev-build.yml and release.yml too", () => {
    const files = new Set(CHECKOUTS.map((step) => step.file));
    expect(files).toContain(".github/workflows/dev-build.yml");
    expect(files).toContain(".github/workflows/release.yml");
    expect(CHECKOUTS.length).toBeGreaterThan(50);
  });

  it("sets persist-credentials: false on every checkout outside the allowlist", () => {
    const persisting = CHECKOUTS.filter(
      (step) =>
        !PERSISTING_ALLOWLIST.has(step.key) && !/\n\s+persist-credentials: false\b/.test(step.body)
    ).map((step) => `${step.where} (${step.key})`);
    expect(persisting).toEqual([]);
  });

  it("keeps each allowlist entry live, explicit and explained", () => {
    for (const [key, reason] of PERSISTING_ALLOWLIST) {
      expect(reason, key).toMatch(/\S{10,}/);
      const steps = CHECKOUTS.filter((step) => step.key === key);
      expect(steps.length, `${key} has no checkout`).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.body, step.where).toMatch(/\n\s+persist-credentials: true\b/);
      }
    }
  });
});

describe("app build jobs run no dependency lifecycle scripts (CI2-007)", () => {
  it.each([
    ["dev-build.yml", "build-app", DEV_BUILD],
    ["release.yml", "build-app", RELEASE],
    ["release.yml", "build-app-macos", RELEASE],
  ])("%s %s installs with --ignore-scripts", (_name, job, text) => {
    const installs = jobBody(text, job).match(/pnpm install[^\n]*/g) ?? [];
    expect(installs.length).toBeGreaterThan(0);
    for (const install of installs) expect(install).toContain("--ignore-scripts");
  });
});

/** The job-level `permissions:` map of a job body as { scope: level }. */
function jobPermissions(body) {
  const m = body.match(/\n {4}permissions:[ \t]*([^\n]*)\n((?: {6}[^\n]*\n)*)/);
  if (!m) return null;
  if (m[1].trim()) return { "*": m[1].trim() };
  const perms = {};
  for (const line of m[2].split("\n")) {
    const kv = line.match(/^ {6}([a-z-]+):\s*([a-z-]+)/);
    if (kv) perms[kv[1]] = kv[2];
  }
  return perms;
}

/** Drop full-line and trailing YAML comments so prose cannot satisfy a check. */
function stripComments(text) {
  return text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/\s+#.*$/, ""))
    .join("\n");
}

/** A job's steps as { name: step text without comments }, in order. */
function jobSteps(body) {
  const steps = new Map();
  const list = body.split("\n    steps:\n")[1] ?? "";
  for (const chunk of list.split(/\n(?= {6}- )/)) {
    const text = stripComments(chunk).trimEnd();
    const name = text.match(/^ {6}- name: ([^\n]+)/)?.[1];
    if (name) steps.set(name, text);
  }
  return steps;
}

/** Scopes a job body grants `write` (the workflow default when it has no block). */
function writeScopes(body, workflowDefault) {
  const perms = jobPermissions(body) ?? workflowDefault;
  return Object.entries(perms)
    .filter(([, level]) => level === "write" || level === "write-all")
    .map(([scope]) => scope);
}

/**
 * Anything that installs dependencies, sets up a toolchain or compiles: the
 * steps that run third-party code (lifecycle scripts, build.rs, tauri-action).
 */
const RUNS_DEPENDENCY_CODE =
  /\b(pnpm|npm|npx|yarn|cargo|cross|pip3?|uvx?)\b|setup-(rust|node|pnpm|cross)\b|tauri-apps\/tauri-action@|rust-cache@|install-action@/;

/** parseWorkflowJobs plus release.yml's multi-line flow `needs:` lists. */
function releaseJobs() {
  const jobs = parseWorkflowJobs(RELEASE);
  const flow =
    /^ {2}([A-Za-z0-9_-]+):\s*\n(?:(?! {2}\S)[^\n]*\n)*? {4}needs:\s*\n\s*\[([^\]]*)\]/gm;
  for (const [, id, list] of RELEASE.matchAll(flow)) {
    const job = jobs.get(id);
    if (job && job.needs.length === 0) {
      job.needs = list
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return jobs;
}

describe("release.yml token scope (CI2-007, #4730)", () => {
  const jobs = [...releaseJobs().keys()];

  it("defaults the workflow token to contents: read", () => {
    expect(RELEASE).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(RELEASE).not.toMatch(/^permissions:\n {2}contents: write/m);
  });

  it.each([
    "build-app",
    "build-app-macos",
    "agent-binaries-linux",
    "agent-binaries-macos",
    "agent-binaries-windows",
    "third-party-notices",
    "sbom-generate",
  ])("build job %s holds a read-only token and no OIDC", (id) => {
    expect(jobs).toContain(id);
    expect(jobPermissions(jobBody(RELEASE, id))).toEqual({ contents: "read" });
  });

  it("no job that installs dependencies or compiles holds a write token", () => {
    const offenders = jobs.filter((id) => {
      const body = jobBody(RELEASE, id);
      return (
        RUNS_DEPENDENCY_CODE.test(stripComments(body)) &&
        writeScopes(body, { contents: "read" }).length > 0
      );
    });
    expect(offenders).toEqual([]);
  });

  it.each([
    ["upload-app", "build-app"],
    ["upload-app", "build-app-macos"],
    ["upload-agent-binaries", "agent-binaries-linux"],
    ["upload-agent-binaries", "agent-binaries-macos"],
    ["upload-agent-binaries", "agent-binaries-windows"],
    ["upload-third-party-notices", "third-party-notices"],
    ["upload-debug-symbols", "build-app"],
    ["upload-debug-symbols", "build-app-macos"],
    ["upload-debug-symbols", "agent-binaries-linux"],
    ["upload-debug-symbols", "agent-binaries-macos"],
    ["upload-debug-symbols", "agent-binaries-windows"],
  ])("%s publishes what %s built", (upload, build) => {
    expect(releaseJobs().get(upload)?.needs ?? []).toContain(build);
  });

  it.each([
    "upload-app",
    "upload-agent-binaries",
    "upload-third-party-notices",
    "upload-debug-symbols",
  ])("%s checks nothing out and runs no repository or package-manager code", (id) => {
    const body = jobBody(RELEASE, id);
    expect(jobPermissions(body)).toEqual({
      contents: "write",
      "id-token": "write",
      attestations: "write",
    });
    const code = stripComments(body);
    const uses = [...code.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.some((u) => u.startsWith("actions/download-artifact@"))).toBe(true);
    expect(uses.some((u) => u.startsWith("actions/attest-build-provenance@"))).toBe(true);
    for (const u of uses) expect(u, u).toMatch(/^actions\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/);
    expect(uses.some((u) => u.startsWith("actions/checkout@"))).toBe(false);
    expect(code).not.toMatch(RUNS_DEPENDENCY_CODE);
    expect(code).not.toMatch(/\b(node|curl|wget)\b|\.\/|scripts\//);
    expect(code).toMatch(/gh release upload\b/);
  });

  it("only the publishing jobs hold contents: write", () => {
    const writers = jobs.filter((id) =>
      writeScopes(jobBody(RELEASE, id), { contents: "read" }).includes("contents")
    );
    expect(writers.sort()).toEqual(
      [
        "create-release",
        "mark-latest",
        "publish-release",
        "sbom",
        "sign-agent-binaries",
        "upload-agent-binaries",
        "upload-app",
        "upload-debug-symbols",
        "upload-third-party-notices",
        "verify-release",
      ].sort()
    );
  });

  it("grants id-token: write only to jobs that attest provenance", () => {
    for (const id of jobs) {
      const body = jobBody(RELEASE, id);
      if (writeScopes(body, { contents: "read" }).includes("id-token")) {
        expect(body, id).toMatch(/uses: actions\/attest-build-provenance@/);
      }
    }
  });
});

const TAG_PUSH_ONLY = "github.event_name == 'push'";

describe("release.yml dry run never reaches a write token (#4746)", () => {
  const jobs = releaseJobs();
  const ids = [...jobs.keys()];
  /**
   * Jobs a dispatched dry run can start: a job is skipped when its own `if` is
   * tag-push-only or any job it needs is skipped (no write job may override
   * that with an `if`, pinned below).
   */
  const reached = new Map();
  const runsInDryRun = (id) => {
    if (!reached.has(id)) {
      reached.set(id, false);
      const job = jobs.get(id);
      reached.set(id, job.if !== TAG_PUSH_ONLY && job.needs.every((n) => runsInDryRun(n)));
    }
    return reached.get(id);
  };
  const dryRunJobs = ids.filter((id) => runsInDryRun(id));

  it("is dispatchable only with a boolean dry_run input that defaults to true", () => {
    expect(RELEASE).toMatch(
      /\n {2}workflow_dispatch:\n {4}inputs:\n {6}dry_run:\n(?: {8}[^\n]*\n)*? {8}type: boolean\n/
    );
    expect(RELEASE).toMatch(/\n {6}dry_run:\n(?: {8}[^\n]*\n)*? {8}default: true\n/);
    const triggers = RELEASE.slice(RELEASE.indexOf("\non:\n"), RELEASE.indexOf("\npermissions:\n"));
    expect([...triggers.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1])).toEqual([
      "push",
      "workflow_dispatch",
    ]);
  });

  it("verify-version refuses a dispatch that is not a dry run", () => {
    const body = jobBody(RELEASE, "verify-version");
    expect(body).toContain(
      "if: github.event_name == 'workflow_dispatch' && inputs.dry_run != true"
    );
  });

  it("create-release runs on a tag push only", () => {
    expect(jobs.get("create-release").if).toBe(TAG_PUSH_ONLY);
  });

  it("every other write-scoped job directly needs create-release and has no if", () => {
    for (const id of ids) {
      if (id === "create-release") continue;
      if (writeScopes(jobBody(RELEASE, id), { contents: "read" }).length === 0) continue;
      expect(jobs.get(id).needs, id).toContain("create-release");
      expect(jobs.get(id).if, id).toBeUndefined();
    }
  });

  it("every job a dry run reaches is read-only", () => {
    const writers = dryRunJobs.filter(
      (id) => writeScopes(jobBody(RELEASE, id), { contents: "read" }).length > 0
    );
    expect(writers).toEqual([]);
  });

  it("a dry run builds every artifact and checks the asset set", () => {
    expect(dryRunJobs).toEqual(
      expect.arrayContaining([
        "verify-version",
        "verify-supply-chain",
        "verify-integration",
        "release-version",
        "build-app",
        "build-app-macos",
        "agent-binaries-linux",
        "agent-binaries-macos",
        "agent-binaries-windows",
        "third-party-notices",
        "sbom-generate",
        "sign-updater",
        "updater-manifest",
        "check-release-assets",
      ])
    );
    for (const id of dryRunJobs) {
      expect(jobBody(RELEASE, id), id).not.toContain("needs.create-release");
    }
    expect(jobPermissions(jobBody(RELEASE, "check-release-assets"))).toEqual({
      contents: "read",
    });
  });

  it("a dry run installs and launches its own artifacts, read-only (#6271)", () => {
    const smokes = [
      "dry-run-smoke-linux",
      "dry-run-smoke-linux-arm64",
      "dry-run-smoke-macos",
      "dry-run-smoke-windows",
      "dry-run-smoke-windows-arm64",
    ];
    expect(dryRunJobs).toEqual(expect.arrayContaining(smokes));
    for (const id of smokes) {
      expect(jobs.get(id).needs, id).toContain("check-release-assets");
      expect(writeScopes(jobBody(RELEASE, id), { contents: "read" }), id).toEqual([]);
    }
    // The publishing tail stays out of reach: no release, tag, upload or latest marker.
    for (const id of [
      "create-release",
      "upload-app",
      "upload-agent-binaries",
      "verify-release",
      "publish-release",
      "smoke-linux",
      "smoke-linux-arm64",
      "smoke-macos",
      "smoke-windows",
      "smoke-windows-arm64",
      "mark-latest",
    ]) {
      expect(dryRunJobs, id).not.toContain(id);
    }
  });

  it("release-version resolves the stand-in version without a token", () => {
    const body = jobBody(RELEASE, "release-version");
    expect(body).toMatch(/\n {4}permissions: \{\}\n/);
    expect(body).toContain("version=0.0.0-dryrun");
  });

  it("a dry run generates the SBOMs read-only and checks they are well-formed (#4484)", () => {
    expect(jobs.get("sbom-generate").needs).toContain("release-version");
    expect(jobs.get("sbom-generate").needs).not.toContain("create-release");
    expect(jobPermissions(jobBody(RELEASE, "sbom-generate"))).toEqual({ contents: "read" });
    expect(jobs.get("check-release-assets").needs).toContain("sbom-generate");
    const check = stripComments(jobBody(RELEASE, "check-release-assets"));
    expect(check).toMatch(/name: release-sboms\n/);
    expect(check).toMatch(/for c in desktop agent rdp-sidecar frontend; do/);
    expect(check).toMatch(/jq -e '\.bomFormat == "CycloneDX"/);
    // Attest + upload stay tag-only: sbom needs create-release, so a dry run skips it.
    expect(dryRunJobs).not.toContain("sbom");
    expect(jobs.get("sbom").needs).toContain("create-release");
  });

  it("a dry run packages and checks the debug symbols read-only (#4504)", () => {
    for (const id of [
      "build-app",
      "build-app-macos",
      "agent-binaries-linux",
      "agent-binaries-macos",
      "agent-binaries-windows",
    ]) {
      const body = stripComments(jobBody(RELEASE, id));
      expect(body, id).toMatch(/name: release-symbols-/);
      expect(body, id).toMatch(/debug-symbols\.mjs stage/);
      expect(jobs.get("upload-debug-symbols").needs).toContain(id);
    }
    const check = stripComments(jobBody(RELEASE, "check-release-assets"));
    expect(check).toMatch(/pattern: release-symbols-\*\n/);
    expect(check).toMatch(/debug-symbols\.mjs check /);
    expect(check).toMatch(/persist-credentials: false/);
    // Attest + upload stay tag-only.
    expect(dryRunJobs).not.toContain("upload-debug-symbols");
    expect(jobs.get("upload-debug-symbols").needs).toContain("create-release");
    expect(jobs.get("verify-release").needs).toContain("upload-debug-symbols");
  });

  it.each([
    "upload-app",
    "upload-agent-binaries",
    "upload-third-party-notices",
    "upload-debug-symbols",
    "sbom",
  ])("%s publishes only an asset set check-release-assets passed", (id) => {
    expect(jobs.get(id).needs).toContain("check-release-assets");
  });
});

describe("the updater private key never meets third-party build code (#5761)", () => {
  const jobs = [...releaseJobs().keys()];
  const KEY = /TAURI_SIGNING_PRIVATE_KEY/;
  const holders = jobs.filter((id) => KEY.test(stripComments(jobBody(RELEASE, id))));

  it("only sign-updater references the key, and no other workflow does", () => {
    expect(holders).toEqual(["sign-updater"]);
    for (const [file, text] of workflowFiles()) {
      if (file.endsWith("/release.yml")) continue;
      expect(stripComments(text), file).not.toMatch(KEY);
    }
  });

  it("no job that installs dependencies or compiles receives it", () => {
    const offenders = jobs.filter((id) => {
      const code = stripComments(jobBody(RELEASE, id));
      return RUNS_DEPENDENCY_CODE.test(code) && KEY.test(code);
    });
    expect(offenders).toEqual([]);
  });

  it("sign-updater is read-only, environment-bound and runs only first-party code", () => {
    const body = jobBody(RELEASE, "sign-updater");
    const code = stripComments(body);
    expect(jobPermissions(body)).toEqual({ contents: "read" });
    expect(code).toMatch(/\n {4}environment: updater-signing\n/);
    expect(code).not.toMatch(RUNS_DEPENDENCY_CODE);
    const uses = [...code.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
    for (const u of uses) expect(u, u).toMatch(/^actions\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/);
    expect(code).toMatch(/persist-credentials: false/);
    expect(code).toMatch(/sparse-checkout: \|\n\s+scripts\/internal\n\s+src-tauri\n/);
    expect(code).toContain("scripts/internal/updater-signing.sh install-signer");
    expect(code).toContain("scripts/internal/updater-signing.sh sign");
    expect(code).toContain("--digests updater-digests");
    // The key is in exactly one step's env (plus the presence check).
    expect(code.match(/secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/g)).toHaveLength(1);
    expect(code.match(/secrets\.TAURI_SIGNING_PRIVATE_KEY_PASSWORD \}\}/g)).toHaveLength(1);
  });

  it("build-app stages unsigned bundles and their digests for sign-updater", () => {
    const build = stripComments(jobBody(RELEASE, "build-app"));
    expect(build).toMatch(/name: release-updater-digest-\$\{\{ matrix\.platform \}\}\n/);
    expect(build).not.toMatch(/signer sign/);
    // macOS: sign-macos-app builds the updater bundle from the signed app.
    const mac = stripComments(jobBody(RELEASE, "build-app-macos"));
    expect(mac).not.toMatch(/release-updater-digest|signer sign/);
    const sign = releaseJobs().get("sign-updater");
    expect(sign.needs).toEqual(expect.arrayContaining(["build-app", "build-app-macos"]));
    expect(sign.needs).not.toContain("create-release");
    expect(stripComments(jobBody(RELEASE, "sign-updater"))).toMatch(
      /name: release-app-updater-signatures\n/
    );
    for (const id of ["updater-manifest", "check-release-assets", "upload-app"]) {
      expect(releaseJobs().get(id).needs, id).toContain("sign-updater");
    }
  });

  it("the release config does not make tauri build sign (no createUpdaterArtifacts)", () => {
    const config = JSON.parse(
      readFileSync(path.join(ROOT, "src-tauri", "tauri.updater.conf.json"), "utf8")
    );
    expect(config.bundle?.createUpdaterArtifacts).toBeUndefined();
  });

  it("pins the standalone signer by version and SHA-256", () => {
    const pin = JSON.parse(
      readFileSync(path.join(ROOT, "scripts", "internal", "updater-signer.json"), "utf8")
    );
    expect(pin.repo).toBe("tauri-apps/tauri");
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.keys(pin.assets)).toContain("linux-x86_64");
    for (const [host, asset] of Object.entries(pin.assets)) {
      expect(asset.sha256, host).toMatch(/^[0-9a-f]{64}$/);
      expect(asset.name, host).toMatch(/^cargo-tauri-[a-z0-9_-]+\.(tgz|zip)$/);
    }
  });
});

describe("the macOS signing identity never meets third-party build code (#5781)", () => {
  const jobs = releaseJobs();
  const ids = [...jobs.keys()];
  const SECRET = /\bMACOS_SIGNING_[A-Z0-9_]+/;
  const SIGNERS = ["sign-macos-app", "sign-macos-helpers"];
  const code = (id) => stripComments(jobBody(RELEASE, id));
  const PHASES = readFileSync(
    path.join(ROOT, "scripts", "internal", "macos-release-signing.sh"),
    "utf8"
  );
  /** Whether job `id` needs `target`, directly or transitively. */
  const dependsOn = (id, target, seen = new Set()) => {
    if (seen.has(id)) return false;
    seen.add(id);
    const needs = jobs.get(id)?.needs ?? [];
    return needs.includes(target) || needs.some((n) => dependsOn(n, target, seen));
  };

  it("only the sign-macos-* jobs reference MACOS_SIGNING_* secrets, in no other workflow", () => {
    expect(ids.filter((id) => SECRET.test(code(id))).sort()).toEqual(SIGNERS);
    for (const [file, text] of workflowFiles()) {
      if (file.endsWith("/release.yml")) continue;
      expect(stripComments(text), file).not.toMatch(SECRET);
    }
  });

  it("no job that installs dependencies or compiles receives them or imports the identity", () => {
    const offenders = ids.filter((id) => {
      const body = code(id);
      return (
        RUNS_DEPENDENCY_CODE.test(body) &&
        (SECRET.test(body) ||
          /macos-signing-keychain\.sh|TERMIHUB_MACOS_SIGNING_|environment: macos-signing/.test(
            body
          ))
      );
    });
    expect(offenders).toEqual([]);
    for (const id of ["build-app", "build-app-macos", "build-macos-helpers"]) {
      expect(code(id), id).not.toMatch(/macos-signing-keychain\.sh|TERMIHUB_MACOS_SIGNING_/);
    }
  });

  it.each(SIGNERS)("%s is read-only, environment-bound and installs or compiles nothing", (id) => {
    const body = jobBody(RELEASE, id);
    const c = code(id);
    expect(jobPermissions(body)).toEqual({ contents: "read" });
    expect(c).toMatch(/\n {4}runs-on: macos-latest\n/);
    expect(c).toMatch(/\n {4}environment: macos-signing\n/);
    expect(c).not.toMatch(RUNS_DEPENDENCY_CODE);
    const uses = [...c.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u, u).toMatch(/^actions\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/);
    expect(c).toMatch(/persist-credentials: false/);
    expect(c).toMatch(/sparse-checkout: \|\n\s+scripts\/internal\n/);
    // The secrets reach one step's env only: the temporary-keychain import.
    expect(c.match(/secrets\.MACOS_SIGNING_P12_BASE64 \}\}/g)).toHaveLength(1);
    expect(c.match(/secrets\.MACOS_SIGNING_P12_PASSWORD \}\}/g)).toHaveLength(1);
    expect(c).toContain("run: scripts/internal/macos-signing-keychain.sh ci-import");
    expect(c).toMatch(
      /if: always\(\) && steps\.macsign\.outputs\.enabled == 'true'\n(?:[^\n]*\n)*?\s+run: scripts\/internal\/macos-signing-keychain\.sh delete /
    );
    // Signing goes through the first-party phase helper only.
    expect(c).toMatch(/scripts\/internal\/macos-release-signing\.sh sign-(helpers|app)\b/);
    expect(c).not.toMatch(/\bcodesign\b/);
  });

  // #7577: the App Store Connect API key for notarization reaches only
  // sign-macos-app, in one step that writes it to a file and is cleaned up.
  it("only sign-macos-app receives the APPLE_API_* notarization secrets, in one step", () => {
    const NOTARY = /\bAPPLE_API_[A-Z0-9_]+/;
    expect(ids.filter((id) => NOTARY.test(code(id)))).toEqual(["sign-macos-app"]);
    for (const [file, text] of workflowFiles()) {
      if (file.endsWith("/release.yml")) continue;
      expect(stripComments(text), file).not.toMatch(NOTARY);
    }
    const c = code("sign-macos-app");
    for (const name of ["APPLE_API_KEY_P8_BASE64", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]) {
      expect(c.match(new RegExp(`secrets\\.${name} \\}\\}`, "g")), name).toHaveLength(1);
    }
    expect(c).toContain("run: scripts/internal/macos-notarize.sh ci-setup");
    expect(c).toMatch(
      /if: always\(\) && steps\.notary\.outputs\.enabled == 'true'\n(?:[^\n]*\n)*?\s+run: scripts\/internal\/macos-notarize\.sh cleanup /
    );
  });

  it("the signing jobs execute nothing that was built", () => {
    const runnerChecks = PHASES.match(/verify-plugin-runner-bundle\.sh"[^\n]*/g) ?? [];
    expect(runnerChecks.length).toBeGreaterThan(0);
    for (const call of runnerChecks) expect(call).toContain("--no-run");
  });

  it("phases the macOS build: helpers -> sign -> app -> sign -> updater/upload", () => {
    expect(jobs.get("build-macos-helpers").needs).not.toContain("sign-macos-helpers");
    expect(jobs.get("sign-macos-helpers").needs).toContain("build-macos-helpers");
    expect(jobs.get("build-app-macos").needs).toContain("sign-macos-helpers");
    expect(jobs.get("sign-macos-app").needs).toEqual(
      expect.arrayContaining(["build-app-macos", "sign-macos-helpers"])
    );
    expect(jobs.get("sign-macos-app").needs).not.toContain("build-app");
    for (const id of [
      "sign-updater",
      "updater-manifest",
      "check-release-assets",
      "upload-app",
      "upload-debug-symbols",
    ]) {
      expect(jobs.get(id).needs, id).toEqual(
        expect.arrayContaining(["build-app", "build-app-macos"])
      );
      if (id !== "upload-debug-symbols") {
        expect(jobs.get(id).needs, id).toContain("sign-macos-app");
      }
    }
    // The helpers' digests travel as a job output, not as an artifact.
    expect(code("sign-macos-helpers")).toMatch(
      /\n {6}sums: \$\{\{ steps\.sign\.outputs\.sums \}\}\n/
    );
    for (const id of ["build-app-macos", "sign-macos-app"]) {
      expect(code(id), id).toContain("HELPER_SUMS: ${{ needs.sign-macos-helpers.outputs.sums }}");
    }
    const mac = code("build-app-macos");
    expect(mac).toContain("scripts/internal/macos-release-signing.sh stage-helpers");
    // It bundles the signed helpers and builds none itself.
    expect(mac).not.toMatch(/build-rdp-sidecar\.sh|build-plugin-runner\.sh/);
    // It hands its DMG on unsigned; only sign-macos-app ships it.
    expect(mac).toContain("name: macos-unsigned-app-${{ matrix.platform }}\n");
    expect(mac).not.toMatch(/name: release-app-/);
    for (const id of ["build-app", "build-app-macos"]) {
      expect(code(id), id).not.toMatch(/resign-app|macos-dmg-layout\.sh replace-app/);
    }
    const sign = code("sign-macos-app");
    expect(sign).toMatch(/pattern: macos-unsigned-app-\*\n/);
    expect(sign).toMatch(/name: release-app-macos\n/);
    expect(sign).toMatch(/name: release-updater-digest-macos\n/);
  });

  // #5804: a job's needs cannot differ per matrix leg, so the macOS legs are
  // their own job and the Windows/Linux legs do not wait for (or get skipped
  // with) the macOS signing phases.
  it("the Windows/Linux build-app legs never wait for the macOS phases", () => {
    expect(jobs.get("build-app").needs.sort()).toEqual(
      ["release-version", "third-party-notices", "verify-supply-chain", "verify-version"].sort()
    );
    for (const phase of ["build-macos-helpers", "sign-macos-helpers", "sign-macos-app"]) {
      expect(dependsOn("build-app", phase), phase).toBe(false);
    }
    const build = code("build-app");
    expect(build).not.toMatch(/macos|darwin|HELPER_SUMS|stage-helpers/i);
    const platforms = (id) => [...code(id).matchAll(/- platform: '([^']+)'/g)].map((m) => m[1]);
    expect(platforms("build-app").sort()).toEqual(
      ["linux-arm64", "linux-x64", "windows-x64"].sort()
    );
    expect(platforms("build-app-macos").sort()).toEqual(["macos-arm64", "macos-x64"]);
    expect(code("build-app-macos")).not.toMatch(/\bos: (?!macos-)/);
    expect(build).toContain("name: release-app-${{ matrix.platform }}\n");
  });

  it("build-app-macos runs the steps it shares with build-app unchanged", () => {
    const app = jobSteps(jobBody(RELEASE, "build-app"));
    const mac = jobSteps(jobBody(RELEASE, "build-app-macos"));
    // Steps whose macOS form intentionally differs, each checked below.
    const DIFFERS = new Set([
      "Stage sidecar debug symbols",
      "Stage desktop debug symbols",
      "Build Tauri app for release",
    ]);
    const shared = [...mac.keys()].filter((name) => app.has(name));
    expect(shared).toEqual(
      expect.arrayContaining([
        "Checkout code",
        "Setup pnpm",
        "Setup Node.js",
        "Setup Rust",
        "Cache Rust dependencies",
        "Install frontend dependencies",
        "Download third-party notices for bundling",
        "Decide updater bundles",
        "Assert the app binary has no test-bridge code",
        "Find and rename release artifact",
        "Package debug symbols",
        "Hand the debug symbols to upload-debug-symbols",
        ...DIFFERS,
      ])
    );
    for (const name of shared) {
      if (!DIFFERS.has(name)) expect(mac.get(name), name).toBe(app.get(name));
    }
    // Same token, env and runner-matrix contract.
    const head = (id) => stripComments(jobBody(RELEASE, id).split("\n    steps:\n")[0]);
    const block = (text, key) =>
      text.match(new RegExp(`\\n {4}${key}:\\n((?: {6}[^\\n]*\\n)*)`))?.[1];
    for (const key of ["permissions", "env"]) {
      expect(block(head("build-app-macos"), key), key).toBe(block(head("build-app"), key));
    }
    // tauri-action: build-app's arguments minus the Windows/Linux-only fragments.
    const args = (steps) => steps.get("Build Tauri app for release").match(/args: ([^\n]*)/)[1];
    const windowsLinuxOnly = [
      " ${{ matrix.extra_config }}",
      " ${{ steps.wix_version.outputs.config }}",
      " ${{ steps.symbols_hook.outputs.config }}",
      " ${{ matrix.extra_args }}",
    ];
    expect(args(mac)).toBe(windowsLinuxOnly.reduce((a, f) => a.replace(f, ""), args(app)));
    expect(mac.get("Build Tauri app for release").replace(args(mac), "")).toBe(
      app.get("Build Tauri app for release").replace(args(app), "")
    );
    // The macOS symbol steps check everything they stage, as build-app does.
    expect(mac.get("Stage sidecar debug symbols")).toMatch(
      /debug-symbols\.mjs check debug-symbols \\\n\s+termihub-rdp-helper=[^\n]*\\\n\s+termihub-plugin-runner=/
    );
    expect(mac.get("Stage desktop debug symbols")).toMatch(
      /debug-symbols\.mjs stage --out debug-symbols --name termihub "\$BIN"\n\s+node scripts\/internal\/debug-symbols\.mjs check debug-symbols termihub="\$BIN"/
    );
  });

  it("a dry run signs the macOS bundles read-only", () => {
    const reached = (id, seen = new Set()) => {
      if (seen.has(id)) return true;
      seen.add(id);
      const job = jobs.get(id);
      return job.if !== TAG_PUSH_ONLY && job.needs.every((n) => reached(n, seen));
    };
    for (const id of ["build-macos-helpers", ...SIGNERS]) {
      expect(reached(id), id).toBe(true);
      expect(code(id), id).not.toContain("needs.create-release");
    }
  });
});
