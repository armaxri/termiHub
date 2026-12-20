import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Progress, progressToneClass, type ProgressTone } from "./Progress";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

describe("Progress", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders a determinate bar with the correct fill width and aria values", () => {
    render(<Progress value={25} max={100} label="Downloading" />);
    const bar = container.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(bar.classList.contains("ui-progress")).toBe(true);
    expect(bar.classList.contains("ui-progress--indeterminate")).toBe(false);
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(bar.getAttribute("aria-label")).toBe("Downloading");

    const fill = bar.querySelector(".ui-progress__fill") as HTMLElement;
    expect(fill.style.width).toBe("25%");
  });

  it("clamps values above max to 100% width", () => {
    render(<Progress value={500} max={100} />);
    const fill = container.querySelector(".ui-progress__fill") as HTMLElement;
    expect(fill.style.width).toBe("100%");
  });

  it("renders indeterminate mode without aria-valuenow and no inline width", () => {
    render(<Progress indeterminate label="Transferring" />);
    const bar = container.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar.classList.contains("ui-progress--indeterminate")).toBe(true);
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.hasAttribute("aria-valuemax")).toBe(false);

    const fill = bar.querySelector(".ui-progress__fill") as HTMLElement;
    expect(fill.style.width).toBe("");
  });

  // #2603: the indeterminate sweep is an essential progress cue. Under
  // `prefers-reduced-motion: reduce` the global backstop would freeze it into a
  // bar stranded mid-sweep. The `motion-essential-spinner` marker opts the fill
  // out into a deliberate static, full-width striped bar (#4039 — no pulse; the
  // row's steady status text carries progress). jsdom cannot compute it, so
  // assert the wiring: the marker is present only in indeterminate mode.
  it("marks the indeterminate fill as essential motion (but not the determinate fill)", () => {
    render(<Progress indeterminate label="Transferring" />);
    const indeterminateFill = container.querySelector(".ui-progress__fill") as HTMLElement;
    expect(indeterminateFill.className).toContain("motion-essential-spinner");

    act(() => root.unmount());
    root = createRoot(container);
    render(<Progress value={40} max={100} label="Downloading" />);
    const determinateFill = container.querySelector(".ui-progress__fill") as HTMLElement;
    expect(determinateFill.className).not.toContain("motion-essential-spinner");
  });

  it("treats max <= 0 as indeterminate", () => {
    render(<Progress value={0} max={0} />);
    const bar = container.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar.classList.contains("ui-progress--indeterminate")).toBe(true);
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  });

  // #8079: the one bar. A meter (monitoring usage, per-core CPU) is the same
  // primitive as a progress bar, with the ARIA `meter` role and a tone.
  it("renders a meter with the meter role, a rounded value and its tone", () => {
    render(<Progress kind="meter" value={11.4} label="Disk usage" tone="warning" />);
    const bar = container.querySelector('[role="meter"]') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    expect(bar.getAttribute("aria-valuenow")).toBe("11");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(bar.getAttribute("aria-label")).toBe("Disk usage");
    expect(bar.className).toContain(progressToneClass("warning"));
    const fill = bar.querySelector(".ui-progress__fill") as HTMLElement;
    expect(fill.style.width).toBe("11.4%");
  });

  it("never draws a meter as indeterminate", () => {
    render(<Progress kind="meter" value={0} indeterminate label="Swap usage" />);
    const bar = container.querySelector('[role="meter"]') as HTMLElement;
    expect(bar.classList.contains("ui-progress--indeterminate")).toBe(false);
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
  });

  it("defaults to the accent tone", () => {
    render(<Progress value={50} />);
    const bar = container.querySelector('[role="progressbar"]') as HTMLElement;
    expect(bar.className).toContain(progressToneClass("accent"));
  });

  it("fills a vertical bar by height, from the bottom", () => {
    render(<Progress kind="meter" orientation="vertical" value={30} label="Core 0" />);
    const bar = container.querySelector('[role="meter"]') as HTMLElement;
    expect(bar.classList.contains("ui-progress--vertical")).toBe(true);
    expect(bar.getAttribute("aria-orientation")).toBe("vertical");
    const fill = bar.querySelector(".ui-progress__fill") as HTMLElement;
    expect(fill.style.height).toBe("30%");
    expect(fill.style.width).toBe("");
  });

  it("passes a test id and a title through to the bar", () => {
    render(<Progress value={5} data-testid="setup-progress" title="5 of 100" />);
    const bar = container.querySelector('[data-testid="setup-progress"]') as HTMLElement;
    expect(bar.getAttribute("role")).toBe("progressbar");
    expect(bar.getAttribute("title")).toBe("5 of 100");
  });

  it("gives each tone its own class", () => {
    const tones: ProgressTone[] = ["accent", "success", "warning", "critical", "neutral"];
    expect(new Set(tones.map(progressToneClass)).size).toBe(tones.length);
  });
});
