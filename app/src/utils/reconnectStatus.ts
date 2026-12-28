/**
 * Shared reconnect status wording (#3730).
 *
 * Every surface that shows an automatic reconnect — terminal tabs, graphical
 * (VNC/RDP) tabs and the monitoring status bar — words it the same way, so a
 * dropped link reads identically wherever it happens:
 *
 * - heading: {@link reconnectingHeading} ("Reconnecting to db…") on every
 *   reconnect screen that knows its target — the remote desktop (#9771), the
 *   terminal reconnect strip and the agent auto-retry screen (#9782) — else
 *   {@link RECONNECTING_HEADING} ("Reconnecting…", from the one
 *   connection-state map, #6159);
 * - progress: {@link reconnectAttemptLabel} ("Attempt 3 of 10"), the budget being
 *   the shared `RECONNECT_POLICY.maxAttempts`;
 * - monitoring: one badge at a time, by {@link monitorStatusBadge}'s precedence.
 */
import type { MonitorStatus } from "@/types/monitoring";
import { busyConnectHeading, connectionStateHeading } from "@/utils/connectionStateCopy";

/**
 * Prefix of the line that says why a reconnect loop's last attempt failed
 * (#5395), on the terminal reconnect strip and the remote-desktop
 * reconnecting overlay alike (#9388).
 */
export const LAST_ATTEMPT_PREFIX = "Last attempt:";

/** The heading shown while an automatic reconnect loop is running. */
export const RECONNECTING_HEADING = connectionStateHeading("reconnecting");

/**
 * The heading of a reconnect screen that names its host (#9771): "Reconnecting
 * to db…", worded like the connect headline ("Connecting to db…",
 * `connectStageHeading`). A busy screen shows no host chip, so the headline
 * names the host; the announcement leads with it too. A session that starts a
 * shell (`startsShell`: a local shell, WSL, a shell in a running container)
 * reads "Restarting Zsh…" instead, as its connect screen reads "Starting Zsh…".
 */
export function reconnectingHeading(target: string, startsShell = false): string {
  const heading = busyConnectHeading(target, true, startsShell);
  return heading.endsWith("…") ? heading : `${heading}…`;
}

/**
 * The attempt-progress label for a running reconnect loop: `Attempt n of N`, or
 * `Attempt n` for an unbounded budget. `attempt` is the 1-based attempt the loop
 * is on (or about to start); values below 1 read as 1.
 */
export function reconnectAttemptLabel(attempt: number, maxAttempts: number): string {
  const n = Math.max(1, Math.floor(attempt));
  return maxAttempts > 0 ? `Attempt ${n} of ${maxAttempts}` : `Attempt ${n}`;
}

/** The single status badge the monitoring status bar shows next to its stats. */
export type MonitorStatusBadge = "offline" | "reconnecting" | "stale" | "paused" | null;

/**
 * Which monitoring badge to show, one at a time, by precedence (#3730):
 *
 * 1. `offline` — the reconnect budget is spent (or the remote cannot be read);
 *    it carries the Retry affordance, so it outranks everything.
 * 2. `reconnecting` — the transport dropped and the shared-policy re-dial loop is
 *    running (the terminal tab's "reconnecting" twin).
 * 3. `stale` — samples stopped arriving but no re-dial has started yet.
 * 4. `paused` — the user paused collection; the connection is fine.
 *
 * A link problem always outranks a user pause, so a paused monitor whose
 * connection drops shows the problem rather than a reassuring "Paused".
 */
export function monitorStatusBadge(
  status: MonitorStatus | null,
  paused: boolean
): MonitorStatusBadge {
  if (status === "offline") return "offline";
  if (status === "reconnecting") return "reconnecting";
  if (status === "stale") return "stale";
  if (paused || status === "paused") return "paused";
  return null;
}

/**
 * Whether a badge means the shown numbers are frozen (dimmed, not live). Every
 * badge does: offline numbers are as frozen as stale ones, and older (#8335),
 * so they lose their threshold tones too.
 */
export function isFrozenMonitorBadge(badge: MonitorStatusBadge): boolean {
  return badge === "offline" || badge === "reconnecting" || badge === "stale" || badge === "paused";
}
