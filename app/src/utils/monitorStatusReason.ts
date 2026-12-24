/**
 * User-facing copy for why a system monitor went offline (#3301).
 *
 * The backend carries a typed {@link MonitorStatusReason} with each collector
 * status, so the UI can tell a remote that answers with unreadable output apart
 * from a lost connection instead of always saying "connection lost".
 */

import type { MonitorStatus, MonitorStatusReason } from "@/types/monitoring";
import { AUTH_FAILED_CODE, parseBackendError } from "@/utils/backendErrorCode";

/**
 * Short, lowercase phrase describing why a monitor is offline, e.g.
 * "remote output unreadable". A missing reason (an older backend, or a status
 * that carries none) reads as the historical "connection lost".
 */
export function monitorOfflineReasonText(reason: MonitorStatusReason | null | undefined): string {
  switch (reason) {
    case "parse":
      return "remote output unreadable";
    case "silent":
      return "no data from agent";
    case "unsupported":
      return "monitoring unavailable on this host";
    case "transport":
    default:
      return "connection lost";
  }
}

/**
 * Sentence-case offline label, e.g. "Offline — remote output unreadable".
 *
 * A host with no stats source (#5471) is not offline: the connection is fine,
 * there is just nothing to read. It gets its own label instead.
 */
export function monitorOfflineLabel(reason: MonitorStatusReason | null | undefined): string {
  if (reason === "unsupported") return "Monitoring unavailable on this host";
  return `Offline — ${monitorOfflineReasonText(reason)}`;
}

/**
 * Whether a monitor ended because the host has no stats source (#5471). That
 * is a permanent capability state, not a failure: the UI shows it as muted
 * info and offers no Retry, which could only fail the same way (#5628).
 */
export function isMonitorUnsupported(
  status: MonitorStatus | null | undefined,
  reason: MonitorStatusReason | null | undefined
): boolean {
  return status === "offline" && reason === "unsupported";
}

/**
 * Why monitoring is unavailable on a host, in a few words for the status bar
 * (states-1). It says what the user loses, in plain words (monitoring-1,
 * #7524), and names the cause as the missing `sh` on the command channel,
 * never "no shell": the probe runs `sh` on its own exec channel, so it can
 * fail on a host whose terminal shell works fine (#6696).
 */
export const MONITOR_UNSUPPORTED_SHORT =
  "this host can't report CPU, memory and disk (no sh for exec)";

/** Tooltip explaining why monitoring is unavailable on a host (#5628, #6696). */
export function monitorUnsupportedTooltip(): string {
  return (
    "termiHub reads host stats by running a POSIX sh script on a separate command " +
    "channel, not in your terminal. On this host it could not: sh is not found on " +
    "that channel's PATH, or the host is neither Linux (/proc) nor macOS. The " +
    "terminal session is not affected. Reconnect after fixing the host to try again."
  );
}

/**
 * Why monitoring failed to start, in a few plain words for the status bar
 * (#8336): "sign-in refused", "no command channel", "timed out", "connection
 * refused", or "could not start" for anything else. The status bar shows it at
 * rest, next to the failure glyph and Retry; the backend's full text stays in
 * the tooltip. Prefers the typed backend code and falls back to the message.
 */
export function monitorStartFailureText(error: unknown): string {
  const { code, message } = parseBackendError(error);
  if (code === AUTH_FAILED_CODE) return "sign-in refused";
  const text = message.toLowerCase();
  if (/permission denied|publickey|authentication|auth fail/.test(text)) return "sign-in refused";
  if (/exec channel|open (a )?channel|channel open|channel/.test(text)) return "no command channel";
  if (/timed out|timeout/.test(text)) return "timed out";
  if (/refused/.test(text)) return "connection refused";
  return "could not start";
}
