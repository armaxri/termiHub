/**
 * Where help lives (#6900): the documentation, the installed version's release
 * notes, and a "Report a problem" issue form. One place builds every help URL
 * and the build-info block, so the gear menu, the command palette, About and
 * Settings ▸ Updates all say the same thing.
 *
 * Nothing here sends anything. The issue URL only opens the tracker's form in
 * the user's browser, prefilled with the build-info block ({@link buildInfoLines})
 * the Report a problem dialog shows first.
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

const OS_NAMES: Record<Platform, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
};

/** Placeholder for a build fact that is not known. */
const UNKNOWN = "unknown";

/** Which build fact a {@link BuildInfoRow} holds. */
export type BuildInfoKey = "version" | "build" | "buildDate" | "branch" | "os";

/** One row of the build-info block. */
export interface BuildInfoRow {
  /** Which fact this is. */
  key: BuildInfoKey;
  /** The row's label, e.g. `Build date`. */
  label: string;
  /** The value as copied and prefilled; a build date is the raw UTC commit time. */
  value: string;
}

/**
 * The one build-info block (#7020): version, build, build date, branch and OS.
 * About, Settings ▸ Updates and Report a problem all show these rows, their one
 * Copy copies them, and a problem report prefills them. No host names, user
 * names, paths, logs or settings. The build date stays the raw UTC commit time,
 * unambiguous whatever the reader's locale (#5652).
 */
export function buildInfoRows(info: AppInfo | null, platform: Platform): BuildInfoRow[] {
  const commitTime = info && formatBuildDate(info.buildCommitTime) ? info.buildCommitTime : null;
  return [
    { key: "version", label: "Version", value: info ? `v${info.version}` : UNKNOWN },
    { key: "build", label: "Build", value: info?.gitHash || UNKNOWN },
    { key: "buildDate", label: "Build date", value: commitTime ?? UNKNOWN },
    { key: "branch", label: "Branch", value: info?.buildBranch || UNKNOWN },
    { key: "os", label: "OS", value: OS_NAMES[platform] },
  ];
}

/** The build-info block as text lines, `Label: value`: what Copy copies. */
export function buildInfoLines(info: AppInfo | null, platform: Platform): string[] {
  return buildInfoRows(info, platform).map((row) => `${row.label}: ${row.value}`);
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
    ...buildInfoLines(info, platform).map((line) => `- ${line}`),
    "",
    "<!-- Attach an exported diagnostics file only if you want to: nothing is attached for you. -->",
  ].join("\n");
}

/** The tracker's new-issue form with `body` prefilled. */
export function newIssueUrl(body: string): string {
  const params = new URLSearchParams({ body });
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}

/** The tracker's new-issue form with the environment prefilled. */
export function reportIssueUrl(info: AppInfo | null, platform: Platform): string {
  return newIssueUrl(reportIssueBody(info, platform));
}
