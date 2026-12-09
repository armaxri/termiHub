// Executes scripts/internal/release-cut.sh (#6274) for real, in a scratch git
// repository with a bare "origin", against a stub `gh` on PATH. Every refusal
// path and the happy path of prepare, gate and watch are covered, and every
// test checks the script never tags.
//
// The scratch repo carries a copy of the real script (it resolves the repo root
// from its own path) plus stubs for scripts/release-check.sh and
// scripts/internal/release-integration-gate.mjs, so nothing reaches GitHub.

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

/**
 * Stub `gh`. Logs every call to $GH_LOG and answers from files in $GH_STATE:
 * pr-list / pr-view / jobs hold pre-shaped --jq output; runs-<workflow> holds
 * one `gh run list` answer per call (the last line repeats, "none" = no run).
 */
const STUB_GH = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
st="$GH_STATE"
case "$1 $2" in
  "auth token") echo stub-token ;;
  "repo view") echo owner/repo ;;
  "pr list") cat "$st/pr-list" 2>/dev/null || true ;;
  "pr view") cat "$st/pr-view" ;;
  "pr create") echo https://github.com/owner/repo/pull/77 ;;
  "workflow run") ;;
  "run rerun") ;;
  "run view") cat "$st/jobs" ;;
  "variable get") [ -f "$st/variable" ] || exit 1; cat "$st/variable" ;;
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
    mkdirSync(path.join(work, "scripts/internal"), { recursive: true });
    copyFileSync(SCRIPT, path.join(work, "scripts/internal/release-cut.sh"));
    chmodSync(path.join(work, "scripts/internal/release-cut.sh"), 0o755);
    copyFileSync(CHANNEL, path.join(work, "scripts/internal/release-channel.sh"));
    chmodSync(path.join(work, "scripts/internal/release-channel.sh"), 0o755);
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", "chore: initial"]);
    git(["remote", "add", "origin", origin]);
    git(["push", "--quiet", "origin", "main"]);
    git(["switch", "--quiet", "-c", "develop"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "feat: develop work"]);
    git(["push", "--quiet", "-u", "origin", "develop"]);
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

  const remoteHead = (branch) =>
    git(["ls-remote", "--heads", "origin", `refs/heads/${branch}`]).split("\t")[0];

  const setRuns = (workflow, ...lines) =>
    writeFileSync(path.join(state, `runs-${workflow}`), lines.join("\n") + "\n");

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
  };

  describe("arguments", () => {
    it("--help exits 0 and prints the usage", () => {
      const r = run(["--help"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Usage: scripts/internal/release-cut.sh <prepare|gate|watch>");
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
      for (const f of ["release-main-ancestry.mjs", "is-main-module.mjs"]) {
        copyFileSync(
          path.join(ROOT, "scripts/internal", f),
          path.join(work, "scripts/internal", f)
        );
      }
      git(["add", "-A"]);
      git(["commit", "--quiet", "-m", "chore: add ancestry guard"]);
      git(["push", "--quiet", "origin", "develop"]);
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
      expect(r.calls).toEqual([]);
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
      write("docs/changes/feature/1-x.md", "- x\n");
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
      expect(r.calls).toEqual([]);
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
        write("docs/changes/feature/1-x.md", "- x\n");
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
      write("docs/changes/feature/1-x.md", "- x\n");
      git(["add", "-A"]);
      git(["commit", "--quiet", "-m", "docs: fragment"]);
      git(["push", "--quiet", "origin", "develop"]);
      const r = run(["prepare", "1.2.3"], { VERSIONS_EXIT: "1" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("fragment(s) are not consolidated");
      expect(r.stderr).toContain("version sources are not all");
      expect(r.calls).toEqual([]);
      expect(remoteHead("chore/release-1.2.3")).toBe("");
    });
  });

  describe("gate", () => {
    it("waits for the push runs, dispatches the candidate, gates and prints the tag commands", () => {
      const sha = mergeReleaseIntoMain();
      setRuns("code-quality.yml", "none", "1 in_progress null", "1 completed success");
      setRuns("dev-build.yml", "2 completed success");
      setRuns("security-audit.yml", "3 completed success");
      setRuns("release-candidate.yml", "none", "9 queued null", "9 completed success");
      const r = run(["gate", "1.2.3"]);
      expect(r.status, r.out).toBe(0);
      expect(r.calls).toContain("workflow run release-candidate.yml --ref main");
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
    });

    it("fails a red run and prints the re-run line for a failed smoke", () => {
      pushTag();
      setRuns("release.yml", "5 completed failure https://x/5");
      writeFileSync(path.join(state, "jobs"), JOBS);
      const r = runWatch([]);
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/failure\s+Install smoke - macOS/);
      expect(r.stdout).toContain("gh run rerun 5 --failed");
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
});
