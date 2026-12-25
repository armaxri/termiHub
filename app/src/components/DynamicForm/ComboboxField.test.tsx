import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SettingsField } from "@/types/schema";
import { DynamicField } from "./DynamicField";
import { settingsSchemaToZod } from "./settingsSchemaToZod";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const shellField: SettingsField = {
  key: "shell",
  label: "Shell",
  fieldType: {
    type: "combobox",
    options: [
      { value: "", label: "Auto", description: "bash when the container has it, else sh" },
      { value: "bash", label: "bash" },
      { value: "sh", label: "sh" },
      { value: "zsh", label: "zsh" },
      { value: "ash", label: "ash" },
    ],
  },
  required: false,
  placeholder: "Auto (bash, else sh)",
};

let container: HTMLDivElement;
let root: Root;

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render(value: unknown, onChange: (v: unknown) => void = vi.fn()): void {
  act(() => {
    root.render(<DynamicField field={shellField} value={value} onChange={onChange} />);
  });
}

function openList(): HTMLElement[] {
  act(() => (q("field-shell-toggle") as HTMLButtonElement).click());
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("DynamicField combobox (#8757)", () => {
  it("renders an editable input with a suggestions toggle named after the field", () => {
    render(undefined);
    const input = q("field-shell") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.placeholder).toBe("Auto (bash, else sh)");
    expect(q("field-shell-toggle")?.getAttribute("aria-label")).toBe("Show suggestions for Shell");
  });

  it("lists the schema's suggestions in order", () => {
    render(undefined);
    const labels = openList().map((o) => o.textContent);
    expect(labels[0]).toContain("Auto");
    expect(labels.slice(1)).toEqual(["bash", "sh", "zsh", "ash"]);
  });

  it("stores a picked suggestion", () => {
    const onChange = vi.fn();
    render(undefined, onChange);
    const zsh = openList().find((o) => o.textContent === "zsh")!;
    act(() => {
      zsh.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      zsh.click();
    });
    expect(onChange).toHaveBeenCalledWith("zsh");
  });

  it("stores nothing when Auto (the empty option) is picked", () => {
    const onChange = vi.fn();
    render("bash", onChange);
    const auto = openList().find((o) => o.textContent?.includes("Auto"))!;
    act(() => {
      auto.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      auto.click();
    });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("keeps a typed value nobody listed", () => {
    const onChange = vi.fn();
    render(undefined, onChange);
    typeInto(q("field-shell") as HTMLInputElement, "/usr/bin/fish");
    expect(onChange).toHaveBeenCalledWith("/usr/bin/fish");
  });

  it("validates like a text field: any string, optional when not required", () => {
    const schema = settingsSchemaToZod({
      groups: [{ key: "g", label: "G", fields: [shellField] }],
    });
    expect(schema.safeParse({ shell: "/usr/bin/fish" }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ shell: 3 }).success).toBe(false);
  });
});
