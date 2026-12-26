/**
 * Background-host alerts (#9206): an episode starts when a host stays critical
 * for a few samples or goes offline, alerts once, and ends on recovery.
 */
import { describe, it, expect } from "vitest";
import type { MonitoringEntry, SystemStats } from "@/types/monitoring";
import {
  HOST_ALERT_SUSTAINED_SAMPLES,
  HostAlertTracker,
  alertHostNames,
  criticalReading,
  hostAttentionSeverity,
  type HostAlertUpdate,
  hostAttentionLabel,
  hostAttentionText,
} from "./hostMonitorAlerts";
import { DEFAULT_SEVERITY_THRESHOLDS } from "./monitoringSeverity";

function stats(overrides: Partial<SystemStats> = {}): SystemStats {
  return {
    hostname: "build-box-01",
    cpuUsagePercent: 10,
    memoryUsedPercent: 40,
    diskUsedPercent: 50,
    swapTotalKb: 0,
    swapUsedPercent: 0,
    ...overrides,
  } as SystemStats;
}

function entry(key: string, overrides: Partial<MonitoringEntry> = {}): MonitoringEntry {
  return {
    key,
    host: "deploy@build-box-01",
    monitorSessionId: key,
    stats: stats(),
    loading: false,
    error: null,
    status: "live",
    sampleCount: 1,
    paused: false,
    intervalMs: 2000,
    ...overrides,
  };
}

const T = DEFAULT_SEVERITY_THRESHOLDS;

/** Feed `count` consecutive samples of `diskPercent` for monitor `key`. */
function feed(
  tracker: HostAlertTracker,
  key: string,
  diskPercent: number,
  from: number,
  count = 1
) {
  const started: string[] = [];
  let last: HostAlertUpdate = { started: [], recovered: [], current: [] };
  for (let i = 0; i < count; i++) {
    last = tracker.update(
      {
        [key]: entry(key, {
          stats: stats({ diskUsedPercent: diskPercent }),
          sampleCount: from + i,
        }),
      },
      T
    );
    started.push(...last.started.map((a) => a.key));
  }
  return { ...last, startedKeys: started };
}

describe("criticalReading (#9206)", () => {
  it("names the worst critical usage metric", () => {
    expect(criticalReading(stats({ diskUsedPercent: 97, memoryUsedPercent: 99 }), T)).toEqual({
      metric: "memory",
      value: 99,
    });
  });

  it("ignores CPU, invalid and unavailable readings", () => {
    expect(criticalReading(stats({ cpuUsagePercent: 100 }), T)).toBeNull();
    expect(criticalReading(stats({ diskUsedPercent: 26552424 }), T)).toBeNull();
    expect(
      criticalReading(stats({ diskUsedPercent: 99, unavailableMetrics: ["disk"] }), T)
    ).toBeNull();
  });

  it("follows the shared scale", () => {
    expect(criticalReading(stats({ diskUsedPercent: 85 }), T)).toBeNull();
    expect(criticalReading(stats({ diskUsedPercent: 85 }), { warning: 70, critical: 80 })).toEqual({
      metric: "disk",
      value: 85,
    });
  });
});

