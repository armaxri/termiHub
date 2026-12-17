// Structural guard for the install-smoke gate on mark-latest
// (#4281).
//
// release.yml calls every platform install smoke (.github/workflows/
// release-*-smoke.yml) as a reusable workflow after verify-release, and
// mark-latest needs every one of those smoke jobs. A broken installer therefore
// fails the Release run before the release becomes GitHub's "Latest release",
// which the desktop update check and the agent self-updater follow. These tests
// pin that wiring: dropping a smoke job, a smoke from mark-latest's needs, or
// adding an `if:` that lets mark-latest run past a failed smoke turns them red.
//
// A dispatched dry run (#6271) calls the same five smokes a second time, in
// artifact mode, against the run's own build artifacts. Those dry-run callers
// are pinned here too: they run only on a dry run, hold read-only tokens, and
// nothing that publishes needs them. Artifact mode itself (skip the attestation
// check, download workflow artifacts) is accepted only for the dry-run tag, so
// a tag run keeps every check.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = ".github/workflows";
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const RELEASE = read(`${WORKFLOWS}/release.yml`);
const RESOLVE_ACTION_USE = "uses: ./.github/actions/resolve-release-tag";
const RESOLVE_ACTION = read(".github/actions/resolve-release-tag/action.yml");

/** Every install-smoke workflow in the repository. */
const SMOKE_FILES = readdirSync(path.join(ROOT, WORKFLOWS))
  .filter((f) => /^release-.+-smoke\.yml$/.test(f))
  .sort();

