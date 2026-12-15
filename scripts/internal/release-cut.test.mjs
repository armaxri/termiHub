// Executes scripts/internal/release-cut.sh (#6274) for real, in a scratch git
// repository with a bare "origin", against a stub `gh` on PATH. Every refusal
// path and the happy path of prepare, gate, watch and backmerge are covered, and
// every test checks the script never tags.
//
// The scratch repo carries a copy of the real script (it resolves the repo root
// from its own path) and of release-cut-readiness.mjs, plus stubs for
// scripts/release-check.sh and scripts/internal/release-integration-gate.mjs, so
// nothing reaches GitHub.

import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts/internal/release-cut.sh");
const CHANNEL = path.join(ROOT, "scripts/internal/release-channel.sh");
const READINESS = ["release-cut-readiness.mjs", "is-main-module.mjs"];

/**
 * Stub `gh`. Logs every call to $GH_LOG and answers from files in $GH_STATE:
 * pr-list (pr-list-develop for --base develop) / pr-view / jobs hold pre-shaped --jq output; runs-<workflow> holds
 * one `gh run list` answer per call (the last line repeats, "none" = no run).
 * The readiness checks of prepare ask for JSON, so their state (runs-release.yml,
 * runs-system-integration.yml, runs-update-rehearsal.yml, jobs, secrets) holds
 * one JSON document per line.
 */
