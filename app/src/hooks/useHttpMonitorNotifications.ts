import { useEffect } from "react";
import { networkHttpMonitorList, onHttpMonitorCheck } from "@/services/networkApi";
import { toast } from "@/components/ui";
import type { HttpCheckResult } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { t, tf } from "@/i18n/catalog";
import { monitorRowName } from "@/components/NetworkTools/monitorRow";
import { useMonitorDownAlerts } from "@/components/NetworkTools/monitorDownAlerts";
import { openMonitor } from "@/components/NetworkTools/monitorShowRequest";
import { useDeletedMonitors } from "@/components/NetworkTools/monitorDelete";
import { monitorShowing } from "@/components/NetworkTools/monitorShowing";
import { recordToast } from "@/components/ui/Toast/toastHistory";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/**
 * The monitor's name as its row shows it (#6829). One not in the shared list
 * yet (the Network tools sidebar was never opened) loads the list first.
 */
async function monitorName(id: string): Promise<string> {
  const find = () => useAppStore.getState().httpMonitors.find((m) => m.config.id === id);
  let monitor = find();
  if (!monitor) {
    try {
      useAppStore.getState().setHttpMonitors(await networkHttpMonitorList());
      monitor = find();
    } catch (err) {
      frontendLog("http_monitor_notify", `Failed to list monitors: ${errorMessage(err)}`);
    }
  }
  return monitor ? monitorRowName(monitor) : id;
}

/**
 * While the monitor is on screen its row already says it (#9228, #9169's
 * rule): the alert goes to Recent notifications only, and an earlier alert of
 * it still up is taken down. Returns whether the toast stays quiet.
 */
function quietWhileShowing(
  id: string,
  toastId: string,
  kind: "error" | "success",
  message: string
): boolean {
  if (!monitorShowing(id)) return false;
  frontendLog("http_monitor_notify", `monitor ${id} on screen: no toast`);
  toast.dismiss(toastId);
  recordToast({ id: toastId, kind, message });
  return true;
}

/** Report `result` as a down alert or a recovery (#6829). */
async function notify(result: HttpCheckResult): Promise<void> {
  const id = result.monitorId;
  const name = await monitorName(id);
  // One toast per monitor: a recovery replaces its down alert.
  const toastId = `http-monitor-${id}`;
  if (!result.ok) {
    const detail =
      result.error ??
      (result.statusCode ? `HTTP ${result.statusCode}` : t("monitor.alert.noResponse"));
    frontendLog("http_monitor_notify", `monitor ${id} went DOWN: ${detail}`);
    const message = tf("monitor.alert.down", { name, detail });
    if (quietWhileShowing(id, toastId, "error", message)) return;
    toast.error(tf("monitor.alert.down", { name, detail }), {
      id: toastId,
      link: {
        label: t("monitor.alert.open"),
        onClick: () => openMonitor(id),
        testId: "monitor-alert-open",
      },
      testId: "monitor-alert-down",
    });
  } else {
    const detail = result.statusCode ? `HTTP ${result.statusCode}` : "OK";
    frontendLog("http_monitor_notify", `monitor ${id} recovered: ${detail}`);
    const message = tf("monitor.alert.recovered", { name, detail });
    if (quietWhileShowing(id, toastId, "success", message)) return;
    // toast-policy: background — a background monitor recovered
    toast.success(message, {
      id: toastId,
      testId: "monitor-alert-recovered",
    });
  }
}

/**
 * Global hook that surfaces HTTP monitor up/down transitions as toasts.
 *
 * The `network-http-monitor-check` event is broadcast on every poll. This hook
 * is mounted once at the app root, tracks the last known `ok` per monitor id,
 * and reports only the *edge*, naming the monitor (#6829):
 *
 * - a failing first check (a monitor started, or the app restarted, while its
 *   site is down), or up → down: `toast.error` with a Show monitor link (#9226), and the
 *   monitor is marked down for the activity-bar badge until it recovers or
 *   the user opens it
 * - down → up: `toast.success`, and the marker goes
 *
 * A passing first check is silent. Steady-state polls (up→up, down→down) are
 * silent, so a persistently-down endpoint is reported once, not on every
 * interval.
 *
 * Because this listener is app-wide, every started monitor is *observed* even
 * with the Network Tools UI closed, so the backend keeps checking it in the
 * background (#2811) — that is what makes these toasts possible. Pause or stop a
 * monitor to stop its checks.
 */
export function useHttpMonitorNotifications(): void {
  useEffect(() => {
    // Previous `ok` per monitor id. Not React state: the value is only read
    // inside the event callback and must never trigger a re-render.
    const previousOk = new Map<string, boolean>();
    let unlisten: (() => void) | null = null;
    let disposed = false;

    onHttpMonitorCheck((result: HttpCheckResult) => {
      const prev = previousOk.get(result.monitorId);
      previousOk.set(result.monitorId, result.ok);

      // A deleted monitor (still inside its Undo window) needs no alert (#6831).
      if (useDeletedMonitors.getState().ids.includes(result.monitorId)) return;
      // A passing first check sets the baseline; a failing one alerts (#6829).
      if (prev === result.ok || (prev === undefined && result.ok)) return;

      const alerts = useMonitorDownAlerts.getState();
      if (result.ok) alerts.clear(result.monitorId);
      else alerts.markDown(result.monitorId);
      void notify(result);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((err) =>
        frontendLog("http_monitor_notify", `Failed to subscribe to checks: ${errorMessage(err)}`)
      );

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
