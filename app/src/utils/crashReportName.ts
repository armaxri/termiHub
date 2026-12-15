/**
 * Read the time out of a local crash report's file name (#7020):
 * `crash-YYYYMMDDTHHMMSSZ-<pid>.txt`, written by the backend in UTC.
 */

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
