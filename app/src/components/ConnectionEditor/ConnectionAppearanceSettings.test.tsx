/**
 * ConnectionAppearanceSettings: the tab-color + icon pickers in the connection
 * editor. These tests pin the prop-driven button labels ("Set …" vs "Change"), the
 * conditional color preview / icon and Clear buttons, and that Clear invokes the
 * matching callback with `undefined`. Part of #2934.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ConnectionAppearanceSettings } from "./ConnectionAppearanceSettings";
import { tooltipOf } from "@/test/tooltip";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(
  props: { color?: string; icon?: string },
  onColorChange = vi.fn(),
  onIconChange = vi.fn()
) {
  act(() => {
    root.render(
      <ConnectionAppearanceSettings
        color={props.color}
        onColorChange={onColorChange}
        icon={props.icon}
        onIconChange={onIconChange}
      />
    );
  });
  return { onColorChange, onIconChange };
}

describe("ConnectionAppearanceSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows 'Set color'/'Set icon' and no Clear buttons when unset", () => {
    render({});
    expect(query("connection-editor-color-picker")?.textContent).toContain("Set color");
    expect(query("connection-editor-icon-picker")?.textContent).toContain("Set icon");
    expect(query("connection-editor-clear-color")).toBeNull();
    expect(query("connection-editor-clear-icon")).toBeNull();
    expect(container.querySelector(".connection-editor__color-preview")).toBeNull();
  });

  it("shows a color preview, 'Change' label, and Clear button when a color is set", () => {
    render({ color: "#ff8800" });
    expect(query("connection-editor-color-picker")?.textContent).toContain("Change");
    expect(query("connection-editor-clear-color")).not.toBeNull();
    const preview = container.querySelector(
      ".connection-editor__color-preview"
    ) as HTMLElement | null;
    expect(preview).not.toBeNull();
    expect(preview!.style.backgroundColor).toBe("rgb(255, 136, 0)");
  });

  it("shows the icon, 'Change' label, and Clear button when an icon is set", () => {
    render({ icon: "server" });
    expect(query("connection-editor-icon-picker")?.textContent).toContain("Change");
    expect(query("connection-editor-clear-icon")).not.toBeNull();
  });

  it("clears the color via onColorChange(undefined)", () => {
    const h = render({ color: "#ff8800" });
    act(() => query("connection-editor-clear-color")!.click());
    expect(h.onColorChange).toHaveBeenCalledWith(undefined);
  });

  it("clears the icon via onIconChange(undefined)", () => {
    const h = render({ icon: "server" });
    act(() => query("connection-editor-clear-icon")!.click());
    expect(h.onIconChange).toHaveBeenCalledWith(undefined);
  });

  it("does not invoke callbacks merely by opening the color picker", () => {
    const h = render({});
    act(() => query("connection-editor-color-picker")!.click());
    expect(h.onColorChange).not.toHaveBeenCalled();
  });

  it("hides the icon colour / emoji controls unless iconStyle is passed (#5008)", () => {
    render({});
    expect(query("connection-editor-icon-color")).toBeNull();
    expect(query("connection-editor-icon-emoji")).toBeNull();
  });

  it("renders the icon colour swatches and emoji input when iconStyle is passed", () => {
    const onIconColorChange = vi.fn();
    const onIconEmojiChange = vi.fn();
    act(() => {
      root.render(
        <ConnectionAppearanceSettings
          color={undefined}
          onColorChange={vi.fn()}
          icon={undefined}
          onIconChange={vi.fn()}
          iconStyle={{
            iconColor: "blue",
            onIconColorChange,
            iconEmoji: "x",
            onIconEmojiChange,
            iconEmojiError: "Enter a single emoji.",
          }}
        />
      );
    });
    expect(query("icon-color-swatch-blue")?.getAttribute("aria-checked")).toBe("true");
    expect(query("icon-color-swatch-default")?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("Enter a single emoji.");
    // Each swatch names itself in the shared tooltip, never a native title (#9896).
    expect(container.querySelector("[title]")).toBeNull();
    expect(tooltipOf(query("icon-color-swatch-default"))).toBe("Default");
    expect(tooltipOf(query("icon-color-swatch-custom"))).toBe("Custom…");

    act(() => (query("icon-color-swatch-green") as HTMLButtonElement).click());
    expect(onIconColorChange).toHaveBeenCalledWith("green");
    act(() => (query("icon-color-swatch-default") as HTMLButtonElement).click());
    expect(onIconColorChange).toHaveBeenLastCalledWith(undefined);
    act(() => (query("connection-editor-clear-icon-emoji") as HTMLButtonElement).click());
    expect(onIconEmojiChange).toHaveBeenCalledWith(undefined);
  });
});
