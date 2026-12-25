/**
 * `InlineRenameInput` with a save that answers later (#8803): a new file's or
 * folder's name field waits for the create, and a refusal keeps the field on
 * the typed name with the reason under it, so it can be fixed and tried again.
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
const error = () => container.querySelector('[data-testid="inline-rename-error"]');

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string) {
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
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

describe("InlineRenameInput — a save that answers later (#8803)", () => {
  it("shows a refusal under the field and keeps the typed name", async () => {
    const onConfirm = vi.fn(() => Promise.resolve("Couldn't create folder “x”: permission denied"));
    render(
      <InlineRenameInput
        initialName=""
        ariaLabel="New folder name"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    type("x");
    press("Enter");
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledWith("x");
    expect(input().value).toBe("x");
    expect(error()?.textContent).toContain("permission denied");
    // The field is live again: a second try saves again.
    type("y");
    press("Enter");
    expect(onConfirm).toHaveBeenLastCalledWith("y");
  });

  it("ignores Enter and Escape while the save runs", async () => {
    let settle: (problem: string | null) => void = () => {};
    const onConfirm = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          settle = resolve;
        })
    );
    const onCancel = vi.fn();
    render(
      <InlineRenameInput
        initialName=""
        ariaLabel="New file name"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    type("a.txt");
    press("Enter");
    press("Enter");
    press("Escape");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => settle(null));
    expect(error()).toBeNull();
  });
});