const STUB_GH = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
st="$GH_STATE"
case "$1 $2" in
  "auth token") echo stub-token ;;
  "repo view") echo owner/repo ;;
  "pr list")
    case " $* " in
      *" --base develop "*) cat "$st/pr-list-develop" 2>/dev/null || true ;;
      *) cat "$st/pr-list" 2>/dev/null || true ;;
    esac
    ;;
  "pr view") cat "$st/pr-view" ;;
  "pr create") echo https://github.com/owner/repo/pull/77 ;;
  "workflow run") ;;
  "run rerun") ;;
  "run view") cat "$st/jobs" ;;
  "variable get") [ -f "$st/variable" ] || exit 1; cat "$st/variable" ;;
  "variable list") echo "[]" ;;
  "secret list") cat "$st/secrets" 2>/dev/null || echo "[]" ;;
  "run list")
    wf=""
    prev=""
    for a in "$@"; do
      [ "$prev" = --workflow ] && wf="$a"
      prev="$a"
    done
    f="$st/runs-$wf"
    [ -f "$f" ] || exit 0
    n=$(( $(cat "$f.count" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$f.count"
    total=$(wc -l < "$f" | tr -d ' ')
    [ "$n" -le "$total" ] || n="$total"
    line=$(sed -n "\${n}p" "$f")
    [ "$line" = none ] || echo "$line"
    ;;
  *) echo "stub gh: unhandled: $*" >&2; exit 3 ;;
esac
`;

const STUB_RELEASE_CHECK = `#!/usr/bin/env bash
echo "stub release-check $*"
exit "\${VERSIONS_EXIT:-0}"
`;

// Logs its arguments; VERIFY_EXIT sets the exit status.
const STUB_VERIFY = `console.log("stub verify " + process.argv.slice(2).join(" "));
process.exit(Number(process.env.VERIFY_EXIT || 0));
`;

const STUB_GATE = `console.log("stub gate on " + process.env.RELEASE_SHA + " " + process.env.RELEASE_REF_NAME);
process.exit(Number(process.env.GATE_EXIT || 0));
`;

const CHANGELOG = `# Changelog

## [Unreleased]

## [1.2.3] - Unreleased

### Added

- Something.
`;

// The script is bash; the Unix legs cover it (same as release-draft.test.mjs).
const describeUnix = process.platform === "win32" ? describe.skip : describe;

describeUnix("release-cut.sh (executed against a scratch repo and a stub gh)", () => {
  let dir;
  let work;
  let origin;
  let state;
  let log;
  let gitEnv;

  function git(args, cwd = work) {
    return execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
  }

  function write(rel, content) {
    const file = path.join(work, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "release-cut-"));
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), STUB_GH);
    chmodSync(path.join(bin, "gh"), 0o755);
    state = path.join(dir, "state");
    mkdirSync(state);
    log = path.join(dir, "gh.log");
    const gitconfig = path.join(dir, "gitconfig");
    writeFileSync(
      gitconfig,
      "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n" +
        "[advice]\n\tdetachedHead = false\n"
    );
    gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };

    origin = path.join(dir, "origin.git");
    execFileSync("git", ["init", "--quiet", "--bare", origin], { env: gitEnv });
    work = path.join(dir, "work");
    mkdirSync(work);
    git(["init", "--quiet"]);
    write("CHANGELOG.md", CHANGELOG);
    write("docs/changes/README.md", "# fragments\n");
    write(
      ".github/branch-protection.json",
      JSON.stringify({ branches: { main: { pending: { when: "x" } } } })
    );
    write("scripts/release-check.sh", STUB_RELEASE_CHECK);
    chmodSync(path.join(work, "scripts/release-check.sh"), 0o755);
    write("scripts/internal/release-integration-gate.mjs", STUB_GATE);
    write("scripts/internal/release-verify.mjs", STUB_VERIFY);
    mkdirSync(path.join(work, "scripts/internal"), { recursive: true });
    copyFileSync(SCRIPT, path.join(work, "scripts/internal/release-cut.sh"));
    chmodSync(path.join(work, "scripts/internal/release-cut.sh"), 0o755);
    copyFileSync(CHANNEL, path.join(work, "scripts/internal/release-channel.sh"));
    chmodSync(path.join(work, "scripts/internal/release-channel.sh"), 0o755);
    for (const file of READINESS) {
      copyFileSync(
        path.join(ROOT, "scripts/internal", file),
        path.join(work, "scripts/internal", file)
      );
    }
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", "chore: initial"]);
    git(["remote", "add", "origin", origin]);
    git(["push", "--quiet", "origin", "main"]);
    git(["switch", "--quiet", "-c", "develop"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "feat: develop work"]);
    git(["push", "--quiet", "-u", "origin", "develop"]);
    readyToCut();
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(args, env = {}) {
    const result = spawnSync(
      "bash",
      [path.join(work, "scripts/internal/release-cut.sh"), ...args],
      {
        cwd: work,
        encoding: "utf8",
        env: {
          ...gitEnv,
          PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
          GH_LOG: log,
          GH_STATE: state,
          RELEASE_CUT_POLL: "0",
          RELEASE_CUT_TIMEOUT: "20",
          RELEASE_CUT_DATE: "2026-12-24",
          ...env,
        },
      }
    );
    let calls = [];
    try {
      calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      // No gh call was made.
    }
    // The script must never create a tag, whatever the phase.
    expect(git(["tag", "--list"])).toBe("");
    expect(git(["ls-remote", "--tags", "origin"])).toBe("");
    return { ...result, out: result.stdout + result.stderr, calls };
  }

  /** The gh calls of a run that are not read-only lookups (prepare's entry conditions). */
  const changingCalls = (r) =>
    r.calls.filter((c) => !/^(run list|run view|secret list|variable list) /.test(c));

  const remoteHead = (branch) =>
    git(["ls-remote", "--heads", "origin", `refs/heads/${branch}`]).split("\t")[0];

  const setRuns = (workflow, ...lines) =>
    writeFileSync(path.join(state, `runs-${workflow}`), lines.join("\n") + "\n");

  // --- prepare's entry conditions (#7311), as `gh ... --json` answers ---------

  const DRY_RUN_JOBS = [
    "Sign Updater Bundles",
    "Updater Manifest",
    "Check Release Assets",
    "Install smoke - Linux x64 (dry run) / smoke",
    "Install smoke - Linux arm64 (dry run) / smoke",
    "Install smoke - macOS (dry run) / smoke (arm64)",
    "Install smoke - macOS (dry run) / smoke (x64)",
    "Install smoke - Windows x64 (dry run) / smoke",
    "Install smoke - Windows arm64 agent (dry run) / smoke",
  ];

  const ghRun = (overrides = {}) => ({
    databaseId: 500,
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
    createdAt: new Date().toISOString(),
    url: "https://x/500",
    ...overrides,
  });

  const setJsonRuns = (workflow, ...runs) => setRuns(workflow, JSON.stringify(runs));

  const setDryRunJobs = (overrides = {}) =>
    writeFileSync(
      path.join(state, "jobs"),
      JSON.stringify(
        DRY_RUN_JOBS.map((name) => ({ name, conclusion: overrides[name] ?? "success" }))
      ) + "\n"
    );

  /** A green release dry run on develop's tip, a green nightly and a green rehearsal. */
  function readyToCut() {
    setJsonRuns("release.yml", ghRun({ headSha: git(["rev-parse", "develop"]) }));
    setJsonRuns("system-integration.yml", ghRun({ databaseId: 501 }));
    setJsonRuns("update-rehearsal.yml", ghRun({ databaseId: 502, event: "push" }));
    setDryRunJobs();
  }

  /** Land a commit on develop (and origin) that changes `rel`. */
  function landOnDevelop(rel, content = "changed\n") {
    write(rel, content);
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", `feat: change ${rel}`]);
    git(["push", "--quiet", "origin", "develop"]);
    return git(["rev-parse", "HEAD"]);
  }

  /** Merge the release branch into origin/main as the PR would; returns the merge sha. */
  function mergeReleaseIntoMain() {
    git(["switch", "--quiet", "-c", "chore/release-1.2.3"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "chore: release v1.2.3"]);
    git(["switch", "--quiet", "main"]);
    git(["merge", "--quiet", "--no-ff", "--no-edit", "chore/release-1.2.3"]);
    git(["push", "--quiet", "origin", "main"]);
    const sha = git(["rev-parse", "HEAD"]);
    git(["switch", "--quiet", "develop"]);
    writeFileSync(path.join(state, "pr-list"), `77 MERGED ${sha}\n`);
    return sha;
  }

  const greenPushRuns = () => {
    setRuns("code-quality.yml", "1 completed success");
    setRuns("dev-build.yml", "2 completed success");
    setRuns("security-audit.yml", "3 completed success");
    setRuns("build.yml", "4 completed success");
    setRuns("update-rehearsal.yml", "6 completed success");
  };

  describe("arguments", () => {
    it("--help exits 0 and prints the usage", () => {
      const r = run(["--help"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(
        "Usage: scripts/internal/release-cut.sh <prepare|gate|watch|verify|backmerge> <X.Y.Z>"
      );
      // The whole header comment, through its last line.
      expect(r.stdout).toContain("RELEASE_CUT_DATE (CHANGELOG date, default today).");
    });

    it("no arguments exits 2, a bad version or option exits 1", () => {
      expect(run([]).status).toBe(2);
      expect(run(["prepare"]).status).toBe(2);
      expect(run(["prepare", "1.2"]).status).toBe(1);
      expect(run(["prepare", "1.2.3", "--bogus"]).status).toBe(1);
      expect(run(["prepare", "1.2.3", "--pr", "5"]).status).toBe(1);
    });
  });

  describe("prepare", () => {
    it("opens the release PR: dates the CHANGELOG, commits, pushes and verifies", () => {
      const r = run(["prepare", "v1.2.3"]);
      expect(r.status, r.out).toBe(0);
      const head = git(["rev-parse", "chore/release-1.2.3"]);
      expect(remoteHead("chore/release-1.2.3")).toBe(head);
      expect(git(["log", "-1", "--format=%s", head])).toBe("chore: release v1.2.3");
      expect(git(["show", `${head}:CHANGELOG.md`])).toContain("## [1.2.3] - 2026-12-24");
      expect(git(["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
      const create = r.calls.find((c) => c.startsWith("pr create"));
      expect(create).toContain("--base main --head chore/release-1.2.3");
      expect(create).toContain("--title chore: release v1.2.3");
      expect(r.stdout).toContain(
        "scripts/internal/apply-branch-protection.sh --branch main --target pending --apply"
      );
      expect(r.stdout).toContain("scripts/internal/release-cut.sh gate 1.2.3");
      // Never merges, never touches settings.
      expect(r.calls.some((c) => /^(pr merge|api)/.test(c))).toBe(false);
    });

    // #7312: the maintainer records the X11 licensing sign-off in the
    // release PR. The wording is fixed and docs/licensing.md quotes it.
    it("puts the X11 sign-off and the admin protection step into the release PR body", () => {
      const r = run(["prepare", "1.2.3", "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      const body = r.stdout
        .split("\n")
        .filter((l) => l.startsWith("[dry-run]   | "))
        .map((l) => l.slice("[dry-run]   | ".length));
      const signoff = body.find((l) => l.startsWith("- [ ] X11 licensing: maintainer sign-off"));
      expect(signoff).toBeDefined();
      // Unchecked: only the maintainer ticks it.
      expect(body.some((l) => /^- \[x\]/i.test(l))).toBe(false);
      const licensing = readFileSync(path.join(ROOT, "docs/licensing.md"), "utf8");
      const documented = licensing.match(/```markdown\n(- \[ \] X11 licensing: [^`]+?)\n```/);
      expect(documented, "docs/licensing.md quotes the sign-off line").not.toBeNull();
      expect(signoff).toBe(documented[1].replace(/\s*\n\s*/g, " "));
      expect(licensing).not.toMatch(/counsel/i);
      expect(body.join("\n")).toContain(
        "apply-branch-protection.sh --branch main --target pending --apply"
      );
      expect(r.stdout).toContain("Record the X11 licensing sign-off");
    });

    it("--dry-run changes nothing and prints what it would do", () => {
      const before = readFileSync(path.join(work, "CHANGELOG.md"), "utf8");
      const r = run(["prepare", "1.2.3", "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("[dry-run] would date CHANGELOG.md: '## [1.2.3] - 2026-12-24'");
      expect(r.stdout).toContain("[dry-run] would run: git push");
      expect(r.stdout).toContain("[dry-run] would run: gh pr create --base main");
      expect(readFileSync(path.join(work, "CHANGELOG.md"), "utf8")).toBe(before);
      expect(remoteHead("chore/release-1.2.3")).toBe("");
      expect(git(["branch", "--list", "chore/*"])).toBe("");
      expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
    });

    // #7211: a prerelease is never GitHub's Latest, so update checks never see it.
    describe("release channel (#7211)", () => {
      const setVariable = (value) => writeFileSync(path.join(state, "variable"), `${value}\n`);
      const neverTouchesVariables = (calls) =>
        expect(calls.some((c) => /^variable (set|delete)/.test(c))).toBe(false);

      it("reports a stable release when TERMIHUB_STABLE_RELEASE is unset", () => {
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.calls).toContain("variable get TERMIHUB_STABLE_RELEASE");
        expect(r.stdout).toContain("release channel: v1.2.3 will be a stable release");
        expect(r.stderr).not.toContain("WARNING");
        neverTouchesVariables(r.calls);
      });

      it("reports a stable release when TERMIHUB_STABLE_RELEASE is true", () => {
        setVariable("true");
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stdout).toContain("will be a stable release");
        expect(r.stderr).not.toContain("WARNING");
      });

      it("warns, without refusing, when TERMIHUB_STABLE_RELEASE=false makes a prerelease", () => {
        setVariable("false");
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stderr).toContain("WARNING: v1.2.3 will be a PRERELEASE");
        expect(r.stderr).toContain("neither be notified of this release");
        expect(r.stderr).toContain("gh variable delete TERMIHUB_STABLE_RELEASE");
        expect(r.stdout).toContain("[dry-run] would run: gh pr create --base main");
        neverTouchesVariables(r.calls);
      });

      it("warns that a mistyped TERMIHUB_STABLE_RELEASE fails the Release workflow", () => {
        setVariable("yes");
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stderr).toContain("must be 'true', 'false' or unset, not 'yes'");
        expect(r.stderr).toContain("will fail at Create GitHub Release");
      });
    });

    it("a re-run with the PR open does nothing", () => {
      writeFileSync(path.join(state, "pr-list"), "77 OPEN https://github.com/owner/repo/pull/77\n");
      const r = run(["prepare", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("already open");
      expect(remoteHead("chore/release-1.2.3")).toBe("");
      expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
    });

    it("a re-run with the PR merged points at gate", () => {
      writeFileSync(path.join(state, "pr-list"), "77 MERGED https://x/77\n");
      const r = run(["prepare", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("Next: scripts/internal/release-cut.sh gate 1.2.3");
    });

    it("a re-run after the push but before the PR only opens the PR", () => {
      git(["push", "--quiet", "origin", "develop:refs/heads/chore/release-1.2.3"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("only opening the PR");
      expect(git(["branch", "--list", "chore/*"])).toBe("");
      expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(true);
    });

    // #7311: the publishing half of release.yml must not meet a new
    // signing path, a red nightly or an unproven updater on the real tag.
    describe("entry conditions (#7311)", () => {
      const refused = (r) => {
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain("preflight failed; nothing was changed");
        expect(remoteHead("chore/release-1.2.3")).toBe("");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
        expect(r.calls.some((c) => /^(pr create|workflow run|run rerun)/.test(c))).toBe(false);
      };

      it("reports the green dry run and lanes it found", () => {
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stdout).toMatch(/ok: release dry run 500 .* is green and newer than [0-9a-f]{9}/);
        expect(r.stdout).toContain("ok: nightly System Integration on develop: run 501 is green");
        expect(r.stdout).toContain("ok: Update Rehearsal on develop: run 502 is green");
      });

      it("refuses when no release dry run exists", () => {
        setRuns("release.yml", "[]");
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("FAIL: no release dry run has ever run on develop");
        expect(r.stderr).toContain(
          "fix: gh workflow run release.yml --ref develop -f dry_run=true"
        );
      });

      it.each([
        ["a release workflow", ".github/workflows/release.yml"],
        ["a release smoke workflow", ".github/workflows/release-linux-smoke.yml"],
        ["the updater public key", "app/src-tauri/tauri.updater.conf.json"],
        ["a Tauri bundle config", "app/src-tauri/tauri.conf.json"],
        ["the stable-channel rule", "scripts/internal/release-channel.sh"],
        ["an updater script", "scripts/internal/updater-signing.sh"],
      ])("refuses a green dry run that predates a change to %s", (_what, rel) => {
        const touch = landOnDevelop(rel);
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain(`is older than ${touch.slice(0, 9)}`);
        // A dry run on the new tip clears it.
        setJsonRuns("release.yml", ghRun({ headSha: touch }));
        expect(run(["prepare", "1.2.3", "--dry-run"]).status).toBe(0);
      });

      it.each([
        ["the cut driver", "scripts/internal/release-cut.sh"],
        ["a unit test", "scripts/internal/release-channel.test.mjs"],
        ["application code", "app/src/App.tsx"],
      ])("keeps the dry run fresh after a change to %s", (_what, rel) => {
        landOnDevelop(rel, "# not graded by the dry run\n");
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
      });

      it("refuses a red or unfinished dry run, even after an earlier green one", () => {
        const headSha = git(["rev-parse", "develop"]);
        setJsonRuns(
          "release.yml",
          ghRun({ headSha, createdAt: "2026-12-01T00:00:00Z" }),
          ghRun({ headSha, databaseId: 510, conclusion: "failure" })
        );
        let r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("release dry run 510 concluded 'failure'");
        setJsonRuns("release.yml", ghRun({ headSha, status: "in_progress", conclusion: "" }));
        r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("release dry run 500 is still in_progress");
      });

      it("refuses a dry run whose updater signing was skipped or whose smoke is red", () => {
        setDryRunJobs({
          "Sign Updater Bundles": "skipped",
          "Install smoke - macOS (dry run) / smoke (x64)": "failure",
        });
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("'Sign Updater Bundles' concluded 'skipped'");
        expect(r.stderr).toContain(
          "'Install smoke - macOS (dry run) / smoke (x64)' concluded 'failure'"
        );
      });

      it("refuses when the updater signing secret changed after the dry run", () => {
        writeFileSync(
          path.join(state, "secrets"),
          JSON.stringify([{ name: "TAURI_SIGNING_PRIVATE_KEY", updatedAt: "2999-01-01T00:00:00Z" }])
        );
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("the secret TAURI_SIGNING_PRIVATE_KEY changed");
      });

      it("refuses a red nightly System Integration on develop", () => {
        setJsonRuns("system-integration.yml", ghRun({ databaseId: 501, conclusion: "failure" }));
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain(
          "FAIL: nightly System Integration on develop: run 501 concluded 'failure'"
        );
      });

      it("refuses a nightly that is too old to count", () => {
        setJsonRuns("system-integration.yml", ghRun({ createdAt: "2020-01-01T05:05:00Z" }));
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("older than 48 h");
      });

      it("refuses a red, running or missing Update Rehearsal", () => {
        setJsonRuns("update-rehearsal.yml", ghRun({ databaseId: 502, conclusion: "failure" }));
        let r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("Update Rehearsal on develop: run 502 concluded 'failure'");
        setJsonRuns(
          "update-rehearsal.yml",
          ghRun({ databaseId: 503, status: "in_progress", conclusion: "", event: "push" }),
          ghRun({ databaseId: 502, createdAt: "2026-12-01T00:00:00Z" })
        );
        r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("run 503 is still in_progress");
        setRuns("update-rehearsal.yml", "[]");
        r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("Update Rehearsal on develop: no finished run found");
      });

      it("reports the entry conditions together with the other preflight failures", () => {
        write("docs/changes/1-x.md", "### Added\n");
        git(["add", "-A"]);
        git(["commit", "--quiet", "-m", "docs: fragment"]);
        git(["push", "--quiet", "origin", "develop"]);
        setRuns("release.yml", "[]");
        setJsonRuns("system-integration.yml", ghRun({ conclusion: "failure" }));
        const r = run(["prepare", "1.2.3"]);
        refused(r);
        expect(r.stderr).toContain("docs/changes fragment(s) are not consolidated");
        expect(r.stderr).toContain("no release dry run has ever run");
        expect(r.stderr).toContain("nightly System Integration on develop");
      });

      it("stops, without cutting, when gh cannot be read", () => {
        setRuns("release.yml", "not json");
        const r = run(["prepare", "1.2.3"]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("could not read the release dry run and the develop lanes");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
      });
    });

    // Maintainer decision 2026-12-11: an emergency cut may override the
    // freshness/green entry conditions, never the correctness checks, and the
    // release PR records the reason and every overridden condition.
    describe("--override (emergency cut)", () => {
      const REASON = "CVE fix must ship today; nightly red on an unrelated flake";
      const bodyOf = (r) =>
        r.stdout
          .split("\n")
          .filter((l) => l.startsWith("[dry-run]   | "))
          .map((l) => l.slice("[dry-run]   | ".length))
          .join("\n");

      it("cuts despite failed entry conditions, prints each and records them in the PR body", () => {
        setRuns("release.yml", "[]");
        setJsonRuns("system-integration.yml", ghRun({ databaseId: 501, conclusion: "failure" }));
        const r = run(["prepare", "1.2.3", "--override", REASON]);
        expect(r.status, r.out).toBe(0);
        expect(r.stderr).toContain(`WARNING: reason: ${REASON}`);
        expect(r.stderr).toContain("OVERRIDE: no release dry run has ever run on develop");
        expect(r.stderr).toContain(
          "OVERRIDE: nightly System Integration on develop: run 501 concluded 'failure'"
        );
        expect(r.stderr).not.toContain("preflight failed");
        // The real cut happened: branch pushed, PR opened.
        const head = git(["rev-parse", "chore/release-1.2.3"]);
        expect(remoteHead("chore/release-1.2.3")).toBe(head);
        expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(true);
        expect(r.calls.some((c) => /^(pr merge|workflow run|run rerun|api)/.test(c))).toBe(false);
      });

      it("writes the Override section with the reason and the list into the PR body", () => {
        setJsonRuns("update-rehearsal.yml", ghRun({ databaseId: 502, conclusion: "failure" }));
        const r = run(["prepare", "1.2.3", "--dry-run", `--override=${REASON}`]);
        expect(r.status, r.out).toBe(0);
        const body = bodyOf(r);
        expect(body).toContain("## Override");
        expect(body).toContain(`Reason: ${REASON}`);
        expect(body).toMatch(/^- Update Rehearsal on develop: run 502 concluded 'failure'/m);
        expect(body).toContain("- [ ] Reviewer: the reason justifies releasing");
        // The X11 sign-off stays.
        expect(body).toContain("- [ ] X11 licensing: maintainer sign-off");
      });

      it("adds no Override section when every entry condition holds", () => {
        const r = run(["prepare", "1.2.3", "--dry-run", "--override", REASON]);
        expect(r.status, r.out).toBe(0);
        expect(r.stdout).toContain("every entry condition holds; nothing is overridden");
        expect(bodyOf(r)).not.toContain("## Override");
      });

      it.each([
        ["no argument", ["--override"]],
        ["an empty reason", ["--override", ""]],
        ["a blank reason", ["--override", "   "]],
        ["an empty --override=", ["--override="]],
        ["an option instead of a reason", ["--override", "--dry-run"]],
      ])("refuses --override with %s", (_what, flag) => {
        setRuns("release.yml", "[]");
        const r = run(["prepare", "1.2.3", ...flag]);
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain("--override needs a");
        expect(remoteHead("chore/release-1.2.3")).toBe("");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
        expect(r.calls).toEqual([]);
      });

      it("refuses --override outside prepare", () => {
        const r = run(["gate", "1.2.3", "--override", REASON]);
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain("--override only applies to prepare");
      });

      it("without --override a failed entry condition still refuses", () => {
        setRuns("release.yml", "[]");
        const r = run(["prepare", "1.2.3"]);
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain("preflight failed; nothing was changed");
        expect(r.stderr).not.toContain("OVERRIDE:");
        expect(remoteHead("chore/release-1.2.3")).toBe("");
      });

      it.each([
        [
          "uncommitted changes",
          () => write("CHANGELOG.md", "dirty\n"),
          "the working tree has uncommitted changes",
        ],
        [
          "inconsistent version sources",
          () => {},
          "version sources are not all 1.2.3",
          { VERSIONS_EXIT: "1" },
        ],
        [
          "a missing CHANGELOG section",
          () => {
            landOnDevelop("CHANGELOG.md", "# Changelog\n\n## [Unreleased]\n");
            setJsonRuns("release.yml", ghRun({ headSha: git(["rev-parse", "develop"]) }));
          },
          "CHANGELOG.md has no '## [1.2.3]' section",
        ],
        [
          "develop behind origin/develop",
          () => {
            landOnDevelop("README.md");
            git(["reset", "--quiet", "--hard", "HEAD~1"]);
          },
          "develop is not equal to origin/develop",
        ],
      ])("never overrides %s", (_what, arrange, message, env = {}) => {
        arrange();
        setJsonRuns("system-integration.yml", ghRun({ databaseId: 501, conclusion: "failure" }));
        const r = run(["prepare", "1.2.3", "--override", REASON], env);
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain(message);
        expect(r.stderr).not.toContain("OVERRIDE:");
        expect(remoteHead("chore/release-1.2.3")).toBe("");
        expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
      });

      it("says --override does not cover the other preflight failures", () => {
        write("docs/changes/1-x.md", "### Added\n");
        git(["add", "-A"]);
        git(["commit", "--quiet", "-m", "docs: fragment"]);
        git(["push", "--quiet", "origin", "develop"]);
        setJsonRuns("system-integration.yml", ghRun({ conclusion: "failure" }));
        const r = run(["prepare", "1.2.3", "--override", REASON]);
        expect(r.status, r.out).toBe(1);
        expect(r.stderr).toContain("docs/changes fragment(s) are not consolidated");
        expect(r.stderr).toContain("--override covers only the entry conditions");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
      });

      it("never overrides a readiness check that could not be read", () => {
        setRuns("release.yml", "not json");
        const r = run(["prepare", "1.2.3", "--override", REASON]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("could not read the release dry run and the develop lanes");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
      });

      it("warns that an already open PR needs the Override section added by hand", () => {
        writeFileSync(path.join(state, "pr-list"), "77 OPEN https://x/pull/77\n");
        setRuns("release.yml", "[]");
        const r = run(["prepare", "1.2.3", "--override", REASON]);
        expect(r.status, r.out).toBe(0);
        expect(r.stderr).toContain("add this Override section to it by hand (gh pr edit 77)");
        expect(r.stderr).toContain(`Reason: ${REASON}`);
        expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
      });
    });

    // The push runs the pre-push hook; a failure used to leave the release
    // branch checked out with an unpushed commit that the re-run refused.
    describe("push failure recovery", () => {
      const hook = () => path.join(work, ".git/hooks/pre-push");
      function failingPrePush() {
        mkdirSync(path.dirname(hook()), { recursive: true });
        writeFileSync(hook(), "#!/bin/sh\necho 'pre-push: clippy said no' >&2\nexit 1\n");
        chmodSync(hook(), 0o755);
      }

      it("shows the hook output, returns to develop and leaves nothing behind", () => {
        failingPrePush();
        const r = run(["prepare", "1.2.3"]);
        expect(r.status).toBe(1);
        // Not --quiet: the hook's own output is the explanation.
        expect(r.stderr).toContain("pre-push: clippy said no");
        expect(r.stderr).toContain("git push of chore/release-1.2.3 failed");
        expect(r.stderr).toContain("Switched back to develop and deleted the local");
        expect(git(["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
        expect(git(["status", "--porcelain", "--untracked-files=no"])).toBe("");
        expect(git(["branch", "--list", "chore/*"])).toBe("");
        expect(remoteHead("chore/release-1.2.3")).toBe("");
        expect(readFileSync(path.join(work, "CHANGELOG.md"), "utf8")).toContain(
          "## [1.2.3] - Unreleased"
        );
        expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
      });

      it("a plain re-run succeeds once the cause is fixed", () => {
        failingPrePush();
        expect(run(["prepare", "1.2.3"]).status).toBe(1);
        rmSync(hook());
        const r = run(["prepare", "1.2.3"]);
        expect(r.status, r.out).toBe(0);
        const head = git(["rev-parse", "chore/release-1.2.3"]);
        expect(remoteHead("chore/release-1.2.3")).toBe(head);
        expect(git(["show", `${head}:CHANGELOG.md`])).toContain("## [1.2.3] - 2026-12-24");
        expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(true);
      });

      it("cuts again over an unpushed release branch left by an interrupted run", () => {
        git(["switch", "--quiet", "-c", "chore/release-1.2.3"]);
        git(["commit", "--quiet", "--allow-empty", "-m", "chore: release v1.2.3"]);
        git(["switch", "--quiet", "develop"]);
        const r = run(["prepare", "1.2.3"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stdout).toContain("from an interrupted run was never pushed; cutting it again");
        const head = git(["rev-parse", "chore/release-1.2.3"]);
        expect(remoteHead("chore/release-1.2.3")).toBe(head);
        expect(git(["show", `${head}:CHANGELOG.md`])).toContain("## [1.2.3] - 2026-12-24");
      });

      it("never deletes an unpushed release branch that holds other work", () => {
        git(["switch", "--quiet", "-c", "chore/release-1.2.3"]);
        git(["commit", "--quiet", "--allow-empty", "-m", "fix: someone's work"]);
        const kept = git(["rev-parse", "HEAD"]);
        git(["switch", "--quiet", "develop"]);
        const r = run(["prepare", "1.2.3"]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("holds other commits");
        expect(git(["rev-parse", "chore/release-1.2.3"])).toBe(kept);
      });
    });

    it("refuses when not on develop", () => {
      git(["switch", "--quiet", "main"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("not on develop");
    });

    it("refuses a dirty working tree", () => {
      appendFileSync(path.join(work, "CHANGELOG.md"), "dirty\n");
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("uncommitted changes");
    });

    it("refuses a develop that differs from origin/develop", () => {
      git(["commit", "--quiet", "--allow-empty", "-m", "feat: local only"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("develop is not equal to origin/develop");
      expect(r.stderr).toContain("nothing was changed");
    });

    /** Commit the real shared #6273 guard into the fixture's develop. */
    function addAncestryGuard() {
      for (const f of ["release-main-ancestry.mjs", "is-main-module.mjs", "cli-args.mjs"]) {
        copyFileSync(
          path.join(ROOT, "scripts/internal", f),
          path.join(work, "scripts/internal", f)
        );
      }
      git(["add", "-A"]);
      git(["commit", "--quiet", "-m", "chore: add ancestry guard"]);
      git(["push", "--quiet", "origin", "develop"]);
      // release-main-ancestry.mjs is a release script: a dry run must grade it.
      readyToCut();
    }

    it("uses release-main-ancestry.mjs when present and passes an up-to-date develop", () => {
      addAncestryGuard();
      const r = run(["prepare", "1.2.3", "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("preflight passed");
    });

    it("refuses via release-main-ancestry.mjs when origin/main is not an ancestor (#6273)", () => {
      addAncestryGuard();
      git(["switch", "--quiet", "main"]);
      git(["commit", "--quiet", "--allow-empty", "-m", "fix: hotfix on main"]);
      git(["push", "--quiet", "origin", "main"]);
      git(["switch", "--quiet", "develop"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("origin/main is not an ancestor of develop");
      // The shared guard's own wording and fix hint (not the inline fallback's).
      expect(r.stderr).toContain("so the release PR into main will conflict");
      expect(changingCalls(r)).toEqual([]);
    });

    it("refuses when origin/main is not an ancestor, without the shared guard (#6273)", () => {
      git(["switch", "--quiet", "main"]);
      git(["commit", "--quiet", "--allow-empty", "-m", "fix: hotfix on main"]);
      git(["push", "--quiet", "origin", "main"]);
      git(["switch", "--quiet", "develop"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("origin/main is not an ancestor of develop");
      expect(r.stderr).toContain("1 commit(s) on origin/main are missing");
    });

    it("refuses leftover docs/changes fragments (#6272)", () => {
      write("docs/changes/1-x.md", "- x\n");
      git(["add", "-A"]);
      git(["commit", "--quiet", "-m", "docs: fragment"]);
      git(["push", "--quiet", "origin", "develop"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("1 docs/changes fragment(s) are not consolidated");
    });

    it("refuses when docs/changes/README.md is gone, with a clear message (#7216)", () => {
      git(["rm", "--quiet", "docs/changes/README.md"]);
      git(["commit", "--quiet", "-m", "chore: drop fragments"]);
      git(["push", "--quiet", "origin", "develop"]);
      const r = run(["prepare", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("docs/changes/README.md is missing on develop (#7216)");
      expect(r.stderr).toContain("git checkout origin/main -- docs/changes/README.md");
      expect(r.stderr).toContain("nothing was changed");
      expect(changingCalls(r)).toEqual([]);
      expect(remoteHead("chore/release-1.2.3")).toBe("");
    });

    // The cleanup command documented in docs/contributing.md -> Finalize Changelog.
    const documentedCleanup = () => {
      const doc = readFileSync(path.join(ROOT, "docs/contributing.md"), "utf8");
      const section = doc.slice(doc.indexOf("### Finalize Changelog"));
      const line = section.split("\n").find((l) => /^\s*git rm\b/.test(l));
      expect(line, "no git rm line in Finalize Changelog").toBeTruthy();
      return line.trim();
    };

    const shells = ["bash", "sh", "zsh"].filter((sh) => spawnSync(sh, ["-c", "true"]).status === 0);

    it.each(shells)(
      "the documented fragment cleanup keeps the README under %s and prepare passes (#7216)",
      (sh) => {
        write("docs/changes/top-level.md", "- a\n");
        write("docs/changes/1-x.md", "- x\n");
        write("docs/changes/fix/deep/2-y.md", "- y\n");
        git(["add", "-A"]);
        git(["commit", "--quiet", "-m", "docs: fragments"]);
        const cleanup = spawnSync(sh, ["-c", documentedCleanup()], {
          cwd: work,
          env: gitEnv,
          encoding: "utf8",
        });
        expect(cleanup.status, cleanup.stderr).toBe(0);
        git(["commit", "--quiet", "-m", "chore: consolidate fragments"]);
        expect(git(["ls-files", "docs/changes"])).toBe("docs/changes/README.md");
        git(["push", "--quiet", "origin", "develop"]);
        const r = run(["prepare", "1.2.3", "--dry-run"]);
        expect(r.status, r.out).toBe(0);
        expect(r.stdout).toContain("preflight passed");
      }
    );

    it("refuses when the version sources disagree", () => {
      const r = run(["prepare", "1.2.3"], { VERSIONS_EXIT: "1" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("version sources are not all 1.2.3");
      expect(r.stderr).toContain("stub release-check --versions-only --expect-version 1.2.3");
    });

    it("refuses a CHANGELOG without the version section", () => {
      const r = run(["prepare", "1.2.4"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("CHANGELOG.md has no '## [1.2.4]' section");
    });

    it("reports every failed preflight check at once and changes nothing", () => {
      write("docs/changes/1-x.md", "- x\n");
      git(["add", "-A"]);
      git(["commit", "--quiet", "-m", "docs: fragment"]);
      git(["push", "--quiet", "origin", "develop"]);
      const r = run(["prepare", "1.2.3"], { VERSIONS_EXIT: "1" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("fragment(s) are not consolidated");
      expect(r.stderr).toContain("version sources are not all");
      expect(changingCalls(r)).toEqual([]);
      expect(remoteHead("chore/release-1.2.3")).toBe("");
    });
  });

  describe("gate", () => {
    it("waits for the push runs, dispatches the candidate, gates and prints the tag commands", () => {
      const sha = mergeReleaseIntoMain();
      setRuns("code-quality.yml", "none", "1 in_progress null", "1 completed success");
      setRuns("build.yml", "none", "4 completed success");
      setRuns("dev-build.yml", "2 completed success");
      setRuns("security-audit.yml", "3 completed success");
      setRuns("update-rehearsal.yml", "none", "6 in_progress null", "6 completed success");
      setRuns("release-candidate.yml", "none", "9 queued null", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.calls).toContain("workflow run release-candidate.yml --ref main");
      // #7311: the rehearsal is dispatched on the release commit too, once.
      expect(
        r.calls.filter((c) => c === "workflow run update-rehearsal.yml --ref main")
      ).toHaveLength(1);
      expect(r.calls.filter((c) => c.startsWith("workflow run"))).toHaveLength(2);
      expect(r.stdout).toContain(`stub gate on ${sha} main`);
      expect(r.stdout).toContain(`git tag -a v1.2.3 ${sha} -m "Release v1.2.3"`);
      expect(r.stdout).toContain("git push origin v1.2.3");
      expect(r.stdout).toContain("scripts/internal/release-cut.sh watch 1.2.3");
      expect(r.calls.some((c) => /^(pr merge|release )/.test(c))).toBe(false);
    });

    it("prints the release channel right before the tag commands (#7211)", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("release-candidate.yml", "9 completed success");
      writeFileSync(path.join(state, "variable"), "false\n");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stderr).toContain("WARNING: v1.2.3 will be a PRERELEASE");
      expect(r.stdout).toContain("git push origin v1.2.3");
      expect(r.calls.some((c) => /^variable (set|delete)/.test(c))).toBe(false);
    });

    it("does not dispatch the candidate when a run already exists", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("release-candidate.yml", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.calls.some((c) => c.startsWith("workflow run"))).toBe(false);
    });

    // The gate requires build.yml; waiting for only four lanes found a red
    // Build after the hours-long candidate.
    it("waits for all six lanes the integration gate requires, the candidate last", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("release-candidate.yml", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      const waited = r.calls
        .filter((c) => c.startsWith("run list"))
        .map((c) => c.match(/--workflow (\S+)/)[1]);
      expect([...new Set(waited)].sort()).toEqual([
        "build.yml",
        "code-quality.yml",
        "dev-build.yml",
        "release-candidate.yml",
        "security-audit.yml",
        "update-rehearsal.yml",
      ]);
      expect(waited.at(-1)).toBe("release-candidate.yml");
    });

    it("stops on a red Build push run before the candidate is dispatched", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("build.yml", "4 completed failure");
      setRuns("release-candidate.yml", "none");
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("build.yml: run 4 concluded 'failure'");
      expect(r.stderr).toContain("gh run rerun 4 --failed");
      expect(r.calls.some((c) => c.startsWith("workflow run release-candidate.yml"))).toBe(false);
      expect(r.stdout).not.toContain("git tag");
    });

    it("stops on a red update rehearsal and prints no tag command", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("update-rehearsal.yml", "6 completed failure");
      setRuns("release-candidate.yml", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("update-rehearsal.yml: run 6 concluded 'failure'");
      expect(r.stdout).not.toContain("git tag");
    });

    it("re-runs a cancelled push run once and continues when it goes green", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns(
        "dev-build.yml",
        "2 completed cancelled",
        "2 in_progress null",
        "2 completed success"
      );
      setRuns("release-candidate.yml", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.calls.filter((c) => c === "run rerun 2")).toHaveLength(1);
    });

    it("fails on a run cancelled twice", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("dev-build.yml", "2 completed cancelled");
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("was cancelled again");
    });

    it("fails on a red push run with the re-run hint and prints no tag command", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("code-quality.yml", "1 completed failure");
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("gh run rerun 1 --failed");
      expect(r.stdout).not.toContain("git tag");
    });

    it("fails when the integration gate fails", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("release-candidate.yml", "9 completed success");
      const r = run(["gate", "1.2.3"], { GATE_EXIT: "1" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("release integration gate failed");
      expect(r.stdout).not.toContain("git tag");
    });

    it("refuses to dispatch the candidate when main moved past the release merge", () => {
      mergeReleaseIntoMain();
      git(["switch", "--quiet", "main"]);
      git(["commit", "--quiet", "--allow-empty", "-m", "fix: later"]);
      git(["push", "--quiet", "origin", "main"]);
      git(["switch", "--quiet", "develop"]);
      greenPushRuns();
      setRuns("release-candidate.yml", "none");
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("main moved on");
      expect(r.calls.some((c) => c.startsWith("workflow run"))).toBe(false);
    });

    it("times out on a run that never finishes", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("security-audit.yml", "3 in_progress null");
      const r = run(["gate", "1.2.3"], { RELEASE_CUT_TIMEOUT: "0" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("timed out");
    });

    it("refuses without a merged release PR", () => {
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("no merged PR from chore/release-1.2.3 into main");
    });

    it("refuses a --pr that is not merged", () => {
      writeFileSync(path.join(state, "pr-view"), "77 OPEN \n");
      const r = run(["gate", "1.2.3", "--pr", "77"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("PR #77 is OPEN, not MERGED");
    });

    it("refuses a merge commit that is not on origin/main", () => {
      writeFileSync(path.join(state, "pr-list"), `77 MERGED ${git(["rev-parse", "HEAD"])}\n`);
      const r = run(["gate", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("is not on origin/main");
    });

    it("--dry-run reports one pass and changes nothing", () => {
      mergeReleaseIntoMain();
      greenPushRuns();
      setRuns("dev-build.yml", "2 completed cancelled");
      setRuns("release-candidate.yml", "none");
      const r = run(["gate", "1.2.3", "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("[dry-run] would run: gh run rerun 2");
      expect(r.stdout).toContain("[dry-run] would run: gh workflow run release-candidate.yml");
      expect(r.stdout).toContain("build.yml: run 4 is green");
      expect(r.stdout).toContain(
        "[dry-run] would run: node scripts/internal/release-integration-gate.mjs"
      );
      expect(r.calls.some((c) => /^(run rerun|workflow run|auth token)/.test(c))).toBe(false);
    });
  });

  describe("watch", () => {
    const JOBS = [
      "success\tVerify Integration Lanes",
      "success\tBuild app (linux)",
      "success\tVerify Release Assets",
      "success\tPublish Release",
      "success\tInstall smoke - Linux x64 / smoke",
      "failure\tInstall smoke - macOS / smoke",
      "skipped\tMark Latest Release",
    ].join("\n");

    function pushTag() {
      // The maintainer's tag, made by the test (never by the script).
      execFileSync("git", ["tag", "v1.2.3", "main"], { cwd: work, env: gitEnv });
      execFileSync("git", ["push", "--quiet", "origin", "v1.2.3"], { cwd: work, env: gitEnv });
    }

    function runWatch(args, env) {
      const result = spawnSync(
        "bash",
        [path.join(work, "scripts/internal/release-cut.sh"), "watch", "1.2.3", ...args],
        {
          cwd: work,
          encoding: "utf8",
          env: {
            ...gitEnv,
            PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
            GH_LOG: log,
            GH_STATE: state,
            RELEASE_CUT_POLL: "0",
            RELEASE_CUT_TIMEOUT: "20",
            ...env,
          },
        }
      );
      const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
      return { ...result, calls };
    }

    it("refuses when the tag is not on origin", () => {
      const r = run(["watch", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("tag v1.2.3 is not on origin");
    });

    it("follows the run and summarises the release-critical jobs", () => {
      pushTag();
      setRuns(
        "release.yml",
        "none",
        "5 in_progress null https://x/5",
        "5 completed success https://x/5"
      );
      writeFileSync(path.join(state, "jobs"), JOBS.replace("failure", "success"));
      const r = runWatch([]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("concluded 'success'");
      expect(r.stdout).toMatch(/success\s+Verify Release Assets/);
      expect(r.stdout).toMatch(/skipped\s+Mark Latest Release/);
      expect(r.stdout).not.toContain("Build app (linux)");
      expect(r.stdout).not.toContain("gh run rerun");
      // The first-hour checks come first after a green release, then the back-merge.
      expect(r.stdout).toContain("Next (after the release):");
      expect(r.stdout).toMatch(/1\. The first-hour checks[^\n]*release-cut\.sh verify 1\.2\.3/);
      expect(r.stdout).toMatch(
        /2\. Merge main back into develop[^\n]*\n\s+scripts\/internal\/release-cut\.sh backmerge 1\.2\.3/
      );
      expect(r.stdout).toContain("'## [Unreleased]'");
    });

    it("fails a red run and prints the re-run line for a failed smoke", () => {
      pushTag();
      setRuns("release.yml", "5 completed failure https://x/5");
      writeFileSync(path.join(state, "jobs"), JOBS);
      const r = runWatch([]);
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/failure\s+Install smoke - macOS/);
      expect(r.stdout).toContain("gh run rerun 5 --failed");
      expect(r.stdout).not.toContain("backmerge");
    });

    it("--dry-run reports one pass without waiting", () => {
      pushTag();
      setRuns("release.yml", "5 in_progress null https://x/5");
      writeFileSync(path.join(state, "jobs"), JOBS);
      const r = runWatch(["--dry-run"]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("[dry-run] would wait for the Release run of v1.2.3");
      expect(r.calls.filter((c) => c.startsWith("run list"))).toHaveLength(1);
    });
  });

  // The first-hour checks (#7641) live in release-verify.mjs (its own tests);
  // here only the delegation and the flag handling.
  describe("verify", () => {
    it("runs release-verify.mjs for the version and passes its exit status on", () => {
      let r = run(["verify", "v1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("stub verify --version 1.2.3");
      r = run(["verify", "1.2.3", "--attestations", "installers"], { VERIFY_EXIT: "1" });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("stub verify --version 1.2.3 --attestations installers");
      expect(r.calls).toEqual([]);
    });

    it("--attestations only applies to verify", () => {
      const r = run(["watch", "1.2.3", "--attestations", "none"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("--attestations only applies to verify");
    });
  });

  // Nothing merged main back into develop after a release, which is how
  // #6273 arose (seven commits on main missing from develop).
  describe("backmerge", () => {
    it("merges origin/main into a branch with a merge commit, pushes it and opens the PR", () => {
      const mainSha = mergeReleaseIntoMain();
      const r = run(["backmerge", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      const head = git(["rev-parse", "chore/back-merge-1.2.3"]);
      expect(remoteHead("chore/back-merge-1.2.3")).toBe(head);
      // A real merge commit with git's own capitalised message (commitlint skips it).
      expect(git(["rev-list", "--parents", "-n", "1", head]).split(" ")).toHaveLength(3);
      expect(git(["log", "-1", "--format=%s", head])).toMatch(
        /^Merge remote-tracking branch 'origin\/main'/
      );
      execFileSync("git", ["merge-base", "--is-ancestor", mainSha, head], {
        cwd: work,
        env: gitEnv,
      });
      expect(git(["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
      // develop itself is untouched: the merge lands through the PR.
      expect(git(["rev-parse", "develop"])).toBe(git(["rev-parse", "origin/develop"]));
      const create = r.calls.find((c) => c.startsWith("pr create"));
      expect(create).toContain("--base develop --head chore/back-merge-1.2.3");
      expect(r.stdout).toContain("gh pr merge <PR> --merge");
      expect(r.calls.some((c) => /^(pr merge|api)/.test(c))).toBe(false);
    });

    it("makes the next prepare pass its ancestry check again", () => {
      mergeReleaseIntoMain();
      const before = run(["prepare", "1.2.4", "--dry-run"]);
      expect(before.status).toBe(1);
      expect(before.stderr).toContain("origin/main is not an ancestor of develop");
      expect(run(["backmerge", "1.2.3"]).status).toBe(0);
      // The maintainer merges the PR with a merge commit.
      git(["merge", "--quiet", "--no-ff", "--no-edit", "chore/back-merge-1.2.3"]);
      git(["push", "--quiet", "origin", "develop"]);
      const after = run(["prepare", "1.2.4", "--dry-run"]);
      expect(after.stderr).not.toContain("origin/main is not an ancestor");
    });

    it("does nothing when origin/main is already an ancestor of develop", () => {
      const r = run(["backmerge", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("nothing to merge back");
      expect(git(["branch", "--list", "chore/*"])).toBe("");
      expect(r.calls).toEqual([]);
    });

    it("a re-run with the PR open does nothing", () => {
      mergeReleaseIntoMain();
      writeFileSync(
        path.join(state, "pr-list-develop"),
        "88 https://github.com/owner/repo/pull/88\n"
      );
      const r = run(["backmerge", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain("back-merge PR #88 is already open");
      expect(r.stdout).toContain("gh pr merge 88 --merge");
      expect(git(["branch", "--list", "chore/*"])).toBe("chore/release-1.2.3");
    });

    it("aborts a conflicting merge cleanly and says how to resolve it", () => {
      // main and develop change the same line after their common ancestor.
      git(["switch", "--quiet", "main"]);
      write("CHANGELOG.md", CHANGELOG.replace("Something.", "Something on main."));
      git(["commit", "--quiet", "-am", "fix: on main"]);
      git(["push", "--quiet", "origin", "main"]);
      git(["switch", "--quiet", "develop"]);
      write("CHANGELOG.md", CHANGELOG.replace("Something.", "Something on develop."));
      git(["commit", "--quiet", "-am", "fix: on develop"]);
      git(["push", "--quiet", "origin", "develop"]);
      const r = run(["backmerge", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("origin/main does not merge cleanly into develop");
      expect(r.stderr).toContain("Switched back to develop and deleted the local");
      expect(git(["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
      expect(git(["status", "--porcelain"])).toBe("");
      expect(git(["branch", "--list", "chore/*"])).toBe("");
      expect(remoteHead("chore/back-merge-1.2.3")).toBe("");
      expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
    });

    it("refuses off develop, on a dirty tree and on a develop behind origin", () => {
      mergeReleaseIntoMain();
      git(["switch", "--quiet", "main"]);
      expect(run(["backmerge", "1.2.3"]).stderr).toContain("not on develop");
      git(["switch", "--quiet", "develop"]);
      appendFileSync(path.join(work, "CHANGELOG.md"), "x\n");
      expect(run(["backmerge", "1.2.3"]).stderr).toContain("uncommitted changes");
      git(["checkout", "--quiet", "--", "CHANGELOG.md"]);
      git(["commit", "--quiet", "--allow-empty", "-m", "feat: local only"]);
      const r = run(["backmerge", "1.2.3"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("develop is not equal to origin/develop");
    });

    it("--dry-run changes nothing and prints what it would do", () => {
      mergeReleaseIntoMain();
      const r = run(["backmerge", "1.2.3", "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain(
        "[dry-run] would run: git merge --quiet --no-ff --no-edit origin/main"
      );
      expect(r.stdout).toContain("[dry-run] would run: git push -u origin chore/back-merge-1.2.3");
      expect(r.stdout).toContain("[dry-run] would run: gh pr create --base develop");
      expect(git(["branch", "--list", "chore/back-merge*"])).toBe("");
      expect(remoteHead("chore/back-merge-1.2.3")).toBe("");
      expect(r.calls.some((c) => c.startsWith("pr create"))).toBe(false);
    });
  });
});
