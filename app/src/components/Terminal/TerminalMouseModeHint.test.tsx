/**
 * The "this program uses the mouse" chip (#8831) shows only on its tab, is a
 * status a screen reader hears, never takes focus, and goes away on its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TerminalMouseModeHint } from "./TerminalMouseModeHint";
import {
  __resetTerminalMouseModeHintForTest,
  currentTerminalMouseModeHint,
  offerTerminalMouseModeHint,
  TERMINAL_MOUSE_MODE_HINT_MS,
  terminalMouseModeHintText,
} from "./terminalMouseMode";

let container: HTMLDivElement;
let root: Root;

const chip = () => container.querySelector('[data-testid="terminal-mouse-mode-hint"]');

beforeEach(() => {
  vi.useFakeTimers();
  __resetTerminalMouseModeHintForTest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function render(tabId = "tab-1"): void {
  act(() => root.render(<TerminalMouseModeHint tabId={tabId} />));
}

describe("TerminalMouseModeHint", () => {
  it("renders nothing until a program turns mouse reporting on", () => {
    render();
    expect(chip()).toBeNull();
  });

  it("shows the platform's text as a status, without taking focus", () => {
    const before = document.activeElement;
    render();
    act(() => offerTerminalMouseModeHint("tab-1", "macos"));
    expect(chip()?.textContent).toBe(terminalMouseModeHintText("macos"));
    expect(chip()?.getAttribute("role")).toBe("status");
    expect(chip()?.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).toBe(before);
  });

  it("does not show on another tab", () => {
    render("tab-2");
    act(() => offerTerminalMouseModeHint("tab-1", "linux"));
    expect(chip()).toBeNull();
  });

  it("goes away on its own and is not offered again", () => {
    render();
    act(() => offerTerminalMouseModeHint("tab-1", "linux"));
    expect(chip()).not.toBeNull();

    act(() => vi.advanceTimersByTime(TERMINAL_MOUSE_MODE_HINT_MS));
    expect(chip()).toBeNull();

    act(() => offerTerminalMouseModeHint("tab-1", "linux"));
    expect(chip()).toBeNull();
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();
  });
});
