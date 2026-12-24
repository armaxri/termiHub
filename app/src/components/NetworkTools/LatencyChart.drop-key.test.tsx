/**
 * The latency chart's legend explains its dashed drop marker (#8340).
 *
 * A lost ping or a check without a response draws a dashed vertical marker.
 * The legend names it once the chart has a drop, and not before, in the
 * wording of the tool that drew it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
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

function dropKey(): HTMLElement | null {
  return container.querySelector('[data-testid="latency-chart-drop-key"]');
}

describe("LatencyChart drop legend entry", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows no drop entry while every sample has a value", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[10, 11, 12]} intervalMs={1000} />);
    });
    expect(dropKey()).toBeNull();
  });

  it("names a lost reply once the chart has a drop, with the marker's swatch", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[10, null, 12]} intervalMs={1000} />);
    });
    expect(dropKey()?.textContent).toBe("Lost reply");
    expect(dropKey()?.querySelector(".latency-chart__drop-swatch")).not.toBeNull();
  });

  it("uses the caller's wording for the drop", async () => {
    await act(async () => {
      root.render(<LatencyChart points={[null, 40]} intervalMs={30000} dropLabel="No response" />);
    });
    expect(dropKey()?.textContent).toBe("No response");
  });
});
