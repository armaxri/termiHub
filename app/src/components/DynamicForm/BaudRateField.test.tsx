import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SettingsField } from "@/types/schema";
import { DynamicField } from "./DynamicField";

const RATES = ["9600", "74880", "115200", "1500000"];

const baudField: SettingsField = {
  key: "baudRate",
  label: "Baud rate",
  fieldType: { type: "baudRate", options: RATES.map((r) => ({ value: r, label: r })) },
  required: true,
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(value: unknown, onChange: (v: unknown) => void = vi.fn()): void {
  act(() => {
    root.render(<DynamicField field={baudField} value={value} onChange={onChange} />);
  });
}

function openList(): HTMLElement[] {
  const trigger = query("field-baudRate") as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function choose(label: string): void {
  const option = openList().find((o) => o.textContent?.includes(label));
  if (!option) throw new Error(`no option ${label}`);
  act(() => {
    option.focus();
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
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

describe("BaudRateField (#6931)", () => {
  it("lists every schema rate plus Custom…", () => {
    render("115200");
    const labels = openList().map((o) => o.textContent);
    expect(labels).toEqual([...RATES, "Custom…"]);
  });

  it("shows a listed rate in the select, with no custom input", () => {
    render("74880");
    expect(query("field-baudRate")?.getAttribute("data-value")).toBe("74880");
    expect(query("field-baudRate-custom")).toBeNull();
  });

  it("stores a picked rate as its numeric string", () => {
    const onChange = vi.fn();
    render("115200", onChange);
    choose("1500000");
    expect(onChange).toHaveBeenCalledWith("1500000");
  });

  it("opens a stored rate outside the list in custom mode, keeping it", () => {
    render(1843200);
    expect(query("field-baudRate")?.getAttribute("data-value")).toBe("custom");
    const input = query("field-baudRate-custom") as HTMLInputElement;
    expect(input.value).toBe("1843200");
  });

  it("Custom… reveals the number input and a typed rate is stored as a string", () => {
    const onChange = vi.fn();
    render("115200", onChange);
    choose("Custom…");
    const input = query("field-baudRate-custom") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "250000");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("250000");
  });

  it("labels the custom rate input with its unit (#9105)", () => {
    render(1843200);
    const input = query("field-baudRate-custom") as HTMLInputElement;
    const label = query("field-baudRate-custom-label") as HTMLLabelElement;
    expect(label.textContent).toBe("Custom baud rate (bit/s)");
    expect(label.tagName).toBe("LABEL");
    expect(label.htmlFor).toBe(input.id);
  });

  it("shows no required marker: a rate picker with a default always holds one (#9105)", () => {
    act(() => {
      root.render(
        <DynamicField
          field={{ ...baudField, default: "115200" }}
          value="115200"
          onChange={vi.fn()}
        />
      );
    });
    const label = query("field-baudRate-label") as HTMLElement;
    expect(label.querySelector(".settings-form__required")).toBeNull();
  });

  it("a cleared custom input stores an empty value for the required check", () => {
    const onChange = vi.fn();
    render("1843200", onChange);
    const input = query("field-baudRate-custom") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("");
  });
});
