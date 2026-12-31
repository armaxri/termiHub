import { describe, it, expect } from "vitest";
import {
  alignBlockStarts,
  blockSeverity,
  blockSummary,
  buildMetricBlocks,
  formatDuration,
  thresholdGuides,
  thresholdBands,
  labelledGuides,
  scaleMinLabel,
  formatAgo,
  formatBlockStats,
  formatHistorySpan,
  sampleReadout,
  scaleLabel,
  seriesStats,
  hasSamples,
  hasTrend,
  latestValue,
  sampleCount,
  networkMax,
  type MetricBlock,
} from "./monitoringHistoryModel";
import { emptyMonitorHistories, type MonitorHistories } from "@/store/useMonitorHistory";

function histories(overrides: Partial<MonitorHistories>): MonitorHistories {
  return { ...emptyMonitorHistories(), ...overrides };
}

describe("latestValue", () => {
  it("returns the last non-null value", () => {
    expect(latestValue([10, 20, 30])).toBe(30);
    expect(latestValue([10, 20, null])).toBe(20);
    expect(latestValue([null, null])).toBeNull();
    expect(latestValue([])).toBeNull();
  });
});

describe("hasSamples", () => {
  it("is false for empty or all-null series", () => {
    expect(hasSamples([])).toBe(false);
    expect(hasSamples([null, null])).toBe(false);
  });
  it("is true when any real sample exists", () => {
    expect(hasSamples([null, 5])).toBe(true);
  });
});

describe("networkMax", () => {
  it("floors at 1 KiB/s for an idle link", () => {
    expect(networkMax([0, null], [0])).toBe(1024);
  });
  it("uses the shared peak of rx and tx with headroom", () => {
    // tx peak 5000 dominates; 5000 * 1.2 = 6000.
    expect(networkMax([1000, 2000], [5000])).toBe(6000);
  });
});

describe("buildMetricBlocks", () => {
  it("always includes CPU, memory, disk and both network directions", () => {
    const blocks = buildMetricBlocks(emptyMonitorHistories());
    expect(blocks.map((b) => b.key)).toEqual(["cpu", "memory", "disk", "netRx", "netTx"]);
  });

  it("orders swap after disk, as in the status bar (#5628)", () => {
    const blocks = buildMetricBlocks(histories({ disk: [40], swap: [10] }));
    expect(blocks.map((b) => b.key)).toEqual(["cpu", "memory", "disk", "swap", "netRx", "netTx"]);
    expect(blocks.find((b) => b.key === "disk")?.max).toBe(100);
  });

  it("names the disk's filesystem, reading an unknown mount as / (#9209)", () => {
    const label = (mount?: string | null) =>
      buildMetricBlocks(histories({ disk: [40] }), mount).find((b) => b.key === "disk")?.label;
    expect(label("/")).toBe("Disk (/)");
    expect(label("C:\\")).toBe("Disk (C:)");
    expect(label(undefined)).toBe("Disk (/)");
  });

  it("includes swap only when swap has samples", () => {
    const withSwap = buildMetricBlocks(histories({ swap: [10, 20] }));
    expect(withSwap.map((b) => b.key)).toContain("swap");
    const withoutSwap = buildMetricBlocks(histories({ swap: [null, null] }));
    expect(withoutSwap.map((b) => b.key)).not.toContain("swap");
  });

  it("flags hasData per block and shares the network scale", () => {
    const blocks = buildMetricBlocks(histories({ cpu: [50], netRx: [1000], netTx: [5000] }));
    const cpu = blocks.find((b) => b.key === "cpu");
    const mem = blocks.find((b) => b.key === "memory");
    const rx = blocks.find((b) => b.key === "netRx");
    const tx = blocks.find((b) => b.key === "netTx");
    expect(cpu?.hasData).toBe(true);
    expect(mem?.hasData).toBe(false);
    expect(cpu?.max).toBe(100);
    // Shared network ceiling: max(5000*1.2, 1024) = 6000 for both directions.
    expect(rx?.max).toBe(6000);
    expect(tx?.max).toBe(6000);
  });
});

