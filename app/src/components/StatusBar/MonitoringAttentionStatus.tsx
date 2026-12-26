import { MenuItem, StatusDot } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { monitorKeyForTab } from "@/store/tabQueries";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  downMonitorCount,
  downMonitorLabel,
  useMonitorDownAlerts,
} from "@/components/NetworkTools/monitorDownAlerts";
import { monitorRowName } from "@/components/NetworkTools/monitorRow";
import { openMonitor } from "@/components/NetworkTools/monitorShowRequest";
import { showMonitoredHost } from "@/hooks/useHostMonitorNotifications";
import { hostAttentionLabel, hostAttentionText, useHostMonitorAlerts } from "./hostMonitorAlerts";
import { StatusBarCount } from "./StatusBarLabel";
import { StatusBarMenu } from "./StatusBarMenu";

/**
 * All monitoring attention in one status-bar chip (#9206): background hosts
 * that are critical or offline ("1 host needs a look") and down HTTP monitors
 * ("1 monitor down", #6829). Its menu lists each; a host focuses its tab, a
 * monitor opens it. The host in front is left out: its own chips are red.
 * Renders nothing while nothing needs a look.
 */
export function MonitoringAttentionStatus() {
  const { monitoringHostAlerts } = useProjectedSettings();
  const hosts = useHostMonitorAlerts((s) => s.hosts);
  const activeKey = useAppStore((s) => monitorKeyForTab(getActiveTab(s)));
  const downIds = useMonitorDownAlerts((s) => s.downIds);
  const monitors = useAppStore((s) => s.httpMonitors);

  const background =
    monitoringHostAlerts === false ? [] : hosts.filter((host) => host.key !== activeKey);
  const downCount = downMonitorCount(downIds, monitors);
  if (background.length === 0 && downCount === 0) return null;

  const downMonitors = downIds
    .map((id) => monitors.find((m) => m.config.id === id))
    .filter((m): m is HttpMonitorState => m !== undefined && m.running && !m.paused);
  const parts = [
    background.length > 0 && hostAttentionLabel(background.length),
    downCount > 0 && downMonitorLabel(downCount),
  ].filter((part): part is string => !!part);
  const text = parts.join(" · ");
  const offlineOnly = background.length > 0 && background.every((h) => h.reason === "offline");

  return (
    <StatusBarMenu
      label={`${text} — click to see which`}
      testId="monitoring-attention"
      className="status-bar__item--with-icon"
      menuTestId="monitoring-attention-menu"
      triggerAttributes={{ "data-status-warning": "true" }}
      value={
        <>
          <StatusBarCount icon={<MEANING_ICONS.hostStats size={ICON_SIZE.xs} />} text={text} />
          <StatusDot
            tone={offlineOnly ? "warning" : "error"}
            size="sm"
            className="status-bar__attention-dot"
            testId="monitoring-attention-dot"
            ariaHidden
          />
        </>
      }
    >
      {background.map((host) => (
        <MenuItem
          key={host.key}
          icon={<MEANING_ICONS.hostStats size={ICON_SIZE.sm} aria-hidden="true" />}
          onSelect={() => showMonitoredHost(host.key)}
          data-testid={`monitoring-attention-host-${host.key}`}
        >
          {hostAttentionText(host)}
        </MenuItem>
      ))}
      {downMonitors.map((monitor) => (
        <MenuItem
          key={monitor.config.id}
          icon={
            <MEANING_ICONS.failure
              size={ICON_SIZE.sm}
              className={MEANING_TONE_CLASS.failure}
              aria-hidden="true"
            />
          }
          onSelect={() => openMonitor(monitor.config.id)}
          data-testid={`monitoring-attention-monitor-${monitor.config.id}`}
        >
          {`${monitorRowName(monitor)} is down`}
        </MenuItem>
      ))}
    </StatusBarMenu>
  );
}
