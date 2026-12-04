/**
 * Band boundaries for monitoring severity colours — replaces legacy manual item
 * MT-SSH-23 ("high values show warning/critical colors", #3681).
 */
import { describe, it, expect } from "vitest";
import {
  formatStatusPercent,
  severityLevel,
  statusStatSeverity,
  statusStatSeveritySafe,
  validPercent,
} from "./monitoringSeverity";

describe("severityLevel (MT-SSH-23)", () => {
  it.each([
    [0, "normal"],
    [69.9, "normal"],
    [70, "warning"],
    [89.9, "warning"],
    [90, "critical"],
    [100, "critical"],
  ] as const)("maps %s%% to %s", (value, expected) => {
    expect(severityLevel(value)).toBe(expected);
  });
});

describe("statusStatSeverity (#5563)", () => {
  it.each([
    [0, "normal"],
    [78, "normal"],
    [89.9, "normal"],
    [90, "warning"],
    [94.9, "warning"],
    [95, "critical"],
    [100, "critical"],
  ] as const)("maps %s%% to %s", (value, expected) => {
    expect(statusStatSeverity(value)).toBe(expected);
  });
});

describe("status-bar stat colours (#5563)", () => {
  it("paints normal stats in the inherited muted status-bar colour", async () => {
    const { readFileSync } = await import("fs");
    const { join, dirname } = await import("path");
    const { fileURLToPath } = await import("url");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "StatusBar.css"),
      "utf8"
    );
    const rule = css.slice(css.indexOf(".monitoring-status__stat--normal {"));
    expect(rule.slice(0, rule.indexOf("}"))).toMatch(/color:\s*inherit;/);
  });
});

describe("invalid percentages (#6391)", () => {
  it.each([
    [42, 42],
    [0, 0],
    [100, 100],
    [100.0000001, 100],
    [-0.1, 0],
  ] as const)("keeps %s as %s", (value, expected) => {
    expect(validPercent(value)).toBe(expected);
  });

  it.each([26552424, 101, -5, Number.NaN, Number.POSITIVE_INFINITY])("rejects %s", (value) => {
    expect(validPercent(value)).toBeNull();
    expect(formatStatusPercent(value)).toBe("—");
    expect(statusStatSeveritySafe(value)).toBe("normal");
  });

  it("formats a valid percentage and keeps its severity", () => {
    expect(formatStatusPercent(74.6)).toBe("75%");
    expect(statusStatSeveritySafe(96)).toBe("critical");
  });
});