describe("alignBlockStarts (#5840)", () => {
  function block(key: MetricBlock["key"], values: (number | null)[]): MetricBlock {
    return {
      key,
      label: key,
      unit: "percent",
      values,
      min: 0,
      max: 100,
      hasData: hasSamples(values),
    };
  }

  it("starts every sparkline at the latest first sample", () => {
    const aligned = alignBlockStarts([
      block("cpu", [null, 5, 6, 7]),
      block("memory", [40, 41, 42, 43]),
      block("netRx", [null, 1, 2, 3]),
    ]);
    expect(aligned.map((b) => b.values)).toEqual([
      [5, 6, 7],
      [41, 42, 43],
      [1, 2, 3],
    ]);
  });

  it("leaves aligned series and data-less blocks untouched", () => {
    const blocks = [block("memory", [1, 2]), block("disk", [3, 4])];
    expect(alignBlockStarts(blocks)).toBe(blocks);
    const withEmpty = [block("cpu", [null, 2]), block("swap", [null, null])];
    expect(alignBlockStarts(withEmpty).map((b) => b.values)).toEqual([[2], [null, null]]);
  });

  it("never trims more than a priming gap", () => {
    const aligned = alignBlockStarts([
      block("memory", [1, 2, 3, 4, 5, 6]),
      block("disk", [null, null, null, null, 9, 9]),
    ]);
    expect(aligned[0].values).toEqual([3, 4, 5, 6]);
  });
});

describe("sampleCount / hasTrend (#8343)", () => {
  it("counts only real samples", () => {
    expect(sampleCount([])).toBe(0);
    expect(sampleCount([null, 5, null, 0])).toBe(2);
  });

  it("needs two real samples for a line", () => {
    expect(hasTrend([])).toBe(false);
    expect(hasTrend([null, 42])).toBe(false);
    expect(hasTrend([42, null, 43])).toBe(true);
    expect(hasTrend([0, 0])).toBe(true);
  });
});

describe("history span, stats and read-out (#9207)", () => {
  const cpu = (values: (number | null)[]): MetricBlock => ({
    key: "cpu",
    label: "CPU",
    unit: "percent",
    values,
    min: 0,
    max: 100,
    hasData: true,
  });

  it("says the span from samples × interval, following the refresh rate", () => {
    expect(formatHistorySpan(90, 2000)).toBe("Last 3 min · every 2 s");
    expect(formatHistorySpan(90, 1000)).toBe("Last 1 min 30 s · every 1 s");
    expect(formatHistorySpan(90, 10_000)).toBe("Last 15 min · every 10 s");
    expect(formatHistorySpan(20, 2000)).toBe("Last 40 s · every 2 s");
  });

  it("takes peak and average over real samples only", () => {
    expect(seriesStats([20, 92, null, 11])).toEqual({ peak: 92, average: 41 });
    expect(seriesStats([null])).toEqual({ peak: null, average: null });
  });

  it("puts latest, peak and average in the header once there is a line", () => {
    expect(formatBlockStats(cpu([20, 92, null, 11]))).toBe("11% · peak 92% · avg 41%");
    expect(formatBlockStats(cpu([null, 37]))).toBe("37%");
  });

  it("says how long ago a point was", () => {
    expect(formatAgo(0, 2000)).toBe("now");
    expect(formatAgo(20, 2000)).toBe("40 s ago");
    expect(formatAgo(60, 2000)).toBe("2 min ago");
    expect(formatAgo(40, 2000)).toBe("1 min 20 s ago");
  });

  it("reads out a point's value and age, and a gap as no reading", () => {
    expect(sampleReadout(cpu([88, null, 30]), 0, 2000)).toBe("CPU 88% · 4 s ago");
    expect(sampleReadout(cpu([88, null, 30]), 1, 2000)).toBe("CPU no reading · 2 s ago");
  });

  it("labels the top of the scale", () => {
    expect(scaleLabel(cpu([1, 2]))).toBe("100%");
    const rx: MetricBlock = { ...cpu([1, 2]), key: "netRx", unit: "rate", max: 1_258_291 };
    expect(scaleLabel(rx)).toBe("max 1.2 MB/s");
  });

  it("summarises a chart for screen readers", () => {
    expect(blockSummary(cpu([20, 92, null, 11]), 2000)).toBe(
      "CPU over the last 8 s: latest 11%, peak 92%, average 41%."
    );
  });

  it("spells the span and the axis start the same way (#9341)", () => {
    // 45 readings at 2 s: the header and the axis name one duration, one way.
    expect(formatHistorySpan(45, 2000)).toBe("Last 1 min 30 s · every 2 s");
    expect(formatAgo(45, 2000)).toBe("1 min 30 s ago");
  });
});

