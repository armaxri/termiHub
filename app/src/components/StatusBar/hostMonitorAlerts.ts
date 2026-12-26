import { create } from "zustand";
import { tf, type MessageId } from "@/i18n/catalog";
import type { MonitoringEntry, SystemStats } from "@/types/monitoring";
import { isMetricUnavailable } from "./monitoringAvailability";
import { severity, validPercent, type SeverityThresholds } from "./monitoringSeverity";

/**
 * Background-host alerts (#9206): a monitored host whose tab is not in front
 * can fill its disk, run out of memory or lose its monitor, and nothing said
 * so. They are surfaced the way down HTTP monitors are (#6829,
 * `monitorDownAlerts.ts`): one toast per episode (which the notification bell
 * keeps), a marker store, and a status-bar chip that stays until the host
 * recovers.
 */

/** The usage metrics that alert. CPU does not: a spike is not exhaustion. */
export type HostAlertMetric = "memory" | "disk" | "swap";

/** Why a host needs a look. */
export interface HostAttention {
  /** The monitor key: the owning terminal session id. */
  key: string;
  /** The host as the status bar names it, without the user. */
  host: string;
  /** Critical usage, or the monitor gave up reconnecting. */
  reason: "critical" | "offline";
  /** The critical metric, for `reason: "critical"`. */
  metric?: HostAlertMetric;
  /** Its reading in percent, for `reason: "critical"`. */
  value?: number;
}

/**
 * How many consecutive samples a host must stay critical before it alerts, so
 * a short spike (a build writing temp files) does not toast.
 */
export const HOST_ALERT_SUSTAINED_SAMPLES = 3;

/** `deploy@build-box` → `build-box`. */
function machineName(host: string): string {
  const at = host.lastIndexOf("@");
  return at >= 0 ? host.slice(at + 1) : host;
}

/** The name an alert uses for `entry`'s host. */
export function alertHostName(entry: MonitoringEntry): string {
  const host = entry.host?.trim() || entry.stats?.hostname?.trim() || entry.key;
  return machineName(host);
}

/** The usage readings that can alert, in the order they are reported. */
function usageReadings(stats: SystemStats): [HostAlertMetric, number][] {
  const readings: [HostAlertMetric, number][] = [];
  if (!isMetricUnavailable(stats, "disk")) readings.push(["disk", stats.diskUsedPercent]);
  if (!isMetricUnavailable(stats, "memory")) readings.push(["memory", stats.memoryUsedPercent]);
  if (stats.swapTotalKb > 0 && !isMetricUnavailable(stats, "swap")) {
    readings.push(["swap", stats.swapUsedPercent]);
  }
  return readings;
}

/**
 * The highest reading of `stats` in the critical band of `thresholds` (the
 * scale the chips and the host menu use, #9205), or `null` when none is.
 */
export function criticalReading(
  stats: SystemStats,
  thresholds: SeverityThresholds
): { metric: HostAlertMetric; value: number } | null {
  let worst: { metric: HostAlertMetric; value: number } | null = null;
  for (const [metric, raw] of usageReadings(stats)) {
    const value = validPercent(raw);
    if (value === null || severity(value, thresholds) !== "critical") continue;
    if (!worst || value > worst.value) worst = { metric, value };
  }
  return worst;
}

/** What one {@link HostAlertTracker.update} changed. */
export interface HostAlertUpdate {
  /** Hosts whose episode began with this update: alert them. */
  started: HostAttention[];
  /** Hosts that recovered with this update. */
  recovered: HostAttention[];
  /** Every host that needs a look now. */
  current: HostAttention[];
}

/**
 * Follows every projected monitor and turns its readings into episodes (#9206):
 * an episode starts when a host stays critical for
 * {@link HOST_ALERT_SUSTAINED_SAMPLES} samples or its monitor goes offline, and
 * ends when it reads normal again. A monitor that is paused or closed ends its
 * episode silently. Stale or reconnecting numbers are frozen and change nothing.
 */
