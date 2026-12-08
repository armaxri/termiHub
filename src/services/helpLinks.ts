/**
 * Where help lives (#6900): the documentation, the installed version's release
 * notes, and a "Report a problem" issue form. One place builds every help URL
 * and the build-info text, so the gear menu, the command palette, About and
 * Settings ▸ Updates all say the same thing.
 *
 * Nothing here sends anything. The issue URL only opens the tracker's form in
 * the user's browser, prefilled with what {@link reportEnvironmentLines} lists
 * and what the Report a problem dialog shows first.
 */

import type { AppInfo } from "@/types/generated/AppInfo";
import { formatBuildDate } from "@/utils/formatters";
import type { Platform } from "@/utils/platform";

/** The project's repository. */
export const REPO_URL = "https://github.com/armaxri/termiHub";

/** The README's usage guide: the documentation a user can read without a checkout. */
export const DOCS_URL = `${REPO_URL}#usage-guide`;

/** Every release, for a build that has no release page of its own. */
export const RELEASES_URL = `${REPO_URL}/releases`;

/** The tracker's blank new-issue form. */
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;

/**
 * The release page of the installed version. A development build has no tag of
 * its own (its version carries `-dev`), so it links to the list of releases.
 */
export function releaseNotesUrl(info: Pick<AppInfo, "version" | "isDev"> | null): string {
  if (!info || info.isDev || /-dev\b/.test(info.version)) return RELEASES_URL;
  return `${RELEASES_URL}/tag/v${encodeURIComponent(info.version)}`;
}

/**
 * The menu and button label of the release-notes entry. It names the version
 * only when it links to that version's own page (see {@link releaseNotesUrl}).
 */
export function releaseNotesLabel(info: Pick<AppInfo, "version" | "isDev"> | null): string {
  return info && releaseNotesUrl(info) !== RELEASES_URL
    ? `Release notes for v${info.version}`
    : "Release notes";
}

/**
 * The one-line build info a bug report needs, e.g.
 * `termiHub v0.1.0 (abc1234, commit time 2026-11-13T09:42:00Z)`. It keeps the
 * raw UTC commit time: unambiguous whatever the reader's locale (#5652).
 */
export function buildInfoText(info: AppInfo): string {
  const commitTime = formatBuildDate(info.buildCommitTime) ? info.buildCommitTime : null;
  const build = commitTime ? `${info.gitHash}, commit time ${commitTime}` : info.gitHash;
  return `termiHub v${info.version}${info.isDev ? " [DEV]" : ""} (${build})`;
}

const OS_NAMES: Record<Platform, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
};

/**
 * Exactly what a problem report prefills: the build and the operating system.
 * No host names, user names, paths, logs or settings.
 */
export function reportEnvironmentLines(info: AppInfo | null, platform: Platform): string[] {
  return [
    info ? buildInfoText(info) : "termiHub (unknown version)",
    `Build branch: ${info?.buildBranch ?? "unknown"}`,
    `OS: ${OS_NAMES[platform]}`,
  ];
}

/** The prefilled body of a new issue: prompts to fill in, then the environment. */
export function reportIssueBody(info: AppInfo | null, platform: Platform): string {
  return [
    "### What happened",
    "",
    "",
    "### What did you expect",
    "",
    "",
    "### Steps to reproduce",
    "",
    "1. ",
    "",
    "### Environment",
    "",
    ...reportEnvironmentLines(info, platform).map((line) => `- ${line}`),
    "",
    "<!-- Attach an exported diagnostics file only if you want to: nothing is attached for you. -->",
  ].join("\n");
}

/** The tracker's new-issue form with the environment prefilled. */
export function reportIssueUrl(info: AppInfo | null, platform: Platform): string {
  const params = new URLSearchParams({ body: reportIssueBody(info, platform) });
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}