describe("one duration formatter (#9341)", () => {
  it("says seconds, minutes and hours with spaced units", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(90)).toBe("1 min 30 s");
    expect(formatDuration(180)).toBe("3 min");
    expect(formatDuration(3600)).toBe("1 h");
    expect(formatDuration(3900)).toBe("1 h 5 min");
  });
});

describe("a frozen monitor's history is dated from its last reading (#9341)", () => {
  const cpu = (values: (number | null)[]): MetricBlock => ({
    key: "cpu",
    label: "CPU",
    unit: "percent",
    values,
    min: 0,
    max: 100,
    hasData: true,
  });

  it("never calls the newest reading 'now' once frozen", () => {
    expect(formatAgo(0, 2000, 120_000)).toBe("2 min ago");
    expect(formatAgo(0, 2000, 0)).toBe("1 s ago");
    expect(formatAgo(45, 2000, 120_000)).toBe("3 min 30 s ago");
  });

  it("says when the window ended instead of 'Last'", () => {
    expect(formatHistorySpan(45, 2000, 120_000)).toBe("1 min 30 s ending 2 min ago · every 2 s");
  });

  it("ages the read-out and the summary by the time since the last reading", () => {
    expect(sampleReadout(cpu([88, 30]), 1, 2000, 60_000)).toBe("CPU 30% · 1 min ago");
    expect(blockSummary(cpu([20, 92, null, 11]), 2000, 60_000)).toBe(
      "CPU over 8 s ending 1 min ago: latest 11%, peak 92%, average 41%."
    );
  });
});

describe("severity on the history charts (#9341)", () => {
  const block = (unit: "percent" | "rate", values: (number | null)[]): MetricBlock => ({
    key: unit === "percent" ? "disk" : "netRx",
    label: unit === "percent" ? "Disk" : "Net ↓",
    unit,
    values,
    min: 0,
    max: 100,
    hasData: true,
  });

  it("draws warn and critical guides at the user's thresholds on percent charts", () => {
    expect(thresholdGuides(block("percent", [1]), { warning: 70, critical: 85 })).toEqual([
      { severity: "warning", value: 70 },
      { severity: "critical", value: 85 },
    ]);
  });

  it("draws only the critical guide when both thresholds meet", () => {
    expect(thresholdGuides(block("percent", [1]), { warning: 80, critical: 80 })).toEqual([
      { severity: "critical", value: 80 },
    ]);
  });

  it("shades a band from each threshold up to the next, red to the top (#9937)", () => {
    const guides = thresholdGuides(block("percent", [1]), { warning: 90, critical: 95 });
    expect(thresholdBands(guides, 100)).toEqual([
      { severity: "warning", from: 90, to: 95 },
      { severity: "critical", from: 95, to: 100 },
    ]);
  });

  it("labels both guides only when their labels fit apart (#9937)", () => {
    const close = thresholdGuides(block("percent", [1]), { warning: 90, critical: 95 });
    // 5% of a 64 px chart is about 3 px: one band label, the amber one.
    expect(labelledGuides(close, 0, 100, 64)).toEqual([{ severity: "warning", value: 90 }]);
    const apart = thresholdGuides(block("percent", [1]), { warning: 50, critical: 80 });
    expect(labelledGuides(apart, 0, 100, 64)).toEqual(apart);
  });

  it("labels the bottom of a percent scale 0% and leaves rates unlabelled (#9937)", () => {
    expect(scaleMinLabel(block("percent", [1]))).toBe("0%");
    expect(scaleMinLabel(block("rate", [1]))).toBeNull();
  });

  it("draws no guides on a rate chart", () => {
    expect(thresholdGuides(block("rate", [1]), { warning: 70, critical: 85 })).toEqual([]);
  });

  it("bands the latest reading on the shared scale", () => {
    const t = { warning: 90, critical: 95 };
    expect(blockSeverity(block("percent", [50, 91]), t)).toBe("warning");
    expect(blockSeverity(block("percent", [99, 96, null]), t)).toBe("critical");
    expect(blockSeverity(block("percent", [91, 40]), t)).toBe("normal");
    expect(blockSeverity(block("rate", [99]), t)).toBe("normal");
  });
});
