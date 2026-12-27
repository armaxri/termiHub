import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { KeyCap, Shortcut, shortcutSteps } from "./KeyCap";
import { CHORD_STEP_SEPARATOR } from "@/services/keybindings";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

describe("KeyCap (#9413)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders one kbd with the shared class, extra classes and attributes", () => {
    render(
      <KeyCap className="key-chip" data-key="Enter" data-testid="cap">
        Enter
      </KeyCap>
    );
    const cap = container.querySelector('[data-testid="cap"]');
    expect(cap?.tagName).toBe("KBD");
    expect(cap?.className).toBe("ui-keycap key-chip");
    expect(cap?.getAttribute("data-key")).toBe("Enter");
    expect(cap?.textContent).toBe("Enter");
  });

  it("splits a chord into one cap per step, joined by the chord separator", () => {
    const keys = `Cmd+K${CHORD_STEP_SEPARATOR}Cmd+S`;
    render(<Shortcut keys={keys} data-testid="sc" />);
    const sc = container.querySelector('[data-testid="sc"]');
    const caps = [...(sc?.querySelectorAll("kbd.ui-keycap") ?? [])].map((c) => c.textContent);
    expect(caps).toEqual(["Cmd+K", "Cmd+S"]);
    // It reads exactly as the formatted text.
    expect(sc?.textContent).toBe(keys);
  });

  it("shows a single key as one cap", () => {
    render(<Shortcut keys="Ctrl+Shift+P" data-testid="sc" />);
    const caps = container.querySelectorAll("kbd.ui-keycap");
    expect(caps).toHaveLength(1);
    expect(caps[0].textContent).toBe("Ctrl+Shift+P");
  });

  it("drops empty steps", () => {
    expect(shortcutSteps("")).toEqual([]);
    expect(shortcutSteps(`F6${CHORD_STEP_SEPARATOR}F7`)).toEqual(["F6", "F7"]);
  });

  it("is styled from design tokens with the mono font", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "KeyCap.css"), "utf8");
    const rule = css.slice(
      css.indexOf(".ui-keycap {"),
      css.indexOf("}", css.indexOf(".ui-keycap {"))
    );
    expect(rule).toContain("font-family: var(--font-mono)");
    // No literal colours: every colour is a token.
    expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
