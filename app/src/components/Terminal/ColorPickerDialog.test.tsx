import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ColorPickerDialog } from "./ColorPickerDialog";
import { tooltipOf, withTooltip } from "@/test/tooltip";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(withTooltip(ui));
  });
}

const baseProps = {
  open: true,
  onOpenChange: () => {},
  currentColor: "#3b82f6",
  onColorChange: () => {},
};

describe("ColorPickerDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing when closed", () => {
    render(<ColorPickerDialog {...baseProps} open={false} />);
    expect(document.querySelector('[data-testid="color-picker-apply"]')).toBeNull();
  });

  it("renders through the Modal primitive with preset swatches and hex input", () => {
    render(<ColorPickerDialog {...baseProps} />);
    expect(document.querySelector(".ui-modal")).toBeTruthy();
    expect(document.querySelector('[data-testid="color-picker-swatch-3b82f6"]')).toBeTruthy();
    const hex = document.querySelector(
      '[data-testid="color-picker-hex-input"]'
    ) as HTMLInputElement;
    expect(hex).toBeTruthy();
    expect(hex.classList.contains("ui-input")).toBe(true);
  });

  it("names each swatch by its colour, in the shared tooltip and not a native title (#9861)", () => {
    render(<ColorPickerDialog {...baseProps} />);
    const swatch = document.querySelector('[data-testid="color-picker-swatch-3b82f6"]');
    expect(swatch?.getAttribute("aria-label")).toBe("#3b82f6");
    expect(swatch?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(swatch)).toBe("#3b82f6");
  });

  // #10011: the dialog focuses the first swatch as it opens. Its tooltip must
  // not open on that focus, or it takes the first Escape and the dialog stays.
  it("closes on the first Escape after opening", () => {
    const onOpenChange = vi.fn();
    render(<ColorPickerDialog {...baseProps} open={false} onOpenChange={onOpenChange} />);
    render(<ColorPickerDialog {...baseProps} onOpenChange={onOpenChange} />);
    const first = document.querySelector('[data-testid="color-picker-swatch-ef4444"]');
    expect(document.activeElement).toBe(first);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => {
      first!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Apply fires onColorChange with the selected swatch and closes", () => {
    const onColorChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ColorPickerDialog {...baseProps} onColorChange={onColorChange} onOpenChange={onOpenChange} />
    );

    act(() => {
      (document.querySelector('[data-testid="color-picker-swatch-22c55e"]') as HTMLElement).click();
    });
    act(() => {
      (document.querySelector('[data-testid="color-picker-apply"]') as HTMLElement).click();
    });

    expect(onColorChange).toHaveBeenCalledWith("#22c55e");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Clear fires onColorChange with null and closes", () => {
    const onColorChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ColorPickerDialog {...baseProps} onColorChange={onColorChange} onOpenChange={onOpenChange} />
    );
    act(() => {
      (document.querySelector('[data-testid="color-picker-clear"]') as HTMLElement).click();
    });
    expect(onColorChange).toHaveBeenCalledWith(null);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
