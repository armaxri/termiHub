import { describe, expect, it } from "vitest";
import type { AppInfo } from "@/types/generated/AppInfo";
import {
  DOCS_URL,
  NEW_ISSUE_URL,
  RELEASES_URL,
  buildInfoLines,
  buildInfoRows,
  releaseNotesLabel,
  releaseNotesUrl,
  reportIssueBody,
  reportIssueUrl,
} from "./helpLinks";

const release: AppInfo = {
  version: "0.1.0",
  gitHash: "abc1234",
  isDev: false,
  buildBranch: "main",
  buildCommitTime: "2026-11-13T09:42:07Z",
};
const dev: AppInfo = { ...release, version: "0.1.0-dev", isDev: true, buildBranch: "develop" };

describe("help links (#6900)", () => {
  it("points the documentation at the README's usage guide", () => {
    expect(DOCS_URL).toBe("https://github.com/armaxri/termiHub#usage-guide");
  });

  it("links a release build to its own tag's release page", () => {
    expect(releaseNotesUrl(release)).toBe(
      "https://github.com/armaxri/termiHub/releases/tag/v0.1.0"
    );
  });

  it("links a development build, or unknown info, to the list of releases", () => {
    expect(releaseNotesUrl(dev)).toBe(RELEASES_URL);
    expect(releaseNotesUrl({ version: "0.2.0-dev", isDev: false })).toBe(RELEASES_URL);
    expect(releaseNotesUrl(null)).toBe(RELEASES_URL);
  });

  it("names the installed version in the release-notes label", () => {
    expect(releaseNotesLabel(release)).toBe("Release notes for v0.1.0");
    expect(releaseNotesLabel(null)).toBe("Release notes");
    expect(releaseNotesLabel(dev)).toBe("Release notes");
  });

  it("formats the build-info block with the raw UTC commit time (#7020)", () => {
    expect(buildInfoLines(release, "macos")).toEqual([
      "Version: v0.1.0",
      "Build: abc1234",
      "Build date: 2026-11-13T09:42:07Z",
      "Branch: main",
      "OS: macOS",
    ]);
    expect(buildInfoRows(release, "macos").map((r) => r.key)).toEqual([
      "version",
      "build",
      "buildDate",
      "branch",
      "os",
    ]);
  });

  it("says unknown for a build fact it does not have", () => {
    expect(buildInfoLines({ ...dev, buildCommitTime: "garbage" }, "linux")).toContain(
      "Build date: unknown"
    );
    expect(buildInfoLines(null, "windows")).toEqual([
      "Version: unknown",
      "Build: unknown",
      "Build date: unknown",
      "Branch: unknown",
      "OS: Windows",
    ]);
  });
});

describe("problem report prefill (#6900)", () => {
  it("prefills the issue body with prompts and the environment, and attaches nothing", () => {
    const body = reportIssueBody(release, "linux");
    expect(body).toContain("### What happened");
    expect(body).toContain("### Steps to reproduce");
    // The same block every screen shows and copies (#7020).
    for (const line of buildInfoLines(release, "linux")) expect(body).toContain(`- ${line}`);
    expect(body).toContain("nothing is attached for you");
  });

  it("builds a new-issue URL whose body round-trips exactly", () => {
    const url = new URL(reportIssueUrl(release, "linux"));
    expect(`${url.origin}${url.pathname}`).toBe(NEW_ISSUE_URL);
    expect(url.searchParams.get("body")).toBe(reportIssueBody(release, "linux"));
    expect([...url.searchParams.keys()]).toEqual(["body"]);
  });
});
