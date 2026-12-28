import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { IconPickerDialog } from "./IconPickerDialog";
import { tooltipOf } from "@/test/tooltip";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const baseProps = {
  open: true,
  onOpenChange: () => {},
  currentIcon: undefined,
  onIconChange: () => {},
};

describe("IconPickerDialog", () => {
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
    render(<IconPickerDialog {...baseProps} open={false} />);
    expect(document.querySelector('[data-testid="icon-picker-search"]')).toBeNull();
  });

  it("renders through the Modal primitive with a token'd search Input and grid", () => {
    render(<IconPickerDialog {...baseProps} />);
    expect(document.querySelector(".ui-modal")).toBeTruthy();
    const search = document.querySelector('[data-testid="icon-picker-search"]') as HTMLInputElement;
    expect(search).toBeTruthy();
    expect(search.classList.contains("ui-input")).toBe(true);
    expect(document.querySelector('[data-testid="icon-picker-grid"]')).toBeTruthy();
  });

  it("names each icon cell in the shared tooltip, never a native title (#9896)", () => {
    render(<IconPickerDialog {...baseProps} />);
    const cell = document.querySelector('[data-testid^="icon-picker-cell-"]');
    expect(cell).not.toBeNull();
    expect(document.querySelector('[data-testid="icon-picker-grid"] [title]')).toBeNull();
    const name = cell?.getAttribute("aria-label");
    expect(name).toBeTruthy();
    expect(tooltipOf(cell)).toBe(name);
  });

  it("Apply fires onIconChange with the selected icon and closes", () => {
    const onIconChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <IconPickerDialog
        {...baseProps}
        currentIcon="server"
        onIconChange={onIconChange}
        onOpenChange={onOpenChange}
      />
    );
    act(() => {
      (document.querySelector('[data-testid="icon-picker-apply"]') as HTMLElement).click();
    });
    expect(onIconChange).toHaveBeenCalledWith("server");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Clear fires onIconChange with null and closes", () => {
    const onIconChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <IconPickerDialog
        {...baseProps}
        currentIcon="server"
        onIconChange={onIconChange}
        onOpenChange={onOpenChange}
      />
    );
    act(() => {
      (document.querySelector('[data-testid="icon-picker-clear"]') as HTMLElement).click();
    });
    expect(onIconChange).toHaveBeenCalledWith(null);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Escape clears the search first and closes the dialog only once it is empty (#9684)", () => {
    function Harness() {
      const [open, setOpen] = React.useState(true);
      return <IconPickerDialog {...baseProps} open={open} onOpenChange={setOpen} />;
    }
    render(<Harness />);
    const search = () =>
      document.querySelector('[data-testid="icon-picker-search"]') as HTMLInputElement | null;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(search()!, "server");
      search()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(search()!.value).toBe("server");
    const escape = () =>
      act(() => {
        search()!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
      });

    escape();
    expect(search()).not.toBeNull();
    expect(search()!.value).toBe("");

    escape();
    expect(search()).toBeNull();
  });
});
