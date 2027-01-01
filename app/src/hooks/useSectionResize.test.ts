import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { useSectionResize } from "./useSectionResize";

// A component that renders the hook with a dynamic expandedCount
// and exposes the result via a callback.
function ResizeHarness({
  initialCount,
  onResult,
}: {
  initialCount: number;
  onResult: (r: ReturnType<typeof useSectionResize>) => void;
}) {
  const [count] = useState(initialCount);
  const result = useSectionResize(count);
  onResult(result);
  return null;
}

// A component that allows changing expandedCount from outside
function DynamicResizeHarness({
  onResult,
}: {
  onResult: (r: ReturnType<typeof useSectionResize>, setCount: (n: number) => void) => void;
}) {
  const [count, setCount] = useState(2);
  const result = useSectionResize(count);
  onResult(result, setCount);
  return null;
}

describe("useSectionResize", () => {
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
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  });

  describe("initial state", () => {
    it("initializes flex values to all-ones for the given count", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 3, onResult: (r) => (result = r) })
        );
      });

      expect(result!.flexValues).toEqual([1, 1, 1]);
    });

    it("handles a single section (count=1)", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 1, onResult: (r) => (result = r) })
        );
      });

      expect(result!.flexValues).toEqual([1]);
    });

    it("isResizing starts as false", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      expect(result!.isResizing).toBe(false);
    });
  });

  describe("flex value reset on expandedCount change", () => {
    it("resets to all-ones when expandedCount increases", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;
      let setCount!: (n: number) => void;

      act(() => {
        root.render(
          createElement(DynamicResizeHarness, {
            onResult: (r, sc) => {
              result = r;
              setCount = sc;
            },
          })
        );
      });

      expect(result!.flexValues).toEqual([1, 1]);

      act(() => setCount(4));

      expect(result!.flexValues).toEqual([1, 1, 1, 1]);
    });

    it("resets to all-ones when expandedCount decreases", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;
      let setCount!: (n: number) => void;

      act(() => {
        root.render(
          createElement(DynamicResizeHarness, {
            onResult: (r, sc) => {
              result = r;
              setCount = sc;
            },
          })
        );
      });

      act(() => setCount(1));

      expect(result!.flexValues).toEqual([1]);
    });
  });

  describe("handleProps", () => {
    it("returns the shared handle's onMouseDown for the pair it resizes", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const props = result!.handleProps!;
      expect(typeof props.onMouseDown).toBe("function");
    });
  });

  describe("mouse drag", () => {
    it("sets isResizing to true on mousedown (when sections have height)", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      // Attach real DOM elements to sectionRefs so the drag can read heights
      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", {
        value: () => ({ height: 200 }),
      });
      Object.defineProperty(below, "getBoundingClientRect", {
        value: () => ({ height: 200 }),
      });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      const props = result!.handleProps!;
      act(() => {
        props.onMouseDown({ clientY: 100, preventDefault: vi.fn() } as unknown as React.MouseEvent);
      });

      expect(result!.isResizing).toBe(true);

      // Clean up — fire mouseup to release listeners
      act(() => {
        document.dispatchEvent(new MouseEvent("mouseup"));
      });
    });

    it("adjusts flex values when dragging down", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", {
        value: () => ({ height: 100 }),
      });
      Object.defineProperty(below, "getBoundingClientRect", {
        value: () => ({ height: 100 }),
      });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      const props = result!.handleProps!;
      act(() => {
        props.onMouseDown({ clientY: 100, preventDefault: vi.fn() } as unknown as React.MouseEvent);
      });

      // Drag 50px down: above grows, below shrinks
      act(() => {
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 150 }));
      });

      const [flexAbove, flexBelow] = result!.flexValues;
      expect(flexAbove).toBeGreaterThan(1);
      expect(flexBelow).toBeLessThan(1);
      expect(flexAbove + flexBelow).toBeCloseTo(2, 5);

      act(() => {
        document.dispatchEvent(new MouseEvent("mouseup"));
      });
    });

    it("keeps the edge under the pointer: 50px of a 200px pair is 25% (#10050)", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      Object.defineProperty(below, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      act(() => {
        result!.handleProps!.onMouseDown({
          clientY: 100,
          preventDefault: vi.fn(),
        } as unknown as React.MouseEvent);
      });
      act(() => {
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 150 }));
      });

      const [flexAbove, flexBelow] = result!.flexValues;
      expect(flexAbove).toBeCloseTo(1.5, 5);
      expect(flexBelow).toBeCloseTo(0.5, 5);

      act(() => {
        document.dispatchEvent(new MouseEvent("mouseup"));
      });
    });

    it("does not start a drag before the sections are laid out", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      act(() => {
        result!.handleProps!.onMouseDown({
          clientY: 100,
          preventDefault: vi.fn(),
        } as unknown as React.MouseEvent);
      });
      expect(result!.isResizing).toBe(false);
    });

    it("enforces minimum flex value (MIN_FLEX = 0.1)", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", {
        value: () => ({ height: 100 }),
      });
      Object.defineProperty(below, "getBoundingClientRect", {
        value: () => ({ height: 100 }),
      });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      const props = result!.handleProps!;
      act(() => {
        props.onMouseDown({ clientY: 100, preventDefault: vi.fn() } as unknown as React.MouseEvent);
      });

      // Drag very far down (200px out of 200 total) — should clamp below to MIN_FLEX
      act(() => {
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 500 }));
      });

      const [, flexBelow] = result!.flexValues;
      expect(flexBelow).toBeGreaterThanOrEqual(0.1);

      act(() => {
        document.dispatchEvent(new MouseEvent("mouseup"));
      });
    });

    it("removes document listeners and resets body styles when unmounted mid-drag", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      Object.defineProperty(below, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      // Start a drag — this attaches document listeners and sets body styles.
      act(() => {
        result!.handleProps!.onMouseDown({
          clientY: 100,
          preventDefault: vi.fn(),
        } as unknown as React.MouseEvent);
      });
      expect(document.body.style.cursor).toBe("row-resize");
      expect(document.body.style.userSelect).toBe("none");

      const removeSpy = vi.spyOn(document, "removeEventListener");

      // Unmount WITHOUT firing mouseup — simulates the sidebar being hidden or
      // its section list rebuilt while a resize drag is still in progress.
      act(() => root.unmount());

      // Both document-level drag listeners must be removed on unmount.
      const removed = removeSpy.mock.calls.map((c) => c[0]);
      expect(removed).toContain("mousemove");
      expect(removed).toContain("mouseup");

      // Body styles must not be left stuck app-wide.
      expect(document.body.style.cursor).toBe("");
      expect(document.body.style.userSelect).toBe("");

      // A later mousemove must not reach the (now-unmounted) hook.
      const before = result!.flexValues;
      act(() => {
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 300 }));
      });
      expect(result!.flexValues).toEqual(before);

      removeSpy.mockRestore();
    });

    it("releases listeners and resets isResizing on mouseup", () => {
      let result: ReturnType<typeof useSectionResize> | undefined;

      act(() => {
        root.render(
          createElement(ResizeHarness, { initialCount: 2, onResult: (r) => (result = r) })
        );
      });

      const above = document.createElement("div");
      const below = document.createElement("div");
      Object.defineProperty(above, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      Object.defineProperty(below, "getBoundingClientRect", { value: () => ({ height: 100 }) });
      result!.sectionRefs.current[0] = above;
      result!.sectionRefs.current[1] = below;

      act(() => {
        result!.handleProps!.onMouseDown({
          clientY: 100,
          preventDefault: vi.fn(),
        } as unknown as React.MouseEvent);
      });
      expect(result!.isResizing).toBe(true);

      act(() => {
        document.dispatchEvent(new MouseEvent("mouseup"));
      });

      expect(result!.isResizing).toBe(false);
    });
  });
});
