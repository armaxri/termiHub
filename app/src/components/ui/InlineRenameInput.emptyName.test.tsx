/**
 * `InlineRenameInput`'s empty name (#7929): with `emptyName` (an item's
 * automatic name) clearing the field saves that name, on Enter and on blur;
 * without it an empty name is still rejected in place.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { InlineRenameInput } from "./InlineRenameInput";
import { TooltipProvider } from "./Tooltip";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(<TooltipProvider>{ui}</TooltipProvider>));
}

const input = () => container.querySelector<HTMLInputElement>("input")!;

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function enter() {
  act(() => {
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("InlineRenameInput — empty name (#7929)", () => {
  it("saves the automatic name when the field is cleared", () => {
    const onConfirm = vi.fn();
    render(
      <InlineRenameInput
        initialName="mine"
        emptyName="web-01"
        ariaLabel="Rename mine"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    expect(input().placeholder).toBe("web-01");
    type("  ");
    enter();
    expect(onConfirm).toHaveBeenCalledWith("web-01");
  });

  it("saves the automatic name when a cleared field loses focus", () => {
    const onConfirm = vi.fn();
    render(
      <InlineRenameInput
        initialName="mine"
        emptyName="web-01"
        ariaLabel="Rename mine"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    type("");
    act(() => input().blur());
    expect(onConfirm).toHaveBeenCalledWith("web-01");
  });

  it("still rejects an empty name without one", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <InlineRenameInput
        initialName="mine"
        ariaLabel="Rename mine"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    type("");
    enter();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="inline-rename-error"]')).not.toBeNull();
  });
});