export class HostAlertTracker {
  private readonly streaks = new Map<string, { count: number; lastSample: number }>();
  private readonly episodes = new Map<string, HostAttention>();

  update(
    monitors: Record<string, MonitoringEntry>,
    thresholds: SeverityThresholds
  ): HostAlertUpdate {
    const started: HostAttention[] = [];
    const recovered: HostAttention[] = [];

    for (const key of [...this.episodes.keys(), ...this.streaks.keys()]) {
      if (!monitors[key]) this.forget(key);
    }

    for (const entry of Object.values(monitors)) {
      const next = this.attentionOf(entry, thresholds);
      if (next === "hold") continue;
      const episode = this.episodes.get(entry.key);
      if (next) {
        // One alert per episode: a change of reason only updates what it says.
        if (!episode) started.push(next);
        this.episodes.set(entry.key, next);
      } else if (episode) {
        this.episodes.delete(entry.key);
        if (!entry.paused && entry.status !== "paused") recovered.push(episode);
      }
    }
    return { started, recovered, current: [...this.episodes.values()] };
  }

  /** The host's attention now, `null` when it reads fine, `"hold"` when frozen. */
  private attentionOf(
    entry: MonitoringEntry,
    thresholds: SeverityThresholds
  ): HostAttention | null | "hold" {
    const host = alertHostName(entry);
    if (entry.paused || entry.status === "paused") {
      this.streaks.delete(entry.key);
      return null;
    }
    if (entry.status === "offline") {
      this.streaks.delete(entry.key);
      return { key: entry.key, host, reason: "offline" };
    }
    if (entry.status !== "live" || !entry.stats) return "hold";

    const reading = criticalReading(entry.stats, thresholds);
    if (!reading) {
      this.streaks.delete(entry.key);
      return null;
    }
    const streak = this.streaks.get(entry.key) ?? { count: 0, lastSample: -1 };
    if (entry.sampleCount !== streak.lastSample) {
      streak.count += 1;
      streak.lastSample = entry.sampleCount;
      this.streaks.set(entry.key, streak);
    }
    if (streak.count < HOST_ALERT_SUSTAINED_SAMPLES) {
      // Not sustained yet: an ongoing episode keeps going, none starts.
      return this.episodes.get(entry.key) ?? "hold";
    }
    return { key: entry.key, host, reason: "critical", ...reading };
  }

  private forget(key: string): void {
    this.streaks.delete(key);
    this.episodes.delete(key);
  }
}

/** The catalog message of each critical metric. */
const CRITICAL_TEXT: Record<HostAlertMetric, MessageId> = {
  disk: "hostAlert.disk",
  memory: "hostAlert.memory",
  swap: "hostAlert.swap",
};

/** The alert's text: "build-box-01: disk 97% full", "build-box-01: monitor offline". */
export function hostAttentionText(attention: HostAttention): string {
  if (attention.reason === "offline") {
    return tf("hostAlert.offline", { host: attention.host });
  }
  const value = Math.round(attention.value ?? 0);
  return tf(CRITICAL_TEXT[attention.metric ?? "disk"], { host: attention.host, value });
}

/** "1 host needs a look" / "2 hosts need a look". */
export function hostAttentionLabel(count: number): string {
  return tf(count === 1 ? "hostAlert.chip.one" : "hostAlert.chip.other", { count });
}

interface HostMonitorAlerts {
  /** The hosts that need a look now, by monitor key. */
  hosts: HostAttention[];
  /** Replace the list (the app-wide tracker owns it). */
  setHosts: (hosts: HostAttention[]) => void;
}

/**
 * The hosts that need a look (#9206), kept by the app-wide tracker in
 * `useHostMonitorNotifications`, read by the status-bar chip.
 */
export const useHostMonitorAlerts = create<HostMonitorAlerts>((set) => ({
  hosts: [],
  setHosts: (hosts) => set({ hosts }),
}));
