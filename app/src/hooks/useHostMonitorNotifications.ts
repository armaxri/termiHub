import { useEffect } from "react";
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { monitorKeyForTab } from "@/store/tabQueries";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { focusTabAnywhere } from "@/store/focusTab";
import { currentSettingsView } from "@/store/settingsBridge";
import {
  currentMonitorsView,
  ensureMonitorsSubscribed,
  logMonitorBridgeFallback,
  onMonitorsView,
  type SystemMonitorsView,
} from "@/store/systemMonitorBridge";
import {
  HostAlertTracker,
  hostAttentionSeverity,
  useHostMonitorAlerts,
  type MonitorTabTitle,
  type HostAttention,
} from "@/components/StatusBar/hostMonitorAlerts";
import { resolveSeverityThresholds } from "@/components/StatusBar/monitoringSeverity";
import { frontendLog } from "@/utils/frontendLog";

/** Bring the tab that owns monitor `key` to the front (#9206). */
export function showMonitoredHost(key: string): void {
  const tab = getAllTabsAcrossGroupTrees().find((candidate) => candidate.sessionId === key);
  if (tab) focusTabAnywhere(tab.id);
}

/** Whether background-host alerts are on (Settings ▸ Monitoring, on by default). */
export function hostAlertsEnabled(): boolean {
  return currentSettingsView().monitoringHostAlerts !== false;
}

/** The toast id of `key`'s alert: its recovery replaces it, like HTTP monitors (#6829). */
function toastId(key: string): string {
  return `host-monitor-${key}`;
}

/** The title of the tab that owns monitor `key` (#9342), or `null`. */
export function monitoredTabTitle(key: string): string | null {
  return getAllTabsAcrossGroupTrees().find((tab) => tab.sessionId === key)?.title ?? null;
}

/**
 * Alert `attention` the way a down HTTP monitor is alerted (#6829), in the
 * tone of its severity (#9342): critical usage is a red failure, a monitor
 * that went offline an amber warning, as the status-bar chip shows it.
 */
function alertHost(attention: HostAttention): void {
  frontendLog("host_monitor_notify", `${attention.key} needs a look: ${attention.reason}`);
  const host = attention.host;
  const value = Math.round(attention.value ?? 0);
  const options = {
    id: toastId(attention.key),
    link: {
      label: t("hostAlert.show"),
      onClick: () => showMonitoredHost(attention.key),
      testId: "host-alert-show",
    },
    testId: "host-alert",
  };
  if (hostAttentionSeverity(attention) === "warning") {
    toast.warning(tf("hostAlert.offline", { host }), options);
    return;
  }
  // The title is an i18n key per case, as the HTTP monitor's down alert passes
  // one (#6829), so the error-toast copy guard (#6903) can read it.
  toast.error(
    attention.metric === "memory"
      ? tf("hostAlert.memory", { host, value })
      : attention.metric === "swap"
        ? tf("hostAlert.swap", { host, value })
        : tf("hostAlert.disk", { host, value }),
    options
  );
}

/** Report that `attention`'s host reads normal again. */
function reportRecovered(attention: HostAttention): void {
  frontendLog("host_monitor_notify", `${attention.key} recovered`);
  // toast-policy: background — a background host recovered
  toast.success(tf("hostAlert.recovered", { host: attention.host }), {
    id: toastId(attention.key),
    testId: "host-alert-recovered",
  });
}

/**
 * Create the listener that turns monitor views into alerts (#9206). Exported
 * for tests; {@link useHostMonitorNotifications} wires it to the region.
 */
export function createHostMonitorAlertListener(
  tabTitleOf: MonitorTabTitle = monitoredTabTitle
): (view: SystemMonitorsView) => void {
  const tracker = new HostAlertTracker();
  // Hosts whose alert toast was shown, so only they get a recovery toast.
  const alerted = new Set<string>();
  return (view) => {
    const settings = currentSettingsView();
    const update = tracker.update(view.monitors, resolveSeverityThresholds(settings), tabTitleOf);
    useHostMonitorAlerts.getState().setHosts(update.current);
    for (const attention of update.recovered) {
      if (alerted.delete(attention.key)) reportRecovered(attention);
    }
    if (!hostAlertsEnabled()) return;
    // The host in front already shows its red chip: only background hosts toast.
    const activeKey = monitorKeyForTab(getActiveTab(useAppStore.getState()));
    for (const attention of update.started) {
      if (attention.key === activeKey) continue;
      alerted.add(attention.key);
      alertHost(attention);
    }
  };
}

/**
 * App-wide hook that surfaces background hosts that need a look (#9206): a
 * host whose memory, disk or swap stays in the critical band, or whose monitor
 * goes offline, gets one toast per episode (kept by the notification bell),
 * and the status-bar chip lists it until it recovers. Mirrors
 * `useHttpMonitorNotifications` (#6829).
 */
export function useHostMonitorNotifications(): void {
  useEffect(() => {
    const listener = createHostMonitorAlertListener();
    const unsubscribe = onMonitorsView(listener);
    try {
      ensureMonitorsSubscribed()
        .then(() => listener(currentMonitorsView()))
        .catch((err) => logMonitorBridgeFallback("host-alerts", err));
    } catch (err) {
      logMonitorBridgeFallback("host-alerts", err);
    }
    return unsubscribe;
  }, []);
}
