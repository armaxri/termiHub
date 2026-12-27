import { Pause, Play } from "lucide-react";
import { MenuItem, StopIcon } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/**
 * A monitor's lifecycle items (#9353): Retry, Pause / Resume and Stop, the one
 * implementation the host-stats menu and an Open connections monitor row's
 * "…" menu both show, beside the shared refresh submenu
 * (`MonitoringRefreshSubmenu`).
 */

/** What "Pause monitoring" does, shown under the item (#5840). */
export const PAUSE_DESCRIPTION = "Keep the numbers, stop updating them";
/**
 * What "Pause monitoring" does before the first sample (#8441): there are no
 * numbers to keep yet, so it says it stops the attempts.
 */
export const PAUSE_NO_DATA_DESCRIPTION = "Stop trying until you resume";
/** What "Resume monitoring" does, shown under the item (#5840). */
export const RESUME_DESCRIPTION = "Update the numbers again";
/** What "Resume monitoring" does before the first sample (#8441). */
export const RESUME_NO_DATA_DESCRIPTION = "Start trying again";
/** What "Stop monitoring" does, shown under the item (#5840). */
export const STOP_DESCRIPTION = "Remove the numbers until you start it again";

/** Props for {@link MonitorRetryMenuItem}. */
export interface MonitorRetryMenuItemProps {
  onSelect: () => void;
  testId?: string;
}

/** Retry a monitor where trying again can help (#8334). */
export function MonitorRetryMenuItem({
  onSelect,
  testId = "monitoring-retry-btn",
}: MonitorRetryMenuItemProps) {
  return (
    <MenuItem
      onSelect={onSelect}
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      data-testid={testId}
    >
      Retry
    </MenuItem>
  );
}

/** Props for {@link MonitorPauseMenuItem}. */
export interface MonitorPauseMenuItemProps {
  /** Whether the monitor is paused: the item then resumes it. */
  paused: boolean;
  /** Whether it holds a sample: the description says what is kept (#8441). */
  hasStats: boolean;
  /** Set the paused state. */
  onSetPaused: (paused: boolean) => void;
  disabled?: boolean;
  /** Test id of the Pause item. */
  pauseTestId?: string;
  /** Test id of the Resume item. */
  resumeTestId?: string;
}

/**
 * Pause / Resume monitoring (#1233): keeps the transport open and toggles
 * collection. It says what it does (#5840), so Pause and Stop are never two
 * names for the same thing.
 */
export function MonitorPauseMenuItem({
  paused,
  hasStats,
  onSetPaused,
  disabled,
  pauseTestId = "monitoring-pause-btn",
  resumeTestId = "monitoring-resume-btn",
}: MonitorPauseMenuItemProps) {
  return paused ? (
    <MenuItem
      onSelect={() => onSetPaused(false)}
      disabled={disabled}
      icon={<Play size={ICON_SIZE.sm} />}
      description={hasStats ? RESUME_DESCRIPTION : RESUME_NO_DATA_DESCRIPTION}
      data-testid={resumeTestId}
    >
      Resume monitoring
    </MenuItem>
  ) : (
    <MenuItem
      onSelect={() => onSetPaused(true)}
      disabled={disabled}
      icon={<Pause size={ICON_SIZE.sm} />}
      description={hasStats ? PAUSE_DESCRIPTION : PAUSE_NO_DATA_DESCRIPTION}
      data-testid={pauseTestId}
    >
      Pause monitoring
    </MenuItem>
  );
}

/** Props for {@link MonitorStopMenuItem}. */
export interface MonitorStopMenuItemProps {
  onSelect: () => void;
  testId?: string;
  /** Test id of its icon. */
  iconTestId?: string;
}

/** Stop monitoring: only the readings stop, never the session (#5750). */
export function MonitorStopMenuItem({
  onSelect,
  testId = "monitoring-stop",
  iconTestId,
}: MonitorStopMenuItemProps) {
  return (
    <MenuItem
      onSelect={onSelect}
      icon={<StopIcon size={ICON_SIZE.sm} data-testid={iconTestId} />}
      description={STOP_DESCRIPTION}
      data-testid={testId}
    >
      Stop monitoring
    </MenuItem>
  );
}