/** The body of one top-level job in `text`, up to the next job. */
function jobBody(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/**
 * parseWorkflowJobs reads inline and `- item` needs lists; release.yml also uses
 * multi-line flow lists (`needs:\n  [\n    a,\n    b,\n  ]`). Fill those in.
 */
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

/** The `if:` of release.yml's dry-run-only jobs (release-version's output). */
const DRY_RUN_ONLY = "needs.release-version.outputs.dry_run == 'true'";

/** release.yml job id → the smoke workflow file it calls, for one of the two paths. */
function smokeCallers(jobs, { dryRun }) {
  const callers = new Map();
  for (const [id, job] of jobs) {
    const uses = jobBody(RELEASE, id).match(
      /^ {4}uses: \.\/\.github\/workflows\/(release-.+-smoke\.yml)\s*$/m
    );
    if (uses && (job.if === DRY_RUN_ONLY) === dryRun) callers.set(id, uses[1]);
  }
  return callers;
}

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

describe("release.yml install-smoke gate on mark-latest (#4281)", () => {
  const jobs = releaseJobs();
  const callers = smokeCallers(jobs, { dryRun: false });

  it("finds the five platform install smokes", () => {
    expect(SMOKE_FILES).toEqual([
      "release-linux-arm64-smoke.yml",
      "release-linux-smoke.yml",
      "release-macos-smoke.yml",
      "release-windows-arm64-smoke.yml",
      "release-windows-smoke.yml",
    ]);
  });

  it("calls every smoke workflow exactly once for a tag", () => {
    expect([...callers.values()].sort()).toEqual(SMOKE_FILES);
  });

  it("every release.yml job that calls a smoke is a tag caller or a dry-run caller", () => {
    const all = [...jobs.keys()].filter((id) =>
      /^ {4}uses: \.\/\.github\/workflows\/release-.+-smoke\.yml\s*$/m.test(jobBody(RELEASE, id))
    );
    const dryRun = smokeCallers(jobs, { dryRun: true });
    expect(all.sort()).toEqual([...callers.keys(), ...dryRun.keys()].sort());
  });

  it.each(SMOKE_FILES)("the job calling %s runs after verify-release with the tag", (file) => {
    const [id] = [...callers].find(([, f]) => f === file);
    expect(jobs.get(id).needs).toEqual(
      expect.arrayContaining(["create-release", "verify-release"])
    );
    expect(jobs.get(id).if).toBeUndefined();
    expect(jobBody(RELEASE, id)).toMatch(
      /^ {4}with:\s*\n {6}tag: v\$\{\{ needs\.create-release\.outputs\.version \}\}\s*$/m
    );
    // The tag path never runs a smoke in artifact mode (#6271).
    expect(jobBody(RELEASE, id)).not.toMatch(/^ {6}(artifacts|app_version):/m);
  });

  it("mark-latest needs verify-release and every smoke job", () => {
    const needs = jobs.get("mark-latest").needs;
    expect(needs).toContain("verify-release");
    for (const id of callers.keys()) {
      expect(needs).toContain(id);
    }
  });

  it("mark-latest has no if: that could run it past a failed or skipped smoke", () => {
    expect(jobs.get("mark-latest").if).toBeUndefined();
    expect(jobs.get("mark-latest").continueOnError).toBe(false);
  });

  it("no smoke job is continue-on-error", () => {
    for (const id of callers.keys()) {
      expect(jobBody(RELEASE, id)).not.toMatch(/continue-on-error/);
    }
  });

  it("only mark-latest moves the latest marker, and the release starts non-latest", () => {
    const edits = RELEASE.split("\n").filter((l) => /gh release edit\b.*--latest\b/.test(l));
    expect(edits).toHaveLength(1);
    expect(jobBody(RELEASE, "mark-latest")).toContain(edits[0]);
    // The release starts as a non-latest draft and is published non-latest
    // (release-draft.sh, #4361); only mark-latest promotes it.
    expect(jobBody(RELEASE, "create-release")).toContain("release-draft.sh create");
    const helper = read("scripts/internal/release-draft.sh");
    expect(helper).toMatch(/--draft --latest=false/);
    expect(helper).toMatch(/-F draft=false -f make_latest=false/);
  });
});

describe("release.yml dry run runs every install smoke on its own artifacts (#6271)", () => {
  const jobs = releaseJobs();
  const callers = smokeCallers(jobs, { dryRun: true });

  it("calls every smoke workflow exactly once for a dry run", () => {
    expect([...callers.values()].sort()).toEqual(SMOKE_FILES);
  });

  it("release-version resolves dry_run=true only off a tag push", () => {
    const body = jobBody(RELEASE, "release-version");
    expect(body).toContain("dry_run: ${{ steps.resolve.outputs.dry_run }}");
    expect(body).toMatch(
      /if \[ "\$EVENT_NAME" = push \]; then\n\s+version="\$\{REF_NAME#v\}"\n\s+dry_run=false/
    );
    expect(body).toMatch(/version=0\.0\.0-dryrun\n\s+dry_run=true/);
  });

  it.each(SMOKE_FILES)("the dry-run job calling %s smokes the checked artifacts", (file) => {
    const [id] = [...callers].find(([, f]) => f === file);
    const job = jobs.get(id);
    expect(job.if).toBe(DRY_RUN_ONLY);
    expect(job.continueOnError).toBe(false);
    // After the asset set is checked; never after (or as) anything that publishes.
    expect(job.needs).toEqual(
      expect.arrayContaining(["verify-version", "release-version", "check-release-assets"])
    );
    for (const publisher of ["create-release", "verify-release", "publish-release"]) {
      expect(job.needs).not.toContain(publisher);
    }
    const body = jobBody(RELEASE, id);
    expect(body).not.toContain("needs.create-release");
    expect(body).toMatch(
      new RegExp(
        [
          "^ {4}with:",
          " {6}tag: v\\$\\{\\{ needs\\.release-version\\.outputs\\.version \\}\\}",
          " {6}artifacts: true",
          " {6}app_version: \\$\\{\\{ needs\\.verify-version\\.outputs\\.app_version \\}\\}\\s*$",
        ].join("\\s*\\n"),
        "m"
      )
    );
  });

  it("every dry-run smoke caller holds a read-only token", () => {
    for (const id of callers.keys()) {
      const perms = jobPermissions(jobBody(RELEASE, id));
      expect(perms, id).not.toBeNull();
      expect(perms.contents, id).toBe("read");
      for (const [scope, level] of Object.entries(perms)) {
        expect(level, `${id} ${scope}`).toBe("read");
      }
    }
  });

  it("nothing needs a dry-run smoke, so mark-latest stays tag-only", () => {
    for (const [id, job] of jobs) {
      for (const smoke of callers.keys()) {
        expect(job.needs, id).not.toContain(smoke);
      }
    }
    // mark-latest needs create-release, which runs on a tag push only.
    expect(jobs.get("mark-latest").needs).toContain("create-release");
    expect(jobs.get("create-release").if).toBe("github.event_name == 'push'");
  });

  it("verify-version hands the in-repo version to the dry-run smokes", () => {
    const body = jobBody(RELEASE, "verify-version");
    expect(body).toContain("app_version: ${{ steps.app_version.outputs.version }}");
    expect(body).toMatch(
      /id: app_version\n\s+run: .*require\('\.\/app\/src-tauri\/tauri\.conf\.json'\)\.version/
    );
  });
});

/** The text of every step in `text` that contains `needle`. */
function stepsContaining(text, needle) {
  return text
    .split(/\n(?= {6}- )/)
    .filter((chunk) => /^ {6}- /.test(chunk) && chunk.includes(needle));
}

describe.each(SMOKE_FILES)("%s artifact mode is the dry run's alone (#6271)", (file) => {
  const text = read(`${WORKFLOWS}/${file}`);
  const on = text.slice(text.indexOf("\non:\n"), text.indexOf("\npermissions:\n"));
  const call = on.slice(on.indexOf("  workflow_call:"), on.indexOf("  workflow_dispatch:"));
  const dispatch = on.slice(on.indexOf("  workflow_dispatch:"));

  it("offers artifacts (default false) and app_version on workflow_call only", () => {
    expect(call).toMatch(
      /^ {6}artifacts:\s*\n(?: {8}.*\n)*? {8}type: boolean\n(?: {8}.*\n)*? {8}default: false\n/m
    );
    expect(call).toMatch(/^ {6}app_version:\s*\n(?: {8}.*\n)*? {8}default: ""\n/m);
    // A manual re-run always grades a published release.
    expect(dispatch).not.toMatch(/artifacts|app_version/);
  });

  it("refuses artifact mode for any tag but v0.0.0-dryrun (and the arm64 RC's own)", () => {
    // The shared resolve-release-tag action holds the check for the workflows
    // that use it; they must hand it the boolean input as "true"/"false".
    const resolver = text.includes(RESOLVE_ACTION_USE)
      ? (expect(text).toContain("artifacts: ${{ inputs.artifacts == true }}"), RESOLVE_ACTION)
      : (expect(text).toContain("ARTIFACTS: ${{ inputs.artifacts == true }}"), text);
    // The Linux arm64 smoke also takes release-candidate.yml's own build of the
    // candidate commit, under the stand-in tag dev-candidate (#7959).
    const candidate =
      file === "release-linux-arm64-smoke.yml" ? ' && \\[ "\\$TAG" != dev-candidate \\]' : "";
    expect(resolver).toMatch(
      new RegExp(
        String.raw`if \[ "\$ARTIFACTS" = true \]; then\n\s+if \[ "\$TAG" != v0\.0\.0-dryrun \]` +
          candidate +
          String.raw`; then\n\s+echo "::error::[^\n]*"\n\s+exit 1`
      )
    );
    // app_version is for artifact mode only: a release reports its tag's version.
    expect(resolver).toMatch(
      /if \[ -n "\$APP_VERSION" \]; then\n\s+echo "::error::[^\n]*"\n\s+exit 1/
    );
  });

  it("downloads workflow artifacts only in artifact mode", () => {
    for (const step of stepsContaining(text, "uses: actions/download-artifact@")) {
      expect(step).toMatch(
        /\n {8}if: (steps\.tag|needs\.resolve-tag)\.outputs\.artifacts == 'true'\n/
      );
    }
    expect(stepsContaining(text, "uses: actions/download-artifact@").length).toBeGreaterThan(0);
  });

  it("downloads the published release in tag mode", () => {
    const steps = stepsContaining(text, "gh release download");
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      expect(step).toMatch(
        /if \[ "\$ARTIFACTS" = true \]; then\n[^\n]*\n\s+else\n\s+gh release download/
      );
    }
    // One download per job (release-linux-smoke.yml has two jobs since #7227).
    for (const id of parseWorkflowJobs(text).keys()) {
      expect(stepsContaining(jobBody(text, id), "gh release download").length).toBeLessThan(2);
    }
  });

  it("skips gh attestation verify only in artifact mode, with a notice", () => {
    for (const step of stepsContaining(text, "gh attestation verify")) {
      expect(step).toMatch(
        /ARTIFACTS: \$\{\{ (steps\.tag|needs\.resolve-tag)\.outputs\.artifacts \}\}/
      );
      expect(step).toMatch(
        /if \[ "\$ARTIFACTS" = true \]; then\n\s+echo "::notice::Dry run: skipped gh attestation verify for [^\n]*"\n\s+(continue|exit 0)\n\s+fi/
      );
      // The skip must not reach a step-level `if:` that drops the whole step,
      // and the checksum checks run either way.
      expect(step).not.toMatch(/\n {8}if: /);
    }
  });
});

