/**
 * The one resize handle (#10068): its look, its hint on hover and keyboard
 * focus, and the double-click its hint names, for an edge in the app's own
 * layout and for a split divider.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Group, Panel } from "react-resizable-panels";
import { ResizeHandle, resizeHandleHint, type ResizeDoubleClick } from "./ResizeHandle";
import { TooltipProvider } from "./Tooltip";
import type { DragResizeHandleProps } from "@/hooks/useDragResize";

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

function dragProps(onDoubleClick = vi.fn()): DragResizeHandleProps {
  return {
    onMouseDown: vi.fn(),
    onKeyDown: vi.fn(),
    onDoubleClick,
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "vertical",
    "aria-label": "Resize thing",
    "aria-valuenow": 50,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
  };
}

const handle = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

const dblclick = (el: HTMLElement) =>
  act(() => {
    el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });

async function focusHint(el: HTMLElement): Promise<string | null | undefined> {
  await act(async () => el.focus());
  return document.querySelector('[role="tooltip"]')?.textContent;
}

describe("resizeHandleHint", () => {
  it.each([
    ["even-out", "Drag to resize, double-click to even out."],
    ["reset", "Drag to resize, double-click to reset."],
    [
      "toggle-size",
      "Drag to resize, double-click to switch between the default and the largest size.",
    ],
  ] as [ResizeDoubleClick, string][])("names what a double-click does (%s)", (kind, lead) => {
    expect(resizeHandleHint(kind)).toBe(`${lead} When focused, the arrow keys resize it.`);
  });
});

describe("ResizeHandle — an edge driven by useDragResize", () => {
  it("wears the shared look, lit while dragged, with the owner's props", () => {
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <ResizeHandle
            handleProps={dragProps()}
            isResizing
            doubleClick="reset"
            side="right"
            className="extra"
            data-testid="edge"
          />
        </TooltipProvider>
      )
    );
    const el = handle("edge");
    expect(el.className).toBe("resize-handle extra resize-handle--active");
    expect(el.getAttribute("role")).toBe("separator");
    expect(el.getAttribute("aria-label")).toBe("Resize thing");
    expect(el.hasAttribute("title")).toBe(false);
  });

  it("shows its hint on keyboard focus and runs the double-click it names", async () => {
    const onDoubleClick = vi.fn();
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <ResizeHandle
            handleProps={dragProps(onDoubleClick)}
            isResizing={false}
            doubleClick="reset"
            side="right"
            data-testid="edge"
          />
        </TooltipProvider>
      )
    );
    const el = handle("edge");
    expect(el.className).toBe("resize-handle");
    expect(await focusHint(el)).toContain(resizeHandleHint("reset"));
    dblclick(el);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
  });

  it("is no handle while there is nothing to resize", () => {
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <ResizeHandle
            handleProps={null}
            isResizing={false}
            doubleClick="even-out"
            side="top"
            className="spacer"
            data-testid="edge"
          />
        </TooltipProvider>
      )
    );
    const el = handle("edge");
    expect(el.className).toBe("spacer");
    expect(el.hasAttribute("role")).toBe(false);
  });
});

// The library's key handlers are not driven here: with no layout in jsdom they
// throw "Previous layout not found" (#10058). tests/visual/resizeHandles.spec.ts
// presses the keys in the rendered app.
describe("ResizeHandle — a split divider", () => {
  it("wears the shared look, shows its hint on focus and evens out on a double-click", async () => {
    const onEvenOut = vi.fn();
    await act(async () =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <Group orientation="horizontal">
            <Panel id="a">a</Panel>
            <ResizeHandle
              doubleClick="even-out"
              side="right"
              className="split"
              separator={{
                id: "split-handle-b",
                "aria-label": "Resize panels",
                onDoubleClick: onEvenOut,
              }}
            />
            <Panel id="b">b</Panel>
          </Group>
        </TooltipProvider>
      )
    );
    const el = handle("split-handle-b");
    expect(el.classList.contains("resize-handle")).toBe(true);
    expect(el.classList.contains("split")).toBe(true);
    expect(el.getAttribute("role")).toBe("separator");
    expect(el.getAttribute("aria-label")).toBe("Resize panels");
    expect(await focusHint(el)).toContain(resizeHandleHint("even-out"));
    dblclick(el);
    expect(onEvenOut).toHaveBeenCalledTimes(1);
  });
});
