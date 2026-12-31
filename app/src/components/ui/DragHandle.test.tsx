import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DragHandle } from "./DragHandle";
import { reorderKeyShortcuts } from "@/hooks/useListReorder";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

function handle(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="handle"]')!;
}

function keyDown(el: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods })
    );
  });
}

const DRAG = {
  attributes: {
    role: "button",
    tabIndex: 0,
    "aria-disabled": false,
    "aria-pressed": undefined,
    "aria-roledescription": "sortable",
    "aria-describedby": "dnd-hint",
  },
  listeners: undefined,
};

describe("DragHandle (#9961)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is a labelled grip button with the shared class and a hidden glyph", () => {
    render(<DragHandle label="Move api" drag={DRAG} onMove={() => {}} testId="handle" />);
    const el = handle();
    expect(el.tagName).toBe("BUTTON");
    expect(el.getAttribute("type")).toBe("button");
    expect(el.className).toBe("ui-drag-handle");
    expect(el.getAttribute("aria-label")).toBe("Move api");
    const svg = el.querySelector("svg")!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the row's drag attributes, so its drag hint is announced", () => {
    render(<DragHandle label="Move api" drag={DRAG} onMove={() => {}} testId="handle" />);
    const el = handle();
    expect(el.getAttribute("aria-describedby")).toBe("dnd-hint");
    expect(el.getAttribute("aria-roledescription")).toBe("sortable");
  });

  it("names the shared move keys by default, or the keys it is given", () => {
    render(<DragHandle label="Move api" drag={DRAG} onMove={() => {}} testId="handle" />);
    expect(handle().getAttribute("aria-keyshortcuts")).toBe(reorderKeyShortcuts());
    render(
      <DragHandle
        label="Move api"
        drag={DRAG}
        onMove={() => {}}
        ariaKeyShortcuts="Control+Shift+ArrowUp Delete"
        testId="handle"
      />
    );
    expect(handle().getAttribute("aria-keyshortcuts")).toBe("Control+Shift+ArrowUp Delete");
  });

  it("moves with the shared chord and swallows it", () => {
    const onMove = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <DragHandle label="Move api" drag={DRAG} onMove={onMove} testId="handle" />
      </div>
    );
    keyDown(handle(), "ArrowDown", { ctrlKey: true, shiftKey: true });
    keyDown(handle(), "ArrowUp", { metaKey: true, shiftKey: true });
    expect(onMove.mock.calls).toEqual([[1], [-1]]);
    expect(outer).not.toHaveBeenCalled();
  });

  it("passes other keys to its own handler, then to the drag listeners", () => {
    const onMove = vi.fn();
    const onKeyDown = vi.fn();
    const dragKey = vi.fn();
    render(
      <DragHandle
        label="Move api"
        drag={{ ...DRAG, listeners: { onKeyDown: dragKey } }}
        onMove={onMove}
        onKeyDown={onKeyDown}
        testId="handle"
      />
    );
    keyDown(handle(), "ArrowDown");
    keyDown(handle(), " ");
    expect(onMove).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledTimes(2);
    expect(dragKey).toHaveBeenCalledTimes(2);
  });

  it("leaves a key its own handler took away from the drag listeners", () => {
    const dragKey = vi.fn();
    render(
      <DragHandle
        label="Move api"
        drag={{ ...DRAG, listeners: { onKeyDown: dragKey } }}
        onMove={() => {}}
        onKeyDown={(e) => e.preventDefault()}
        testId="handle"
      />
    );
    keyDown(handle(), "Delete");
    expect(dragKey).not.toHaveBeenCalled();
  });
});