describe.each(SMOKE_FILES)("%s is a reusable workflow", (file) => {
  const text = read(`${WORKFLOWS}/${file}`);
  const on = text.slice(text.indexOf("\non:\n"), text.indexOf("\npermissions:\n"));

  it("is triggered by workflow_call and workflow_dispatch with a required tag", () => {
    for (const trigger of ["workflow_call", "workflow_dispatch"]) {
      const block = on.slice(on.indexOf(`  ${trigger}:`));
      expect(block).toMatch(
        new RegExp(
          `^ {2}${trigger}:\\s*\\n {4}inputs:\\s*\\n {6}tag:\\s*\\n(?: {8}.*\\n)*? {8}required: true`,
          "m"
        )
      );
    }
  });

  it("no longer fires on workflow_run (it would grade the release after mark-latest)", () => {
    expect(on).not.toMatch(/workflow_run/);
    expect(text).not.toMatch(/github\.event\.workflow_run/);
  });

  it("reads the tag from inputs and never skips on the event name", () => {
    expect(text).toMatch(/(TAG|tag): \$\{\{ inputs\.tag \}\}/);
    // Under workflow_call github.event_name is the caller's (`push`), so an
    // event-name guard would silently skip every job and pass the gate.
    expect(text).not.toMatch(/github\.event_name/);
    for (const job of parseWorkflowJobs(text).values()) {
      expect(job.continueOnError).toBe(false);
    }
  });
});

