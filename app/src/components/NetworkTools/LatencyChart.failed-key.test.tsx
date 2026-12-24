/**
 * The latency chart marks failed samples that still have a value (#8437).
 *
 * An HTTP check that answered 503 has a response time, so it used to draw like
 * a good point and a down monitor's chart looked healthy. A failed sample now
 * gets the failure octagon, named in the legend, and the per-sample flags never
 * rebuild the chart (they reach the draw hook through a ref).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import uPlot from "uplot";
import { LatencyChart } from "./LatencyChart";

vi.mock("uplot/dist/uPlot.min.css", () => ({}));
vi.mock("uplot", () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      setData: vi.fn(),
      destroy: vi.fn(),
      setSize: vi.fn(),
      setScale: vi.fn(),
      ctx: { canvas: document.createElement("canvas") },
    };
  }),
}));

let container: HTMLDivElement;
let root: Root;

function failedKey(): HTMLElement | null {
  return container.querySelector('[data-testid="latency-chart-failed-key"]');
}

async function render(points: (number | null)[], failed?: boolean[]) {
  await act(async () => {
    root.render(
      <LatencyChart
        points={points}
        failed={failed}
        intervalMs={30000}
        dropLabel="No response"
        failedLabel="Failed check"
      />
    );
  });
}

describe("LatencyChart failed samples", () => {
  beforeEach(() => {
    vi.mocked(uPlot).mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows no failure entry while every sample succeeded", async () => {
    await render([40, 41, 42], [false, false, false]);
    expect(failedKey()).toBeNull();
  });

  it("names failed checks with the failure octagon once one has a value", async () => {
    await render([40, 41, 42, 43], [false, true, true, false]);
    const key = failedKey();
    expect(key?.textContent).toBe("Failed check");
    expect(key?.dataset.count).toBe("2");
    const glyph = key?.querySelector("svg");
    expect(glyph?.classList.contains("lucide-octagon-x")).toBe(true);
    expect(glyph?.classList.contains("ui-meaning-tone--failure")).toBe(true);
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
  });

  it("leaves a failed sample without a value to the drop entry", async () => {
    await render([40, null], [false, true]);
    expect(failedKey()).toBeNull();
    expect(container.querySelector('[data-testid="latency-chart-drop-key"]')?.textContent).toBe(
      "No response"
    );
  });

  it("names both entries when the chart has a failure and a drop", async () => {
    await render([40, 503, null], [false, true, true]);
    expect(failedKey()).not.toBeNull();
    expect(container.querySelector('[data-testid="latency-chart-drop-key"]')).not.toBeNull();
  });

  it("builds the chart once while samples and their failure flags change", async () => {
    await render([40], [false]);
    await render([40, 41], [false, true]);
    await render([40, 41, 42], [false, true, false]);
    expect(uPlot).toHaveBeenCalledTimes(1);
  });
});
