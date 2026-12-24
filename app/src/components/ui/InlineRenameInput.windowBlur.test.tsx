/**
 * `InlineRenameInput` and the window losing focus (#6353): activating another
 * window or app blurs the field while it stays the page's focused element. That
 * is not leaving the field, so the rename goes on; leaving the field inside the
 * page still ends it.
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

const input = () => container.querySelector<HTMLInputElement>("input");

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input()!, value);
    input()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** What a browser does when the window is deactivated: the focused element
 * gets `blur` but stays `document.activeElement`. */
function deactivateWindow() {
  act(() => {
    input()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    input()!.dispatchEvent(new FocusEvent("blur"));
  });
}

/** The window is activated again: focus comes back to the same element. */
function activateWindow() {
  act(() => {
    input()!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    input()!.dispatchEvent(new FocusEvent("focus"));
  });
}

function renderField(onConfirm = vi.fn(), onCancel = vi.fn()) {
  render(
    <InlineRenameInput
      initialName="web-01"
      ariaLabel="Rename web-01"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
  return { onConfirm, onCancel };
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

describe("InlineRenameInput — window focus (#6353)", () => {
  it("keeps renaming an unchanged name when the window loses focus", () => {
    const { onConfirm, onCancel } = renderField();
    expect(document.activeElement).toBe(input());
    deactivateWindow();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(input()).not.toBeNull();
  });

  it("does not save a typed name when the window loses focus", () => {
    const { onConfirm, onCancel } = renderField();
    type("web-02");
    deactivateWindow();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(input()!.value).toBe("web-02");
  });

  it("keeps the caret, not a fresh selection, when the window is activated again", () => {
    renderField();
    expect(input()!.selectionStart).toBe(0);
    expect(input()!.selectionEnd).toBe("web-01".length);
    type("web-02");
    act(() => input()!.setSelectionRange(3, 3));
    deactivateWindow();
    activateWindow();
    expect(input()!.selectionStart).toBe(3);
    expect(input()!.selectionEnd).toBe(3);
  });

  it("still ends the rename when focus leaves the field inside the page", () => {
    const { onCancel } = renderField();
    act(() => input()!.blur());
    expect(onCancel).toHaveBeenCalledWith("blur");
  });

  it("still saves a typed name when focus leaves the field inside the page", () => {
    const { onConfirm } = renderField();
    type("web-02");
    act(() => input()!.blur());
    expect(onConfirm).toHaveBeenCalledWith("web-02");
  });
});
