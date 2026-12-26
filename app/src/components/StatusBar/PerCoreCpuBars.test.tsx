/**
 * Tests for the per-core CPU mini-bars in the monitoring dropdown (#3178).
 *
 * The component renders one bar per core (height = usage, colour = severity) and
 * renders nothing when no per-core data is available (non-Linux SSH remote or an
 * older agent), so hosts without the metric are unaffected.
 */
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { PerCoreCpuBars } from "./PerCoreCpuBars";
import { progressToneClass } from "../ui/Progress";

describe("PerCoreCpuBars (#3178)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(values: number[]) {
    act(() => root.render(withTooltip(React.createElement(PerCoreCpuBars, { values }))));
  }

  it("renders nothing when there is no per-core data", () => {
    render([]);
    expect(container.querySelector('[data-testid="monitoring-per-core"]')).toBeNull();
  });

  it("renders one bar per core with the core count", () => {
    render([10, 55, 95, 0]);
    const block = container.querySelector('[data-testid="monitoring-per-core"]');
    expect(block).not.toBeNull();
    expect(block!.textContent).toContain("4");
    expect(container.querySelectorAll('[data-testid^="monitoring-core-"]').length).toBe(4);
  });

  it("encodes usage as the fill height and clamps out-of-range values", () => {
    render([25, 150, -5]);
    const fills = container.querySelectorAll<HTMLElement>(".ui-progress__fill");
    expect(fills[0].style.height).toBe("25%");
    // Values above 100 / below 0 are clamped into range.
    expect(fills[1].style.height).toBe("100%");
    expect(fills[2].style.height).toBe("0%");
  });

  it("colours each bar by its severity band", () => {
    // The status-bar chips' scale (#9205): amber from 90%, red from 95%.
    render([75, 91, 95]);
    const bars = container.querySelectorAll<HTMLElement>('[role="meter"]');
    expect(bars[0].className).toContain(progressToneClass("accent"));
    expect(bars[1].className).toContain(progressToneClass("warning"));
    expect(bars[2].className).toContain(progressToneClass("critical"));
  });

  it("labels each core with its index and rounded percentage", () => {
    render([42.6]);
    const core = container.querySelector('[data-testid="monitoring-core-0"]');
    expect(tooltipOf(core)).toBe("Core 0: 43%");
  });

  // #8079: each core is the shared bar, a vertical meter with a visible track.
  it("draws each core as the shared vertical meter", () => {
    render([12.4]);
    const bar = container.querySelector<HTMLElement>(
      '[data-testid="monitoring-core-0"] [role="meter"]'
    )!;
    expect(bar.classList.contains("ui-progress")).toBe(true);
    expect(bar.classList.contains("ui-progress--vertical")).toBe(true);
    expect(bar.getAttribute("aria-label")).toBe("Core 0 usage");
    expect(bar.getAttribute("aria-valuenow")).toBe("12");
  });
});
