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

/** Message lines a problem report keeps, so the issue form's link stays short. */
const CAUSE_MESSAGE_LINES = 5;
/** Message characters a problem report keeps, for the same reason. */
const CAUSE_MESSAGE_CHARS = 400;

/** Where a crash report says the crash happened, and what it said (#10197). */
export interface CrashReportCause {
  /** The source location of the panic ("src/lib.rs:42:9"), or `null` when unknown. */
  location: string | null;
  /** The panic message, kept short, or `null` when the report has none. */
  message: string | null;
}

/**
 * Read where a crash happened and its message from a crash report: the
 * `location:` header line and the `message:` section, which runs to the next
 * blank line. A long message is cut with "…".
 *
 * @param text - The report's text.
 */
export function crashReportCause(text: string): CrashReportCause {
  const lines = text.split(/\r?\n/);
  let location: string | null = null;
  const message: string[] = [];
  let inMessage = false;
  let cut = false;
  for (const line of lines) {
    if (inMessage) {
      if (line.trim() === "") break;
      if (message.length === CAUSE_MESSAGE_LINES) {
        cut = true;
        break;
      }
      message.push(line);
      continue;
    }
    if (line.trim() === "message:") {
      inMessage = true;
      continue;
    }
    const m = /^location:[ \t]*(.*?)\s*$/.exec(line);
    if (m && location === null) location = known(m[1]);
  }
  let joined = message.join("\n").trim();
  if (joined.length > CAUSE_MESSAGE_CHARS) {
    joined = joined.slice(0, CAUSE_MESSAGE_CHARS).trimEnd();
    cut = true;
  }
  if (joined && cut) joined += "\n…";
  return { location, message: joined || null };
}
