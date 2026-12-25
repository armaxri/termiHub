/**
 * What a crash report says about itself (#7020, #8573): when it was written and
 * which build wrote it. The report's own header (`version:`, `commit:`,
 * `time:`) is the source; the file name `crash-YYYYMMDDTHHMMSSZ-<pid>.txt`,
 * written by the backend in UTC, is the fallback for the time. The Settings
 * list and the viewer both read it here, so a report is named the same way in
 * both.
 */

import { formatDateTime } from "@/utils/formatters";

const REPORT_NAME = /^crash-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-\d+\.txt$/;

/**
 * The UTC time a crash report was written, as an ISO string, or `null` when the
 * name does not follow the crash-report pattern.
 *
 * @param name - The report's file name.
 */
export function crashReportTime(name: string): string | null {
  const m = REPORT_NAME.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
}

/** What a crash report says about itself. */
export interface CrashReportMeta {
  /** When it was written, as an ISO string, or `null` when nothing says. */
  time: string | null;
  /** The termiHub version that crashed, or `null` when the report has none. */
  version: string | null;
  /** The git commit of that build, or `null` when unknown. */
  commit: string | null;
  /** The system it ran on ("macos (unix, aarch64)"), or `null` when unknown. */
  os: string | null;
}

/** One `key:   value` line of the report header. */
const HEADER_LINE = /^(version|commit|time|os):[ \t]*(.*?)\s*$/;

/** The header ends at the first blank line; nothing after it is read. */
function headerValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" && values.size > 0) break;
    const m = HEADER_LINE.exec(line);
    if (m && m[2] && !values.has(m[1])) values.set(m[1], m[2]);
  }
  return values;
}

function known(value: string | undefined): string | null {
  return value && value !== "unknown" ? value : null;
}

/**
 * Read a crash report's time and build from its header, falling back to the
 * time in its file name.
 *
 * @param name - The report's file name.
 * @param text - The report's text, or `null` while it is not read yet.
 */
export function crashReportMeta(name: string, text: string | null): CrashReportMeta {
  const header = text ? headerValues(text) : new Map<string, string>();
  const headerTime = known(header.get("time"));
  const time =
    headerTime && !Number.isNaN(new Date(headerTime).getTime())
      ? headerTime
      : crashReportTime(name);
  return {
    time,
    version: known(header.get("version")),
    commit: known(header.get("commit")),
    os: known(header.get("os")),
  };
}

/**
 * A crash report's name for people: its local date and time, or the file name
 * when no time is known.
 *
 * @param name - The report's file name.
 * @param meta - What the report says about itself.
 */
export function crashReportLabel(name: string, meta: CrashReportMeta): string {
  return formatDateTime(meta.time) || name;
}

/**
 * The one-line build summary of a crash report ("Version 0.1.0 · build
 * 1a2b3c4 · macos (unix, aarch64)"), or `null` when the report names no
 * version.
 *
 * @param meta - What the report says about itself.
 */
export function crashReportBuild(meta: CrashReportMeta): string | null {
  if (!meta.version) return null;
  return [`Version ${meta.version}`, meta.commit && `build ${meta.commit.slice(0, 9)}`, meta.os]
    .filter(Boolean)
    .join(" · ");
}
