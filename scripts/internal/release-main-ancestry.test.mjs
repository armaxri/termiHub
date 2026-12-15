import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkMainAncestry, parseArgs, runGit } from "./release-main-ancestry.mjs";

describe("parseArgs", () => {
  it("defaults to origin/main and HEAD without fetching", () => {
    expect(parseArgs([])).toEqual({ base: "origin/main", head: "HEAD", fetch: false });
  });

  it("reads --base, --head and --fetch", () => {
    expect(parseArgs(["--base", "main", "--head", "develop", "--fetch"])).toEqual({
      base: "main",
      head: "develop",
      fetch: true,
    });
  });

  it("rejects a flag without a value and an unknown flag", () => {
    expect(() => parseArgs(["--base"])).toThrow("--base needs a value");
    expect(() => parseArgs(["--head", "--fetch"])).toThrow("--head needs a value");
    expect(() => parseArgs(["--bogus"])).toThrow("unknown argument '--bogus'");
  });
});

describe("checkMainAncestry with a stubbed git", () => {
  const ok = { status: 0, stdout: "", stderr: "" };

  it("reports an unresolvable ref as exit 2", () => {
    const git = (args) => (args[0] === "rev-parse" ? { status: 1, stdout: "", stderr: "" } : ok);
    const result = checkMainAncestry({ base: "origin/main", git });
    expect(result.code).toBe(2);
    expect(result.message).toContain("cannot resolve 'origin/main'");
  });

  it("reports a git failure in merge-base as exit 2", () => {
    const git = (args) =>
      args[0] === "merge-base" ? { status: 128, stdout: "", stderr: "fatal: boom" } : ok;
    const result = checkMainAncestry({ git });
    expect(result.code).toBe(2);
    expect(result.message).toContain("fatal: boom");
  });
});

describe("checkMainAncestry on a real repository", () => {
  let dir;
  const git = (args) => runGit(["-c", "commit.gpgsign=false", ...args], dir);
  const commit = (file, text) => {
    writeFileSync(path.join(dir, file), text);
    git(["add", file]);
    const res = git(["commit", "-q", "-m", `add ${file}`]);
    if (res.status !== 0) throw new Error(res.stderr);
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "release-main-ancestry-"));
    git(["init", "-q", "-b", "develop"]);
    git(["config", "user.email", "test@example.invalid"]);
    git(["config", "user.name", "test"]);
    git(["config", "core.hooksPath", "/dev/null"]);
    commit("a.txt", "a");
    git(["branch", "main"]);
    commit("b.txt", "b");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("passes when main is an ancestor of the release branch", () => {
    const result = checkMainAncestry({ base: "main", head: "develop", git });
    expect(result.code).toBe(0);
    expect(result.message).toBe("main is an ancestor of develop");
  });

  it("fails with the missing count and the fix when main has its own commit", () => {
    git(["checkout", "-q", "main"]);
    commit("hotfix.txt", "fix");
    git(["checkout", "-q", "develop"]);

    const result = checkMainAncestry({ base: "main", head: "develop", git });
    expect(result.code).toBe(1);
    expect(result.message).toContain("main is not an ancestor of develop: 1 commit(s)");
    expect(result.message).toContain("git merge main");
  });

  it("passes again once main is merged back into develop", () => {
    const merged = git(["merge", "-q", "--no-edit", "main"]);
    expect(merged.status).toBe(0);
    expect(checkMainAncestry({ base: "main", head: "develop", git }).code).toBe(0);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  it("accepts --flag=value and keeps the last repeated value", () => {
    expect(parseArgs(["--base=main", "--head", "a", "--head", "b"])).toEqual({
      base: "main",
      head: "b",
      fetch: false,
    });
  });

  it("rejects positionals and empty values with the old wording", () => {
    expect(() => parseArgs(["stray"])).toThrow("unknown argument 'stray'");
    expect(() => parseArgs(["--base", ""])).toThrow("--base needs a value");
    expect(() => parseArgs(["--fetch=1"])).toThrow("unknown argument '--fetch=1'");
  });
});
