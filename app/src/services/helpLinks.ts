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

/** The README's usage guide, which links every user doc: readable without a checkout. */
export const DOCS_URL = `${REPO_URL}#usage-guide`;

/**
 * The serial guide's troubleshooting entries (`docs/serial.md`), among them the udev rule that
 * keeps ModemManager off a USB serial adapter (#7440, #7497).
 */
export const SERIAL_TROUBLESHOOTING_URL = `${REPO_URL}/blob/main/docs/serial.md#serial-troubleshooting`;

/** Every release, for a build that has no release page of its own. */
export const RELEASES_URL = `${REPO_URL}/releases`;

/** The tracker's new-issue page. */
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;

/**
 * The bug report issue form, `.github/ISSUE_TEMPLATE/bug_report.yml` (#7214).
 * Blank issues are disabled, so a prefill must name the form and its field ids.
 */
export const BUG_REPORT_TEMPLATE = "bug_report.yml";

/** The id of the bug report form's Environment field, which a problem report prefills. */
export const ENVIRONMENT_FIELD_ID = "environment";

/**
 * The id of the bug report form's "What happened?" field, which a report from
 * a crash screen prefills with the redacted error (#9372).
 */
export const WHAT_HAPPENED_FIELD_ID = "what-happened";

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

/**
 * The prefilled Environment field of a bug report: the build-info block as a
 * list. The form's other fields (what happened, expected, steps) start empty
 * for the reporter; the form itself says that nothing is attached for them.
 */
export function reportIssueEnvironment(info: AppInfo | null, platform: Platform): string {
  return buildInfoLines(info, platform)
    .map((line) => `- ${line}`)
    .join("\n");
}

/**
 * The tracker's bug report form with the Environment field prefilled (#7214),
 * and "What happened?" too when the report is about a crash (#9372). Issue forms
 * take one query parameter per field id next to `template`.
 */
export function bugReportUrl(environment: string, whatHappened?: string): string {
  const params = new URLSearchParams({
    template: BUG_REPORT_TEMPLATE,
    [ENVIRONMENT_FIELD_ID]: environment,
  });
  if (whatHappened) params.set(WHAT_HAPPENED_FIELD_ID, whatHappened);
  return `${NEW_ISSUE_URL}?${params.toString()}`;
}

/** The tracker's bug report form with the environment prefilled. */
export function reportIssueUrl(info: AppInfo | null, platform: Platform): string {
  return bugReportUrl(reportIssueEnvironment(info, platform));
}
