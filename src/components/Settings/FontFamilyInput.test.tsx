import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FontFamilyInput, DEFAULT_FONT_OPTION } from "./FontFamilyInput";

let container: HTMLDivElement;
let root: Root;

const FONTS = ["Fira Code", "Menlo"];

function render(value: string | undefined, fonts: string[] | null, onChange = vi.fn()) {
  act(() => {
    root.render(
      <FontFamilyInput
        value={value}
        fonts={fonts}
        onChange={onChange}
        aria-label="Font family"
        data-testid="ff"
      />
    );
  });
  return onChange;
}

const picker = () => document.querySelector<HTMLButtonElement>('[data-testid="ff-picker"]');
const input = () => document.querySelector<HTMLInputElement>('[data-testid="ff-input"]');

function openPicker() {
  const trigger = picker()!;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function choose(value: string) {
  const option = document.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`)!;
  act(() => {
    option.focus();
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("FontFamilyInput (#6536)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the default chain and each installed font in its own face", () => {
    render(undefined, FONTS);
    openPicker();
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["Default font chain", "Fira Code", "Menlo"]);
    expect(options[1].style.fontFamily).toBe('"Fira Code"');
  });

  it("writes the CSS font list for a picked font", () => {
    const onChange = render(undefined, FONTS);
    openPicker();
    choose("Menlo");
    expect(onChange).toHaveBeenCalledWith('"Menlo"');
  });

  it("clears the setting when the default chain is picked", () => {
    const onChange = render('"Menlo"', FONTS);
    openPicker();
    choose(DEFAULT_FONT_OPTION);
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("shows the picked font for a single-family setting", () => {
    render(`'menlo'`, FONTS);
    expect(picker()?.getAttribute("data-value")).toBe("Menlo");
    expect(picker()?.textContent).toContain("Menlo");
  });

  it("shows the default entry for an empty setting", () => {
    render(undefined, FONTS);
    expect(picker()?.textContent).toContain("Default font chain");
  });

  it("shows a typed list it does not cover as a custom font list", () => {
    render(`"Fira Code", monospace`, FONTS);
    expect(picker()?.textContent).toContain("Custom font list");
  });

  it("keeps the free-text field for power users", () => {
    const onChange = render(undefined, FONTS);
    const field = input()!;
    expect(field.getAttribute("aria-label")).toBe("Font family");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(field, "Iosevka, monospace");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("Iosevka, monospace");
  });

  it("labels the text field apart from the picker's default entry", () => {
    render(undefined, FONTS);
    expect(input()?.placeholder).toBe("or type a CSS font list");
  });

  it("shows only the text field where fonts cannot be measured", () => {
    render(undefined, null);
    expect(picker()).toBeNull();
    expect(input()).not.toBeNull();
    expect(input()?.placeholder).toBe("Default font chain");
  });
});