describe("release-windows-smoke.yml keeps the per-machine LPAC check (#4264)", () => {
  const text = read(`${WORKFLOWS}/release-windows-smoke.yml`);
  const jobs = parseWorkflowJobs(text);

  it("calls plugin-lpac-per-machine.yml for the release MSI", () => {
    const body = jobBody(text, "per-machine-plugin-lpac");
    expect(jobs.get("per-machine-plugin-lpac").needs).toEqual(["resolve-tag"]);
    expect(jobs.get("per-machine-plugin-lpac").if).toBeUndefined();
    expect(body).toMatch(/^ {4}uses: \.\/\.github\/workflows\/plugin-lpac-per-machine\.yml\s*$/m);
    expect(body).toContain("release_tag: ${{ needs.resolve-tag.outputs.tag }}");
  });

  it("passes artifact mode on to the LPAC check (#6271)", () => {
    const body = jobBody(text, "per-machine-plugin-lpac");
    expect(body).toContain("artifacts: ${{ needs.resolve-tag.outputs.artifacts == 'true' }}");
    expect(body).toContain("ref: ${{ needs.resolve-tag.outputs.ref }}");
    expect(body).toContain(
      "msi_asset: termiHub-${{ needs.resolve-tag.outputs.asset_version }}-windows-x64.msi"
    );
    // A tag run builds the harness at the tag; a dry run (no tag) at its commit.
    expect(jobBody(text, "resolve-tag")).toMatch(
      /if \[ "\$ARTIFACTS" = true \]; then\n\s+echo "ref=\$SHA" >> "\$GITHUB_OUTPUT"\n\s+else\n\s+echo "ref=\$TAG" >> "\$GITHUB_OUTPUT"/
    );
  });

  it("the LPAC check downloads the workflow artifact only in artifact mode", () => {
    const lpac = read(`${WORKFLOWS}/plugin-lpac-per-machine.yml`);
    expect(lpac).toMatch(
      /^ {6}artifacts:\s*\n(?: {8}.*\n)*? {8}type: boolean\n(?: {8}.*\n)*? {8}default: false\n/m
    );
    for (const step of stepsContaining(lpac, "uses: actions/download-artifact@")) {
      expect(step).toMatch(/\n {8}if: inputs\.artifacts == true\n/);
    }
    const [download] = stepsContaining(lpac, "gh release download");
    expect(download).toContain("ARTIFACTS: ${{ inputs.artifacts == true }}");
    expect(download).toMatch(
      /if \[ "\$ARTIFACTS" = true \]; then\n[^\n]*\n\s+else\n\s+gh release download/
    );
  });
});

