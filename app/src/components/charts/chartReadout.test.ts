/**
 * The one way a metric-over-time chart states its numbers (#10074): the
 * header's "latest · peak · avg" and the hover read-out "label value · when".
 * View history and the Ping / HTTP monitor charts both use it.
 */
import { describe, it, expect } from "vitest";
import { formatPointReadout, formatSeriesStats, NO_READING } from "./chartReadout";

const ms = (v: number) => `${v}ms`;

describe("formatSeriesStats (#10074)", () => {
  it("says latest, peak and average once there is a line", () => {
    expect(formatSeriesStats([20, 92, null, 11], (v) => `${v.toFixed(0)}%`)).toBe(
      "11% · peak 92% · avg 41%"
    );
  });

  it("says only the latest value while there is a single reading", () => {
    expect(formatSeriesStats([null, 37], ms)).toBe("37ms");
  });

  it("skips gaps for the latest value", () => {
    expect(formatSeriesStats([10, 14, null], ms)).toBe("14ms · peak 14ms · avg 12ms");
  });

  it("says a dash when there is no reading at all", () => {
    expect(formatSeriesStats([null, null], ms)).toBe("—");
  });
});

describe("formatPointReadout (#10074)", () => {
  it("names the series, its value and when", () => {
    expect(formatPointReadout("CPU", "92%", "28 s ago")).toBe("CPU 92% · 28 s ago");
  });

  it("says no reading for a gap", () => {
    expect(formatPointReadout("Latency", null, "4 s")).toBe(`Latency ${NO_READING} · 4 s`);
  });
});
