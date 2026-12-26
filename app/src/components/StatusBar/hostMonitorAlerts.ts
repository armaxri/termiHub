import { create } from "zustand";
import { tf, type MessageId } from "@/i18n/catalog";
import type { MonitoringEntry, SystemStats } from "@/types/monitoring";
import { isMetricUnavailable } from "./monitoringAvailability";
import {
  severity,
  validPercent,
  type Severity,
  type SeverityThresholds,
} from "./monitoringSeverity";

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
  /**
   * The name the alert uses (#9342): the machine (`build-box-01`), or
   * `user@host` when another monitored tab shares that machine, or the tab
   * title beside it when even `user@host` is shared. See {@link alertHostNames}.
   */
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

/** `entry`'s host as its monitor names it, user included: `deploy@build-box-01`. */
function fullHostName(entry: MonitoringEntry): string {
  return entry.host?.trim() || entry.stats?.hostname?.trim() || entry.key;
}

/** The machine `entry` monitors, without the user: `build-box-01`. */
export function alertHostName(entry: MonitoringEntry): string {
  return machineName(fullHostName(entry));
}

/** The title of the tab that owns monitor `key`, or `null` when unknown. */
export type MonitorTabTitle = (key: string) => string | null | undefined;

/** How many of `names` equal each name. */
function countNames(names: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/**
 * The name each monitor's alert uses, by monitor key (#9342). Two tabs on one
 * machine are common (two users, or a second shell), and the alert must say
 * which tab "Show" brings up, so a name is only as short as stays unique:
 *
 * - the machine, `build-box-01`, while no other monitored tab is on it;
 * - else `user@host`, `deploy@build-box-01`, while that is unique;
 * - else the tab title and `user@host`, `Logs (deploy@build-box-01)`, when
 *   the tab's title is known and says more than `user@host`.
 */
export function alertHostNames(
  monitors: Record<string, MonitoringEntry>,
  tabTitleOf: MonitorTabTitle = () => null
): Record<string, string> {
  const entries = Object.values(monitors);
  const machines = countNames(entries.map(alertHostName));
  const fulls = countNames(entries.map(fullHostName));
  const names: Record<string, string> = {};
  for (const entry of entries) {
    const machine = alertHostName(entry);
    const full = fullHostName(entry);
    const title = tabTitleOf(entry.key)?.trim();
    if ((machines.get(machine) ?? 0) <= 1) names[entry.key] = machine;
    else if ((fulls.get(full) ?? 0) <= 1 || !title || title === full) names[entry.key] = full;
    else names[entry.key] = `${title} (${full})`;
  }
  return names;
}

/**
 * The severity an attention reason has on the shared scale (#9342): critical
 * usage is critical (red), a monitor that went offline is a warning (amber).
 * The toast, the chip's dot and the chip's menu line all take their tone from
 * it, so one event never shows in two tones.
 */
export function hostAttentionSeverity(
  attention: Pick<HostAttention, "reason">
): Exclude<Severity, "normal"> {
  return attention.reason === "critical" ? "critical" : "warning";
}

/** The meaning glyph of each attention severity: red failure octagon, amber warning triangle. */
export const ATTENTION_SEVERITY_MEANING = {
  critical: "failure",
  warning: "warning",
} as const satisfies Record<Exclude<Severity, "normal">, "failure" | "warning">;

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
    thresholds: SeverityThresholds,
    tabTitleOf?: MonitorTabTitle
  ): HostAlertUpdate {
    const started: HostAttention[] = [];
    const names = alertHostNames(monitors, tabTitleOf);
    const recovered: HostAttention[] = [];

    for (const key of [...this.episodes.keys(), ...this.streaks.keys()]) {
      if (!monitors[key]) this.forget(key);
    }

    for (const entry of Object.values(monitors)) {
      const next = this.attentionOf(entry, thresholds, names[entry.key]);
      const episode = this.episodes.get(entry.key);
      if (next === "hold") {
        // Frozen numbers change nothing, but the name follows the other tabs.
        if (episode) this.episodes.set(entry.key, { ...episode, host: names[entry.key] });
        continue;
      }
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
    thresholds: SeverityThresholds,
    host: string
  ): HostAttention | null | "hold" {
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
      const episode = this.episodes.get(entry.key);
      return episode ? { ...episode, host } : "hold";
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
