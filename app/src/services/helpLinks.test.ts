import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AppInfo } from "@/types/generated/AppInfo";
import {
  BUG_REPORT_TEMPLATE,
  DOCUMENTATION_DOC,
  PRIVACY_DOC,
  SERIAL_TROUBLESHOOTING_DOC,
  docUrl,
  docsRef,
  ENVIRONMENT_FIELD_ID,
  NEW_ISSUE_URL,
  RELEASES_URL,
  buildInfoLines,
  buildInfoRows,
  releaseNotesLabel,
  releaseNotesUrl,
  reportIssueEnvironment,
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
  it("points the documentation at the user guide (#9475)", () => {
    expect(DOCUMENTATION_DOC).toEqual({ path: "docs/user-guide.md" });
  });

  it("links a release build's docs to its own tag (#9475)", () => {
    expect(docsRef(release)).toBe("v0.1.0");
    expect(docUrl(PRIVACY_DOC, release)).toBe(
      "https://github.com/armaxri/termiHub/blob/v0.1.0/docs/privacy.md"
    );
    expect(docUrl(SERIAL_TROUBLESHOOTING_DOC, release)).toBe(
      "https://github.com/armaxri/termiHub/blob/v0.1.0/docs/serial.md#serial-troubleshooting"
    );
  });

  it("links a development build's docs to develop (#9475)", () => {
    expect(docUrl(DOCUMENTATION_DOC, dev)).toBe(
      "https://github.com/armaxri/termiHub/blob/develop/docs/user-guide.md"
    );
    // A -dev version is a development build even when the flag says otherwise.
    expect(docsRef({ version: "0.2.0-dev", isDev: false })).toBe("develop");
  });

  it("links develop when the build info is missing (#9475)", () => {
    expect(docUrl(PRIVACY_DOC, null)).toBe(
      "https://github.com/armaxri/termiHub/blob/develop/docs/privacy.md"
    );
  });

  it("never links main, whose docs need not match the build (#9475)", () => {
    for (const info of [release, dev, null]) {
      expect(docUrl(PRIVACY_DOC, info)).not.toContain("/blob/main/");
    }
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

describe("problem report prefill (#6900, #7214)", () => {
  it("prefills the environment with the build-info block, one list item per row", () => {
    const environment = reportIssueEnvironment(release, "linux");
    // The same block every screen shows and copies (#7020).
    expect(environment.split("\n")).toEqual(
      buildInfoLines(release, "linux").map((line) => `- ${line}`)
    );
  });

  it("opens the bug report form with only the environment field prefilled", () => {
    const url = new URL(reportIssueUrl(release, "linux"));
    expect(`${url.origin}${url.pathname}`).toBe(NEW_ISSUE_URL);
    expect(NEW_ISSUE_URL).toBe("https://github.com/armaxri/termiHub/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    expect(url.searchParams.get("environment")).toBe(reportIssueEnvironment(release, "linux"));
    expect([...url.searchParams.keys()]).toEqual(["template", "environment"]);
  });

  it("names a form and field id that exist in the repository's issue template", () => {
    // Blank issues are disabled (.github/ISSUE_TEMPLATE/config.yml), so a renamed
    // form or field id would silently drop the prefill.
    const dir = resolve(__dirname, "../../../.github/ISSUE_TEMPLATE");
    const form = readFileSync(resolve(dir, BUG_REPORT_TEMPLATE), "utf8");
    expect(form).toMatch(new RegExp(`^\\s+id: ${ENVIRONMENT_FIELD_ID}$`, "m"));
    const config = readFileSync(resolve(dir, "config.yml"), "utf8");
    expect(config).toMatch(/^blank_issues_enabled: false$/m);
    expect(config).toContain("https://github.com/armaxri/termiHub/security/advisories/new");
  });
});
