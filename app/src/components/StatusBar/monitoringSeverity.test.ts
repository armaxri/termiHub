/**
 * Band boundaries for monitoring severity colours — replaces legacy manual item
 * MT-SSH-23 ("high values show warning/critical colors", #3681).
 */
import {
  DEFAULT_SEVERITY_THRESHOLDS,
  formatStatusPercent,
  resolveSeverityThresholds,
  severity,
  severityTone,
  statusStatSeveritySafe,
  validPercent,
} from "./monitoringSeverity";

describe("severity, default scale (MT-SSH-23, #5563, #9205)", () => {
  it.each([
    [0, "normal"],
    [75, "normal"],
    [89.9, "normal"],
    [90, "warning"],
    [94.9, "warning"],
    [95, "critical"],
    [100, "critical"],
  ] as const)("maps %s%% to %s", (value, expected) => {
    expect(severity(value)).toBe(expected);
  });
});

describe("one scale for the chip and the menu (#9205)", () => {
  // The review's live shot: Disk 91% was a red bar beside an amber chip, and
  // Mem 75% an amber bar beside a plain chip.
  const toneOf = { normal: "accent", warning: "warning", critical: "critical" } as const;
  it.each([75, 91, 96, 60, 99.4])("colours %s%% the same in the chip and the bar", (value) => {
    expect(severityTone(value)).toBe(toneOf[statusStatSeveritySafe(value)]);
  });

  it("follows custom thresholds in both", () => {
    const custom = resolveSeverityThresholds({
      monitoringWarnPercent: 60,
      monitoringCriticalPercent: 80,
    });
    expect(custom).toEqual({ warning: 60, critical: 80 });
    expect(statusStatSeveritySafe(65, custom)).toBe("warning");
    expect(severityTone(65, custom)).toBe("warning");
    expect(statusStatSeveritySafe(80, custom)).toBe("critical");
    expect(severityTone(80, custom)).toBe("critical");
    expect(statusStatSeveritySafe(59, custom)).toBe("normal");
  });
});

describe("resolveSeverityThresholds (#9205)", () => {
  it("defaults to amber from 90% and red from 95%", () => {
    expect(resolveSeverityThresholds({})).toEqual(DEFAULT_SEVERITY_THRESHOLDS);
    expect(DEFAULT_SEVERITY_THRESHOLDS).toEqual({ warning: 90, critical: 95 });
  });

  it("never lets red start before amber", () => {
    expect(
      resolveSeverityThresholds({ monitoringWarnPercent: 85, monitoringCriticalPercent: 70 })
    ).toEqual({ warning: 85, critical: 85 });
  });

  it("clamps and rounds stored values", () => {
    expect(
      resolveSeverityThresholds({ monitoringWarnPercent: 0, monitoringCriticalPercent: 140.4 })
    ).toEqual({ warning: 1, critical: 100 });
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
