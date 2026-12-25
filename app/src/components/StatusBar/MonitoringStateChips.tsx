import { Info } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Spinner, Tooltip } from "@/components/ui";
import type { MonitorStatusReason } from "@/types/monitoring";
import {
  MONITOR_UNSUPPORTED_SHORT,
  monitorOfflineReasonText,
  monitorStartFailureText,
  monitorUnsupportedTooltip,
} from "@/utils/monitorStatusReason";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarTip } from "./StatusBarTip";
/** Props for {@link MonitoringStopped}. */
export interface MonitoringStoppedProps {
  /** Restart monitoring for the active tab. */
  onStart: () => void;
}

/**
 * Status-bar state after the user stopped monitoring from the host menu
 * (#5628): every metric chip is gone and one muted `Monitoring off · Start monitoring`
 * button restarts it, so a stopped monitor never shows stale numbers. The verb
 * pairs with the menu's "Stop monitoring" item (#5750).
 */
export function MonitoringStopped({ onStart }: MonitoringStoppedProps) {
  return (
    <span className="monitoring-status" data-testid="monitoring-stopped">
      <Tooltip content="Monitoring is off for this tab — click to start it again" side="top">
        <button
          className="status-bar__item status-bar__item--interactive monitoring-status__muted"
          aria-label="Monitoring off — start monitoring"
          data-testid="monitoring-start-btn"
          onClick={onStart}
        >
          <MEANING_ICONS.hostStats size={ICON_SIZE.xs} />
          Monitoring off
          <span className="monitoring-status__action">· Start monitoring</span>
        </button>
      </Tooltip>
    </span>
  );
}

/** Props of the stats-less chips that can be tried again. */
export interface MonitoringRetryProps {
  /** Try monitoring again. */
  onRetry: () => void;
}

/** "Monitoring unavailable · why · Retry": the reason without hovering, and a way on (states-1). */
function UnavailableChip({
  testId,
  reason,
  short,
  tooltip,
  onRetry,
  tone = "muted",
}: {
  /** Try monitoring again; omitted for a permanent cause Retry cannot fix (#6696). */
  onRetry?: () => void;
  testId: string;
  reason?: string;
  short: string;
  tooltip: string;
  /**
   * `warning` when something went wrong (collects fail); `muted` for what is so
   * by design, like a host without a stats source (#6183, states-2).
   */
  tone?: "muted" | "warning";
}) {
  return (
    <StatusBarTip content={tooltip}>
      <span
        className="monitoring-status"
        aria-label={`Monitoring unavailable: ${tooltip}`}
        data-testid={testId}
        data-reason={reason}
      >
        <span className="status-bar__item monitoring-status__muted">
          {tone === "warning" ? (
            <MEANING_ICONS.warning
              size={ICON_SIZE.xs}
              className={`monitoring-status__warn-icon ${MEANING_TONE_CLASS.warning}`}
              data-tone="warning"
              data-testid={`${testId}-icon`}
              aria-hidden="true"
            />
          ) : (
            <Info
              size={ICON_SIZE.xs}
              data-tone="muted"
              data-testid={`${testId}-icon`}
              aria-hidden="true"
            />
          )}
          Monitoring unavailable · {short}
        </span>
        {onRetry && (
          <button
            className="status-bar__item status-bar__item--interactive monitoring-status__muted"
            aria-label="Retry monitoring"
            data-testid={`${testId}-retry`}
            onClick={onRetry}
          >
            <MEANING_ICONS.retry size={ICON_SIZE.xs} />
            Retry
          </button>
        )}
      </span>
    </StatusBarTip>
  );
}

/**
 * Status-bar state for a host with no stats source (#5471, #5628). It is a
 * capability state, not an error: muted, with what is missing in a few words
 * and in the tooltip. It offers no Retry (#6696): the backend reports this
 * only after the probe ran and found nothing to read, so retrying fails the
 * same way, and the monitoring menu offers none either. Reconnecting the tab
 * probes again once the host is fixed.
 */
