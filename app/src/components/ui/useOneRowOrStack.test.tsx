import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { installResizeObserverMock } from "@/test/resizeObserver";
import { buttonsFitOneRow, useOneRowOrStack } from "./useOneRowOrStack";

describe("buttonsFitOneRow (#9863, #10104)", () => {
  it("adds the gaps between the buttons to their widths", () => {
    expect(buttonsFitOneRow([100, 100], 8, 208)).toBe(true);
    expect(buttonsFitOneRow([100, 100], 8, 207)).toBe(false);
  });

  it("fits while nothing is laid out yet", () => {
    expect(buttonsFitOneRow([500], 8, 0)).toBe(true);
  });
});

/** A group of three buttons laid out by the hook. */
function Group({ label }: { label: string }) {
  const [ref, stacked] = useOneRowOrStack(label);
  return (
    <div>
      <div ref={ref} data-testid="group" data-stacked={stacked ? "" : undefined}>
        <button>{label} one</button>
        <button>{label} two</button>
        <button>{label} three</button>
      </div>
    </div>
  );
}

describe("useOneRowOrStack (#10104)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  const group = () => container!.querySelector<HTMLElement>('[data-testid="group"]')!;
  const setWidths = (width: number) => {
    for (const button of Array.from(group().querySelectorAll("button"))) {
      Object.defineProperty(button, "offsetWidth", { configurable: true, value: width });
    }
  };

  it("stacks the whole group when the row does not fit, and goes back when it does", () => {
    const ro = installResizeObserverMock();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root!.render(<Group label="Import" />));
      setWidths(150);
      ro.resize(300);
      expect(group().hasAttribute("data-stacked")).toBe(true);
      ro.resize(460);
      expect(group().hasAttribute("data-stacked")).toBe(false);
    } finally {
      ro.restore();
    }
  });

  it("judges a stretched column by the widths its row measured", () => {
    const ro = installResizeObserverMock();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root!.render(<Group label="Import" />));
      setWidths(150);
      ro.resize(300);
      expect(group().hasAttribute("data-stacked")).toBe(true);
      // Stacked, the column stretches every button to the widest one's width.
      setWidths(300);
      ro.resize(460);
      expect(group().hasAttribute("data-stacked")).toBe(false);
    } finally {
      ro.restore();
    }
  });
});
