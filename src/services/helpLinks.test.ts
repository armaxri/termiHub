import { describe, expect, it } from "vitest";
import type { AppInfo } from "@/types/generated/AppInfo";
import {
  DOCS_URL,
  NEW_ISSUE_URL,
  RELEASES_URL,
  buildInfoText,
  releaseNotesLabel,
  releaseNotesUrl,
  reportEnvironmentLines,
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

  it("formats build info with the raw UTC commit time", () => {
    expect(buildInfoText(release)).toBe(
      "termiHub v0.1.0 (abc1234, commit time 2026-11-13T09:42:07Z)"
    );
    expect(buildInfoText({ ...dev, buildCommitTime: null })).toBe(
      "termiHub v0.1.0-dev [DEV] (abc1234)"
    );
    expect(buildInfoText({ ...release, buildCommitTime: "garbage" })).toBe(
      "termiHub v0.1.0 (abc1234)"
    );
  });
});

describe("problem report prefill (#6900)", () => {
  it("lists only the build, the branch and the OS", () => {
    expect(reportEnvironmentLines(release, "macos")).toEqual([
      "termiHub v0.1.0 (abc1234, commit time 2026-11-13T09:42:07Z)",
      "Build branch: main",
      "OS: macOS",
    ]);
    expect(reportEnvironmentLines(null, "windows")).toEqual([
      "termiHub (unknown version)",
      "Build branch: unknown",
      "OS: Windows",
    ]);
  });

  it("prefills the issue body with prompts and the environment, and attaches nothing", () => {
    const body = reportIssueBody(release, "linux");
    expect(body).toContain("### What happened");
    expect(body).toContain("### Steps to reproduce");
    expect(body).toContain("- termiHub v0.1.0 (abc1234, commit time 2026-11-13T09:42:07Z)");
    expect(body).toContain("- OS: Linux");
    expect(body).toContain("nothing is attached for you");
  });

  it("builds a new-issue URL whose body round-trips exactly", () => {
    const url = new URL(reportIssueUrl(release, "linux"));
    expect(`${url.origin}${url.pathname}`).toBe(NEW_ISSUE_URL);
    expect(url.searchParams.get("body")).toBe(reportIssueBody(release, "linux"));
    expect([...url.searchParams.keys()]).toEqual(["body"]);
  });
});
