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
});