describe("release-candidate.yml runs the linux-arm64 install smoke (#5178)", () => {
  const text = read(`${WORKFLOWS}/release-candidate.yml`);
  const jobs = parseWorkflowJobs(text);

  it("smokes the packages this run builds, in artifact mode", () => {
    const body = jobBody(text, "linux-arm64-smoke");
    expect(body).toMatch(/^ {4}uses: \.\/\.github\/workflows\/release-linux-arm64-smoke\.yml\s*$/m);
    expect(body).toMatch(/^ {6}tag: dev-candidate$/m);
    expect(body).toMatch(/^ {6}artifacts: true$/m);
    expect(body).not.toMatch(/app_version:/);
    expect(jobs.get("linux-arm64-smoke").needs).toEqual(["linux-arm64-build"]);
    // Neither job may be skipped or tolerated: the release gate reads this
    // run's conclusion.
    for (const id of ["linux-arm64-build", "linux-arm64-smoke"]) {
      expect(jobs.get(id).if, id).toBeUndefined();
      expect(jobs.get(id).continueOnError, id).toBe(false);
    }
  });

  // Dev Build cancels in-flight runs on every develop push, so a Dev Build
  // pre-release of the candidate commit may never exist (#7959).
  it("builds the candidate commit itself instead of reading a Dev Build pre-release", () => {
    const body = jobBody(text, "linux-arm64-build");
    expect(body).toMatch(/^ {4}runs-on: ubuntu-22\.04-arm$/m);
    expect(body).toContain("ref: ${{ github.sha }}");
    expect(body).toContain("--target aarch64-unknown-linux-gnu --bundles deb,rpm");
    expect(body).toContain("tauri.sidecar.conf.json");
    expect(body).toMatch(/^ {10}name: release-app-linux-arm64$/m);
    expect(body).toContain("termiHub-dev-linux-arm64.deb");
    expect(body).toContain("termiHub-dev-linux-arm64.rpm");
    expect(text).not.toMatch(/gh release (view|download)|dev-build\.yml --commit/);
    expect(jobs.has("arm64-smoke-tag")).toBe(false);
  });
});

describe("release-linux-arm64-smoke.yml reads a dev tag's commit from the tag ref (#7959)", () => {
  const text = read(`${WORKFLOWS}/release-linux-arm64-smoke.yml`);
  const [download] = stepsContaining(text, "gh release download");

  it("never trusts targetCommitish, which can be a branch name", () => {
    expect(text).not.toMatch(/--json targetCommitish/);
    expect(download).toContain('gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$TAG"');
    // An annotated tag is peeled to its commit.
    expect(download).toContain('gh api "repos/$GITHUB_REPOSITORY/git/tags/${obj#* }"');
  });

  it("refuses a download during which the tag moved", () => {
    expect(download).toMatch(
      /before="\$\(tag_commit\)"[\s\S]*gh release download[\s\S]*after="\$\(tag_commit\)"/
    );
    expect(download).toMatch(
      /if \[ "\$after" != "\$before" \]; then\n\s+echo "::error::[^\n]*"\n\s+exit 1/
    );
  });
});

/** The `- name:` of every step in `text`, in order. */
function stepNames(text) {
  return [...text.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1].trim());
}

/** The smokes that install the desktop app (Windows arm64 smokes the agent only). */
const APP_SMOKES = {
  "release-linux-smoke.yml": { requireInput: true },
  "release-linux-arm64-smoke.yml": { requireInput: true },
  "release-windows-smoke.yml": { requireInput: true },
  // A runner without the Accessibility grant skips with a ::notice:: (#6152).
  "release-macos-smoke.yml": { requireInput: false },
};

