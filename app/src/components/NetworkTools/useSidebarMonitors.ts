import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import {
  networkHttpMonitorFolders,
  networkHttpMonitorList,
  networkHttpMonitorStop,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  onHttpMonitorChanged,
  onHttpMonitorCheck,
} from "@/services/networkApi";
import { frontendLog } from "@/utils/frontendLog";
import { toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

/**
 * How often the sidebar re-evaluates monitor ages/staleness. The backend poller
 * only emits on each check, so without this tick a long-interval monitor's
 * "checked N ago" tooltip line would freeze and it would never flip to overdue between
 * polls.
 */
const STALENESS_TICK_MS = 5_000;

/**
 * A "now" that advances on a fixed cadence, so ages age and overdue monitors
 * surface without a check event: the sidebar rows and the monitor page's state
 * (#9093) read the same one.
 */
export function useMonitorNow(): number {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    const id = clock.setInterval(() => setNow(clock.now()), STALENESS_TICK_MS);
    return () => clock.clearInterval(id);
  }, []);
  return now;
}

/**
 * The sidebar's live monitor list: loads the monitors, refetches on every
 * check and agent change, ticks "now" for ages, and stops, pauses and resumes
 * a monitor with a retrying failure toast.
 */
export function useSidebarMonitors() {
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);

  // A ticking "now" so relative ages and the overdue flag refresh on their own
  // between check events — otherwise a long-interval monitor's dot would stay a
  // stale "up" until the next poll.
  const now = useMonitorNow();

  // Load monitors on mount.
  const setHttpMonitorFolders = useAppStore((s) => s.setHttpMonitorFolders);
  const refreshMonitors = useCallback(async () => {
    // The folders on their own (#9935): the monitors show whatever they say.
    const folders = (async () => {
      try {
        setHttpMonitorFolders((await networkHttpMonitorFolders()) ?? []);
      } catch (err) {
        frontendLog("network_sidebar", `Failed to load monitor folders: ${errorMessage(err)}`);
      }
    })();
    try {
      const monitors = await networkHttpMonitorList();
      setHttpMonitors(monitors);
    } catch (err) {
      frontendLog("network_sidebar", `Failed to load monitors: ${errorMessage(err)}`);
    }
    await folders;
  }, [setHttpMonitors, setHttpMonitorFolders]);

  useEffect(() => {
    void refreshMonitors();
  }, [refreshMonitors]);

  // Stay live: a monitor started while the sidebar is already mounted emits
  // `network-http-monitor-check` events (the first fires immediately on start).
  // Refetch on every check so a newly started monitor appears, and so running
  // monitors' status/latency stay current (#986). With the agent events below
  // this keeps the list live, so it has no manual Refresh (#8180).
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    let unlistenChanged: (() => void) | null = null;
    const keep = (fn: () => void, into: (fn: () => void) => void) => (disposed ? fn() : into(fn));
    const failed = (err: unknown) =>
      frontendLog("network_sidebar", `Failed to subscribe to checks: ${errorMessage(err)}`);
    onHttpMonitorCheck(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlisten = f)))
      .catch(failed);
    // Its agent went or came back (#6052): the row says so without a check.
    onHttpMonitorChanged(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlistenChanged = f)))
      .catch(failed);

    return () => {
      disposed = true;
      unlisten?.();
      unlistenChanged?.();
    };
  }, [refreshMonitors]);

  const handleStopMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorStop(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to stop monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't stop monitor",
          reason: err,
          retry: () => void handleStopMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handlePauseMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorPause(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to pause monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't pause monitor",
          reason: err,
          retry: () => void handlePauseMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handleResumeMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorResume(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to resume monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't resume monitor",
          reason: err,
          retry: () => void handleResumeMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  return { now, refreshMonitors, handleStopMonitor, handlePauseMonitor, handleResumeMonitor };
}
