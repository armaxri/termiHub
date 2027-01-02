import { HeartPulse, Pause, Play } from "lucide-react";
import {
  Button,
  MenuItem,
  MenuSeparator,
  RowMenuButton,
  StopIcon,
  useModalPortalContainer,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf, t } from "@/i18n/catalog";
import type { MonitoringEntry } from "@/types/monitoring";
import type { HttpMonitorState } from "@/types/network";
import { hostChoice } from "@/utils/hostChoice";
import {
  monitorRowActions,
  type MonitorRowState,
} from "@/components/StatusBar/MonitoringMenuState";
import { MonitoringRefreshSubmenu } from "@/components/StatusBar/MonitoringRefreshSubmenu";
import {
  MonitorPauseMenuItem,
  MonitorRetryMenuItem,
  MonitorStopMenuItem,
} from "@/components/StatusBar/MonitorMenuItems";
import { monitorRunActions } from "@/components/NetworkTools/monitorRow";
import { MonitorRunLocation } from "./MonitorRunLocation";

/** Props for {@link MonitorRowActions}. */
export interface MonitorRowActionsProps {
  entry: MonitoringEntry;
  /** Its name, for the "…" button's accessible name. */
  name: string;
  state: MonitorRowState;
  onTogglePaused: (key: string, paused: boolean) => void | Promise<void>;
  onSetInterval: (key: string, intervalMs: number) => void | Promise<void>;
  onRetry: (key: string) => void | Promise<void>;
  onStop: () => void | Promise<void>;
}

/**
 * Per-host monitoring controls for an Open Connections row (#1233): Run on,
 * then the shared row "…" menu (#9353) with the items the host menu offers in
 * the same state (#9340, `monitorMenuActions`), in its order: Retry where
 * trying again helps, Pause / Resume and the `Refresh: 2 s ▸` submenu while it
 * collects, then Stop monitoring. Feedback on every action is handled by the
 * parent.
 */
export function MonitorRowActions({
  entry,
  name,
  state,
  onTogglePaused,
  onSetInterval,
  onRetry,
  onStop,
}: MonitorRowActionsProps) {
  // Portal the menu into the modal (#4347): the modal disables pointer events
  // and traps focus outside its content, so a body-portaled menu would be
  // unclickable and lose focus.
  const container = useModalPortalContainer();
  const actions = monitorRowActions(state);
  const key = entry.key;
  const items = (
    <>
      {actions.retry && (
        <MonitorRetryMenuItem onSelect={() => void onRetry(key)} testId={`monitor-retry-${key}`} />
      )}
      {actions.pause && (
        <MonitorPauseMenuItem
          paused={entry.paused}
          hasStats={!!entry.stats}
          onSetPaused={(paused) => void onTogglePaused(key, paused)}
          pauseTestId={`monitor-pause-${key}`}
          resumeTestId={`monitor-resume-${key}`}
        />
      )}
      {actions.refresh && (
        <>
          {(actions.retry || actions.pause) && <MenuSeparator />}
          <MonitoringRefreshSubmenu
            intervalMs={entry.intervalMs}
            enabled
            onSetInterval={(ms) => onSetInterval(key, ms)}
            triggerTestId={`monitor-interval-${key}`}
            menuTestId={`monitor-interval-menu-${key}`}
            optionTestIdPrefix={`monitor-interval-${key}`}
          />
        </>
      )}
      {(actions.retry || actions.pause || actions.refresh) && <MenuSeparator />}
      <MonitorStopMenuItem onSelect={() => void onStop()} testId={`monitor-menu-stop-${key}`} />
    </>
  );
  return (
    <span className="oc-row__actions">
      <MonitorRunLocation entry={entry} />
      <RowMenuButton
        items={items}
        label={tf("rowMenu.more", { name })}
        testId={`monitor-more-${key}`}
        contentTestId={`monitor-menu-${key}`}
        container={container}
      />
    </span>
  );
}

/** Props for {@link HttpMonitorRowActions}. */
export interface HttpMonitorRowActionsProps {
  monitor: HttpMonitorState;
  name: string;
  /** Its agent's name while that is not connected: no Start then (#10222). */
  offlineAgent?: string;
  onOpen: () => void;
  onPause: () => void | Promise<void>;
  onResume: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
}

/**
 * An HTTP monitor row's Open (#9340), and the shared row "…" menu (#9353)
 * with the run items the monitor's sidebar row offers, in its order: Open,
 * Resume / Start, Pause, Stop.
 */
export function HttpMonitorRowActions({
  monitor,
  name,
  offlineAgent,
  onOpen,
  onPause,
  onResume,
  onStop,
}: HttpMonitorRowActionsProps) {
  const container = useModalPortalContainer();
  const id = monitor.config.id;
  const runs = monitorRunActions(monitor, hostChoice(monitor.config.host), offlineAgent);
  const items = (
    <>
      <MenuItem
        icon={<HeartPulse size={ICON_SIZE.sm} />}
        onSelect={onOpen}
        data-testid={`http-monitor-menu-open-${id}`}
      >
        {t("monitor.action.open")}
      </MenuItem>
      {runs.resume && (
        <MenuItem
          icon={<Play size={ICON_SIZE.sm} />}
          onSelect={() => void onResume()}
          data-testid={`http-monitor-menu-start-${id}`}
        >
          {monitor.paused ? "Resume" : t("service.action.start")}
        </MenuItem>
      )}
      {runs.pause && (
        <MenuItem
          icon={<Pause size={ICON_SIZE.sm} />}
          onSelect={() => void onPause()}
          data-testid={`http-monitor-menu-pause-${id}`}
        >
          Pause
        </MenuItem>
      )}
      {runs.stop && (
        <MenuItem
          icon={<StopIcon size={ICON_SIZE.sm} />}
          onSelect={() => void onStop()}
          data-testid={`http-monitor-menu-stop-${id}`}
        >
          Stop
        </MenuItem>
      )}
    </>
  );
  return (
    <span className="oc-row__actions">
      <Button
        variant="secondary"
        size="sm"
        onClick={onOpen}
        aria-label={`Open ${name}`}
        data-testid={`http-monitor-open-${id}`}
      >
        Open
      </Button>
      <RowMenuButton
        items={items}
        label={tf("rowMenu.more", { name })}
        testId={`http-monitor-more-${id}`}
        contentTestId={`http-monitor-menu-${id}`}
        container={container}
      />
    </span>
  );
}
