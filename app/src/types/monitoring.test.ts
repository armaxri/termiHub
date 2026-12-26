/** The Settings ▸ Monitoring "Refresh every" default (#9209). */
import { describe, it, expect } from "vitest";
import { DEFAULT_MONITORING_INTERVAL_MS, resolveMonitoringIntervalMs } from "./monitoring";

describe("resolveMonitoringIntervalMs (#9209)", () => {
  it("is 2 s while unset", () => {
    expect(resolveMonitoringIntervalMs(undefined)).toBe(DEFAULT_MONITORING_INTERVAL_MS);
    expect(resolveMonitoringIntervalMs(Number.NaN)).toBe(DEFAULT_MONITORING_INTERVAL_MS);
  });

  it("keeps a menu option and snaps any other value to the nearest one", () => {
    expect(resolveMonitoringIntervalMs(10000)).toBe(10000);
    expect(resolveMonitoringIntervalMs(4000)).toBe(5000);
    expect(resolveMonitoringIntervalMs(60000)).toBe(10000);
  });
});
