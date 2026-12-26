/**
 * The host menu's metric rows (#5628) say each value at a glance (#6183,
 * states-3): a percentage is a usage bar filled to it, which reads from the
 * first sample, where a 14 px sparkline drew the same flat rule for 45 % and
 * 89 %. A rate has no fixed range and keeps its line.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import type { MetricBlock } from "./monitoringHistoryModel";
import { progressToneClass } from "../ui/Progress";

vi.mock("./MetricSparkline", () => ({
  MetricSparkline: ({ ariaLabel, frozen }: { ariaLabel: string; frozen?: boolean }) => (
    <div data-testid="sparkline" aria-label={ariaLabel} data-frozen={frozen ? "true" : undefined} />
  ),
}));
// The severity scale comes from Settings ▸ Monitoring (#9205).
const projected = vi.hoisted(() => ({
  view: {} as { monitoringWarnPercent?: number; monitoringCriticalPercent?: number },
}));
vi.mock("@/store/useProjectedSettings", () => ({ useProjectedSettings: () => projected.view }));
const { MonitoringMetricRows } = await import("./MonitoringMetricRows");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  projected.view = {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function block(key: string, unit: MetricBlock["unit"], values: number[]): MetricBlock {
  return {
    key,
    label: key,
    unit,
    values,
    min: 0,
    max: unit === "percent" ? 100 : 1000,
    hasData: true,
  } as MetricBlock;
}

const q = (sel: string) => container.querySelector<HTMLElement>(sel);

describe("MonitoringMetricRows (#6183, states-3)", () => {
  it("draws a percentage as a usage bar filled to its value", () => {
    act(() =>
      root.render(
        <MonitoringMetricRows
          blocks={[block("cpu", "percent", [45]), block("swap", "percent", [10, 92])]}
        />
      )
    );
    const cpu = q('[data-testid="monitoring-metric-cpu"] [role="meter"]')!;
    expect(cpu.getAttribute("aria-valuenow")).toBe("45");
    expect(cpu.getAttribute("aria-label")).toBe("cpu usage");
    // The shared bar (#8079): its track and fill, not a bar of the menu's own.
    expect(cpu.classList.contains("ui-progress")).toBe(true);
    expect(cpu.querySelector<HTMLElement>(".ui-progress__fill")!.style.width).toBe("45%");
    // A high value takes the warning tone the status-bar chip uses too (#9205).
    expect(q('[data-testid="monitoring-metric-swap"] [role="meter"]')!.className).toContain(
      progressToneClass("warning")
    );
    expect(q('[data-testid="monitoring-metric-cpu"] [data-testid="sparkline"]')).toBeNull();
  });

  it("keeps a line for a rate", () => {
    act(() => root.render(<MonitoringMetricRows blocks={[block("netRx", "rate", [1, 5, 3])]} />));
    expect(q('[data-testid="monitoring-metric-netRx"] [data-testid="sparkline"]')).not.toBeNull();
    expect(q('[data-testid="monitoring-metric-netRx"] [role="meter"]')).toBeNull();
  });

  it("dims a rate's line with the bars when the numbers are frozen (#8441)", () => {
    act(() =>
      root.render(
        <MonitoringMetricRows
          blocks={[block("cpu", "percent", [91]), block("netRx", "rate", [1, 5, 3])]}
          frozen
        />
      )
    );
    const line = q('[data-testid="monitoring-metric-netRx"] [data-testid="sparkline"]')!;
    expect(line.getAttribute("data-frozen")).toBe("true");
    expect(q('[data-testid="monitoring-metric-cpu"] [role="meter"]')!.className).toContain(
      progressToneClass("neutral")
    );
    act(() => root.render(<MonitoringMetricRows blocks={[block("netRx", "rate", [1, 5, 3])]} />));
    expect(
      q('[data-testid="monitoring-metric-netRx"] [data-testid="sparkline"]')!.getAttribute(
        "data-frozen"
      )
    ).toBeNull();
  });

  it("states the bars' colour thresholds under them (#6734, #9205)", () => {
    act(() => root.render(<MonitoringMetricRows blocks={[block("cpu", "percent", [45])]} />));
    const legend = q('[data-testid="monitoring-thresholds"]')!;
    // The status-bar chips' scale, so the legend describes the chip too (#9205).
    expect(legend.textContent).toBe("Amber from 90%Red from 95%");
    // The legend's swatches are the bars' own tones.
    expect(legend.querySelector(`.${progressToneClass("warning")}`)).not.toBeNull();
    expect(legend.querySelector(`.${progressToneClass("critical")}`)).not.toBeNull();
    // Its numbers are where the bars actually change colour.
    act(() =>
      root.render(
        <MonitoringMetricRows
          blocks={[
            block("a", "percent", [89]),
            block("b", "percent", [90]),
            block("c", "percent", [95]),
          ]}
        />
      )
    );
    const tone = (key: string) =>
      q(`[data-testid="monitoring-metric-${key}"] [role="meter"]`)!.className;
    expect(tone("a")).toContain("--accent");
    expect(tone("b")).toContain("--warning");
    expect(tone("c")).toContain("--critical");
  });

  it("colours the bars and states the legend from custom thresholds (#9205)", () => {
    projected.view = { monitoringWarnPercent: 60, monitoringCriticalPercent: 80 };
    act(() =>
      root.render(
        <MonitoringMetricRows
          blocks={[
            block("a", "percent", [59]),
            block("b", "percent", [65]),
            block("c", "percent", [80]),
          ]}
        />
      )
    );
    expect(q('[data-testid="monitoring-thresholds"]')!.textContent).toBe(
      "Amber from 60%Red from 80%"
    );
    const tone = (key: string) =>
      q(`[data-testid="monitoring-metric-${key}"] [role="meter"]`)!.className;
    expect(tone("a")).toContain("--accent");
    expect(tone("b")).toContain("--warning");
    expect(tone("c")).toContain("--critical");
  });

  it("has no threshold legend without a bar", () => {
    act(() => root.render(<MonitoringMetricRows blocks={[block("netRx", "rate", [1, 5, 3])]} />));
    expect(q('[data-testid="monitoring-thresholds"]')).toBeNull();
  });

  it("keeps each value beside its bar, not across the menu (#6734)", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "StatusBar.css"),
      "utf8"
    );
    const rule = /\.monitoring-menu__metrics\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    // No stretching column pushes the value to the menu's far edge.
    expect(rule).not.toMatch(/1fr/);
    expect(rule).toMatch(/justify-content:\s*start/);
  });
});
