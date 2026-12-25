/**
 * The slow-connect hint of a terminal's connect card (#1127, #8642): a line
 * added once a connect has been pending for a while, worded for what the
 * connect actually waits on.
 *
 * - SSH, Telnet, an agent session and an unknown type wait on a host.
 * - Docker waits on the container runtime.
 * - WSL waits on its distribution, which can take a while on a first start.
 * - A local shell and a serial port have no host to blame: no hint.
 *
 * No hint shows while the backend still reports progress (a stage report in
 * the last {@link STAGE_ADVANCING_WINDOW_MS}, such as an image pull's download
 * counts), nor while reconnecting, where the last attempt's cause already
 * says why it waits.
 */
import { t } from "@/i18n/catalog";
import { backendFamilyFromSessionType } from "@/utils/connectionErrorHints";

/** Seconds after which a still-pending connect is flagged as unusually slow. */
export const SLOW_CONNECT_THRESHOLD_SECONDS = 20;

/** A stage report younger than this means the connect is still advancing. */
export const STAGE_ADVANCING_WINDOW_MS = 10_000;

/** What {@link slowConnectHint} decides from. */
export interface SlowConnectInput {
  /** The card's phase: a first connect, or the agent spawn's retry loop. */
  phase: "connecting" | "retrying";
  /** The effective connection type, as the overlay gets it. */
  sessionType: string;
  /** The session runs on a remote agent: it waits on the agent's host. */
  viaAgent: boolean;
  /** Seconds the connect has been pending. */
  elapsedSeconds: number;
  /** Milliseconds since the last backend stage report, if there was one. */
  msSinceLastReport?: number;
}

/** The slow-connect line for a pending connect, or `null` when none applies. */
export function slowConnectHint({
  phase,
  sessionType,
  viaAgent,
  elapsedSeconds,
  msSinceLastReport,
}: SlowConnectInput): string | null {
  if (phase === "retrying") return null;
  if (elapsedSeconds < SLOW_CONNECT_THRESHOLD_SECONDS) return null;
  if (msSinceLastReport !== undefined && msSinceLastReport < STAGE_ADVANCING_WINDOW_MS) {
    return null;
  }
  if (viaAgent) return t("connection.slow.host");
  switch (backendFamilyFromSessionType(sessionType)) {
    case "local":
    case "serial":
      return null;
    case "docker":
      return t("connection.slow.containerRuntime");
    case "wsl":
      return t("connection.slow.wsl");
    default:
      return t("connection.slow.host");
  }
}