describe.each(Object.keys(APP_SMOKES))(
  "%s runs the real-input scenario on the installed app (#6152)",
  (file) => {
    const text = read(`${WORKFLOWS}/${file}`);
    const scenarioSteps = stepsContaining(text, "scripts/internal/release-smoke-scenario.py");

    it("has exactly one scenario step, in the tag and the dry-run path alike", () => {
      expect(scenarioSteps).toHaveLength(1);
      // No step-level `if:`: artifact mode changes where the files come from,
      // never which checks run.
      expect(scenarioSteps[0]).not.toMatch(/\n {8}if: /);
      expect(scenarioSteps[0]).toContain("--scratch ");
    });

    it("requires real input where the runner is set up for it", () => {
      if (APP_SMOKES[file].requireInput) {
        expect(scenarioSteps[0]).toContain("--require-input");
      } else {
        expect(scenarioSteps[0]).not.toContain("--require-input");
      }
    });

    it("runs after the lifecycle smoke", () => {
      const names = stepNames(text);
      const lifecycle = names.findIndex((n) => /single-instance/i.test(n));
      const scenario = names.findIndex((n) => /real-input scenario/i.test(n));
      expect(lifecycle).toBeGreaterThan(-1);
      expect(scenario).toBeGreaterThan(lifecycle);
    });
  }
);

describe("release-linux-smoke.yml runs the AppImage as the file a user starts (#7348)", () => {
  const text = read(`${WORKFLOWS}/release-linux-smoke.yml`);
  const [fileStep] = stepsContaining(text, "id: appimage_file\n");
  const [lifecycle] = stepsContaining(text, "id: lifecycle_appimage\n");
  const [enforce] = stepsContaining(text, "- name: Enforce smoke results");

  it("proves the host environment and the shell integration on the downloaded file", () => {
    expect(fileStep).toBeDefined();
    expect(fileStep).toContain("APPIMAGE_FILE: ${{ steps.download.outputs.appimage }}");
    expect(fileStep).toMatch(/shell-integration-cli-smoke\.sh "\$APPIMAGE_FILE"/);
    expect(fileStep).toMatch(/release-smoke-appimage\.py --appimage "\$APPIMAGE_FILE"/);
    expect(fileStep).toContain("--require-input");
    // No FUSE on a hosted runner: the image's runtime extracts itself and runs.
    expect(fileStep).toContain('APPIMAGE_EXTRACT_AND_RUN: "1"');
    expect(fileStep).not.toMatch(/\n {8}if: /);
  });

  it("puts the portable marker beside the .AppImage file, not inside the image", () => {
    expect(lifecycle).toMatch(/cp "\$APPIMAGE_FILE" "\$portable\/termiHub\.AppImage"/);
    expect(lifecycle).toContain('touch "$portable/portable.marker"');
    expect(lifecycle).toContain('--portable-exe "$portable/termiHub.AppImage"');
    expect(lifecycle).not.toContain("usr/bin/portable.marker");
    expect(lifecycle).toContain('[ -d "$portable/data/logs" ]');
    // The second launch shares the extracted folder and must not delete it.
    expect(lifecycle).toContain("NO_CLEANUP=1");
  });

  it("never hands the app an APPIMAGE variable of the workflow's own", () => {
    // The app reads $APPIMAGE as its image file (#7316).
    for (const step of [lifecycle, fileStep]) {
      expect(step).not.toMatch(/^ {10}APPIMAGE: /m);
    }
  });

  it("enforces the outcome", () => {
    expect(fileStep).toMatch(/\n {8}continue-on-error: true\n/);
    expect(enforce).toContain("APPIMAGE_FILE_OUTCOME: ${{ steps.appimage_file.outcome }}");
    expect(enforce).toMatch(/for outcome in [^;]*"\$APPIMAGE_FILE_OUTCOME"/);
  });
});

describe("the Windows arm64 smoke installs no app (#6152)", () => {
  it("so it has no real-input scenario", () => {
    const text = read(`${WORKFLOWS}/release-windows-arm64-smoke.yml`);
    expect(text).not.toContain("release-smoke-scenario.py");
    expect(text).not.toMatch(/msiexec/);
    expect(Object.keys(APP_SMOKES).sort()).toEqual(
      SMOKE_FILES.filter((f) => f !== "release-windows-arm64-smoke.yml")
    );
  });
});

