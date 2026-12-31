import { describe, it, expect } from "vitest";
import { buildSparklineData, isLoneSample, thresholdToneStops } from "./metricSparklineData";

describe("buildSparklineData", () => {
  it("produces N points from N samples, indexed by position", () => {
    const { data } = buildSparklineData([5, 10, 15, 20]);
    expect(data[0]).toEqual([0, 1, 2, 3]);
    expect(data[1]).toEqual([5, 10, 15, 20]);
    expect(data[0]).toHaveLength(4);
    expect(data[1]).toHaveLength(4);
  });

  it("preserves nulls as gaps", () => {
    const { data } = buildSparklineData([5, null, 15]);
    expect(data[1]).toEqual([5, null, 15]);
  });

  it("returns empty arrays for empty input", () => {
    const { data } = buildSparklineData([]);
    expect(data[0]).toEqual([]);
    expect(data[1]).toEqual([]);
  });

  it("does not mutate the input series", () => {
    const input: (number | null)[] = [1, 2, 3];
    buildSparklineData(input);
    expect(input).toEqual([1, 2, 3]);
  });
});

describe("isLoneSample (#8343)", () => {
  it("is true for exactly one real sample", () => {
    expect(isLoneSample([42])).toBe(true);
    expect(isLoneSample([null, 0, null])).toBe(true);
  });

  it("is false for none or several", () => {
    expect(isLoneSample([])).toBe(false);
    expect(isLoneSample([null, null])).toBe(false);
    expect(isLoneSample([1, 2])).toBe(false);
  });
});

describe("thresholdToneStops (#9937)", () => {
  it("cuts the line's tone hard at the warn and critical thresholds, top down", () => {
    expect(thresholdToneStops(0, 100, { warning: 90, critical: 95 })).toEqual([
      { offset: 0, tone: "critical" },
      { offset: 0.05, tone: "critical" },
      { offset: 0.05, tone: "warning" },
      { offset: 0.1, tone: "warning" },
      { offset: 0.1, tone: "normal" },
      { offset: 1, tone: "normal" },
    ]);
  });

  it("goes straight from normal to critical when both thresholds meet", () => {
    expect(thresholdToneStops(0, 100, { warning: 80, critical: 80 })).toEqual([
      { offset: 0, tone: "critical" },
      { offset: 0.2, tone: "critical" },
      { offset: 0.2, tone: "normal" },
      { offset: 1, tone: "normal" },
    ]);
  });

  it("clamps thresholds outside the scale into it", () => {
    const stops = thresholdToneStops(0, 50, { warning: 40, critical: 120 });
    expect(stops.every((s) => s.offset >= 0 && s.offset <= 1)).toBe(true);
    expect(stops[0]).toEqual({ offset: 0, tone: "critical" });
    expect(stops[stops.length - 1]).toEqual({ offset: 1, tone: "normal" });
  });
});