describe("HostAlertTracker (#9206)", () => {
  it("starts an episode only once the host stays critical", () => {
    const tracker = new HostAlertTracker();
    const early = feed(tracker, "s1", 97, 1, HOST_ALERT_SUSTAINED_SAMPLES - 1);
    expect(early.startedKeys).toEqual([]);
    expect(early.current).toEqual([]);
    const sustained = tracker.update(
      { s1: entry("s1", { stats: stats({ diskUsedPercent: 97 }), sampleCount: 10 }) },
      T
    );
    expect(sustained.started).toEqual([
      { key: "s1", host: "build-box-01", reason: "critical", metric: "disk", value: 97 },
    ]);
  });

  it("counts samples, not view updates", () => {
    const tracker = new HostAlertTracker();
    for (let i = 0; i < 5; i++) {
      const r = tracker.update(
        { s1: entry("s1", { stats: stats({ diskUsedPercent: 97 }), sampleCount: 1 }) },
        T
      );
      expect(r.started).toEqual([]);
    }
  });

  it("alerts at most once per episode and again after a recovery", () => {
    const tracker = new HostAlertTracker();
    feed(tracker, "s1", 97, 1, HOST_ALERT_SUSTAINED_SAMPLES);
    const again = feed(tracker, "s1", 98, 10, 5);
    expect(again.startedKeys).toEqual([]);
    expect(again.current).toHaveLength(1);

    const recovered = tracker.update(
      { s1: entry("s1", { stats: stats({ diskUsedPercent: 50 }), sampleCount: 20 }) },
      T
    );
    expect(recovered.recovered.map((a) => a.key)).toEqual(["s1"]);
    expect(recovered.current).toEqual([]);

    const next = feed(tracker, "s1", 97, 30, HOST_ALERT_SUSTAINED_SAMPLES);
    expect(next.startedKeys).toEqual(["s1"]);
  });

  it("alerts an offline monitor at once", () => {
    const tracker = new HostAlertTracker();
    const r = tracker.update({ s1: entry("s1", { status: "offline" }) }, T);
    expect(r.started).toEqual([{ key: "s1", host: "build-box-01", reason: "offline" }]);
  });

  it("holds frozen numbers and ends a paused or closed monitor silently", () => {
    const tracker = new HostAlertTracker();
    tracker.update({ s1: entry("s1", { status: "offline" }) }, T);
    expect(tracker.update({ s1: entry("s1", { status: "reconnecting" }) }, T).current).toHaveLength(
      1
    );
    const paused = tracker.update({ s1: entry("s1", { paused: true, status: "paused" }) }, T);
    expect(paused.current).toEqual([]);
    expect(paused.recovered).toEqual([]);

    tracker.update({ s2: entry("s2", { status: "offline" }) }, T);
    const closed = tracker.update({}, T);
    expect(closed.current).toEqual([]);
    expect(closed.recovered).toEqual([]);
  });
});

describe("alert wording (#9206)", () => {
  it("names the host and the metric", () => {
    expect(
      hostAttentionText({
        key: "s",
        host: "build-box-01",
        reason: "critical",
        metric: "disk",
        value: 97.4,
      })
    ).toBe("build-box-01: disk 97% full");
    expect(hostAttentionText({ key: "s", host: "db", reason: "offline" })).toBe(
      "db: host monitoring is offline"
    );
    expect(hostAttentionLabel(1)).toBe("1 host needs a look");
    expect(hostAttentionLabel(2)).toBe("2 hosts need a look");
  });
});

describe("alertHostNames (#9342)", () => {
  it("keeps the machine name while it is the only tab on that machine", () => {
    expect(alertHostNames({ s1: entry("s1") })).toEqual({ s1: "build-box-01" });
  });

  it("names two tabs on one machine by user@host", () => {
    const names = alertHostNames({
      s1: entry("s1"),
      s2: entry("s2", { host: "ops@build-box-01" }),
      s3: entry("s3", { host: "deploy@other-box" }),
    });
    expect(names).toEqual({
      s1: "deploy@build-box-01",
      s2: "ops@build-box-01",
      s3: "other-box",
    });
  });

  it("adds the tab title when user@host is shared too", () => {
    const titles: Record<string, string> = { s1: "Logs", s2: "deploy@build-box-01" };
    const names = alertHostNames({ s1: entry("s1"), s2: entry("s2") }, (key) => titles[key]);
    expect(names).toEqual({ s1: "Logs (deploy@build-box-01)", s2: "deploy@build-box-01" });
  });

  it("is what the tracker's alerts say", () => {
    const tracker = new HostAlertTracker();
    const update = tracker.update(
      {
        s1: entry("s1", { status: "offline" }),
        s2: entry("s2", { host: "ops@build-box-01", status: "offline" }),
      },
      T
    );
    expect(update.started.map((a) => a.host)).toEqual(["deploy@build-box-01", "ops@build-box-01"]);
  });
});

describe("hostAttentionSeverity (#9342)", () => {
  it("rates critical usage critical and an offline monitor a warning", () => {
    expect(hostAttentionSeverity({ reason: "critical" })).toBe("critical");
    expect(hostAttentionSeverity({ reason: "offline" })).toBe("warning");
  });
});