describe.each(["release-linux-smoke.yml", "release-linux-arm64-smoke.yml"])(
  "%s uninstalls the .deb and keeps user data (#6276)",
  (file) => {
    const text = read(`${WORKFLOWS}/${file}`);
    const [uninstall] = stepsContaining(text, "scripts/internal/release-smoke-deb-uninstall.sh");
    const [enforce] = stepsContaining(text, "- name: Enforce smoke results");

    it("removes the downloaded .deb with the uninstall script", () => {
      expect(uninstall).toBeDefined();
      expect(uninstall).toContain("DEB: ${{ steps.download.outputs.deb }}");
      expect(uninstall).toMatch(/release-smoke-deb-uninstall\.sh --deb "\$DEB"/);
      expect(uninstall).not.toMatch(/\n {8}if: /);
    });

    it("uninstalls last, after everything that launches the installed binary", () => {
      const names = stepNames(text);
      const at = names.indexOf("Uninstall .deb and keep user data");
      expect(at).toBeGreaterThan(-1);
      expect(names[at + 1]).toBe("Enforce smoke results");
      for (const later of names.slice(at + 1)) {
        expect(stepsContaining(text, `- name: ${later}\n`).join("")).not.toContain(
          "steps.deb.outputs.bin"
        );
      }
    });

    it("enforces the scenario and the uninstall outcomes", () => {
      expect(enforce).toMatch(/\n {8}if: always\(\)\n/);
      for (const [id, env] of [
        ["scenario_deb", "DEB_SCENARIO"],
        ["uninstall_deb", "DEB_UNINSTALL"],
      ]) {
        const [step] = stepsContaining(text, `id: ${id}\n`);
        expect(step, id).toMatch(/\n {8}continue-on-error: true\n/);
        expect(enforce).toContain(`${env}: \${{ steps.${id}.outcome }}`);
        expect(enforce).toMatch(new RegExp(`for outcome in [^;]*"\\$${env}"`));
      }
    });

    it("uploads the scenario and uninstall logs", () => {
      const [upload] = stepsContaining(text, "uses: actions/upload-artifact@");
      for (const path of [
        "deb-scenario.log",
        "scenario-deb/",
        "deb-uninstall.log",
        "uninstall-deb/",
      ]) {
        expect(upload).toContain(path);
      }
      expect(upload).toMatch(/\n {8}if: always\(\)\n/);
    });
  }
);

describe("Windows window-icon probe (#6303, #6304)", () => {
  // The app sets ICON_BIG on every window itself (#6304); Tauri (tao) sets
  // only ICON_SMALL. The smoke must require the big icon, so accepting the
  // small or class icon (#6303's interim probe) cannot hide a regression.
  const ps1 = read("scripts/internal/release-smoke-app-lifecycle.ps1");
  const iconCheck = ps1.slice(
    ps1.indexOf("if ($IconCheck) {"),
    ps1.indexOf("Section 'Run 1: no ANSI escapes in the log'")
  );

  it("requires WM_GETICON ICON_BIG", () => {
    expect(iconCheck).toMatch(/0x007F, \[IntPtr\]1,/);
    expect(iconCheck).toContain("Fail 'run 1: the main window has no big icon");
  });

  it("does not fall back to the small or class icons", () => {
    expect(iconCheck).not.toMatch(/0x007F, \[IntPtr\][02],/);
    expect(iconCheck).not.toContain("GetClassLongPtr");
  });
});

describe("app lifecycle smoke reads the live log shared (#6335)", () => {
  // The running app keeps termiHub.log open for writing. ReadAllBytes /
  // ReadAllText / Get-Content / Copy-Item ask for FileShare.Read only, which
  // the live writer refuses on Windows ("being used by another process").
  const ps1 = read("scripts/internal/release-smoke-app-lifecycle.ps1");
  const code = ps1
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

  it("opens the log through one FileShare.ReadWrite|Delete helper with a retry", () => {
    const helper = code.slice(
      code.indexOf("function Read-SharedBytes"),
      code.indexOf("function Get-LogSince")
    );
    expect(helper).toContain("[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete");
    expect(helper).toMatch(/catch \[IO\.IOException\]/);
    expect(helper).toMatch(/Start-Sleep/);
  });

  it("never reads or copies a file with a FileShare.Read-only API", () => {
    expect(code).not.toMatch(/ReadAllBytes|ReadAllText|ReadAllLines/);
    expect(code).not.toMatch(/Get-Content/);
    expect(code).not.toMatch(/Copy-Item -LiteralPath \$Log/);
    expect(code).toContain("$run1Copy = Read-SharedBytes $Log");
    expect(code).toContain("$now = Read-SharedBytes $Log");
  });
});