export function MonitoringUnsupported() {
  return (
    <UnavailableChip
      testId="monitoring-unsupported"
      reason="unsupported"
      short={MONITOR_UNSUPPORTED_SHORT}
      tooltip={monitorUnsupportedTooltip()}
    />
  );
}

/**
 * Status-bar state while a connected monitor waits for its first reading
 * (#5840): muted "Waiting for stats…", so loading never reads as "off" or "not
 * supported".
 */
export function MonitoringWaiting() {
  return (
    <StatusBarTip content="Monitoring is on — the first reading from this host is on its way.">
      <span className="status-bar__item monitoring-status__muted" data-testid="monitoring-waiting">
        <Spinner size="xs" label={null} />
        Waiting for stats…
      </span>
    </StatusBarTip>
  );
}

/** Props for {@link MonitoringUnavailable}. */
export interface MonitoringUnavailableProps extends MonitoringRetryProps {
  /** Why collects are failing, or `null` when the backend gave no reason. */
  reason: MonitorStatusReason | null;
}

/** Tooltip for a host that has not produced a first reading (#5840). */
export function monitoringUnavailableTooltip(reason: MonitorStatusReason | null): string {
  return (
    `This host is not reporting stats (${monitorOfflineReasonText(reason)}). ` +
    "termiHub keeps trying; the terminal session is not affected."
  );
}

/**
 * Status-bar state for a monitor whose collects fail before the first sample
 * (#5840): "Monitoring unavailable" with the reason. Its text stays muted, as
 * the session itself is fine and the loop is still retrying, but its icon is a
 * warning, so it does not look like a monitor the user stopped (#6183,
 * states-2); a terminal failure becomes the offline Retry chip.
 */
export function MonitoringUnavailable({ reason, onRetry }: MonitoringUnavailableProps) {
  return (
    <UnavailableChip
      testId="monitoring-unavailable"
      tone="warning"
      reason={reason ?? undefined}
      short={monitorOfflineReasonText(reason)}
      tooltip={monitoringUnavailableTooltip(reason)}
      onRetry={onRetry}
    />
  );
}

/** Props for {@link MonitoringFailed}. */
export interface MonitoringFailedProps {
  /** The backend's error from the failed start; its full text is the tooltip. */
  error: string;
  /** Try to start monitoring again; omitted while a connect is in flight. */
  onRetry?: () => void;
}

/**
 * Status-bar state when monitoring failed to start (#8336): "Monitoring failed
 * · <short reason>" with the shared failure glyph and tone, then Retry, so it
 * reads like its sibling failure states ("Offline — connection lost · Retry",
 * "Monitoring unavailable · … · Retry") and says why without hovering. The
 * backend's full text stays in the tooltip.
 */
export function MonitoringFailed({ error, onRetry }: MonitoringFailedProps) {
  const short = monitorStartFailureText(error);
  return (
    // One group like its sibling failure chips, so the glyphs keep their gap.
    <span className="monitoring-status" data-testid="monitoring-failed">
      <StatusBarTip content={error}>
        <span
          className="status-bar__item status-bar__item--with-icon monitoring-status__error"
          aria-label={`Monitoring failed: ${short}`}
          data-testid="monitoring-error"
          data-reason={short}
        >
          <MEANING_ICONS.failure
            size={ICON_SIZE.xs}
            className={MEANING_TONE_CLASS.failure}
            data-testid="monitoring-error-icon"
            aria-hidden="true"
          />
          Monitoring failed · {short}
        </span>
      </StatusBarTip>
      {onRetry && (
        <Tooltip content="Retry monitoring connection" side="top">
          <button
            className="status-bar__item status-bar__item--interactive"
            aria-label="Retry monitoring connection"
            data-testid="monitoring-retry-btn"
            onClick={onRetry}
          >
            <MEANING_ICONS.retry size={ICON_SIZE.xs} />
            Retry
          </button>
        </Tooltip>
      )}
    </span>
  );
}
