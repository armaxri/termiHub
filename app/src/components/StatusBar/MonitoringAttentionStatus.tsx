import { AttentionMark, MenuItem } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { monitorKeyForTab } from "@/store/tabQueries";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { monitoringChipShortCount } from "@/utils/attention";
import {
  downMonitorCount,
  downMonitorLabel,
  useMonitorDownAlerts,
} from "@/components/NetworkTools/monitorDownAlerts";
import { monitorRowName } from "@/components/NetworkTools/monitorRow";
import { openMonitor } from "@/components/NetworkTools/monitorShowRequest";
import { showMonitoredHost } from "@/hooks/useHostMonitorNotifications";
import {
  ATTENTION_SEVERITY_MEANING,
  hostAttentionLabel,
  hostAttentionSeverity,
  hostAttentionText,
  useHostMonitorAlerts,
} from "./hostMonitorAlerts";
import { StatusBarCount } from "./StatusBarLabel";
import { StatusBarMenu } from "./StatusBarMenu";

/**
 * All monitoring attention in one status-bar chip (#9206): background hosts
 * that are critical or offline ("1 host needs a look") and down HTTP monitors
 * ("1 monitor down", #6829). Its menu lists each; a host focuses its tab, a
 * monitor opens it. The host in front is left out: its own chips are red.
 * Renders nothing while nothing needs a look.
 *
 * One tone per reason (#9342), the one its toast has: a critical host and a
 * down monitor are failures (red octagon), a host whose monitor went offline
 * is a warning (amber triangle). The chip's attention mark takes the worst tone listed (#9495).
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
  const criticalHosts = background.filter((h) => hostAttentionSeverity(h) === "critical").length;
  const warningOnly = downCount === 0 && criticalHosts === 0;
  // Shrunk, the chip shows what its mark is about (#9915): the red things
  // beside the red mark, never the host count beside a down monitor's mark.
  const shortCount = monitoringChipShortCount({
    criticalHosts,
    warningHosts: background.length - criticalHosts,
    downMonitors: downCount,
  });

  return (
    <StatusBarMenu
      label={`${text} — click to see which`}
      testId="monitoring-attention"
      className="status-bar__item--with-icon"
      menuTestId="monitoring-attention-menu"
      triggerAttributes={{ "data-status-warning": "true" }}
      value={
        <>
          <StatusBarCount
            icon={<MEANING_ICONS.hostStats size={ICON_SIZE.xs} />}
            text={text}
            shortCount={shortCount}
          />
          <AttentionMark
            tone={warningOnly ? "notice" : "error"}
            className="status-bar__attention-dot"
            testId="monitoring-attention-dot"
          />
        </>
      }
    >
      {background.map((host) => (
        <MenuItem
          key={host.key}
          icon={
            <AttentionGlyph meaning={ATTENTION_SEVERITY_MEANING[hostAttentionSeverity(host)]} />
          }
          onSelect={() => showMonitoredHost(host.key)}
          data-testid={`monitoring-attention-host-${host.key}`}
        >
          {hostAttentionText(host)}
        </MenuItem>
      ))}
      {downMonitors.map((monitor) => (
        <MenuItem
          key={monitor.config.id}
          icon={<AttentionGlyph meaning={ATTENTION_SEVERITY_MEANING.critical} />}
          onSelect={() => openMonitor(monitor.config.id)}
          data-testid={`monitoring-attention-monitor-${monitor.config.id}`}
        >
          {`${monitorRowName(monitor)} is down`}
        </MenuItem>
      ))}
    </StatusBarMenu>
  );
}

/**
 * A menu line's state glyph (#9342): host and monitor lines draw it alike, in
 * the tone their toast has.
 */
function AttentionGlyph({ meaning }: { meaning: "failure" | "warning" }) {
  const Glyph = MEANING_ICONS[meaning];
  return (
    <Glyph
      size={ICON_SIZE.sm}
      className={MEANING_TONE_CLASS[meaning]}
      aria-hidden="true"
      data-meaning={meaning}
    />
  );
}
