/**
 * Component test for the monitoring history panel: it renders a
 * chart per metric once samples exist, and a loading empty-state when the window
 * is still empty. uPlot is mocked so the assertions are about which blocks
 * render, not canvas output.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MonitoringHistoryPanel, singleReadingNote } from "./MonitoringHistoryPanel";
import { emptyMonitorHistories, type MonitorHistories } from "@/store/useMonitorHistory";
import { installClock } from "@/utils/clock";

vi.mock("uplot/dist/uPlot.min.css", () => ({}));
vi.mock("uplot", () => ({
  default: vi.fn().mockImplementation(function (this: unknown) {
    return { setData: vi.fn(), destroy: vi.fn(), setSize: vi.fn() };
  }),
}));

let container: HTMLDivElement;
let root: Root;

function histories(overrides: Partial<MonitorHistories>): MonitorHistories {
  return { ...emptyMonitorHistories(), ...overrides };
}

describe("MonitoringHistoryPanel", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows a loading empty-state when there are no samples", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={emptyMonitorHistories()}
        />
      );
    });
    expect(document.querySelector('[data-testid="monitoring-history-empty"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="monitoring-history-cpu"]')).toBeNull();
  });

  it("renders a chart block per metric once samples exist", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={histories({ cpu: [10, 20, 30], memory: [40, 45, 50], netRx: [0, 1000, 2000] })}
        />
      );
    });
    expect(document.querySelector('[data-testid="monitoring-history-empty"]')).toBeNull();
    expect(document.querySelector('[data-testid="monitoring-history-cpu"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="monitoring-history-memory"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="monitoring-history-netRx"]')).not.toBeNull();
    // Swap has no samples here, so its block is omitted.
    expect(document.querySelector('[data-testid="monitoring-history-swap"]')).toBeNull();
  });

  it("says a metric with one reading has no line yet, instead of a blank chart (#8343)", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={histories({ cpu: [null, 42], memory: [40, 45] })}
        />
      );
    });
    const single = document.querySelector('[data-testid="monitoring-history-cpu-single"]');
    expect(single?.querySelector(".monitoring-history__dot")).not.toBeNull();
    // The note is said once, above the list, pointing at the dot (#8441).
    const notes = document.querySelectorAll('[data-testid="monitoring-history-single-note"]');
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toBe(singleReadingNote(false));
    const cpu = document.querySelector('[data-testid="monitoring-history-cpu"]');
    expect(cpu?.textContent).toContain("42%");
    expect(cpu?.querySelector(".metric-sparkline")).toBeNull();
    // Two readings draw the line.
    const memory = document.querySelector('[data-testid="monitoring-history-memory"]');
    expect(memory?.querySelector(".metric-sparkline")).not.toBeNull();
    expect(document.querySelector('[data-testid="monitoring-history-memory-single"]')).toBeNull();
  });

  it("says the one-reading note once when every metric has one reading (#8441)", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={histories({ cpu: [null, 42], memory: [null, 40] })}
        />
      );
    });
    const notes = document.querySelectorAll('[data-testid="monitoring-history-single-note"]');
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toBe("One reading so far. The charts start with the next one.");
    // Each metric keeps its dot and value, without repeating the sentence.
    for (const key of ["cpu", "memory"]) {
      const single = document.querySelector(`[data-testid="monitoring-history-${key}-single"]`)!;
      expect(single.querySelector(".monitoring-history__dot")).not.toBeNull();
      expect(single.textContent).toBe("");
    }
    expect(document.querySelector('[data-testid="monitoring-history-cpu"]')?.textContent).toContain(
      "42%"
    );
    expect(document.body.textContent?.match(/One reading so far/g)).toHaveLength(1);
  });

  it("shows no one-reading note once every metric has a line (#8441)", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={histories({ cpu: [41, 42], memory: [40, 45] })}
        />
      );
    });
    expect(document.querySelector('[data-testid="monitoring-history-single-note"]')).toBeNull();
  });

  it("includes a swap block when swap has history", async () => {
    await act(async () => {
      root.render(
        <MonitoringHistoryPanel
          open
          onOpenChange={() => {}}
          host="example"
          histories={histories({ cpu: [10], swap: [5, 6] })}
        />
      );
    });
    expect(document.querySelector('[data-testid="monitoring-history-swap"]')).not.toBeNull();
  });

  describe("span, scale, peak and read-out (#9207)", () => {
    const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);

    async function renderPanel(intervalMs: number, h: Partial<MonitorHistories>) {
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories(h)}
            intervalMs={intervalMs}
          />
        );
      });
    }

    const ninety = (v: number) => Array.from({ length: 90 }, () => v);

    it("states the span, and it follows the refresh rate", async () => {
      await renderPanel(2000, { cpu: ninety(10) });
      expect(q("monitoring-history-span")?.textContent).toBe("Last 3 min · every 2 s");
      await renderPanel(10_000, { cpu: ninety(10) });
      expect(q("monitoring-history-span")?.textContent).toBe("Last 15 min · every 10 s");
    });

    it("shows peak and average next to the latest value", async () => {
      await renderPanel(2000, { cpu: [20, 92, null, 11] });
      const header = q("monitoring-history-cpu")?.querySelector(".monitoring-history__value");
      expect(header?.textContent).toBe("11% · peak 92% · avg 41%");
    });

    it("labels the top of each scale: 100% for percent, the max for rates", async () => {
      await renderPanel(2000, { cpu: [10, 20], netRx: [0, 1000], netTx: [0, 100] });
      expect(q("monitoring-history-cpu-scale")?.textContent).toBe("100%");
      expect(q("monitoring-history-netRx-scale")?.textContent).toBe("max 1.2 KB/s");
    });

    it("reads out a point's value and age from the keyboard", async () => {
      await renderPanel(2000, { cpu: [88, 40, 30] });
      const chart = q("monitoring-history-cpu-chart") as HTMLElement;
      expect(chart.getAttribute("role")).toBe("slider");
      expect(chart.tabIndex).toBe(0);
      const press = (key: string) =>
        act(() => {
          chart.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        });
      await press("ArrowLeft");
      expect(q("monitoring-history-cpu-readout")?.textContent).toBe("CPU 30% · now");
      await press("Home");
      expect(q("monitoring-history-cpu-readout")?.textContent).toBe("CPU 88% · 4 s ago");
      expect(chart.getAttribute("aria-valuetext")).toBe("CPU 88% · 4 s ago");
      await press("Escape");
      expect(q("monitoring-history-cpu-readout")?.textContent).toBe("");
    });

    it("reads out the point under the pointer", async () => {
      await renderPanel(2000, { cpu: [88, 40, 30] });
      const chart = q("monitoring-history-cpu-chart") as HTMLElement;
      chart.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 104, height: 64, right: 104, bottom: 64 }) as DOMRect;
      await act(() => {
        chart.dispatchEvent(
          new MouseEvent("pointermove", { clientX: 2, clientY: 10, bubbles: true })
        );
      });
      expect(q("monitoring-history-cpu-readout")?.textContent).toBe("CPU 88% · 4 s ago");
    });

    it("gives screen readers a text summary of each chart", async () => {
      await renderPanel(2000, { cpu: [20, 92, null, 11] });
      const summary = q("monitoring-history-cpu-summary");
      expect(summary?.textContent).toBe(
        "CPU over the last 8 s: latest 11%, peak 92%, average 41%."
      );
      expect(summary?.className).toBe("sr-only");
      const chart = q("monitoring-history-cpu-chart");
      expect(chart?.getAttribute("aria-describedby")).toBe(summary?.id);
    });
  });

  describe("severity and frozen state (#9341)", () => {
    const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
    let restoreClock: () => void = () => {};

    afterEach(() => restoreClock());

    it("draws warn and critical guides at custom thresholds on percent charts only", async () => {
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ disk: [60, 61], netRx: [0, 1000], netTx: [0, 10] })}
            thresholds={{ warning: 60, critical: 85 }}
          />
        );
      });
      const warn = q("monitoring-history-disk-guide-warning") as HTMLElement;
      const crit = q("monitoring-history-disk-guide-critical") as HTMLElement;
      expect(warn.getAttribute("data-value")).toBe("60");
      expect(crit.getAttribute("data-value")).toBe("85");
      expect(warn.className).toContain("ui-progress--warning");
      expect(crit.className).toContain("ui-progress--critical");
      // 25% apart: both labels fit, beside the plot rather than over the line (#9937).
      expect(q("monitoring-history-disk-guide-label-warning")?.textContent).toBe("60%");
      expect(q("monitoring-history-disk-guide-label-critical")?.textContent).toBe("85%");
      expect(q("monitoring-history-netRx-guide-warning")).toBeNull();
      // The legend names the same scale, under the span.
      expect(q("monitoring-thresholds")?.textContent).toBe("Amber from 60%Red from 85%");
    });

    it("labels close default thresholds once, and the axis 0% and 100% (#9937)", async () => {
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ disk: [90, 97] })}
          />
        );
      });
      expect(q("monitoring-history-disk-guide-label-warning")?.textContent).toBe("90%");
      expect(q("monitoring-history-disk-guide-label-critical")).toBeNull();
      expect(q("monitoring-history-disk-guide-critical")).not.toBeNull();
      expect(q("monitoring-history-disk-scale")?.textContent).toBe("100%");
      expect(q("monitoring-history-disk-scale-min")?.textContent).toBe("0%");
    });

    it("tints the latest value with the bars' severity tone", async () => {
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ cpu: [10, 20], memory: [50, 91], disk: [90, 96] })}
          />
        );
      });
      expect(q("monitoring-history-cpu-value")?.className).not.toContain("ui-progress--");
      expect(q("monitoring-history-memory-value")?.className).toContain("ui-progress--warning");
      expect(q("monitoring-history-disk-value")?.className).toContain("ui-progress--critical");
    });

    it("shows a paused monitor as frozen, dated from its last reading, never 'now'", async () => {
      restoreClock = installClock({ now: () => 1_000_000 });
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ cpu: [10, 20, 30], disk: [90, 91, 92] })}
            intervalMs={2000}
            state="paused"
            lastSampleAt={1_000_000 - 120_000}
          />
        );
      });
      const line = q("monitoring-history-state");
      expect(line?.getAttribute("data-state")).toBe("paused");
      expect(line?.textContent).toContain("Paused");
      expect(line?.textContent).toContain("numbers frozen at the last reading");
      expect(q("monitoring-history-span")?.textContent).toBe("6 s ending 2 min ago · every 2 s");
      expect(q("monitoring-history-cpu-axis-end")?.textContent).toBe("2 min ago");
      expect(document.body.textContent).not.toMatch(/\bnow\b/);
      for (const spark of document.querySelectorAll(".metric-sparkline")) {
        expect(spark.getAttribute("data-frozen")).toBe("true");
      }
      // Frozen numbers drop the severity tone and the legend, like the menu.
      expect(q("monitoring-history-disk-value")?.className).not.toContain("ui-progress--warning");
      expect(q("monitoring-history-disk-value")?.className).toContain(
        "monitoring-history__value--frozen"
      );
      expect(q("monitoring-thresholds")).toBeNull();
    });

    it("shows a stale monitor's state line with the menu's words", async () => {
      restoreClock = installClock({ now: () => 500_000 });
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ cpu: [10, 20] })}
            state="stale"
            reason="transport"
            lastSampleAt={500_000 - 30_000}
          />
        );
      });
      expect(q("monitoring-history-state")?.textContent).toContain("Stale · no new readings");
      expect(q("monitoring-history-cpu-axis-end")?.textContent).toBe("30 s ago");
    });

    it("keeps 'now' and the live tone while live", async () => {
      await act(async () => {
        root.render(
          <MonitoringHistoryPanel
            open
            onOpenChange={() => {}}
            host="example"
            histories={histories({ cpu: [10, 20] })}
            lastSampleAt={123}
          />
        );
      });
      expect(q("monitoring-history-state")).toBeNull();
      expect(q("monitoring-history-cpu-axis-end")?.textContent).toBe("now");
      expect(document.querySelector(".metric-sparkline")?.getAttribute("data-frozen")).toBeNull();
    });
  });
});
