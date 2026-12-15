import { describe, it, expect } from "vitest";
import {
  compareVersions,
  githubSlug,
  evaluateFork,
  evaluateWatched,
  findingsDigest,
  renderReport,
  renderWatchedSection,
} from "./vendored-fork-drift.mjs";

const SHA = "11a0810cfbbabd8b8023875a05e3041216d4b01b";

const FORK = {
  path: "crates/rdp-sidecar/vendor/ironrdp-rdpsnd",
  crate: "ironrdp-rdpsnd",
  upstream_repo: "https://github.com/Devolutions/IronRDP",
  upstream_branch: "master",
  upstream_path: "crates/ironrdp-rdpsnd",
  base_version: "0.9.0",
  base_commit: SHA,
  reviewed_version: "0.9.0",
  reviewed_commit: SHA,
  watch: { crates_io: "ironrdp-rdpsnd" },
  acknowledged_advisories: [{ id: "RUSTSEC-2099-0001", reason: "fixed in the fork" }],
};

const COMMIT = {
  sha: "c87ab68e9c6adbf524cb0b2783ff4bd61178fb9b",
  date: "2026-08-02T10:00:00Z",
  message: "fix(rdpsnd): isolate malformed encrypted waves (#1514)",
  url: "https://github.com/Devolutions/IronRDP/commit/c87ab68e9",
};

const ADVISORY = {
  id: "RUSTSEC-2099-0002",
  aliases: ["GHSA-aaaa-bbbb-cccc"],
  summary: "Out-of-bounds read in wave PDU",
  url: "https://rustsec.org/advisories/RUSTSEC-2099-0002",
};

const WATCHED = {
  crate: "ironrdp-connector",
  consumed_by: "crates/rdp-sidecar/Cargo.toml dependency (crates.io)",
  lockfile: "crates/rdp-sidecar/Cargo.lock",
  reason: "connector fixes pending a release (#5139)",
  upstream_repo: "https://github.com/Devolutions/IronRDP",
  upstream_branch: "master",
  upstream_path: "crates/ironrdp-connector",
  reviewed_version: "0.12.0",
  reviewed_commit: SHA,
  watch: { crates_io: "ironrdp-connector" },
  pending: [
    {
      summary: "Reject out-of-range server desktop sizes",
      upstream_commit: "9409486b6fbec130b7f90fa907d0ec64c1aa873f",
      refs: ["https://github.com/Devolutions/IronRDP/pull/2084"],
    },
  ],
};

const WATCHED_COMMIT = {
  sha: "aaaabbbbccccddddeeeeffff0000111122223333",
  date: "2026-12-20T10:00:00Z",
  message: "fix(connector): bound the licensing exchange",
  url: "https://github.com/Devolutions/IronRDP/commit/aaaabbbbc",
};

describe("compareVersions", () => {
  it("orders by numeric core, pre-releases below their release", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.9.0", "0.9.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("0.5.3", "0.6.0")).toBeLessThan(0);
  });

  it("orders numeric pre-release identifiers numerically (#7565)", () => {
    expect(compareVersions("1.0.0-rc.10", "1.0.0-rc.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-rc.9", "1.0.0-rc.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
  });

  it("ranks a release above its pre-releases and ignores build metadata (#7565)", () => {
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1+build.2", "1.0.0-rc.1+build.1")).toBe(0);
  });

  it("rejects a version that is not valid semver", () => {
    expect(() => compareVersions("1.0", "1.0.0")).toThrow(/not a valid semver version: 1\.0$/);
  });
});

describe("githubSlug", () => {
  it("extracts owner/repo", () => {
    expect(githubSlug("https://github.com/HsuJv/vnc-rs")).toBe("HsuJv/vnc-rs");
    expect(githubSlug("https://github.com/Devolutions/IronRDP.git")).toBe("Devolutions/IronRDP");
  });

  it("rejects non-GitHub URLs", () => {
    expect(() => githubSlug("https://gitlab.com/a/b")).toThrow(/not a GitHub/);
  });
});

