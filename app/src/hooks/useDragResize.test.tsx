/**
 * The shared drag-and-keyboard resize handle behind the sidebar's edge and the
 * Transfers panel's top edge (#10046): one implementation, so both handles
 * drag, step and clamp the same way.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { useDragResize, type DragResizeOptions } from "./useDragResize";

let container: HTMLDivElement;
let root: Root;
let last = 0;

type HarnessProps = Omit<DragResizeOptions, "value" | "onResize"> & { initial: number };

function Harness({ initial, ...options }: HarnessProps) {
  const [value, setValue] = useState(initial);
  const { handleProps, isResizing } = useDragResize({
    ...options,
    value,
    onResize: (next) => {
      last = next;
      setValue(next);
    },
  });
  return <div data-testid="handle" data-resizing={isResizing ? "yes" : "no"} {...handleProps} />;
}

function render(props: HarnessProps): HTMLElement {
  act(() => root.render(<Harness {...props} />));
  return container.querySelector('[data-testid="handle"]') as HTMLElement;
}

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function mouse(target: EventTarget, type: string, clientX: number, clientY: number) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }));
  });
}

const vertical: HarnessProps = {
  axis: "y",
  direction: -1,
  initial: 200,
  min: 100,
  max: 400,
  step: 30,
  label: "Resize panel",
};

beforeEach(() => {
  last = 0;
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

describe("useDragResize (#10046)", () => {
  it("is a focusable separator across the axis it resizes, with its value and bounds", () => {
    const handle = render(vertical);
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("tabindex")).toBe("0");
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.getAttribute("aria-label")).toBe("Resize panel");
    expect(handle.getAttribute("aria-valuenow")).toBe("200");
    expect(handle.getAttribute("aria-valuemin")).toBe("100");
    expect(handle.getAttribute("aria-valuemax")).toBe("400");
  });

  it("a handle resizing along x is a vertical separator", () => {
    const handle = render({ ...vertical, axis: "x", direction: 1 });
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
  });

  it("grows a panel below its handle as the handle is dragged up", () => {
    const handle = render(vertical);
    mouse(handle, "mousedown", 0, 500);
    expect(handle.dataset.resizing).toBe("yes");
    expect(document.body.style.cursor).toBe("row-resize");
    mouse(document, "mousemove", 0, 440);
    expect(last).toBe(260);
    expect(handle.getAttribute("aria-valuenow")).toBe("260");
    mouse(document, "mouseup", 0, 440);
    expect(handle.dataset.resizing).toBe("no");
    expect(document.body.style.cursor).toBe("");
    // Released: later moves change nothing.
    mouse(document, "mousemove", 0, 100);
    expect(last).toBe(260);
  });

  it("stops a drag at the bounds", () => {
    const handle = render(vertical);
    mouse(handle, "mousedown", 0, 500);
    mouse(document, "mousemove", 0, 0);
    expect(last).toBe(400);
    mouse(document, "mousemove", 0, 900);
    expect(last).toBe(100);
    mouse(document, "mouseup", 0, 900);
  });

  it("steps with the arrow keys the way they point, and jumps with Home and End", () => {
    const handle = render(vertical);
    press(handle, "ArrowUp");
    expect(last).toBe(230);
    press(handle, "ArrowDown");
    press(handle, "ArrowDown");
    expect(last).toBe(170);
    press(handle, "End");
    expect(last).toBe(400);
    press(handle, "Home");
    expect(last).toBe(100);
  });

  it("clamps a key step to the bounds and ignores other keys", () => {
    const handle = render({ ...vertical, initial: 390 });
    press(handle, "ArrowUp");
    expect(last).toBe(400);
    last = 0;
    press(handle, "ArrowLeft");
    press(handle, "a");
    expect(last).toBe(0);
  });

  it("hands a double-click to its owner when it asks for one", () => {
    let reset = 0;
    const handle = render({ ...vertical, onDoubleClick: () => reset++ });
    act(() => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(reset).toBe(1);
  });

  // #10050: a share edge (sidebar sections) keeps a percent while its edge
  // follows the pointer: `pxPerUnit` is read when the drag starts.
  it("converts a drag through pxPerUnit when the value is not in px", () => {
    const handle = render({
      axis: "y",
      direction: 1,
      initial: 50,
      min: 5,
      max: 95,
      step: 5,
      label: "Resize sections",
      pxPerUnit: () => 4,
    });
    mouse(handle, "mousedown", 0, 100);
    mouse(document, "mousemove", 0, 140);
    expect(last).toBe(60);
    mouse(document, "mouseup", 0, 140);
  });

  it("does not start a drag while pxPerUnit has no length to measure", () => {
    const handle = render({ ...vertical, pxPerUnit: () => 0 });
    mouse(handle, "mousedown", 0, 500);
    expect(handle.dataset.resizing).toBe("no");
    mouse(document, "mousemove", 0, 400);
    expect(last).toBe(0);
  });

  it("reports a whole aria-valuenow", () => {
    const handle = render({ ...vertical, initial: 200.6 });
    expect(handle.getAttribute("aria-valuenow")).toBe("201");
  });

  it("releases the page when it unmounts mid-drag", () => {
    const handle = render(vertical);
    mouse(handle, "mousedown", 0, 500);
    expect(document.body.style.userSelect).toBe("none");
    act(() => root.render(<div />));
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");
  });
});
