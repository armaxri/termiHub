import { create } from "zustand";
import { tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { HttpMonitorState } from "@/types/network";

interface MonitorDownAlerts {
  /** Monitors that went down and are not yet back up or opened by the user. */
  downIds: string[];
  /** A monitor went down (its first check failed, or a passing one failed). */
  markDown: (id: string) => void;
  /** It answered again, or the user opened it: its marker goes. */
  clear: (id: string) => void;
}

/**
 * The down monitors the user has not seen yet (#6829). The app-wide check
 * listener marks a monitor when it goes down; it is cleared when it recovers
 * or the user opens it, so the activity-bar badge stays until then.
 */
export const useMonitorDownAlerts = create<MonitorDownAlerts>((set) => ({
  downIds: [],
  markDown: (id) => set((s) => (s.downIds.includes(id) ? s : { downIds: [...s.downIds, id] })),
  clear: (id) =>
    set((s) => (s.downIds.includes(id) ? { downIds: s.downIds.filter((d) => d !== id) } : s)),
}));

/**
 * How many marked monitors still check and are down (#6829): one stopped,
 * paused or removed since no longer counts.
 */
export function downMonitorCount(downIds: string[], monitors: HttpMonitorState[]): number {
  return downIds.filter((id) => {
    const monitor = monitors.find((m) => m.config.id === id);
    // Not listed yet: the list loads when the alert names it.
    if (!monitor) return monitors.length === 0;
    return monitor.running && !monitor.paused;
  }).length;
}

/** The number of running monitors that are down and not yet seen. */
export function useDownMonitorCount(): number {
  const downIds = useMonitorDownAlerts((s) => s.downIds);
  const monitors = useAppStore((s) => s.httpMonitors);
  return downMonitorCount(downIds, monitors);
}

/** "1 monitor down" / "2 monitors down". */
export function downMonitorLabel(count: number): string {
  return tf(count === 1 ? "monitor.alert.badge.one" : "monitor.alert.badge.other", { count });
}
