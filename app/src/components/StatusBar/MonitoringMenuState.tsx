import type { ReactNode } from "react";
import { Info, Pause } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { MenuItem, Spinner } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MonitorStatus, MonitorStatusReason } from "@/types/monitoring";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { monitorOfflineLabel, monitorOfflineReasonText } from "@/utils/monitorStatusReason";
import { statslessMonitorChip } from "./monitoringStatsless";

/**
 * The state the host-stats menu leads with (#8334). `live` needs no line; every
 * other state says what is wrong, how old the numbers are, and the one action
 * that helps.
 */
export type MonitorMenuState =
  | "live"
  | "connecting"
  | "waiting"
  | "stale"
  | "reconnecting"
  | "paused"
  | "offline"
  | "unsupported"
  | "unavailable";

/** What the menu's state is built from: the active monitor's entry fields. */
export interface MonitorMenuStateInput {
  status: MonitorStatus | null;
  reason: MonitorStatusReason | null;
  paused: boolean;
  /** Whether the monitor holds a sample (numbers to show, live or frozen). */
  hasStats: boolean;
  /** Whether a connect is in flight. */
  loading: boolean;
}

/**
 * Resolve the menu's {@link MonitorMenuState}, by the status bar's precedence
 * (offline > reconnecting > stale > paused, `monitorStatusBadge`), so the menu
 * and the chips never disagree about the state.
 */
export function monitorMenuState({
  status,
  reason,
  paused,
  hasStats,
  loading,
}: MonitorMenuStateInput): MonitorMenuState {
  if (status === "offline") return reason === "unsupported" ? "unsupported" : "offline";
  if (!hasStats) {
    if (status === "connecting" || loading) return "connecting";
    switch (statslessMonitorChip(status, reason, paused)) {
      case "unsupported":
        return "unsupported";
      case "unavailable":
        return "unavailable";
      case "waiting":
        return "waiting";
      default:
        return "paused";
    }
  }
  if (status === "reconnecting") return "reconnecting";
  if (status === "stale") return "stale";
  if (paused || status === "paused") return "paused";
  return "live";
}

/** Which of the menu's actions can do anything in a state (#8334). */
export interface MonitorMenuActions {
  /** Pause / Resume monitoring. */
  pause: boolean;
  /** The "Refresh: 2 s" interval submenu. */
  refresh: boolean;
  /** View processes. */
  processes: boolean;
  /** Retry, right under the state line. */
  retry: boolean;
}

/**
 * The actions the menu offers in a state (#8334). Nothing is collected while
 * offline or on a host that cannot report, so Pause, Refresh and the process
 * list are hidden there; Retry shows wherever trying again can help.
 */
export function monitorMenuActions(state: MonitorMenuState): MonitorMenuActions {
  const collecting = state !== "offline" && state !== "unsupported";
  return {
    pause: collecting && state !== "connecting",
    refresh: collecting,
    processes: collecting,
    retry: state === "offline" || state === "unavailable",
  };
}

/** Whether the menu's numbers are frozen in a state, so its bars are dimmed (#8334). */
export function isFrozenMenuState(state: MonitorMenuState): boolean {
  return state === "stale" || state === "reconnecting" || state === "paused" || state === "offline";
}

/** How old the shown numbers are: they stopped at the last reading. */
const FROZEN_DETAIL = "numbers frozen at the last reading";

/** Props for {@link MonitoringMenuStateLine}. */
export interface MonitoringMenuStateLineProps {
  state: MonitorMenuState;
  reason: MonitorStatusReason | null;
  /** Try monitoring again; shown under the line when the state allows it. */
  onRetry: () => void;
}

/** One state row: the glyph, the heading, and a muted detail. */
function StateRow({
  state,
  icon,
  heading,
  detail,
  testId,
}: {
  state: MonitorMenuState;
  icon: ReactNode;
  heading: string;
  detail?: string;
  testId: string;
}) {
  return (
    <div
      className={`monitoring-menu__state monitoring-menu__state--${state}`}
      role="status"
      data-testid={testId}
      data-state={state}
    >
      <span className="monitoring-menu__state-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="monitoring-menu__state-text">
        <span className="monitoring-menu__state-heading">{heading}</span>
        {detail && <span className="monitoring-menu__state-detail">{detail}</span>}
      </span>
    </div>
  );
}

/** Props for {@link MonitoringStateSummary}. */
export interface MonitoringStateSummaryProps {
  state: MonitorMenuState;
  reason: MonitorStatusReason | null;
  /** The row's test id; the host menu's is `monitoring-menu-state`. */
  testId?: string;
}

/**
 * The monitor's state as one row (#8334): the shared glyph and tone of the
 * matching status-bar chip, what is wrong and how old the numbers are. The
 * host menu leads with it, and View history repeats it word for word (#9341)
 * so the dialog never contradicts the menu it opens from. Nothing while live.
 */
export function MonitoringStateSummary({
  state,
  reason,
  testId = "monitoring-menu-state",
}: MonitoringStateSummaryProps) {
  switch (state) {
    case "live":
      return null;
    case "connecting":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={<Spinner size="xs" label={null} />}
          heading={connectionStateHeading("connecting")}
        />
      );
    case "waiting":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={<Spinner size="xs" label={null} />}
          heading="Waiting for stats…"
          detail="the first reading is on its way"
        />
      );
    case "stale":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={
            <MEANING_ICONS.warning size={ICON_SIZE.sm} className={MEANING_TONE_CLASS.warning} />
          }
          heading="Stale · no new readings"
          detail={FROZEN_DETAIL}
        />
      );
    case "reconnecting":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={<Spinner size="xs" label={null} />}
          heading={connectionStateHeading("reconnecting")}
          detail={FROZEN_DETAIL}
        />
      );
    case "paused":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={<Pause size={ICON_SIZE.sm} />}
          heading="Paused"
          detail={FROZEN_DETAIL}
        />
      );
    case "offline":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={
            <MEANING_ICONS.failure size={ICON_SIZE.sm} className={MEANING_TONE_CLASS.failure} />
          }
          heading={monitorOfflineLabel(reason)}
          detail={FROZEN_DETAIL}
        />
      );
    case "unsupported":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={<Info size={ICON_SIZE.sm} />}
          heading={monitorOfflineLabel("unsupported")}
          detail="nothing to collect; reconnect after fixing the host"
        />
      );
    case "unavailable":
      return (
        <StateRow
          state={state}
          testId={testId}
          icon={
            <MEANING_ICONS.warning size={ICON_SIZE.sm} className={MEANING_TONE_CLASS.warning} />
          }
          heading="Monitoring unavailable"
          detail={monitorOfflineReasonText(reason)}
        />
      );
  }
}

/**
 * The line the host-stats menu leads with when the monitor is not live
 * (#8334): the {@link MonitoringStateSummary} row, and Retry right under it
 * when trying again helps. Renders nothing while live.
 */
export function MonitoringMenuStateLine({ state, reason, onRetry }: MonitoringMenuStateLineProps) {
  if (state === "live") return null;
  return (
    <>
      <MonitoringStateSummary state={state} reason={reason} />
      {monitorMenuActions(state).retry && (
        <MenuItem
          onSelect={onRetry}
          icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
          data-testid="monitoring-retry-btn"
        >
          Retry
        </MenuItem>
      )}
    </>
  );
}