describe("evaluateFork", () => {
  it("is quiet when upstream is level with the reviewed state", () => {
    const result = evaluateFork(FORK, { latestVersion: "0.9.0", commits: [], advisories: [] });
    expect(result.attention).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it("flags a new release, new commits and open advisories", () => {
    const result = evaluateFork(FORK, {
      latestVersion: "0.10.0",
      commits: [COMMIT],
      advisories: [ADVISORY],
    });
    expect(result.attention).toBe(true);
    expect(result.newRelease).toBe("0.10.0");
    expect(result.reasons).toEqual([
      "1 advisory(ies) affect upstream 0.9.0",
      "upstream released 0.10.0",
      "1 new upstream commit(s)",
    ]);
  });

  it("drops acknowledged advisories, matching by id or alias", () => {
    const byAlias = { ...ADVISORY, id: "GHSA-x", aliases: ["RUSTSEC-2099-0001"] };
    const result = evaluateFork(FORK, {
      latestVersion: "0.9.0",
      commits: [],
      advisories: [byAlias],
    });
    expect(result.attention).toBe(false);
    expect(result.acknowledgedCount).toBe(1);
  });

  it("does not flag an older crates.io version than the reviewed one", () => {
    const result = evaluateFork(
      { ...FORK, reviewed_version: "0.10.0" },
      { latestVersion: "0.9.0", commits: [], advisories: [] }
    );
    expect(result.newRelease).toBeNull();
  });
});

describe("findingsDigest", () => {
  it("is stable for the same findings and changes when they change", () => {
    const a = [evaluateFork(FORK, { latestVersion: "0.9.0", commits: [COMMIT], advisories: [] })];
    const b = [evaluateFork(FORK, { latestVersion: "0.9.0", commits: [COMMIT], advisories: [] })];
    const c = [evaluateFork(FORK, { latestVersion: "0.10.0", commits: [COMMIT], advisories: [] })];
    expect(findingsDigest(a)).toBe(findingsDigest(b));
    expect(findingsDigest(a)).not.toBe(findingsDigest(c));
  });
});

describe("renderReport", () => {
  it("lists advisories, releases and commits and embeds the digest", () => {
    const results = [
      evaluateFork(FORK, { latestVersion: "0.10.0", commits: [COMMIT], advisories: [ADVISORY] }),
    ];
    const report = renderReport(results, { generatedAt: "2026-09-26T00:00:00Z", digest: "abc" });
    expect(report).toContain("**1 of 1 vendored fork(s) need a review.**");
    expect(report).toContain(
      "[RUSTSEC-2099-0002](https://rustsec.org/advisories/RUSTSEC-2099-0002)"
    );
    expect(report).toContain("ironrdp-rdpsnd 0.10.0");
    expect(report).toContain("isolate malformed encrypted waves");
    expect(report).toContain("### How to resolve");
    expect(report).toContain("<!-- vendored-fork-drift digest: abc -->");
  });

  it("reports all clear without a resolve section", () => {
    const results = [evaluateFork(FORK, { latestVersion: "0.9.0", commits: [], advisories: [] })];
    const report = renderReport(results, { generatedAt: "2026-09-26T00:00:00Z", digest: "abc" });
    expect(report).toContain("All 1 vendored fork(s) are level");
    expect(report).not.toContain("How to resolve");
  });
});

describe("evaluateWatched", () => {
  it("is quiet when upstream is level with the reviewed state", () => {
    const result = evaluateWatched(WATCHED, { latestVersion: "0.12.0", commits: [] });
    expect(result.attention).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it("flags a new release and new commits, never advisories", () => {
    const result = evaluateWatched(WATCHED, {
      latestVersion: "0.13.0",
      commits: [WATCHED_COMMIT],
    });
    expect(result.attention).toBe(true);
    expect(result.newRelease).toBe("0.13.0");
    expect(result.reasons).toEqual(["upstream released 0.13.0", "1 new upstream commit(s)"]);
    expect(result).not.toHaveProperty("openAdvisories");
  });

  it("does not flag an older crates.io version than the reviewed one", () => {
    const result = evaluateWatched(
      { ...WATCHED, reviewed_version: "0.12.1" },
      { latestVersion: "0.12.0", commits: [] }
    );
    expect(result.newRelease).toBeNull();
    expect(result.attention).toBe(false);
  });
});

describe("watched crates in the digest and report", () => {
  const level = [evaluateFork(FORK, { latestVersion: "0.9.0", commits: [], advisories: [] })];

  it("keeps the forks-only digest when nothing is watched", () => {
    expect(findingsDigest(level, [])).toBe(findingsDigest(level));
  });

  it("changes the digest when a watched crate moves", () => {
    const quiet = [evaluateWatched(WATCHED, { latestVersion: "0.12.0", commits: [] })];
    const moved = [evaluateWatched(WATCHED, { latestVersion: "0.13.0", commits: [] })];
    expect(findingsDigest(level, quiet)).not.toBe(findingsDigest(level, moved));
  });

  it("renders no watched section when nothing is watched", () => {
    expect(renderWatchedSection([])).toEqual([]);
    const report = renderReport(level, { generatedAt: "2026-12-14T00:00:00Z", digest: "abc" });
    expect(report).not.toContain("Watched upstream crates");
  });

  it("reports a moved watched crate in its own section with its pending fixes", () => {
    const watched = [
      evaluateWatched(WATCHED, { latestVersion: "0.13.0", commits: [WATCHED_COMMIT] }),
    ];
    const report = renderReport(
      level,
      { generatedAt: "2026-12-14T00:00:00Z", digest: "abc" },
      watched
    );
    expect(report).toContain("All 1 vendored fork(s) are level");
    expect(report).toContain("## Watched upstream crates (not forked)");
    expect(report).toContain("**1 of 1 watched crate(s) moved upstream.**");
    expect(report).toContain(
      "### Watched `ironrdp-connector` — upstream released 0.13.0; 1 new upstream commit(s)"
    );
    expect(report).toContain("Why it is watched: connector fixes pending a release (#5139)");
    expect(report).toContain("- Reject out-of-range server desktop sizes (`9409486b6`)");
    expect(report).toContain("https://crates.io/crates/ironrdp-connector/0.13.0");
    expect(report).toContain("bound the licensing exchange");
    expect(report).toContain("### How to resolve (watched crates)");
    // The fork resolve steps only appear when a fork needs a review.
    expect(report).not.toContain("### How to resolve\n");
    expect(report.indexOf("## Watched upstream crates")).toBeLessThan(
      report.indexOf("vendored-fork-drift digest")
    );
  });

  it("caps the listed commits of a watched crate but keeps the count", () => {
    const commits = Array.from({ length: 12 }, (_, i) => ({
      ...WATCHED_COMMIT,
      sha: `${String(i).padStart(2, "0")}${WATCHED_COMMIT.sha.slice(2)}`,
    }));
    const lines = renderWatchedSection([
      evaluateWatched(WATCHED, { latestVersion: "0.12.0", commits }),
    ]);
    expect(lines.filter((line) => line.startsWith("- [`"))).toHaveLength(10);
    expect(lines).toContain("- … and 2 more");
    expect(lines.join("\n")).toContain("12 new upstream commit(s)");
  });

  it("states all clear for level watched crates", () => {
    const lines = renderWatchedSection([
      evaluateWatched(WATCHED, { latestVersion: "0.12.0", commits: [] }),
    ]);
    expect(lines).toContain("All 1 watched crate(s) are level with the reviewed upstream state.");
    expect(lines.join("\n")).not.toContain("### Watched");
  });
});
